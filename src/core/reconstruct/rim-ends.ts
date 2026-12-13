import { onCircle, principalAxes, type Circle } from '../refine-polyline';
import type { Vec3 } from '../types';
import { shortcuts, type Profiles } from './profiles';
import type { walker } from './ridges';
import type { Rim } from './rims';
import { along, at, cross, dist, dot, ease, unit, type Scan } from './scan';

type Walk = ReturnType<typeof walker>;
type Tip = { edge: number[]; circle: Circle };

const direction = (a: Vec3, b: Vec3) => unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);

/** A rolled edge ends before the mathematical corner of the part. Look
 * behind the cap, on the same sheet, for a flat end wall. Its intersection
 * with each circle estimates how far the corresponding tip was rounded. */
function endWall(
  { mesh: { position: p }, step: h, topology: { neighbourStart: start, neighbours: nb } }: Scan,
  ns: Float32Array,
  axis: Vec3,
  sign: number,
  cap: number[],
  a: Vec3,
  b: Vec3,
  inner: Vec3,
) {
  const width = dist(a, 0, b, 0);
  if (width < 5 * h || width > 34 * h) return;
  const across = direction(a, b);
  const out = cross(axis, across);
  if (along(inner, 0, a, 0, out, 0) > 0) for (let k = 0; k < 3; k++) out[k] *= -1;
  const near = new Set(cap),
    samples: number[] = [];
  for (const w of near) {
    if (near.size > 4096) return;
    const i = 3 * w,
      z = -sign * along(p, i, a, 0, axis, 0),
      t = along(p, i, a, 0, across, 0) / width,
      r = along(p, i, a, 0, out, 0);
    if (t < -0.38 || t > 1.38 || z < -2 * h || z > 11 * h || r < -4 * h || r > 10 * h) continue;
    if (t > 0.18 && t < 0.86 && z > 2.1 * h && z < 8.2 * h && dot(ns, i, out, 0) > 0.76)
      samples.push(w);
    for (let k = start[w]; k < start[w + 1]; k++) near.add(nb[k]);
  }
  if (samples.length < 15) return;
  const {
    mean,
    vectors: [, , normal],
  } = principalAxes(samples.flatMap((w) => at(p, 3 * w)));
  if (dot(normal, 0, out, 0) < 0) for (let k = 0; k < 3; k++) normal[k] *= -1;
  const rms = Math.sqrt(
    samples.reduce((sum, w) => sum + along(p, 3 * w, mean, 0, normal, 0) ** 2, 0) / samples.length,
  );
  const agreement = samples.reduce((sum, w) => sum + dot(ns, 3 * w, normal, 0), 0) / samples.length;
  if (dot(normal, 0, out, 0) < 0.81 || rms > 0.37 * h || agreement < 0.91) return;
  return { mean, normal, across, out, width, near };
}

type Wall = NonNullable<ReturnType<typeof endWall>>;

/** Move both tips together. Spread the extra length along the arcs to avoid
 * stretching just their last triangles. Limit motion at the weaker end. */
function extendArcs(
  { mesh: { position: p }, step: h }: Scan,
  goal: Float64Array,
  tips: Tip[],
  end: number,
  axis: Vec3,
  { normal, mean, out }: Wall,
) {
  const edits: { i: number; circle: Circle; point: Vec3; next: Vec3 }[] = [];
  let scale = 1;
  for (const { edge, circle } of tips) {
    const tip = at(goal, 3 * edge.at(end)!);
    const tangent = cross(axis, direction(circle.centre, tip));
    const amount = along(mean, 0, tip, 0, normal, 0) / dot(tangent, 0, normal, 0);
    if (!(Math.abs(amount) < 6 * h) || amount * dot(tangent, 0, out, 0) < -1.35 * h) return false;
    const length = Math.min(12, Math.floor(edge.length * 0.4));
    for (let j = 0; j < length; j++) {
      const i = 3 * edge.at(end === 0 ? j : -j - 1)!,
        point = at(goal, i);
      const t = cross(axis, direction(circle.centre, point));
      const offset = amount * ease(1 - j / length);
      const next = onCircle(circle, point.map((x, k) => x + t[k] * offset) as Vec3);
      const d = dist(next, 0, p, i),
        before = dist(point, 0, p, i);
      if (d > 3.5 * h) scale = Math.min(scale, (3.5 * h - before) / Math.max(0.01 * h, d - before));
      edits.push({ i, circle, point, next });
    }
  }
  if (scale > 0)
    for (const { i, circle, point, next } of edits) {
      const q = point.map((x, k) => x + (next[k] - x) * scale) as Vec3;
      goal.set(onCircle(circle, q), i);
    }
  return true;
}

