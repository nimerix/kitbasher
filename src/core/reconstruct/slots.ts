import { principalAxes } from '../refine-polyline';
import type { Vec3 } from '../types';
import { closedContour } from './contour';
import type { Profiles } from './profiles';
import { along, at, dist, dot, type Field, type Scan } from './scan';
import { height, roof } from './quadratic';
import { projectSlot, slotDistance, solveSlot, type Sample } from './slot-fit';

/** Start inside concavities and stop at the first convex roll. On an
 * imperfect scan the wall often survives even if its visible edge breaks.
 * Discard unbounded areas before doing any fitting. */
function hollows(scan: Scan, field: Field) {
  const {
    mesh: { position: p, weldedCount: n },
    topology: { neighbourStart: start, neighbours: nb },
    step: h,
  } = scan;
  const { k1, ns } = field;
  const seen = new Uint8Array(n),
    found = [];

  for (let v = 0; v < n; v++) {
    if (seen[v] || k1[v] * h > -0.163) continue;
    scan.check();
    const inside = [v],
      rim = new Set<number>();
    seen[v] = 1;
    let sharp = 0;
    for (let j = 0; j < inside.length; j++) {
      const w = inside[j];
      if (k1[w] * h < -0.155) sharp++;
      for (let k = start[w]; k < start[w + 1]; k++) {
        const u = nb[k];
        if (seen[u]) continue;
        if (k1[u] * h > 0.09) {
          if (rim.size <= 900) rim.add(u);
        } else {
          seen[u] = 1;
          inside.push(u);
        }
      }
    }
    if (
      inside.length < 70 ||
      inside.length > 13500 ||
      sharp < 25 ||
      rim.size < 50 ||
      rim.size > 900
    )
      continue;
    const border = [...rim];
    const { mean, vectors } = principalAxes(border.flatMap((v) => at(p, 3 * v)));
    const [, , c] = vectors;
    if (inside.reduce((s, v) => s + dot(ns, 3 * v, c, 0), 0) < 0)
      for (let k = 0; k < 3; k++) c[k] *= -1;
    const poses = border.map((v) => vectors.map((axis) => along(p, 3 * v, mean, 0, axis, 0)));
    const ranges = vectors.map((_, k) => {
      const list = poses.map((row) => row[k]);
      return Math.max(...list) - Math.min(...list);
    });
    const depth = inside.reduce((s, v) => s + along(p, 3 * v, mean, 0, c, 0), 0) / inside.length;
    const normal = inside.reduce((s, v) => s + dot(ns, 3 * v, c, 0), 0) / inside.length;
    found.push({ inside, border, mean, vectors, ranges, depth, normal });
  }
  return found;
}
type Pocket = ReturnType<typeof hollows>[number];

/** Measure the supporting shell outside the lip. Use the deep samples to
 * estimate the floor offset. Neither contributes to the wall fit itself:
 * use only the middle of the recess to avoid the rounding at its edges. */
