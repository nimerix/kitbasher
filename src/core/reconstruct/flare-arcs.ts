import { fitCircle, onCircle, type Circle } from '../refine-polyline';
import type { Vec3 } from '../types';
import type { Profiles } from './profiles';
import { solveFit } from './quadratic';
import { along, at, cross, dist, dot, type Field, type Scan } from './scan';
import type { Frame } from './radial';
import type { Seat } from './seats';

/** Intersection of a tilted circular edge with a radial half-plane.
 * Write its axial height as z=alpha+beta*r from the plane equation,
 * substitute in the radius equation, and take the positive root. */
export function arcSection({ a, b, axis, origin }: Frame, fit: Circle) {
  const normal = cross(fit.u, fit.v);
  const cosine = dot(normal, 0, axis, 0);
  if (Math.abs(cosine) < 0.75) return;
  const alpha = along(fit.centre, 0, origin, 0, normal, 0) / cosine;
  const k = axis.map((v, i) => origin[i] - fit.centre[i] + v * alpha);
  const c = dot(k, 0, k, 0) - fit.radius ** 2;
  if (!(c < 0)) return;
  const ba = -dot(a, 0, normal, 0) / cosine,
    bb = -dot(b, 0, normal, 0) / cosine;
  const ka = dot(k, 0, a, 0),
    kb = dot(k, 0, b, 0),
    kn = dot(k, 0, axis, 0);
  return (x: number, y: number) => {
    const beta = x * ba + y * bb;
    const A = 1 + beta * beta,
      B = x * ka + y * kb + beta * kn;
    const r = (-B + Math.sqrt(B * B - A * c)) / A;
    return { r, z: alpha + beta * r };
  };
}

interface Support {
  v: number;
  x: number;
  y: number;
  r: number;
  angle: number;
  nz: number;
}
interface WallSample {
  v: number;
  x: number;
  y: number;
  r: number;
  z: number;
  nr: number;
  nz: number;
}
const turn = 2 * Math.PI;

/** Recruit compatible fragments beyond a break, then tighten the
 * tolerance. Never continue across an unsupported side of the part. */
function refit(
  scan: Scan,
  frame: Frame,
  pool: Support[],
  goal: Float64Array,
  seed?: Profiles['arcs'][number],
  evidence?: { samples: WallSample[]; field: Field },
) {
  const { step: h } = scan;
  const circle = (group: Support[]) => fitCircle(group.flatMap((q) => at(goal, 3 * q.v)));
  let fit = seed?.fit ?? circle(pool);
  let group = pool;
  const steps = seed ? 6 : 5;
  for (let t = 0; t < steps; t++) {
    if (!fit) return;
    const edge = fit;
    const tolerance = seed ? 5.1 - 0.64 * t : 2.65 - 0.35 * t;
    group = pool.filter(
      (q) => dist(onCircle(edge, at(goal, 3 * q.v)), 0, goal, 3 * q.v) < tolerance * h,
    );
    if (group.length < 22) return;
    fit = circle(group);
  }
  if (!fit || fit.rms > 1.06 * h) return;
  const atBearing = arcSection(frame, fit);
  if (!atBearing) return;
  const angles = group.map((q) => q.angle).sort((a, b) => a - b);
  let largest = 0,
    start = angles[0],
    other = 0;
  for (let j = 0; j < angles.length; j++) {
    const end = angles[j + 1] ?? angles[0] + turn,
      gap = end - angles[j];
    if (gap > largest) {
      other = largest;
      largest = gap;
      start = end;
    } else other = Math.max(other, gap);
  }
  const span = turn - largest;
  if (span < (seed ? 2.4 : 1.22)) return;
  // A shallow shoulder can lose its ridge trace for part of a turn.
  // Cross a longer gap only if the original scan still bends outward
  // near the predicted edge in every sector. Exclude the open side.
  if (other > 0.72) {
    if (!evidence || other > span * 0.52) return;
    for (let j = 0; j < angles.length; j++) {
      const end = angles[j + 1] ?? angles[0] + turn,
        gap = end - angles[j];
      if (end === start || gap <= 0.72) continue;
      const sectors = new Uint8Array(Math.ceil(gap / 0.14));
      for (const { x, y, v, r, z, nz } of evidence.samples) {
        const t = (Math.atan2(y, x) - angles[j] + 2 * turn) % turn;
        if (t >= gap || nz < 0.6 || evidence.field.k1[v] * h < 0.056) continue;
        const point = atBearing(x, y);
        if (Math.hypot(point.r - r, point.z - z) <= 2.4 * h)
          sectors[Math.floor((t / gap) * sectors.length)] = 1;
      }
      if (sectors.includes(0)) return;
    }
  }
  // A complete trace already has ordered edges. Walking from the first to
  // the last sample of a loop would cut straight across its closing edge.
  const loop = seed?.loop && largest < 0.4 ? seed.path : undefined;
  const coverage = (x: number, y: number) => {
    if (loop) return Math.PI;
    const t = (Math.atan2(y, x) - start + 2 * turn) % turn;
    return Math.min(t, span - t);
  };
  const score = group.length * (1 - (0.2 * fit.rms) / h);
  return { fit, loop, vertices: group.map((q) => q.v), atBearing, coverage, score };
}
export type FlareArc = NonNullable<ReturnType<typeof refit>>;

