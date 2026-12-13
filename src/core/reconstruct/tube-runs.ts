import type { Vec3 } from '../types';
import type { Form } from './forms';
import { solveFit } from './quadratic';
import { frame } from './radial';
import { along, dist, dist2, dot, unit, type Field, type Scan } from './scan';

export interface Station {
  centre: Vec3;
  axis: Vec3;
  radius: number;
  rms: number;
  sectors: number;
  vertices: number[];
}

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];

/** Fit one circular section in the plane normal to the current tangent.
 * The radial residual gives a centre and radius correction. The component
 * of the surface normals along the tangent gives the change in direction.
 * Remove its mean separately so a slight taper cannot steer the path. */
function section(
  { mesh: { position: p }, step: h }: Scan,
  { ns }: Field,
  patch: number[],
  width: number,
  centre: Vec3,
  axis: Vec3,
  radius: number,
): Station | undefined {
  if (patch.length < 50) return;
  const rows: number[][] = [],
    radial: number[] = [],
    axial: number[] = [],
    weights: number[] = [];
  for (let pass = 0; pass < 3; pass++) {
    const { a, b, polar } = frame({ centre, axis, height: 0 });
    rows.length = weights.length = radial.length = axial.length = 0;
    let sx = 0,
      sy = 0,
      error = 0,
      tilt = 0,
      total = 0,
      mask = 0;
    const vertices = [];
    for (const v of patch) {
      const i = 3 * v,
        { x, y, r, z } = polar(p, i);
      if (Math.abs(z) > width) continue;
      const slope = dot(ns, i, axis, 0);
      const cosine = dot(ns, i, a, 0) * x + dot(ns, i, b, 0) * y;
      const d = r - radius;
      if (cosine < 0.86 || Math.abs(d) > 2.1 * h) continue;
      const weight =
        (1 - 0.8 * (z / width) ** 2) / ((1 + (d / h) ** 2 / 0.72) * (1 + (slope / 0.18) ** 2));
      sx += x * weight;
      sy += y * weight;
      error += weight * d * d;
      tilt += weight * slope * slope;
      total += weight;
      mask |= 1 << (Math.floor((Math.atan2(y, x) / Math.PI) * 12 + 12) % 24);
      vertices.push(v);
      rows.push([x, y, 1]);
      radial.push(d);
      axial.push(-slope);
      weights.push(weight);
    }
    if (vertices.length < (3 * radius) / h || Math.hypot(sx, sy) > 0.61 * total) return;
    const shift = solveFit(rows, radial, weights),
      turn = solveFit(rows, axial, weights);
    if (!shift || !turn || !(Math.hypot(...shift) < 2 * h && Math.hypot(...turn) < 0.37)) return;
    centre = centre.map((x, k) => x + shift[0] * a[k] + shift[1] * b[k]) as Vec3;
    axis = unit(axis.map((x, k) => x + turn[0] * a[k] + turn[1] * b[k]) as Vec3);
    radius += shift[2];
    if (pass === 2) {
      const rms = Math.sqrt(error / total) / h;
      let sectors = 0;
      for (; mask; mask &= mask - 1) sectors++;
      if (rms > 0.67 || tilt > 0.215 ** 2 * total || Math.abs(turn[2]) > 0.14 || sectors < 15)
        return;
      return { centre, axis, radius, rms, sectors, vertices };
    }
  }
}

/** A long curved tube may have several good local cylinder fits. Use
 * those as seeds only. March a short way along the estimated tangent,
 * staying connected to the previous section on the original mesh. */
export function tubeRuns(scan: Scan, field: Field, forms: Form[]) {
  const {
    mesh: { position: p, weldedCount: n },
    step: h,
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const seeds = forms.filter(
    ({ shape, alignment }) =>
      shape.kind === 'cylinder' &&
      shape.radius >= 4 * h &&
      shape.radius <= 40 * h &&
      alignment < 0.56,
  );
  if (!seeds.length) return [];
  const seen = new Uint32Array(n),
    covered = new Uint8Array(n);
  let stamp = 0;
  function sample(centre: Vec3, axis: Vec3, radius: number, advance: number, prev: number[]) {
    const width = Math.min(Math.max(0.17 * radius, 2 * h), 4 * h);
    const list = prev.slice(),
      patch = [];
    stamp++;
    for (const v of list) seen[v] = stamp;
    for (const v of list) {
      const i = v * 3,
        z = along(p, i, centre, 0, axis, 0);
      if (Math.abs(z) > width + advance + 2 * h) continue;
      const radial = Math.sqrt(Math.max(0, dist2(p, i, centre, 0) - z * z));
      if (Math.abs(radial - radius) > 3.2 * h) continue;
      if (Math.abs(z) < width + 0.42 * advance + 1.1 * h) patch.push(v);
      for (let j = start[v]; j < start[v + 1]; j++) {
        const w = nb[j];
        if (seen[w] === stamp) continue;
        seen[w] = stamp;
        list.push(w);
      }
      if (list.length > 16000) return;
    }
    return section(scan, field, patch, width, centre, axis, radius);
  }
  const runs = [];
  for (const { vertices, shape } of seeds) {
    if (shape.kind !== 'cylinder') continue;
    scan.check();
    const { point, axis, radius } = shape;
    const offset = median(vertices.map((v) => along(p, 3 * v, point, 0, axis, 0)));
    const step = Math.max(3.2 * h, Math.min(0.3 * radius, 6 * h));
    const initial = vertices.filter(
      (v) =>
        Math.abs(along(p, 3 * v, point, 0, axis, 0) - offset) < Math.max(0.15 * radius, 1.75 * h),
    );
    if (initial.some((v) => covered[v])) continue;
    const centre = point.map((x, k) => x + offset * axis[k]) as Vec3;
    const first = sample(centre, axis, radius, 0, initial);
    if (!first) continue;
    let closed = false;
    const walk = (sign: number) => {
      const list = [];
      let prev: Station = first;
      for (let j = 0; j < 200; j++) {
        if (!(j % 12)) scan.check();
        const a = prev.axis,
          nextCentre = prev.centre.map((x, k) => x + step * sign * a[k]) as Vec3;
        const next = sample(nextCentre, a, first.radius, step, prev.vertices);
        // Stop at a collar, a corner or a return to the original ring.
        if (
          !next ||
          Math.abs(next.radius - first.radius) > 1.55 * h ||
          Math.abs(next.radius - prev.radius) > 0.72 * h ||
          dot(next.axis, 0, a, 0) < 0.97
        )
          break;
        if (j > 10 && dist(next.centre, 0, first.centre, 0) < step * 0.65) {
          closed =
            dot(next.axis, 0, first.axis, 0) > 0.94 &&
            next.vertices.some((v) => first.vertices.includes(v));
          break;
        }
        list.push(next);
        prev = next;
      }
      return list;
    };
    const back = walk(-1).reverse();
    const path = [...back, first, ...(closed ? [] : walk(1))];
    const count = path.length;
    if (count < 11 || count * step < 2.8 * radius) continue;
    if (path.reduce((s, q) => s + q.sectors, 0) < 19 * count) continue;
    if (path.every((q) => dot(q.axis, 0, path[0].axis, 0) > 0.985)) continue;
    const r = median(path.map((q) => q.radius));
    if (
      median(path.map((q) => Math.abs(q.radius - r))) > 0.34 * h ||
      path.some((q) => Math.abs(q.radius - r) > 1.2 * h)
    )
      continue;
    for (const { vertices } of path) for (const v of vertices) covered[v] = 1;
    runs.push({ path, radius: r, step, closed });
  }
  return runs.sort((a, b) => b.path.length - a.path.length);
}
