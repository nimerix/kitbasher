import type { Vec3 } from '../types';
import type { ReliefPatch } from './relief-section';
import { clamp, ease, type Scan } from './scan';

interface Sample {
  s: number; // station along the side
  r: number; // distance out from the backing
  d: number; // depth below the support
  n: number;
  c: number;
  k: number;
  slope: number;
}

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];

/** Some backing plates have a narrow recess bounded by two slopes.
 * Require a continuous valley and samples on both walls. In particular,
 * an open step at the end of the plate should stay open. */
function profile(samples: Sample[]) {
  const lows = samples.filter(
    ({ c, n, d, r, k }) =>
      c > 0.68 && Math.abs(n) < 0.32 && d > 1.5 && d < 6 && r > 1 && r < 4.5 && k < -0.11,
  );
  if (lows.length < 12) return;
  const centre = median(lows.map((t) => t.r)),
    measured = median(lows.map((t) => t.d));
  const floor = lows
    .filter((t) => Math.abs(t.r - centre) < 1 && Math.abs(t.d - measured) < 0.55)
    .sort((a, b) => a.s - b.s);
  if (floor.length < 10 || floor.length < 0.6 * lows.length) return;
  const lo = floor[0].s,
    hi = floor[floor.length - 1].s;
  if (hi - lo < 9 || floor.some(({ s }, i) => i && s - floor[i - 1].s > 5)) return;
  // Rounding on the two sides lifts the observed bottom. Allow less
  // than a fifth of a sample to account for it, capped at 6% of depth.
  const depth = measured + Math.min(0.16, 0.06 * measured);
  const flanks = samples.filter(
    ({ s, d }) => lo < s && s < hi && d > 0.22 * depth && d < 0.82 * depth,
  );
  const inner = flanks.filter((t) => t.r < centre && t.r > 0 && t.n > 0.65);
  const outer = flanks.filter((t) => t.r > centre && t.n < -0.52);
  if (inner.length < 8 || outer.length < 8) return;
  // Fit a line through the known upper edge. Intersect the opposite
  // slope with the recovered floor on the far side.
  const a =
    (depth * inner.reduce((sum, t) => sum + t.r * t.d, 0)) /
    inner.reduce((sum, t) => sum + t.d * t.d, 0);
  const slope = median(outer.map((t) => t.slope));
  const b = median(outer.map((t) => t.r - (depth - t.d) * slope));
  if (!(a > 0 && a < centre && b > Math.max(a + 0.8, centre - 0.3) && slope > 0.15 && slope < 1.8))
    return;
  const end = b + slope * depth;
  if (
    end > 9 ||
    outer.filter((t) => Math.abs(t.r + t.d * slope - end) < 0.65).length < 0.7 * outer.length
  )
    return;
  return { lo, hi, a, b, centre, depth, end };
}

type Channel = NonNullable<ReturnType<typeof profile>>;
interface Station {
  v: number;
  s: number;
  r: number;
  d: number;
  along: number;
  across: number;
  wall: number;
  fixed: boolean;
}

/** Partition the strip by face, so each crease runs on mesh edges. If two
 * sides of one triangle belong to the same cut, take the third edge to
 * avoid collapsing three corners onto a line. */
function divide(
  { topology: { triangleStart: start, trianglesOf: tri }, index, opposite }: Scan,
  band: Map<number, Station>,
  edge: Set<number>,
  { a, b, centre }: Channel,
) {
  const faces = new Map<number, number>();
  const left = 0.7 * a + 0.3 * centre,
    right = 0.7 * b + 0.3 * centre;
  for (const v of band.keys()) {
    for (let j = start[v]; j < start[v + 1]; j++) {
      const t = tri[j],
        i = 3 * t;
      if (faces.has(t)) continue;
      const x = band.get(index[i]),
        y = band.get(index[i + 1]),
        z = band.get(index[i + 2]);
      if (!x || !y || !z) {
        // A steep inner wall may be only one triangle wide.
        if (edge.has(index[i]) || edge.has(index[i + 1]) || edge.has(index[i + 2])) faces.set(t, 0);
        continue;
      }
      const r = (x.r + y.r + z.r) / 3;
      faces.set(t, r < left ? 0 : r < right ? 1 : 2);
    }
  }
  // The two slopes need separate vertices, even when a long diagonal
  // spans the width of the channel in the source.
  const lip = new Set<number>();
  for (const [t, wall] of faces)
    if (wall === 0) for (let i = 3 * t; i < 3 * t + 3; i++) lip.add(index[i]);
  for (const [t, wall] of faces)
    if (wall === 2) for (let i = 3 * t; i < 3 * t + 3; i++) if (lip.has(index[i])) faces.set(t, 1);
  for (let round = 0; round < 8; round++) {
    let changed = false;
    for (const [t, wall] of faces) {
      let vote = 0;
      for (let i = 3 * t; i < 3 * t + 3; i++) {
        const other = faces.get(Math.floor(opposite[i] / 3));
        if (other !== undefined) vote += Math.sign(other - wall);
      }
      if (Math.abs(vote) < 2) continue;
      faces.set(t, wall + Math.sign(vote));
      changed = true;
    }
    if (!changed) break;
  }
  for (const q of band.values()) {
    let low = 2,
      high = 0;
    for (let j = start[q.v]; j < start[q.v + 1]; j++) {
      const w = faces.get(tri[j]);
      if (w === undefined) continue;
      low = Math.min(low, w);
      high = Math.max(high, w);
    }
    q.fixed = low < high;
    q.wall = low;
    if (low > high) band.delete(q.v);
  }
}