/** The scan rounds off a lip. Use the middle of the wall to estimate how
 * far the measured edge missed its intersection. A small change of radius
 * and in-plane centre has radial component dR + x*du + y*dv. Its effect
 * on a point along a generator grows from zero at the foot to full at the
 * edge. Fit those three corrections together, downweighting seams. */
function adjustLip(edge: FlareArc, foot: number, samples: WallSample[], axes: Frame, h: number) {
  const { a, b, axis } = axes,
    { fit, atBearing, coverage } = edge;
  const n = cross(fit.u, fit.v),
    cosine = dot(axis, 0, n, 0);
  const rows: number[][] = [],
    rhs: number[] = [],
    weights: number[] = [];
  for (const { x, y, r, z, nr, nz } of samples) {
    if (coverage(x, y) < 0) continue;
    const top = atBearing(x, y);
    const length = Math.hypot(top.r - foot, top.z);
    if (length < 5 * h) continue;
    const dr = (top.r - foot) / length,
      dz = top.z / length;
    if (dz < 0.55 || nz * dr - nr * dz < 0.92) continue;
    const t = ((r - foot) * dr + z * dz) / length,
      error = (r - foot) * dz - z * dr;
    if (t < 0.16 || t > 0.83 || Math.abs(error) > 1.65 * h) continue;
    const slope = -(x * dot(a, 0, n, 0) + y * dot(b, 0, n, 0)) / cosine;
    const normal = t * (dz - dr * slope);
    rows.push([normal, x * normal, y * normal]);
    rhs.push(error);
    weights.push(1);
  }
  const count = rows.length;
  if (count < 80) return edge;
  // Regularize against the measured edge, especially for a partial arc.
  for (let i = 0; i < 3; i++) {
    rows.push([Number(i === 0), Number(i === 1), Number(i === 2)]);
    rhs.push(0);
    weights.push(0.022 * count);
  }
  let q = solveFit(rows, rhs, weights);
  for (let j = 0; j < 3 && q; j++) {
    for (let i = 0; i < count; i++)
      weights[i] = 1 / (1 + ((dot(q, 0, rows[i], 0) - rhs[i]) / (h * 0.3)) ** 2);
    q = solveFit(rows, rhs, weights);
  }
  if (!q || !(Math.abs(q[0]) + Math.hypot(q[1], q[2]) < 0.75 * h)) return edge;
  const [delta, u, v] = q;
  const shift = axis.map((_, i) => u * a[i] + v * b[i]);
  const offset = dot(shift, 0, n, 0) / cosine;
  const centre = fit.centre.map((c, i) => c + shift[i] - offset * axis[i]) as Vec3;
  const adjusted = { ...fit, centre, radius: fit.radius + delta };
  const updated = arcSection(axes, adjusted);
  return updated ? { ...edge, fit: adjusted, atBearing: updated } : edge;
}