function fitPocket(scan: Scan, field: Field, q: Pocket) {
  const {
    mesh: { position: p },
    step: h,
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const {
    inside,
    border,
    ranges: [length, width, thick],
    vectors: [u, v, n],
    mean,
  } = q;
  if (
    length < width * 2.18 ||
    width < 5 * h ||
    width > 48 * h ||
    thick > 0.73 * width ||
    q.depth > -0.162 * width ||
    q.normal < 0.4 ||
    q.normal > 0.88
  )
    return;
  const ids = new Set([...inside, ...border]);
  const list = [...ids];
  for (let step = 0, left = inside.length; step < 8; step++) {
    const right = list.length;
    if (right > 24000) return;
    for (let j = left; j < right; j++) {
      const w = list[j];
      for (let k = start[w]; k < start[w + 1]; k++)
        if (!ids.has(nb[k])) {
          ids.add(nb[k]);
          list.push(nb[k]);
        }
    }
    left = right;
  }
  const data = new Map<number, Sample>(
    list.map((w) => [
      w,
      {
        v: w,
        x: along(p, w * 3, mean, 0, u, 0) / h,
        y: along(p, w * 3, mean, 0, v, 0) / h,
        z: along(p, w * 3, mean, 0, n, 0) / h,
        t: 0,
      },
    ]),
  );
  const samples = list.map((v) => data.get(v)!);
  const outer = samples
    .slice(inside.length)
    .filter(
      (s) =>
        dot(field.ns, s.v * 3, n, 0) > 0.83 &&
        Math.abs(field.k1[s.v] * h) < 0.105 &&
        Math.abs(s.z) < (0.6 * width) / h,
    );
  const roofFit = roof(outer);
  if (!roofFit) return;
  const depths = samples
    .slice(0, inside.length)
    .map(({ x, y, z }) => height(roofFit, x, y) - z)
    .sort((a, b) => b - a);
  const depth = depths[Math.floor(depths.length * 0.082)];
  if (depth < 3.8 || depth > (width / h) * 1.4) return;
  for (const s of samples) s.t = (height(roofFit, s.x, s.y) - s.z) / depth;
  const wall = samples
    .slice(0, inside.length + border.length)
    .filter((s) => s.t > 0.21 && s.t < 0.75);
  const par = solveSlot(
    wall,
    border.map((w) => data.get(w)!),
  );
  if (!par) return;
  return { data, samples, roofFit, depth, par };
}

type SlotFit = NonNullable<ReturnType<typeof fitPocket>>;
/** Separate triangles on opposite sides of a bevel bisector. Keep only
 * a ring that really encloses the deep part of the recess. */
function slotRing(scan: Scan, fit: SlotFit, level: number) {
  const { samples, depth, par } = fit;
  const {
    index,
    topology: { triangleStart: ts, trianglesOf: ft },
  } = scan;
  const faces = new Set<number>();
  const values = new Map<number, number>();
  let pole = -1,
    best = Infinity;
  for (const q of samples) {
    const d = slotDistance(par, q.x, q.y, level);
    const s = d + (level - q.t) * depth * 0.79;
    const error = d + Math.abs(q.t - 1) * depth;
    if (error < best) {
      best = error;
      pole = q.v;
    }
    values.set(q.v, s);
  }
  for (const { v } of samples) {
    if (values.get(v)! >= 0) continue;
    for (let k = ts[v]; k < ts[v + 1]; k++) {
      const t = ft[k],
        i = t * 3;
      const a = values.get(index[i]),
        b = values.get(index[i + 1]),
        c = values.get(index[i + 2]);
      if (a !== undefined && b !== undefined && c !== undefined && a + b + c < 0) faces.add(t);
    }
  }
  const ring = closedContour(scan, faces, pole, (v) => (values.get(v) ?? Infinity) <= 1.75);
  if (ring && ring.chain.length >= 19) return { ...ring, level };
}
function position(q: Pocket, fit: SlotFit, h: number, x: number, y: number, t: number) {
  const [a, b, c] = q.vectors,
    z = height(fit.roofFit, x, y) - fit.depth * t;
  return q.mean.map((p, k) => p + (x * a[k] + y * b[k] + z * c[k]) * h) as Vec3;
}
type Ring = NonNullable<ReturnType<typeof slotRing>>;
function targets(scan: Scan, q: Pocket, fit: SlotFit, ring: Ring) {
  const { chain, level: t } = ring;
  let points = chain.map((v) => {
    const s = fit.data.get(v)!;
    return [s.x, s.y];
  });
  for (let j = 0; j < 5; j++)
    points = points.map(([x, y], i) => {
      const a = points[(i - 1 + points.length) % points.length],
        b = points[(i + 1) % points.length];
      return projectSlot(
        fit.par,
        0.5 * x + 0.25 * (a[0] + b[0]),
        0.5 * y + 0.25 * (a[1] + b[1]),
        t,
      );
    });
  return points.map(([x, y]) => position(q, fit, scan.step, x, y, t));
}
export function fitSlots(
  scan: Scan,
  field: Field,
  profiles: Profiles,
  protectedVertices: Set<number>,
) {
  const pockets = hollows(scan, field);
  const { goal, pin } = profiles,
    {
      mesh: { position: p },
      step: h,
      topology: { neighbourStart: start, neighbours: nb },
    } = scan;
  const out = [];
  for (const q of pockets) {
    scan.check();
    const fit = fitPocket(scan, field, q);
    if (!fit) continue;
    const outer = slotRing(scan, fit, 0),
      inner = slotRing(scan, fit, 1);
    if (
      !outer ||
      !inner ||
      inner.chain.some((v) => !outer.inside.has(v)) ||
      outer.chain.some((v) => inner.inside.has(v)) ||
      [...outer.inside].some((v) => protectedVertices.has(v))
    )
      continue;
    const plans = [outer, inner].map((r) => ({ r, pts: targets(scan, q, fit, r) }));
    if (plans.some(({ r, pts }) => r.chain.some((v, i) => dist(p, v * 3, pts[i], 0) > 4 * h)))
      continue;
    const pins = new Set([...outer.chain, ...inner.chain]);
    const clear = new Set(outer.inside);

    const ring = outer.chain.slice(),
      seen = new Set(outer.inside);
    let a = 0;
    for (let d = 1; d <= 3; d++) {
      const end = ring.length;
      for (let k = a; k < end; k++) {
        const v = ring[k];
        for (let j = start[v]; j < start[v + 1]; j++) {
          const w = nb[j];
          if (seen.has(w)) continue;
          seen.add(w);
          const s = fit.data.get(w);
          if (!s) continue;
          const cos = dot(field.ns, w * 3, q.vectors[2], 0),
            err = Math.abs(s.t * fit.depth);
          if (d === 1 || (err < 1.7 && cos > 0.56)) clear.add(w);
          if (cos < 0.38 || err > 3.5) continue;
          ring.push(w);
        }
      }
      a = end;
    }
    for (const v of clear) if (!protectedVertices.has(v)) pin[v] = 0;
    for (const v of outer.inside) protectedVertices.add(v);
    for (const { r, pts } of plans)
      r.chain.forEach((v, i) => {
        pin[v] = 1;
        goal.set(pts[i], v * 3);
      });
    out.push({ outer, inner, pins, fit, q });
  }
  return out;
}
/** Redistribute the existing vertices while projecting back to the two
 * fitted surfaces. Both contours stay fixed, so a wall cannot pull its lip
 * below the supporting shell. */
export function finishSlots(scan: Scan, profiles: Profiles, slots: ReturnType<typeof fitSlots>) {
  const {
    mesh: { position: p },
    step: h,
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  for (const { inner, outer, pins, q, fit } of slots) {
    const [a, b, n] = q.vectors;
    for (const v of pins) p.set(profiles.goal.subarray(3 * v, 3 * v + 3), 3 * v);
    for (let iter = 0; iter < 17; iter++) {
      scan.check();
      for (const v of outer.inside) {
        if (pins.has(v)) continue;
        const i = 3 * v,
          degree = start[v + 1] - start[v];
        for (let k = 0; k < 3; k++) {
          let sum = 0;
          for (let j = start[v]; j < start[v + 1]; j++) sum += p[3 * nb[j] + k];
          p[i + k] += 0.44 * (sum / degree - p[i + k]);
        }
        const x = along(p, i, q.mean, 0, a, 0) / h,
          y = along(p, i, q.mean, 0, b, 0) / h;
        if (inner.inside.has(v)) {
          p.set(position(q, fit, h, x, y, 1), i);
        } else {
          const z = along(p, i, q.mean, 0, n, 0) / h,
            t = Math.max(0.02, Math.min(0.98, (height(fit.roofFit, x, y) - z) / fit.depth));
          const [u, w] = projectSlot(fit.par, x, y, t);
          p.set(position(q, fit, h, u, w, t), i);
        }
      }
    }
  }
}