/** Relax in an unfolded section, holding both bottom edges at their
 * fitted widths. Ordinary 3D averaging would round those edges again. */
function unfold(
  { topology: { neighbourStart: start, neighbours: nb } }: Scan,
  band: Map<number, Station>,
  edge: Set<number>,
  { a, b, depth, end, lo, hi }: Channel,
) {
  const first = Math.hypot(a, depth),
    second = first + b - a,
    outer = Math.hypot(end - b, depth);
  const stops = [0, first, second, second + outer];
  for (const q of band.values()) {
    if (q.fixed) q.across = stops[q.wall + 1];
    else if (q.wall === 0) q.across = first * clamp((a * q.r + depth * q.d) / (first * first));
    else if (q.wall === 1) q.across = first + (b - a) * clamp((q.r - a) / (b - a));
    else
      q.across =
        second + outer * clamp(((q.r - b) * (end - b) + (depth - q.d) * depth) / (outer * outer));
  }
  for (let t = 0; t < 12; t++) {
    for (const q of band.values()) {
      if (q.s < lo - 2 || q.s > hi + 2 || q.r > end + 0.3 || q.d > depth + 1) continue;
      let count = 0,
        along = 0,
        across = 0,
        near = 0,
        line = 0;
      for (let k = start[q.v]; k < start[q.v + 1]; k++) {
        const other = band.get(nb[k]);
        if (other) {
          along += other.along;
          across += other.across;
          if (q.fixed && other.fixed && q.wall === other.wall) {
            line += other.along;
            near++;
          }
        } else if (edge.has(nb[k])) along += q.s;
        else continue;
        count++;
      }
      if (!count) continue;
      q.along += 0.26 * (along / count - q.along);
      if (near === 2) q.along += 0.52 * (line / 2 - q.along);
      if (q.fixed) continue;
      const gain = q.wall === 2 ? 0.4 * ease((end - q.r) / 2) : 0.5;
      q.across +=
        gain * (Math.min(stops[q.wall + 1], Math.max(stops[q.wall], across / count)) - q.across);
    }
  }
  const widths = [0, a, b, end],
    depths = [0, depth, depth, 0];
  return (q: Station) => {
    const i = q.wall,
      t = (q.across - stops[i]) / (stops[i + 1] - stops[i]);
    return {
      r: widths[i] + t * (widths[i + 1] - widths[i]),
      d: depths[i] + t * (depths[i + 1] - depths[i]),
    };
  };
}

export function fitChannels(
  scan: Scan,
  patch: ReliefPatch,
  corners: Vec3[],
  edge: Set<number>,
  halo: { v: number }[],
  pin: Float32Array,
) {
  const {
    mesh: { position: p },
  } = scan;
  const { level, local } = patch;
  // The new top edge may have been sampled halfway down the old wall.
  // Include the original observations there when estimating its slope.
  const vertices = [...halo.map(({ v }) => v), ...edge];
  for (const [j, [x, y]] of corners.entries()) {
    scan.check();
    const [u, w] = corners[(j + 1) % corners.length];
    const length = Math.hypot(u - x, w - y);
    if (length < 9) continue;
    const dx = (u - x) / length,
      dy = (w - y) / length;
    const sign = Math.sign(x * dy - y * dx),
      ex = sign * dy,
      ey = -sign * dx;
    const band = new Map<number, Station>(),
      samples: Sample[] = [];
    for (const v of vertices) {
      const pt = local(p, v * 3);
      const s = dx * (pt.x - x) + dy * (pt.y - y),
        r = ex * (pt.x - x) + ey * (pt.y - y),
        d = level(pt.x, pt.y) - pt.z;
      if (s < -3 || s > length + 3 || r < -0.8 || r > 10 || d < -2 || d > 8.5) continue;
      if (!edge.has(v)) band.set(v, { v, s, r, d, along: s, across: 0, fixed: false, wall: 0 });
      const q = patch.data.get(v);
      if (!q || s <= 0 || s >= length) continue;
      const n = ex * q.nx + ey * q.ny;
      // Differentiate relative to the quadratic support, not the flat tangent plane.
      const gradient = 0.5 * (level(q.x + ex, q.y + ey) - level(q.x - ex, q.y - ey));
      samples.push({
        s,
        r: ex * (q.x - x) + ey * (q.y - y),
        d: level(q.x, q.y) - q.z,
        n,
        c: q.c,
        k: q.k,
        slope: -q.c / (n + gradient * q.c),
      });
    }
    const fit = profile(samples);
    if (!fit) continue;
    divide(scan, band, edge, fit);
    const at = unfold(scan, band, edge, fit);
    for (const q of band.values()) {
      const ds = Math.min(q.s - fit.lo, fit.hi - q.s);
      const weight =
        ease((ds + 1.75) / 3.7) *
        ease((fit.end + 0.6 - q.r) / 2.1) *
        ease((fit.depth + 2 - q.d) / 1.3);
      if (!weight) continue;
      const { r, d } = at(q);
      const goal = patch.point(x + dx * q.along + ex * r, y + dy * q.along + ey * r, patch.base, d);
      const i = q.v * 3;
      for (let k = 0; k < 3; k++) p[i + k] += weight * (goal[k] - p[i + k]);
      pin[q.v] = q.fixed ? weight : pin[q.v] * (1 - weight);
    }
  }
}
