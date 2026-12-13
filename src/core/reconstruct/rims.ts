import { Heap } from '../refine-paint';
import { fitCircle, onCircle, principalAxes, type Circle } from '../refine-polyline';
import type { Vec3 } from '../types';
import { shortcuts, type Profiles } from './profiles';
import { walker } from './ridges';
import { capEnds, fillRim } from './rim-ends';
import { fitWall } from './rim-wall';
import { along, at, cross, dist, dist2, dot, ease, type Field, type Scan } from './scan';

export interface Rim {
  centre: Vec3;
  axis: Vec3;
  boundary: Set<number>;
  face: Map<number, number>;
  walls: Array<(scan: Scan, reserved: Set<number>) => void>;
}

function radiusAt(p: Float64Array, i: number, centre: Vec3, axis: Vec3) {
  const z = along(p, i, centre, 0, axis, 0);
  return Math.sqrt(Math.max(0, dist2(p, i, centre, 0) - z * z));
}

const full = 2 * Math.PI;

/** The largest empty angular interval is outside the flange. */
function angularSpan(p: Float64Array, { centre, u, v }: Circle, support: number[]) {
  const angle = (i: number) =>
    Math.atan2(along(p, i, centre, 0, u, 0), along(p, i, centre, 0, v, 0));
  const samples = support.map((w) => ({ v: w, a: angle(3 * w) })).sort((a, b) => a.a - b.a);
  let left = 0,
    largest = full + samples[0].a - samples[samples.length - 1].a;
  for (let j = 1; j < samples.length; j++) {
    const gap = samples[j].a - samples[j - 1].a;
    if (gap > largest) {
      largest = gap;
      left = j;
    }
  }
  const span = full - largest,
    begin = samples[left].a,
    first = samples[left].v,
    last = samples[(left + samples.length - 1) % samples.length].v;
  return { first, last, angle, begin, span, largest };
}

/** The strip search can run past the tips onto a cable roughly in the
 * lip's plane. Only project the sector spanned by the recovered edges,
 * fading over four samples beyond their ends. */
export function rimSector(p: Float64Array, circle: Circle, edges: number[], h: number) {
  const { angle, begin, span } = angularSpan(p, circle, edges);
  return (w: number) => {
    const t = (angle(3 * w) - begin + full) % full;
    return ease(1 - (Math.min(full - t, t - span) * circle.radius) / (4 * h));
  };
}

/** Trace the span on actual edges, giving lower cost to points near the
 * bisector of the bent scan. This crosses a seam without jumping
 * between sheets or following a spur down into a fold. */
