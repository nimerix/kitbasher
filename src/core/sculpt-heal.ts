import { Vector3 } from 'three';
import { solveLinearSystem } from './refine-lu';

interface PlaneSample {
  point: Vector3;
  normal: Vector3;
  weight: number;
}

export interface HealSurface {
  direction: Vector3;
  /** Distance to the recovered surface in units of the brush radius. */
  offset: (relative: Vector3) => number;
}

export const healReach = 1.6;
export const maxHealOffset = 0.85;

function distance(plane: PlaneSample, point: Vector3) {
  return plane.normal.dot(point) - plane.normal.dot(plane.point);
}

function axes(direction: Vector3) {
  const u = Math.abs(direction.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
  u.cross(direction).normalize();
  return [u, new Vector3().crossVectors(direction, u)];
}

/** Vote for planes by both normal and height. A groove can have the
 * same normal as the intact surface on either side of it. */
function flank(samples: PlaneSample[], exclude?: PlaneSample) {
  let seed: PlaneSample | undefined;
  let best = 0;
  const stride = Math.max(1, samples.length / 80);
  for (let i = 0; i < samples.length; i += stride) {
    const candidate = samples[Math.floor(i)];
    if (exclude && exclude.normal.dot(candidate.normal) > 0.9) continue;
    let vote = 0;
    for (const s of samples) {
      const dot = s.normal.dot(candidate.normal);
      if (dot < 0.8) continue;
      vote += (s.weight * (dot - 0.8)) / (1 + (distance(candidate, s.point) / 0.04) ** 2);
    }
    if (vote > best) {
      seed = candidate;
      best = vote;
    }
  }
  if (!seed) return;
  // A single scan triangle can lean much more than its surface. Refit
  // height from the supporting points, reducing the influence of the bevel.
  const normal = seed.normal.clone(),
    point = seed.point.clone();
  const result = { normal, point, weight: 0 };
  for (const width of [0.05, 0.025, 0.012]) {
    const [u, v] = axes(normal);
    const gram = new Float64Array(9);
    const rhs = new Float64Array(3);
    const mean = new Vector3();
    for (const s of samples) {
      const dot = s.normal.dot(normal);
      if (dot < 0.8) continue;
      const h = distance(result, s.point);
      const weight = (s.weight * (dot - 0.8)) / (1 + (h / width) ** 2) ** 2;
      const x = s.point.dot(u),
        y = s.point.dot(v);
      gram[0] += weight;
      gram[1] += weight * x;
      gram[2] += weight * y;
      gram[4] += weight * x * x;
      gram[5] += weight * x * y;
      gram[8] += weight * y * y;
      rhs[0] += weight * h;
      rhs[1] += weight * h * x;
      rhs[2] += weight * h * y;
      mean.addScaledVector(s.point, weight);
    }
    const total = gram[0];
    gram[3] = gram[1];
    gram[6] = gram[2];
    gram[7] = gram[5];
    if (!solveLinearSystem(gram, rhs) || !(Math.hypot(rhs[1], rhs[2]) < 0.4)) break;
    point.copy(mean).divideScalar(total);
    normal.addScaledVector(u, -rhs[1]).addScaledVector(v, -rhs[2]).normalize();
  }
  // On manufactured surfaces the seed can already be exact. Keep it
  // when most of the support agrees, so a bevel cannot tip a flat face.
  let exact = 0;
  for (const s of samples) {
    if (s.normal.dot(normal) > 0.8 && Math.abs(distance(result, s.point)) < 0.045)
      result.weight += s.weight;
    if (s.normal.dot(seed.normal) > 0.999999 && Math.abs(distance(seed, s.point)) < 1e-5)
      exact += s.weight;
  }
  if (exact > 0.6 * result.weight) {
    normal.copy(seed.normal);
    point.addScaledVector(normal, -distance(seed, point));
  }
  return result;
}

/** Along the angle bisector a convex edge is the lower of the two
 * extrapolated planes. At a concave edge it is the upper one. */
function edgeSurface(a: PlaneSample, b: PlaneSample): HealSurface | undefined {
  const cosine = a.normal.dot(b.normal);
  if (cosine > 0.88 || cosine < -0.55) return;
  const left = distance(a, b.point),
    right = distance(b, a.point);
  if (left * right <= 0 || Math.min(Math.abs(left), Math.abs(right)) < 0.12) return;
  const direction = a.normal.clone().add(b.normal).normalize();
  const along = direction.dot(a.normal);
  const envelope = left < 0 ? Math.max : Math.min;
  return {
    direction,
    offset: (p) => -envelope(distance(a, p), distance(b, p)) / along,
  };
}

/** Measure heights around the dab in a tangent frame. The last three
 * terms also let us model spheres and cylinders as implicit quadrics. */
function sampleRing(points: Vector3[], direction: Vector3) {
  const [u, v] = axes(direction);
  const rows: number[][] = [];
  const heights: number[] = [];
  const mean = new Vector3();
  for (const p of points) {
    const x = p.dot(u),
      y = p.dot(v),
      h = p.dot(direction);
    const d = Math.hypot(x, y);
    if (d < 0.72 || d > healReach + 0.25) continue;
    mean.x += x / d;
    mean.y += y / d;
    rows.push([1, x, y, x * x, x * y, y * y, x * h, y * h, h * h]);
    heights.push(h);
  }
  return { direction, u, v, rows, heights, bias: mean.length() / Math.max(1, rows.length) };
}

type Ring = ReturnType<typeof sampleRing>;

function fitHeight(
  { rows, heights }: Ring,
  n: number,
  regularization: number,
  weights?: Float64Array,
) {
  const q = new Float64Array(n);
  const system = new Float64Array(n * n);
  // Prefer a flat continuation when the ring leaves curvature undetermined.
  for (let i = 3; i < n; i++) system[(n + 1) * i] = regularization * rows.length;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    for (let j = 0; j < n; j++) {
      const w = (weights?.[i] ?? 1) * row[j];
      q[j] += w * heights[i];
      for (let k = 0; k < n; k++) system[n * j + k] += w * row[k];
    }
  }
  if (solveLinearSystem(system, q) && q.every(Number.isFinite)) return q;
}

