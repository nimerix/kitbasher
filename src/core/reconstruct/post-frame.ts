import type { Vec3 } from '../types';
import { frame } from './radial';
import { along, cross, dist2, dot, norm, unit, type Scan, type Field } from './scan';
export const sign = [1, 1, -1, -1];
/** Average the fourth harmonic of the outward wall normals around a
 * flat tip. Four perpendicular faces vote for one orientation, while a
 * round peg cancels out. No assumption about the part's axes or pose. */
export function postFrame(scan: Scan, { ns, k1 }: Field, cap: number[], scale?: number) {
  const curved = scale !== undefined,
    h = scan.step * (scale ?? 1);
  const {
    mesh: { position: p },
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const centre: Vec3 = [0, 0, 0],
    mean: Vec3 = [0, 0, 0];
  for (const v of cap)
    for (let k = 0; k < 3; k++) {
      centre[k] += p[3 * v + k] / cap.length;
      mean[k] += ns[3 * v + k] / cap.length;
    }
  if (norm(...mean) < (curved ? 0.989 : 0.967)) return;
  const axis = unit(mean),
    { a, b } = frame({ axis, centre, height: 0 });
  if (cap.some((v) => Math.abs(along(p, 3 * v, centre, 0, axis, 0)) > (curved ? 0.24 : 0.28) * h))
    return;
  const side: number[] = [];
  const visited = new Set(cap),
    patch = new Set(cap);
  let c = 0,
    s = 0,
    w = 0;
  for (const v of patch) {
    if (patch.size > (curved ? 3400 : 1700)) return;
    for (let i = start[v]; i < start[v + 1]; i++) {
      const u = nb[i];
      if (visited.has(u)) continue;
      visited.add(u);
      const j = 3 * u,
        z = along(p, j, centre, 0, axis, 0) / h;
      const rr = dist2(p, j, centre, 0) / (h * h);
      const radial = rr - z * z;
      if (curved ? radial > 15.5 ** 2 || z < -14 || z > 1.25 : rr > 175 || z < -10 || z > 2.1)
        continue;
      patch.add(u);
      // Follow longer walls to measure the bend. Ignore the fillet at the
      // end face and corners where the measured normal straddles two walls.
      if (
        curved
          ? z > -2.41 || z < -11.25 || radial > 12.5 ** 2 || Math.abs(k1[u]) * h > 0.215
          : z > -1.5 || z < -6.7 || radial > 9.4 ** 2
      )
        continue;
      const nz = dot(ns, j, axis, 0);
      if (curved ? Math.abs(nz) > 0.48 : nz < -0.29 || nz > 0.568) continue;
      if (along(p, j, centre, 0, ns, j) / h - z * nz < (curved ? 2.25 : 2)) continue;
      const angle = 4 * Math.atan2(dot(ns, j, b, 0), dot(ns, j, a, 0));
      const weight = curved
        ? 1
        : Math.max(0.12, 1 - (nz - 0.09) ** 2 * 7) * Math.max(0.28, 1 - (z + 3.75) ** 2 * 0.092);
      c += Math.cos(angle) * weight;
      s += Math.sin(angle) * weight;
      w += weight;
      side.push(u);
    }
  }
  if (side.length < (curved ? 115 : 72) || Math.hypot(c, s) < (curved ? 0.51 : 0.32) * w) return;
  const theta = Math.atan2(s, c) / 4;
  const x = a.map((t, i) => Math.cos(theta) * t + Math.sin(theta) * b[i]) as Vec3;
  const y = cross(axis, x);
  return { x, y, axis, centre, h, patch, side };
}
export type PostFrame = NonNullable<ReturnType<typeof postFrame>>;

/** Choose one outward wall as +X, leaving the cap normal as +Z. */
export function postCoordinates({ centre, h, axis }: PostFrame, { ns }: Field, x: Vec3, y: Vec3) {
  const dims = [x, y, axis];
  const read = (p: Float64Array | Vec3, i: number) =>
    dims.map((d) => along(p, i, centre, 0, d, 0) / h) as Vec3;
  const write = (q: Vec3) =>
    centre.map((t, k) => t + h * (x[k] * q[0] + y[k] * q[1] + axis[k] * q[2])) as Vec3;
  function alignment(bits: number, v: number) {
    let score = bits & 1 ? dot(axis, 0, ns, 3 * v) : -1;
    for (let i = 0; i < 4; i++)
      if (bits & (2 << i)) score = Math.max(score, sign[i] * dot(dims[i % 2], 0, ns, 3 * v));
    return score;
  }
  return { read, write, alignment };
}