export function traceArc(
  scan: Scan,
  profile: Circle,
  axis: Vec3,
  sign: number,
  wall: number,
  support: number[],
) {
  const {
    mesh: { position: p },
    step: h,
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const { centre, radius } = profile;
  const samples = support.filter(
    (w) => dist(onCircle(profile, at(p, 3 * w)), 0, p, w * 3) < h * 3.8,
  );
  if (samples.length < 15) return null;
  const { first, last, angle, begin, span, largest } = angularSpan(p, profile, samples);
  if (span < 0.6 || first === last) return null;
  const step = h / radius,
    eps = Math.min(largest * 0.35, 2 * step),
    budget = (9 * span) / step;
  const parent = new Map<number, number>(),
    costs = new Map<number, number>([[first, 0]]);
  const heap = new Heap();
  heap.push(0, first);
  while (heap.size) {
    const a = heap.pop();
    if (a === last) {
      const route = [last];
      while (route[route.length - 1] !== first) route.push(parent.get(route[route.length - 1])!);
      const path = shortcuts(scan, route, false);
      return path.length >= 9 ? path : null;
    }
    if (heap.top !== costs.get(a)) continue;
    for (let j = start[a]; j < start[a + 1]; j++) {
      const b = nb[j],
        i = b * 3;
      const old = costs.get(b) ?? Infinity;
      if (old <= heap.top) continue;
      const t = ((angle(i) - begin + full + eps) % full) - eps;
      if (t > span + eps) continue;
      const z = along(p, i, centre, 0, axis, 0);
      const d = radiusAt(p, i, centre, axis) - radius;
      const error = (z * z + d * d) / (h * h);
      if (error > 4.9 ** 2) continue;
      const tilt = (sign * z - wall * d) / h;
      const cost =
        heap.top + 0.22 + (dist(p, i, p, 3 * a) / h) * (0.75 + 0.63 * error + 0.27 * tilt * tilt);
      if (!(cost < old && cost <= budget)) continue;
      costs.set(b, cost);
      parent.set(b, a);
      heap.push(cost, b);
    }
  }
  return null;
}

/** A step on the scan can put part of a valid arc just beyond the movement
 * limit. Clamping individual vertices cuts a notch in the rim. Instead find
 * the worst radial excess given the distance to the plane, then share its
 * correction equally between centre and radius. That leaves the diametrically
 * opposite point fixed. Keep some travel for tangential vertex spacing. */
export function reachableArc(p: Float64Array, h: number, path: number[], fitted: Circle) {
  const { u, v } = fitted;
  const target = 3.65 * h;
  let circle = fitted,
    budget = 1.55 * h;
  for (let pass = 0; pass < 4 && budget > 0; pass++) {
    const { centre, radius } = circle;
    let delta = 0,
      x = 0,
      y = 0;
    for (const w of path) {
      const i = 3 * w;
      const a = along(p, i, centre, 0, u, 0),
        b = along(p, i, centre, 0, v, 0);
      const r = Math.hypot(a, b),
        z2 = dist2(p, i, centre, 0) - r * r;
      const room = Math.sqrt(Math.max(0, target * target - z2));
      const d = r - radius;
      if (Math.abs(d) - room > Math.abs(delta) && r > h) {
        delta = d - Math.sign(d) * room;
        x = a / r;
        y = b / r;
      }
    }
    if (Math.abs(delta) < 0.02 * h) break;
    const shift = 0.5 * Math.sign(delta) * Math.min(budget, Math.abs(delta));
    budget -= 2 * Math.abs(shift);
    circle = {
      ...circle,
      radius: radius + shift,
      centre: centre.map((q, k) => q + shift * (x * u[k] + y * v[k])) as Vec3,
    };
  }
  return circle;
}

export function projectCurve(
  p: Float64Array,
  h: number,
  { goal, pin }: Profiles,
  boundary: Set<number>,
  circle: Circle,
  chain: number[],
  ends: 'fixed' | 'blend' | 'closed' = 'fixed',
) {
  for (let k = 0; k < chain.length; k++) {
    const w = chain[k],
      i = w * 3;
    const sample: Vec3 = [0, 0, 0];
    for (let j = -2; j <= 2; j++) {
      const v =
        chain[
          ends === 'closed'
            ? (k + j + chain.length) % chain.length
            : Math.min(chain.length - 1, Math.max(0, k + j))
        ];
      for (let l = 0; l < 3; l++) sample[l] += (p[3 * v + l] * (3 - Math.abs(j))) / 9;
    }
    const projection = onCircle(circle, sample);
    const fade = ends === 'blend' ? ease(Math.min(k + 1, chain.length - k) / 6) : 1;
    const weight =
      fade * ease((5.2 - dist(projection, 0, p, i) / h) / (ends === 'fixed' ? 1.25 : 1.8));
    if (!weight) continue;
    boundary.add(w);
    for (let l = 0; l < 3; l++) goal[i + l] += (projection[l] - goal[i + l]) * weight;
    // A tentative ridge under the endpoint must fade with the recovered
    // arc. Leaving a stronger attachment there makes a notch in the wall.
    pin[w] = ends === 'blend' ? weight : Math.max(pin[w], weight);
  }
}

function inPlane(vertices: number[], goal: Float64Array, centre: Vec3, axis: Vec3) {
  return fitCircle(
    vertices.flatMap((w) => {
      const z = along(goal, 3 * w, centre, 0, axis, 0);
      return at(goal, 3 * w).map((x, k) => x - axis[k] * z);
    }),
  );
}

/** The first arc may stop at a scan seam. Gather evidence for its continuation
 * from the whole strip and use the planar interior to refine its orientation. */
function extendArc(
  scan: Scan,
  field: Field,
  profiles: Profiles,
  near: number[],
  seeds: number[],
  fit: Circle,
  axis: Vec3,
  side: number,
  sign: number,
) {
  const {
      mesh: { position: p },
      step: h,
    } = scan,
    { pin, angle, goal } = profiles,
    { ns, k1, tangent } = field;
  const { centre, radius } = fit;
  const strip = near.filter(
    (w) =>
      sign * dot(ns, 3 * w, axis, 0) > 0.967 &&
      Math.abs(along(p, 3 * w, centre, 0, axis, 0)) < 4.7 * h &&
      side * (radiusAt(p, 3 * w, centre, axis) - radius) > 1.9 * h,
  );
  if (strip.length <= Math.max(60, seeds.length)) return null;
  const { mean, vectors } = principalAxes(strip.flatMap((w) => at(p, 3 * w)));
  const normal = vectors[2];
  if (dot(normal, 0, axis, 0) < 0) for (let k = 0; k < 3; k++) normal[k] *= -1;
  if (dot(normal, 0, axis, 0) <= 0.978) return null;
  const extras = near.filter((w) => {
    const i = w * 3,
      z = along(p, i, mean, 0, normal, 0);
    if (
      !pin[w] ||
      k1[w] < 0 ||
      angle[w] < 0.55 ||
      Math.abs(z) > 3.8 * h ||
      Math.abs(radiusAt(p, i, centre, axis) - radius) > 2.65 * h
    )
      return false;
    const t = dot(tangent, i, normal, 0),
      d = along(p, i, centre, 0, tangent, i) / radius;
    return t * t + d * d < 0.35;
  });
  const extended = [...new Set([...seeds, ...extras])];
  const adjusted = inPlane(extended, goal, mean, normal);
  if (!adjusted || adjusted.rms >= h * 1.1 || dist(adjusted.centre, 0, centre, 0) >= 0.28 * radius)
    return null;
  return { fit: adjusted, axis: normal, seeds: extended };
}

/** A flange may have two sharp curves with a flat strip between them.
 * Try either curve as the first one (side = -1 looks inward). Require a
 * planar strip, evidence for the other arc, and two compatible terminations
 * before changing any existing constraints. */
export function fitRims(scan: Scan, field: Field, profiles: Profiles) {
  const {
    mesh: { position: p, weldedCount: n },
    topology: { neighbourStart: start, neighbours: nb },
    step: h,
  } = scan;
  const { pin, goal, arcs, angle } = profiles,
    { tangent, k1, ns } = field;
  const seen = new Uint32Array(n),
    depth = new Uint16Array(n),
    used = new Uint8Array(n);
  let stamp = 0;
  const rims: Rim[] = [];
  const ordered = arcs.sort((a, b) => b.path.length - a.path.length);
  const walk = walker(scan),
    obstacle = new Uint32Array(n);
  for (const side of [-1, 1])
    for (const arc of ordered) {
      const { path } = arc;
      let { fit } = arc;
      if (
        path.length < 38 ||
        fit.radius < 13 * h ||
        fit.rms > 1.22 * h ||
        path.length < (1.15 * fit.radius) / h
      )
        continue;
      if (
        path.reduce((s, v) => s + angle[v], 0) < path.length * 0.91 ||
        path.filter((v) => used[v]).length > path.length * 0.2
      )
        continue;
      scan.check();
      let axis = cross(fit.u, fit.v);
      const sign = Math.sign(path.reduce((s, v) => s + dot(ns, 3 * v, axis, 0), 0));
      let seeds = path.slice(3, -3);
      const near = seeds.slice(),
        border: number[] = [];
      stamp++;
      for (const w of seeds) {
        seen[w] = stamp;
        depth[w] = 0;
      }
      let flat = 0,
        sumSquares = 0,
        agreement = 0;
      for (let j = 0; j < near.length; j++) {
        const w = near[j],
          i = 3 * w;
        if (depth[w] >= Math.min((fit.radius / h) * 1.67, 96)) continue;
        const z = along(p, i, fit.centre, 0, axis, 0),
          alignment = sign * dot(ns, i, axis, 0);
        const r = radiusAt(p, i, fit.centre, axis),
          gap = side * (r - fit.radius);
        if (Math.abs(z) > 5.5 * h || gap < -2 * h || gap > fit.radius * 0.64) continue;
        if (depth[w]) {
          if (alignment > 0.9 && depth[w] > 1 && gap > 2 * h) {
            flat++;
            sumSquares += z * z;
            agreement += alignment;
          }
          if (pin[w] > 0.12 && gap > 4 * h && k1[w] > 0 && angle[w] > 0.4) {
            const axial = dot(tangent, i, axis, 0),
              out = (along(p, i, fit.centre, 0, tangent, i) - z * axial) / r;
            if (out * out + axial * axial < 0.43 && alignment > 0.17) {
              border.push(w);
              continue;
            }
          }
          if (alignment < 0.45) continue;
        }
        for (let k = start[w]; k < start[w + 1]; k++) {
          const b = nb[k];
          if (seen[b] === stamp) continue;
          seen[b] = stamp;
          depth[b] = depth[w] + 1;
          near.push(b);
        }
      }
      if (
        border.length < 22 ||
        flat < Math.max(120, 2.6 * path.length) ||
        agreement / flat < 0.967 ||
        Math.sqrt(sumSquares / flat) > 2.2 * h
      )
        continue;
      const extended = extendArc(scan, field, profiles, near, seeds, fit, axis, side, sign);
      if (extended) {
        ({ fit, axis, seeds } = extended);
        flat = 0;
        sumSquares = 0;
        agreement = 0;
        for (const w of near) {
          const z = along(p, w * 3, fit.centre, 0, axis, 0),
            alignment = sign * dot(ns, w * 3, axis, 0);
          if (
            alignment > 0.91 &&
            Math.abs(z) < 3 * h &&
            side * (radiusAt(p, w * 3, fit.centre, axis) - fit.radius) > 2 * h
          ) {
            flat++;
            sumSquares += z * z;
            agreement += alignment;
          }
        }
      }
      if (
        flat < Math.max(85, 2 * path.length) ||
        agreement / flat < 0.957 ||
        Math.sqrt(sumSquares / flat) > 1.62 * h
      )
        continue;
      const { centre, radius } = fit;
      const radii = border.map((w) => radiusAt(goal, w * 3, centre, axis)).sort((a, b) => a - b);
      const median = radii[radii.length >> 1];
      const other = border.filter(
        (w) => Math.abs(radiusAt(goal, 3 * w, centre, axis) - median) < h * 3.6,
      );
      if (other.length < Math.max(22, path.length * 0.32)) continue;
      let second = inPlane(other, goal, centre, axis);
      if (
        !second ||
        second.rms > h * 1.39 ||
        side * (second.radius - radius) < radius * 0.03 ||
        dist(second.centre, 0, centre, 0) > radius * 0.29
      )
        continue;
      const a = traceArc(scan, fit, axis, sign, -side, seeds);
      const b = traceArc(scan, second, axis, sign, side, other);
      if (!a || !b) continue;
      const tips = (x: number, y: number) =>
        Math.max(dist(p, 3 * a[0], p, 3 * x), dist(p, 3 * a[a.length - 1], p, 3 * y));
      const end = b[b.length - 1];
      if (tips(end, b[0]) < tips(b[0], end)) b.reverse();
      if (tips(b[0], b[b.length - 1]) > Math.abs(radius - second.radius) * 1.65 + 3 * h) continue;
      fit = reachableArc(p, h, a, fit);
      second = reachableArc(p, h, b, second);
      const boundary = new Set(a);
      if (b.some((v) => boundary.has(v))) continue;
      const extent = rimSector(p, fit, [...a, ...b], h);
      for (const w of near) {
        const i = 3 * w,
          z = along(p, i, centre, 0, axis, 0);
        if (Math.abs(z) >= 3.8 * h || !extent(w)) continue;
        if (
          Math.abs(radiusAt(p, i, centre, axis) - radius) < 2.8 * h ||
          Math.abs(radiusAt(p, i, second.centre, axis) - second.radius) < 2.8 * h
        )
          pin[w] = 0;
      }
      projectCurve(p, h, profiles, boundary, fit, a);
      projectCurve(p, h, profiles, boundary, second, b);
      const face = new Map<number, number>();
      const rim: Rim = { centre, axis, boundary, face, walls: [] };
      const closed = capEnds(
        scan,
        profiles,
        rim,
        ns,
        sign,
        { edge: a, circle: fit },
        { edge: b, circle: second },
        walk,
        obstacle,
      );
      for (const w of boundary) used[w] = 1;
      for (const w of near) {
        if (boundary.has(w)) continue;
        const support = extent(w);
        if (!support) continue;
        const i = 3 * w,
          z = along(p, i, centre, 0, axis, 0),
          alignment = sign * dot(ns, i, axis, 0);
        const gap = side * (radiusAt(p, i, second.centre, axis) - second.radius);
        if (
          gap >= 0.2 * h ||
          side * (radiusAt(p, i, centre, axis) - radius) <= -0.4 * h ||
          alignment <= 0.56 ||
          Math.abs(z) >= 3.5 * h
        )
          continue;
        used[w] = 1;
        face.set(w, support * ease((alignment - 0.5) / 0.26));
        if (depth[w] > 1 && gap < -0.7 * h) pin[w] = 0;
      }
      if (closed) fillRim(scan, rim, pin);
      const firstWall = fitWall(scan, field, profiles, rim, a, fit, sign, -side);
      const secondWall = fitWall(scan, field, profiles, rim, b, second, sign, side);
      if (firstWall) rim.walls.push(firstWall);
      if (secondWall) rim.walls.push(secondWall);
      rims.push(rim);
    }
  return rims;
}

/** Settle the strip in its plane. Continue a short way down both walls so
 * that vertices adjacent to the moved lip have room to redistribute. */
export function finishRims(
  result: Scan,
  { pin, goal }: Profiles,
  rims: Rim[],
  reserved: Set<number>,
) {
  const {
    topology: { neighbourStart: start, neighbours: nb },
    mesh: { position: p },
  } = result;
  for (const { face, axis, centre, boundary } of rims) {
    const front = [...boundary],
      distance = new Map(front.map((v) => [v, 0]));
    for (const v of boundary) p.set(goal.subarray(3 * v, 3 * v + 3), v * 3);
    for (let j = 0; j < front.length; j++) {
      const v = front[j],
        d = distance.get(v)!;
      if (d >= 10) break;
      for (let i = start[v]; i < start[v + 1]; i++) {
        const u = nb[i];
        if (distance.has(u) || pin[u] > 0.7) continue;
        distance.set(u, d + 1);
        front.push(u);
      }
    }
    const free = [...new Set([...face.keys(), ...front.slice(boundary.size)])].filter(
      (v) => pin[v] < 0.8,
    );
    for (let it = 0; it < 48; it++)
      for (const v of free) {
        const k = v * 3,
          d = start[v + 1] - start[v];
        if (!d) continue;
        const planar = face.get(v) ?? 0;
        let x = 0,
          y = 0,
          z = 0;
        for (let i = start[v]; i < start[v + 1]; i++) {
          const q = 3 * nb[i];
          x += p[q];
          y += p[q + 1];
          z += p[q + 2];
        }
        const error = along(p, k, centre, 0, axis, 0);
        const w = 0.72 * Math.max(planar, ease((10 - (distance.get(v) ?? 10)) / 7)) * (1 - pin[v]);
        p[k] += w * (x / d - p[k]) - 0.21 * planar * error * axis[0];
        p[k + 1] += w * (y / d - p[k + 1]) - 0.21 * planar * error * axis[1];
        p[k + 2] += w * (z / d - p[k + 2]) - 0.21 * planar * error * axis[2];
      }
  }
  for (const rim of rims) for (const finish of rim.walls) finish(result, reserved);
}