/** A cylinder can look like two planes at the sides of the brush. Only
 * infer one continuous curve if the same branch fits the whole ring. */
function smoothQuadric(ring: Ring): HealSurface | undefined {
  const { direction, u, v, rows, heights, bias } = ring;
  if (rows.length < 32 || bias > 0.75) return;
  const q = fitHeight(ring, 9, 1e-11);
  // A hyperbolic fit can describe two intersecting planes. Leave those
  // to the flank fit instead of rounding over their intersection.
  if (!q || Math.hypot(...q) > 1.5 || (q[3] + q[5]) * q[8] < -0.05) return;
  const height = (x: number, y: number) => {
    const c = q[0] + q[1] * x + q[2] * y + q[3] * x * x + q[4] * x * y + q[5] * y * y;
    const b = 1 - q[6] * x - q[7] * y;
    const disc = b * b - 4 * q[8] * c;
    if (b < 0.2 || disc < 0.01) return Infinity;
    // Rationalized root of q[8] * h² - b * h + c = 0, also valid for q[8] = 0.
    return (2 * c) / (b + Math.sqrt(disc));
  };
  let error = 0;
  for (let i = 0; i < rows.length; i++) error += (height(rows[i][1], rows[i][2]) - heights[i]) ** 2;
  if (error > 0.015 ** 2 * rows.length) return;
  return { direction, offset: (p) => height(p.dot(u), p.dot(v)) - p.dot(direction) };
}

/** Downweight outliers when a scratch crosses the sampling ring.
 * Avoid extrapolating a height from just one side of an open border. */