/** Grow from the socket only. Positive transverse bends on this sheet can
 * supply an edge. Test the intervening surface separately before any edit. */
export function flareArcs(scan: Scan, seat: Seat, field: Field, profiles: Profiles, axes: Frame) {
  const {
    step: h,
    mesh: { position: p },
    topology: { neighbours: nb, neighbourStart: start },
  } = scan;
  const { axis, rings, radius } = seat,
    { ns, k1, tangent } = field,
    { goal, pin, arcs } = profiles;
  const ring = rings[1],
    { a, b, polar } = axes;
  if (!ring || ring.radius < 8 * h) return;
  const list = ring.chain.slice(),
    seen = new Set(ring.inside);
  const support: Support[] = [],
    samples: WallSample[] = [];
  for (let j = 0; j < list.length; j++) {
    const v = list[j];
    for (let k = start[v]; k < start[v + 1]; k++) {
      const w = nb[k];
      if (seen.has(w)) continue;
      seen.add(w);
      const i = 3 * w,
        q = polar(p, i);
      if (
        q.r < ring.radius - 2 * h ||
        q.r > ring.radius + 1.48 * radius ||
        q.z < -2 * h ||
        q.z > 1.6 * radius
      )
        continue;
      list.push(w);
      if (list.length > 48000) return;
      const radial = (x: number, y: number) => x * dot(ns, i, a, 0) + y * dot(ns, i, b, 0);
      const nz = dot(ns, i, axis, 0);
      samples.push({ v: w, ...q, nr: radial(q.x, q.y), nz });
      if (pin[w] < 0.29 || k1[w] * h < 0.054 || nz < 0.18) continue;
      const { x, y, r, z } = polar(goal, i);
      const across = Math.abs(-y * dot(tangent, i, a, 0) + x * dot(tangent, i, b, 0));
      if (across > 0.67 && radial(x, y) < 0.38 && r > ring.radius + 0.55 * h && z > -0.8 * h)
        support.push({ v: w, x, y, r, nz, angle: Math.atan2(y, x) });
    }
  }
  if (support.length < 32) return;
  const hits = new Set(support.map((q) => q.v));
  let first: FlareArc | undefined;
  for (const seed of arcs) {
    const { fit, path } = seed;
    if (path.length < 22 || path.filter((v) => hits.has(v)).length < 18) continue;
    if (fit.radius < 0.65 * ring.radius || fit.radius > ring.radius + 2 * radius) continue;
    const { z, r } = polar(fit.centre, 0);
    if (z < -0.13 * radius || z > 1.31 * radius || r > 1.5 * radius) continue;
    scan.check();
    const arc = refit(scan, axes, support, goal, seed);
    if (!arc || arc.fit.radius < ring.radius * 1.06 || arc.fit.radius > ring.radius * 1.64)
      continue;
    if (!first || first.score < arc.score) first = arc;
  }
  if (!first) return;
  const inner = adjustLip(first, ring.radius, samples, axes, h);
  const outer = support.filter(
    ({ x, y, r, nz }) =>
      nz > 0.46 &&
      inner.coverage(x, y) > -0.1 &&
      r > inner.atBearing(x, y).r + Math.max(5 * h, 0.17 * ring.radius),
  );
  const result = [inner];
  if (outer.length > 32) {
    const second = refit(scan, axes, outer, goal, undefined, { samples, field });
    if (second && second.fit.radius > inner.fit.radius + 3 * h) result.push(second);
  }
  return { arcs: result, samples, ring };
}
