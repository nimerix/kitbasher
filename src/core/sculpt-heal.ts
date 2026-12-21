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

function distance(plane: PlaneSample, point: Vector3) {
  return plane.normal.dot(point) - plane.normal.dot(plane.point);
}

/** Vote for planes by both normal and height. A groove can have the
 * same normal as the intact surface on either side of it. */
function flank(samples: PlaneSample[], exclude?: PlaneSample) {
  let best: PlaneSample | undefined;
  const stride = Math.ceil(samples.length / 48);
  for (let i = 0; i < samples.length; i += stride) {
    const seed = samples[i];
    if (exclude && exclude.normal.dot(seed.normal) > 0.9) continue;
    const point = new Vector3(),
      normal = new Vector3();
    let weight = 0;
    for (const s of samples) {
      if (s.normal.dot(seed.normal) < 0.993 || Math.abs(distance(seed, s.point)) > 0.04) continue;
      normal.addScaledVector(s.normal, s.weight);
      point.addScaledVector(s.point, s.weight);
      weight += s.weight;
    }
    if (weight > (best?.weight ?? 0))
      best = { point: point.divideScalar(weight), normal: normal.normalize(), weight };
  }
  return best;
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

/** Fit height in a tangent frame. Reweight the observations so that a
 * narrow scratch continuing through the sampling ring has little say.
 * With too few independent samples, fall back to a plane. */
function curvedSurface(points: Vector3[], direction: Vector3): HealSurface | undefined {
  const u = Math.abs(direction.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
  u.cross(direction).normalize();
  const v = new Vector3().crossVectors(direction, u);
  const rows: number[][] = [];
  const heights: number[] = [];
  const mean = new Vector3();
  for (const point of points) {
    const x = point.dot(u),
      y = point.dot(v);
    const d = Math.hypot(x, y);
    if (d < 0.72 || d > healReach + 0.25) continue;
    mean.x += x / d;
    mean.y += y / d;
    rows.push([1, x, y, x * x, x * y, y * y]);
    heights.push(point.dot(direction));
  }
  // Avoid extrapolating from just one side of an open border.
  if (rows.length < 3 || mean.length() > 0.55 * rows.length) return;
  const n = rows.length >= 16 ? 6 : 3;
  const q = new Float64Array(n);
  const system = new Float64Array(n * n);
  const prediction = (row: number[]) => {
    let result = 0;
    for (let k = 0; k < n; k++) result += q[k] * row[k];
    return result;
  };
  const weights = new Float64Array(rows.length).fill(1);
  for (let pass = 0; pass < 4; pass++) {
    q.fill(0);
    system.fill(0);
    // Prefer a flat continuation when the samples leave curvature undetermined.
    for (let i = 3; i < n; i++) system[n * i + i] = 0.0001 * rows.length;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      for (let j = 0; j < n; j++) {
        const w = weights[i] * row[j];
        q[j] += w * heights[i];
        for (let k = 0; k < n; k++) system[n * j + k] += w * row[k];
      }
    }
    if (!solveLinearSystem(system, q) || !q.every(Number.isFinite)) return;
    let good = 0;
    for (let i = 0; i < rows.length; i++) {
      const residual = prediction(rows[i]) - heights[i];
      weights[i] = 1 / (1 + (residual / 0.025) ** 2);
      if (Math.abs(residual) < 0.055) good++;
    }
    if (pass === 3 && good < 0.65 * rows.length) return;
  }
  if (Math.hypot(q[1], q[2]) > 0.8 || Math.abs(q[0]) > 0.85) return;
  return {
    direction,
    offset: (p) => {
      const x = p.dot(u),
        y = p.dot(v);
      return (
        q[0] +
        x * q[1] +
        y * q[2] +
        (n === 6 ? q[3] * x * x + q[4] * x * y + q[5] * y * y : 0) -
        p.dot(direction)
      );
    },
  };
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
  const first = flank(planes);
  if (first && first.weight > total * 0.32) {
    const second = flank(planes, first);
    if (second && second.weight > total * 0.14 && first.weight + second.weight > total * 0.68) {
      const edge = edgeSurface(first, second);
      if (edge) return edge;
    }
    if (first.weight > total * 0.68) {
      // Prefer an exact plane across a slot. On a gentle curve the triangle
      // normals can be nearly parallel too, so check the heights separately.
      let flat = 0;
      for (const s of planes) if (Math.abs(distance(first, s.point)) < 0.001) flat += s.weight;
      if (flat < total * 0.55) {
        const surface = curvedSurface(samples, first.normal);
        if (surface) return surface;
      }
      return { direction: first.normal, offset: (p) => -distance(first, p) };
    }
  }
  if (!total || axis.length() < total * 0.65) return;
  return curvedSurface(samples, axis.normalize());
}