function curvedSurface(ring: Ring): HealSurface | undefined {
  const { direction, u, v, rows, heights, bias } = ring;
  if (rows.length < 3 || bias > 0.55) return;
  const n = rows.length >= 16 ? 6 : 3;
  const weights = new Float64Array(rows.length).fill(1);
  for (let pass = 0; pass < 4; pass++) {
    const q = fitHeight(ring, n, 0.0001, weights);
    if (!q) return;
    const height = (x: number, y: number) =>
      q[0] + x * q[1] + y * q[2] + (n === 6 ? q[3] * x * x + q[4] * x * y + q[5] * y * y : 0);
    let good = 0;
    for (let i = 0; i < rows.length; i++) {
      const residual = height(rows[i][1], rows[i][2]) - heights[i];
      weights[i] = 1 / (1 + (residual / 0.025) ** 2);
      if (Math.abs(residual) < 0.055) good++;
    }
    if (pass === 3) {
      if (
        good < 0.65 * rows.length ||
        Math.hypot(q[1], q[2]) > 0.8 ||
        Math.abs(q[0]) > maxHealOffset
      )
        return;
      return { direction, offset: (p) => height(p.dot(u), p.dot(v)) - p.dot(direction) };
    }
  }
}

export function fitOpeningSurface(points: Vector3[], direction: Vector3) {
  const ring = sampleRing(points, direction);
  return smoothQuadric(ring) ?? curvedSurface(ring);
}

/** Read the intact area around the dab before subdividing or moving any
 * vertices. Bound the fit cost even when the brush covers a dense scan. */
export function fitHealingSurface(
  center: Vector3,
  radius: number,
  faces: number[],
  triangle: (face: number) => Vector3[],
): HealSurface | undefined {
  const planes: PlaneSample[] = [];
  const samples: Vector3[] = [];
  const axis = new Vector3();
  let total = 0;
  const step = Math.max(1, faces.length / 384);
  for (let i = 0; i < faces.length; i += step) {
    const [a, b, c] = triangle(faces[Math.floor(i)]);
    for (const p of [a, b, c]) {
      p.sub(center).divideScalar(radius);
      if (p.lengthSq() >= 0.72 ** 2) samples.push(p);
    }
    const point = a.clone().add(b).add(c).divideScalar(3);
    if (point.lengthSq() < 0.72 ** 2 || point.lengthSq() > healReach ** 2) continue;
    const normal = b.clone().sub(a).cross(c.clone().sub(a));
    const weight = Math.min(0.25, normal.length());
    if (!(weight > 0)) continue;
    normal.normalize();
    planes.push({ point, normal, weight });
    axis.addScaledVector(normal, weight);
    total += weight;
  }
  const alignment = total ? axis.length() / total : 0;
  let ring: Ring | undefined;
  if (alignment > 0.65 && alignment < 0.99999) {
    ring = sampleRing(samples, axis.normalize());
    const smooth = smoothQuadric(ring);
    if (smooth) return smooth;
  }
  const first = flank(planes);
  if (first && first.weight > total * 0.32) {
    const second = flank(planes, first);
    if (second && second.weight > total * 0.14 && first.weight + second.weight > total * 0.68) {
      const edge = edgeSurface(first, second);
      if (edge) return edge;
    }
    // The vertical sides of a pocket or a nearby outer edge contribute no area
    // to the plane that would continue across the bottom.
    const projected = planes.reduce(
      (area, s) => area + s.weight * Math.max(0, s.normal.dot(first.normal)),
      0,
    );
    if (first.weight > projected * 0.68) {
      // Prefer an exact plane across a slot. On a gentle curve the triangle
      // normals can be nearly parallel too, so check the heights separately.
      let flat = 0;
      for (const s of planes) if (Math.abs(distance(first, s.point)) < 0.001) flat += s.weight;
      if (flat < projected * 0.55) {
        const surface = curvedSurface(sampleRing(samples, first.normal));
        if (surface) return surface;
      }
      return { direction: first.normal, offset: (p) => -distance(first, p) };
    }
  }
  if (alignment < 0.65) return;
  return curvedSurface(ring ?? sampleRing(samples, axis.normalize()));
}
