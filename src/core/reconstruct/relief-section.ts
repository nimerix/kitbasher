import { principalAxes } from '../refine-polyline';
import type { Vec3 } from '../types';
import { boundaries, enclosed } from './contour';
import { shortcuts } from './profiles';
import { height, roof } from './quadratic';
import { along, at, dot, unit, type Scan, type Field } from './scan';

/** The crown of a narrow raised stroke is often all rounding. Start with
 * islands of convex samples. Split off the flanks that turn away from the
 * average normal, then look for a broad set of similarly high crests. */
export function* crowns(scan: Scan, { ns, k1 }: Field) {
  const {
    mesh: { position: p, weldedCount: n },
    topology: { neighbourStart: start, neighbours: nb },
    step: h,
  } = scan;
  const visited = new Uint8Array(n),
    facing = visited.slice();
  function grow(seed: number, seen: Uint8Array, axis?: Vec3) {
    const list = [seed];
    seen[seed] = 1;
    for (let j = 0; j < list.length; j++) {
      const v = list[j];
      for (let k = start[v]; k < start[v + 1]; k++) {
        const u = nb[k];
        if (seen[u] || k1[u] * h <= 0.02 || (axis && dot(ns, u * 3, axis, 0) < 0.74)) continue;
        seen[u] = 1;
        list.push(u);
      }
    }
    return list;
  }
  for (let seed = 0; seed < n; seed++) {
    if (visited[seed] || k1[seed] * h < 0.17) continue;
    const island = grow(seed, visited);
    if (island.length < 130 || island.length > 24000) continue;
    scan.check();
    const sum: Vec3 = [0, 0, 0];
    for (const v of island) for (let j = 0; j < 3; j++) sum[j] += ns[3 * v + j];
    if (Math.hypot(...sum) < island.length * 0.26) continue;
    const axis = unit(sum);
    for (const first of island) {
      if (facing[first] || dot(ns, first * 3, axis, 0) < 0.74) continue;
      const group = grow(first, facing, axis);
      if (group.length < 130 || group.length > 6400) continue;
      const sharp = group.filter((v) => k1[v] * h > 0.17).length;
      if (sharp < 0.5 * group.length) continue;
      const { mean, vectors } = principalAxes(group.flatMap((v) => at(p, 3 * v)));
      const [, b, c] = vectors;
      if (dot(c, 0, axis, 0) < 0) for (let j = 0; j < 3; j++) c[j] *= -1;
      if (dot(c, 0, axis, 0) < 0.91) continue;
      // A single stripe or a round bump does not support a relief surface.
      const variance = (a: Vec3) =>
        group.reduce((sum, v) => sum + along(p, v * 3, mean, 0, a, 0) ** 2, 0) /
        (h * h * group.length);
      if (variance(b) < 4.4 ** 2 || variance(c) > 1.3 ** 2) continue;
      yield { group, mean, vectors };
    }
  }
}
interface Crown {
  group: number[];
  mean: Vec3;
  vectors: Vec3[];
}

/** Fit separate quadratic surfaces through the high crests and the
 * surrounding valleys. Express depth as a fraction of that gap so a
 * curved support does not cut off the ends of the mark. */