/** At a three-way corner, connect the two curves on the front to an
 * existing crease down the side. Stop if the scan has no such crease. */
function joinSide(
  scan: Scan,
  profiles: Profiles,
  ns: Float32Array,
  wall: Wall,
  seed: number,
  side: number,
  axis: Vec3,
  sign: number,
  walk: Walk,
  busy: Uint32Array,
) {
  const {
      mesh: { position: p },
      step: h,
    } = scan,
    { pin, goal } = profiles;
  const { near, mean, normal, width, across, out } = wall;
  const candidates: { w: number; score: number }[] = [];
  const i = 3 * seed;
  for (const w of near) {
    if (pin[w] < 0.65 || busy[w]) continue;
    const j = w * 3,
      d = dist(p, j, p, i);
    const z = -sign * along(p, j, p, i, axis, 0),
      r = along(p, j, p, i, across, 0),
      offset = along(p, j, mean, 0, normal, 0);
    if (
      d < 6 * h ||
      d > 13.5 * h ||
      z < 0.58 * d ||
      Math.abs(r) > width * 0.46 ||
      Math.abs(offset) > 3 * h
    )
      continue;
    const face = dot(ns, j, out, 0),
      align = side * dot(ns, j, across, 0);
    if (face < 0.08 || align < -0.16) continue;
    const score =
      Math.abs(d / h - 10) +
      (Math.abs(offset) + Math.abs(r) * 0.26) / h +
      Math.abs(0.68 - face) +
      Math.abs(0.65 - align);
    candidates.push({ w, score });
  }
  candidates.sort((a, b) => a.score - b.score);
  for (const { w } of candidates.slice(0, 5)) {
    const j = 3 * w,
      d = dist(p, i, p, j),
      line = direction(at(p, i), at(p, j));
    const error = (q: number, t: number) => {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += ((p[q + k] - p[i + k] - line[k] * t) / h) ** 2;
      return sum;
    };
    const chain = walk(seed, w, busy, (9 * d) / h, (u, t) => {
      const q = u * 3,
        face = dot(ns, q, out, 0),
        align = side * dot(ns, q, across, 0);
      if (face < -0.12 || align < -0.25) return Infinity;
      return 0.16 + error(q, t) * 0.6 + 1.2 * (face - align) ** 2 - 0.12 * pin[u];
    });
    if (!chain || chain.length < 4) continue;
    // Replace only local, competing ridge marks between the two stops.
    for (const u of near) {
      if (busy[u] || u === w) continue;
      const q = 3 * u,
        t = along(p, q, p, i, line, 0);
      if (t >= -0.18 * d && t < 0.982 * d && error(q, t) < 3.6 ** 2) pin[u] = 0;
    }
    const path = shortcuts(scan, chain, false);
    for (let k = 1; k < path.length - 1; k++) {
      const v = path[k],
        q = v * 3;
      const fraction = (0.37 * along(p, j, p, q, line, 0)) / d + (0.63 * k) / (path.length - 1);
      for (let l = 0; l < 3; l++)
        goal[q + l] = goal[j + l] * (1 - fraction) + goal[i + l] * fraction;
      pin[v] = 1;
    }
    return path;
  }
}

/** Replace the normal-based estimate only when the traced edges form a
 * closed boundary around the measured face. Otherwise a fill could escape
 * across a rounded corner onto the side and flatten it into the front. */
