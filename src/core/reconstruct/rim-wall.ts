import { onCircle, type Circle } from '../refine-polyline';
import type { Vec3 } from '../types';
import type { Profiles } from './profiles';
import { solveFit } from './quadratic';
import type { Rim } from './rims';
import { along, at, cross, dot, ease, unit, type Scan, type Field } from './scan';

const evaluate = (row: number[], coefficients: number[]) =>
  row.reduce((sum, x, i) => sum + x * coefficients[i], 0);

function wallFit(rows: number[][], rhs: number[]) {
  const count = rows.length;
  if (count < 200) return;
  const weights = rhs.map(() => 1);
  // A short patch with one missing side should tend towards a simple cone.
  const penalty = [0.00002, 0.0001, 0.00017, 0.0004, 0.0006, 0.0012];
  for (let i = 0; i < penalty.length; i++) {
    rows.push(penalty.map((_, j) => Number(i === j)));
    rhs.push(0);
    weights.push(count * penalty[i]);
  }
  for (let k = 0; k < 6; k++) {
    const q = solveFit(rows, rhs, weights);
    if (!q) return;
    let agree = 0;
    for (let i = 0; i < count; i++) {
      const error = evaluate(rows[i], q) - rhs[i];
      weights[i] = 1 / (1 + (error / 0.64) ** 2);
      if (Math.abs(error) < 1.15) agree++;
    }
    if (k === 5 && agree >= 0.7 * count) return q;
  }
}

/** A lip can flare more at the crown than at its tips. Fit radial offset
 * as a function of bearing and depth. Every term vanishes at the lip so
 * the entire surface meets the recovered circle, including across a step. */
export function fitWall(
  scan: Scan,
  { ns }: Field,
  { goal, pin }: Profiles,
  { axis, face, boundary }: Rim,
  path: number[],
  circle: Circle,
  sign: number,
  side: number,
) {
  const {
    step: h,
    mesh: { position: p },
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const { centre: c, radius } = circle;
  const mid = onCircle(circle, at(goal, path[path.length >> 1] * 3));
  const u = unit(mid.map((x, i) => x - c[i]) as Vec3),
    v = cross(axis, u);
  function read(points: Float64Array, i: number) {
    const z = -sign * along(points, i, c, 0, axis, 0),
      x = along(points, i, c, 0, u, 0),
      y = along(points, i, c, 0, v, 0);
    return { r: Math.hypot(x, y), z, angle: Math.atan2(y, x) };
  }
  let left = Infinity,
    right = -Infinity;
  for (const w of path) {
    const { angle } = read(goal, 3 * w);
    left = Math.min(left, angle);
    right = Math.max(right, angle);
  }
  const span = right - left;
  if (span > 3.65 || span < 1.1) return;
  const depth = Math.min(radius * 0.58, h * 35);
  const row = (angle: number, z: number) => {
    const s = ((angle - left) * 2) / span - 1,
      t = z / depth;
    return [t, t * s, t * s * s, t * t, t * t * s, t * s * s * s];
  };
  const seen = new Set(path),
    samples = new Map<number, ReturnType<typeof read>>();
  const rows: number[][] = [],
    rhs: number[] = [];
  for (const a of seen) {
    if (seen.size > 48000) return;
    for (let k = start[a]; k < start[a + 1]; k++) {
      const w = nb[k],
        i = 3 * w;
      if (seen.has(w) || face.has(w) || boundary.has(w)) continue;
      const sample = read(p, i),
        { r, z, angle } = sample;
      if (
        r < h ||
        z < -1.5 * h ||
        z > 1.19 * depth ||
        angle < left ||
        angle > right ||
        Math.abs(r - radius) > 0.74 * z + 3.5 * h
      )
        continue;
      const tilt = -sign * dot(ns, i, axis, 0);
      const radial = (side * (along(p, i, c, 0, ns, i) - tilt * z)) / r;
      if (radial < -0.22) continue;
      seen.add(w);
      samples.set(w, sample);
      if (z < 3.4 * h || z > depth || radial < 0.74 || pin[w] > 0.46) continue;
      rows.push(row(angle, z));
      rhs.push((r - radius) / h);
    }
  }
  const q = wallFit(rows, rhs);
  if (!q) return;
  const offset = ({ angle, z, r }: ReturnType<typeof read>) =>
    h * evaluate(row(angle, z), q) + radius - r;
  const fixed = new Set(path);
  return (result: Scan, reserved: Set<number>) => {
    const points = result.mesh.position;
    const weight = new Map<number, number>();
    for (const [w, sample] of samples) {
      if (!reserved.has(w) && pin[w] < 0.5 && Math.abs(offset(sample)) < 5.55 * h) weight.set(w, 1);
    }
    // Feather towards the unsupported edges. Diffuse the influence, not
    // the geometry, so a jagged sampling boundary cannot imprint a ridge.
    const border = new Map<number, number>();
    for (const w of weight.keys()) {
      for (let j = start[w]; j < start[w + 1]; j++)
        if (!fixed.has(nb[j]) && !weight.has(nb[j])) border.set(w, 1);
    }
    for (const [w, d] of border) {
      if (d >= 8) break;
      for (let j = start[w]; j < start[w + 1]; j++) {
        const b = nb[j];
        if (weight.has(b) && !border.has(b)) border.set(b, d + 1);
      }
    }
    const vertices = [...weight.keys()],
      avg = new Float64Array(vertices.length);
    for (const w of vertices) {
      const sample = read(points, 3 * w),
        { angle, z } = sample;
      const end = ease((Math.min(angle - left, right - angle) * radius) / (10 * h));
      const gain =
        ease((depth - z) / (0.55 * depth)) * end * ease((4.8 - Math.abs(offset(sample) / h)) / 1.5);
      weight.set(w, gain * ease((border.get(w) ?? 8) / 8));
    }
    for (let j = 0; j < 16; j++) {
      vertices.forEach((w, i) => {
        let sum = 0;
        for (let k = start[w]; k < start[w + 1]; k++)
          sum += weight.get(nb[k]) ?? (fixed.has(nb[k]) ? weight.get(w)! : 0);
        avg[i] = 0.42 * weight.get(w)! + (0.58 * sum) / (start[w + 1] - start[w]);
      });
      vertices.forEach((w, i) => weight.set(w, avg[i]));
    }
    for (const [w, gain] of weight) {
      const i = 3 * w,
        sample = read(points, i),
        { r, z } = sample;
      if (r < h) continue;
      const d = offset(sample);
      const step = d * ease(gain) * ease((5.8 - Math.abs(d / h)) / 1.5);
      for (let k = 0; k < 3; k++)
        points[i + k] += (step * (points[i + k] - c[k] + z * sign * axis[k])) / r;
    }
  };
}