export function reliefPatch(
  scan: Scan,
  { ns, k1 }: Field,
  { group, mean, vectors: [a, b, c] }: Crown,
) {
  const {
    mesh: { position: p },
    step: h,
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const list = group.slice(),
    seen = new Set(list);
  let from = 0,
    near = 0;
  for (let ring = 0; ring < 20; ring++) {
    const to = list.length;
    if (ring === 10) near = to;
    for (let j = from; j < to; j++) {
      const v = list[j];
      for (let k = start[v]; k < start[v + 1]; k++) {
        const w = nb[k];
        if (seen.has(w)) continue;
        seen.add(w);
        list.push(w);
        if (list.length > 24000) return;
      }
    }
    from = to;
  }
  const samples = list.map((v) => ({
    v,
    x: along(p, 3 * v, mean, 0, a, 0) / h,
    y: along(p, 3 * v, mean, 0, b, 0) / h,
    z: along(p, 3 * v, mean, 0, c, 0) / h,
    c: dot(ns, 3 * v, c, 0),
    nx: dot(ns, 3 * v, a, 0),
    ny: dot(ns, 3 * v, b, 0),
    k: k1[v] * h,
    d: 0,
    t: 0,
  }));
  const peaks = samples.slice(0, group.length).filter((r) => r.c > 0.93);
  const cap = roof(peaks, true);
  if (!cap || peaks.length < group.length * 0.16) return;
  for (const r of samples) r.d = height(cap, r.x, r.y) - r.z;
  if (peaks.reduce((s, r) => s + r.d ** 2, 0) > peaks.length * 0.43 ** 2) return;
  const local = samples.slice(0, near);
  const valleys = local
    .filter((r) => r.k < -0.105 && r.c > 0.56 && r.d > 2.5 && r.d < 9)
    .map((r) => r.d)
    .sort((a, b) => a - b);
  if (valleys.length < 48) return;
  const depth = valleys[Math.floor(valleys.length * 0.55)];
  const support = local.filter(
    (r) => r.c > 0.9 && r.d > depth - 1.02 && r.d < depth + 1.22 && r.k > -0.2,
  );
  const floor = roof(support, true);
  if (!floor || support.length < 60) return;
  const gap = (x: number, y: number) => height(cap, x, y) - height(floor, x, y);
  if (peaks.some((r) => gap(r.x, r.y) < 0.58 * depth || gap(r.x, r.y) > 1.48 * depth)) return;
  for (const r of samples) r.t = r.d = (r.d * depth) / Math.max(2.4, Math.min(7.6, gap(r.x, r.y)));
  const base = depth + 0.05;
  const level = (x: number, y: number, d = base) => height(cap, x, y) - (d / depth) * gap(x, y);
  const point = (x: number, y: number, d: number, below = 0) => {
    const z = level(x, y, d) - below;
    return mean.map((v, k) => v + h * (x * a[k] + y * b[k] + z * c[k])) as Vec3;
  };
  return {
    samples,
    data: new Map(samples.map((r) => [r.v, r])),
    depth,
    base,
    level,
    local: (position: Float64Array, i: number) => ({
      x: along(position, i, mean, 0, a, 0) / h,
      y: along(position, i, mean, 0, b, 0) / h,
      z: along(position, i, mean, 0, c, 0) / h,
    }),
    point,
    pole: peaks.reduce((p, r) => (r.c > p.c ? r : p)).v,
  };
}
export type ReliefPatch = NonNullable<ReturnType<typeof reliefPatch>>;

/** Connected face cut with all of its inner loops. Require the entire
 * contour, including any holes, to lie within the measured neighbourhood. */
export function section(scan: Scan, { data, pole }: ReliefPatch, level: number) {
  const {
    index,
    opposite,
    topology: { triangleStart, trianglesOf },
  } = scan;
  const inside = (t: number) => {
    const i = 3 * t;
    const a = data.get(index[i]),
      b = data.get(index[i + 1]),
      c = data.get(index[i + 2]);
    return a && b && c && a.t + b.t + c.t < 3 * level;
  };
  const faces = new Set<number>();
  for (let j = triangleStart[pole]; j < triangleStart[pole + 1]; j++) {
    const t = trianglesOf[j];
    if (inside(t)) faces.add(t);
  }
  for (const t of faces) {
    for (let e = 3 * t; e < 3 * t + 3; e++) {
      const u = Math.floor(opposite[e] / 3);
      if (u >= 0 && !faces.has(u) && inside(u)) faces.add(u);
    }
  }
  const { loops, open } = boundaries(scan, faces);
  if (open || !loops.length || loops.length > 12) return;
  const curves = loops.map((path) => shortcuts(scan, path, true));
  const edge = new Set(curves.flat());
  if (edge.size > 950 || curves.some((curve) => curve.length < 12)) return;
  for (const v of edge) if (Math.abs(data.get(v)!.t - level) > 2.5) return;
  const area = enclosed(scan, edge, pole, (v) => (data.get(v)?.t ?? Infinity) < level + 1.6);
  if (!area) return;
  return { curves, edge, area, level };
}
export type Section = NonNullable<ReturnType<typeof section>>;