export function fillRim(
  { topology: { neighbourStart: start, neighbours: nb } }: Scan,
  { boundary, face }: Rim,
  pin: Float32Array,
) {
  const seed = [...face.keys()].find((v) => face.get(v) === 1);
  if (seed === undefined) return;
  const inner = new Set([seed]);
  let overlap = 0;
  for (const v of inner) {
    if (inner.size > face.size * 1.6 + 45) return;
    if (face.has(v)) overlap++;
    for (let i = start[v]; i < start[v + 1]; i++) {
      const u = nb[i];
      if (!boundary.has(u)) inner.add(u);
    }
  }
  if (overlap < face.size * 0.7) return;
  face.clear();
  for (const v of inner) {
    pin[v] = 0;
    face.set(v, 1);
  }
}

/** Cap an open strip only where a short, supported route runs directly
 * between its two ends. Keep both fitted edges out of that route. */
export function capEnds(
  scan: Scan,
  profiles: Profiles,
  rim: Rim,
  ns: Float32Array,
  sign: number,
  first: Tip,
  second: Tip,
  walk: Walk,
  obstacle: Uint32Array,
) {
  const {
    mesh: { position: p },
    step: h,
  } = scan;
  const { centre, axis, boundary } = rim;
  const { pin, goal } = profiles,
    a = first.edge,
    b = second.edge;
  let capped = 0;
  const sides: number[] = [];
  for (const v of boundary) obstacle[v] = 1;
  for (const end of [0, -1]) {
    const x = a.at(end)!,
      y = b.at(end)!,
      ix = x * 3,
      iy = y * 3;
    const d = dist(p, ix, p, iy);
    if (!boundary.has(x) || !boundary.has(y) || d < 3.5 * h || d > 30 * h) continue;
    const cap = walk(x, y, obstacle, (7 * d) / h, (v, t) => {
      const i = v * 3,
        z = along(p, i, centre, 0, axis, 0),
        cos = dot(ns, i, axis, 0) * sign;
      if (Math.abs(z) > 4.6 * h || cos < 0.02) return Infinity;
      const f = t / d;
      let offset = 0;
      for (let k = 0; k < 3; k++)
        offset += ((p[i + k] - goal[ix + k] * (1 - f) - goal[iy + k] * f) / h) ** 2;
      return 0.2 + 0.7 * offset + 0.51 * Math.max(0, cos - 0.78);
    });
    if (!cap) continue;
    capped++;
    for (const w of cap) obstacle[w] = 1;
    if (Math.min(a.length, b.length) >= 20) {
      const inner = at(goal, 3 * a.at(end === 0 ? 5 : -6)!);
      const wall = endWall(scan, ns, axis, sign, cap, at(goal, ix), at(goal, iy), inner);
      if (wall && extendArcs(scan, goal, [first, second], end, axis, wall)) {
        for (const side of [-1, 1]) {
          const path = joinSide(
            scan,
            profiles,
            ns,
            wall,
            side < 0 ? x : y,
            side,
            axis,
            sign,
            walk,
            obstacle,
          );
          if (path)
            for (const v of path) {
              sides.push(v);
              obstacle[v] = 1;
            }
        }
      }
    }
    for (let j = 1; j < cap.length - 1; j++) {
      // The walk is reconstructed backwards, from y to x.
      const w = cap[j],
        i = 3 * w;
      let s = 0;
      for (let k = 0; k < 3; k++) s += ((p[i + k] - p[iy + k]) * (p[ix + k] - p[iy + k])) / (d * d);
      s = 0.58 * s + (0.42 * j) / (cap.length - 1);
      for (let k = 0; k < 3; k++) goal[i + k] = goal[iy + k] * (1 - s) + goal[ix + k] * s;
      boundary.add(w);
      pin[w] = 1;
    }
  }
  for (const v of boundary) obstacle[v] = 0;
  for (const v of sides) obstacle[v] = 0;
  return capped === 2;
}
