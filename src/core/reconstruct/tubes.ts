import { fitShape } from '../refine-fit';
import type { Vec3 } from '../types';
import { frame } from './radial';
import { at, dot, type Field, type Scan } from './scan';

export interface Tube {
  centre: Vec3;
  axis: Vec3;
  radius: number;
  /** Axial range of the reliable part of the wall, in mm. */
  lo: number;
  hi: number;
  patch: number[];
}

/** A small cylinder can be as tightly curved everywhere as a softened
 * edge. Follow the direction of least curvature, then check that a single
 * cylinder describes the entire connected patch including its normals. */
function fitTube(
  { mesh: { position: p }, step: h }: Scan,
  { ns, tangent }: Field,
  patch: number[],
): Tube | undefined {
  const count = Math.min(900, patch.length);
  const points = new Float32Array(count * 3),
    normals = new Float32Array(count * 3);
  for (let j = 0; j < count; j++) {
    const i = 3 * patch[Math.floor((j * patch.length) / count)];
    points.set(at(p, i), 3 * j);
    normals.set(at(ns, i), 3 * j);
  }
  const shape = fitShape(points, normals, 'cylinder', 0.26 * h)?.shape;
  if (shape?.kind !== 'cylinder' || shape.radius < 4.3 * h || shape.radius > 15.2 * h) return;
  const { point: centre, axis, radius } = shape;
  const { a, b, polar } = frame({ axis, centre, height: 0 });
  let lo = Infinity,
    hi = -Infinity,
    x = 0,
    y = 0,
    radial = 0,
    straight = 0,
    error = 0,
    tilted = 0;
  for (const v of patch) {
    const i = v * 3,
      q = polar(p, i);
    error += ((q.r - radius) / h) ** 2;
    lo = Math.min(lo, q.z);
    hi = Math.max(hi, q.z);
    x += q.x;
    y += q.y;
    straight += Math.abs(dot(tangent, i, axis, 0));
    radial += q.x * dot(ns, i, a, 0) + q.y * dot(ns, i, b, 0);
    if (Math.abs(dot(ns, i, axis, 0)) > 0.15) tilted++;
  }
  const n = patch.length;
  if (
    hi - lo < 12 * h ||
    hi - lo > 95 * h ||
    Math.hypot(x, y) > 0.89 * n ||
    straight < 0.963 * n ||
    radial < 0.97 * n ||
    error > 0.25 ** 2 * n ||
    tilted > 0.1 * n
  )
    return;
  return { centre, axis, radius, lo, hi, patch };
}

export function tubes(scan: Scan, field: Field, reserved: Set<number>) {
  const {
    mesh: { weldedCount: n },
    step: h,
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const { ns, k1, k2, tangent } = field;
  const remaining = new Uint8Array(n);
  for (let v = 0; v < n; v++)
    if (k1[v] * h > 0.07 && k1[v] * h < 0.218 && Math.abs(k2[v]) * h < 0.035) remaining[v] = 1;
  const found: Tube[] = [];
  for (let i = 0; i < n; i++) {
    if (!(i % 4096)) scan.check();
    if (!remaining[i]) continue;
    remaining[i] = 0;
    const patch = [i];
    for (const w of patch)
      for (let j = start[w]; j < start[w + 1]; j++) {
        const u = nb[j];
        if (
          !remaining[u] ||
          Math.abs(dot(tangent, 3 * w, tangent, 3 * u)) < 0.918 ||
          dot(ns, 3 * w, ns, 3 * u) < 0.79
        )
          continue;
        remaining[u] = 0;
        patch.push(u);
      }
    if (patch.length < 130 || patch.length > 12000 || patch.some((v) => reserved.has(v))) continue;
    scan.check();
    const tube = fitTube(scan, field, patch);
    if (tube) found.push(tube);
  }
  return found.sort((a, b) => b.patch.length - a.patch.length);
}
