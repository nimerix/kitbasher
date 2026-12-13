import type { Vec3 } from '../types';
import { attachEdges, fadeBoundary, relaxPatch, surfaceLabels, type Constraint } from './patches';
import type { Profiles } from './profiles';
import { solveFit } from './quadratic';
import { frame } from './radial';
import { dist, dot, ease, unit, type Scan, type Field } from './scan';
import { tubes, type Tube } from './tubes';

interface Sample {
  v: number;
  x: number;
  y: number;
  /** Axial distance from the end of the seed and radius in sample spacings. */
  s: number;
  r: number;
  radial: number;
  slope: number;
}

const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1];

/** Small for a strip with good angular coverage. A few samples on just
 * one side can be a tangent patch on a neighbouring surface. */
function concentration(samples: { x: number; y: number }[]) {
  let x = 0,
    y = 0;
  for (const q of samples) {
    x += q.x;
    y += q.y;
  }
  return Math.hypot(x, y) / samples.length;
}

function robustFit(rows: number[][], values: number[], scale: number) {
  const weights = values.map(() => 1);
  for (let i = 0; i < 6; i++) {
    const fit = solveFit(rows, values, weights);
    if (!fit || fit.some((x) => !Number.isFinite(x))) return;
    if (i === 5) return fit;
    for (let j = 0; j < rows.length; j++) {
      const predicted = rows[j].reduce((s, r, k) => s + r * fit[k], 0);
      weights[j] = 1 / (1 + ((values[j] - predicted) / scale) ** 2);
    }
  }
}

/** Check for a second straight stretch at a larger radius. Refit the
 * centre and direction jointly from both walls. In cylindrical coordinates
 * an offset contributes x*dx + y*dy to the radius and a tilt contributes
 * the same term times depth. Each wall has its own constant radius. */
function measureStep(near: Sample[], r0: number, length: number) {
  const steep = near.filter(
    (q) =>
      q.s >= -2 &&
      q.s < 9 &&
      q.r > r0 - 0.7 &&
      q.r < r0 + 5.4 &&
      q.slope > 0.34 &&
      q.radial > -0.08,
  );
  if (
    steep.length < 25 ||
    concentration(steep) > 0.9 ||
    steep.filter((q) => q.slope > 0.5).length < 0.25 * steep.length
  )
    return;
  const t = median(steep.map((q) => q.s));
  const wide = near.filter(
    (q) =>
      q.s > t + 2.8 &&
      q.s < t + 10.3 &&
      q.radial > 0.968 &&
      Math.abs(q.slope) < 0.14 &&
      q.r > r0 + 1.36 &&
      q.r < r0 + 6.8,
  );
  if (wide.length < 37 || concentration(wide) > 0.87) return;
  const r1 = median(wide.map((q) => q.r));
  const usable = wide.filter((q) => Math.abs(q.r - r1) < 0.55);
  if (usable.length < 0.63 * wide.length || usable.length < 36 || concentration(usable) > 0.89)
    return;
  const narrow = near.filter(
    (q) =>
      q.s < t - 3.45 &&
      q.s > t - Math.min(18, length) &&
      q.radial > 0.97 &&
      Math.abs(q.slope) < 0.12 &&
      Math.abs(q.r - r0) < 1.3,
  );
  if (narrow.length < 65 || concentration(narrow) > 0.89) return;
  const basis = [...narrow, ...wide];
  const fit = robustFit(
    basis.map(({ x, y, s }, i) => [
      Number(i < narrow.length),
      Number(i >= narrow.length),
      x,
      y,
      (x * s) / 10,
      (y * s) / 10,
    ]),
    basis.map((q) => q.r),
    0.23,
  );
  if (!fit) return;
  const [inner, outer, ox, oy, dx, dy] = fit;
  if (
    outer - inner < 1.9 ||
    outer - inner > 5.1 ||
    Math.abs(inner - r0) > 1.3 ||
    Math.hypot(ox, oy) > 1.7 ||
    Math.hypot(dx, dy) > 0.75
  )
    return;
  return { inner, outer, ox, oy, dx, dy, steep, t };
}

/** The shoulder plane passes through the midpoint of the scanned
 * transition. Use its measured slope to locate the midpoint even when
 * one fillet contains many more samples. Reject sustained tapers. */
function shoulder(
  samples: { x: number; y: number; r: number; s: number }[],
  { inner, outer, t }: NonNullable<ReturnType<typeof measureStep>>,
) {
  const ledge = samples.filter(
    (q) => q.r >= inner + 0.13 && q.r <= outer - 0.13 && Math.abs(q.s - t) < 2.8,
  );
  if (ledge.length < 22) return;
  const middle = (inner + outer) / 2;
  const fit = robustFit(
    ledge.map((q) => [1, q.r - middle]),
    ledge.map((q) => q.s),
    0.5,
  );
  if (!fit) return;
  const [level, slope] = fit;
  const width = (outer - inner) * slope;
  if (slope < -0.1 || slope > 1.65 || width > 4.9) return;
  const error = ledge.map((q) => Math.abs(q.s - (q.r - middle) * slope - level));
  const solid = ledge.filter((_, j) => error[j] < 0.95);
  if (solid.length < 0.72 * ledge.length || solid.length < 22 || concentration(solid) > 0.85)
    return;
  // Keep a well-sampled straight chamfer even when its ends are rounded.
  if (width > 3.5 && median(error) < 0.13) return;
  return level;
}

function collar(scan: Scan, { ns }: Field, tube: Tube, sign: number, reserved: Set<number>) {
  const {
    mesh: { position: p },
    topology: { neighbourStart: start, neighbours: nb },
    step: h,
  } = scan;
  const { centre, axis, radius, patch, lo, hi } = tube;
  const { origin, a, b, polar } = frame({ axis, centre, height: sign < 0 ? lo : hi });
  const r0 = radius / h,
    length = (hi - lo) / h;
  const read = (v: number): Sample => {
    const i = 3 * v,
      { x, y, z, r } = polar(p, i);
    return {
      x,
      y,
      v,
      s: (sign * z) / h,
      r: r / h,
      radial: x * dot(ns, i, a, 0) + y * dot(ns, i, b, 0),
      slope: -sign * dot(ns, i, axis, 0),
    };
  };
  const near = patch.map(read);
  const seen = new Set(patch);
  for (const { v } of near) {
    if (near.length > 12000) return;
    for (let k = start[v]; k < start[v + 1]; k++) {
      const u = nb[k];
      if (seen.has(u) || reserved.has(u)) continue;
      seen.add(u);
      const q = read(u);
      if (
        q.s > 19 ||
        q.s < -length - 1.5 ||
        q.r < r0 - 2.8 ||
        q.r > r0 + 7.6 ||
        q.radial < -0.1 ||
        q.slope < -0.51
      )
        continue;
      near.push(q);
    }
  }
  const fit = measureStep(near, r0, length);
  if (!fit) return;
  const { inner, outer, ox, oy, dx, dy, steep } = fit;
  const base = origin.map((u, k) => u + h * (ox * a[k] + oy * b[k])) as Vec3;
  const dir = unit(axis.map((u, k) => sign * u + 0.1 * (dx * a[k] + dy * b[k])) as Vec3);
  const local = frame({ axis: dir, centre: base, height: 0 });
  function coord(p: Vec3 | Float64Array, i: number) {
    const { x, y, z, r } = local.polar(p, i);
    return { x, y, s: z / h, r: r / h };
  }
  const level = shoulder(
    steep.map(({ v }) => coord(p, 3 * v)),
    fit,
  );
  if (level === undefined) return;
  const content = new Set<number>();
  for (const q of near) {
    if (reserved.has(q.v)) continue;
    const { s, r } = coord(p, 3 * q.v);
    const u = s - level;
    if (u > 10.3 || u < -27 || r < inner - 1.75 || r > outer + 1.75 || q.slope < -0.26) continue;
    if (
      q.radial < 0.39 &&
      (q.slope < 0.88 || Math.abs(u) > 1.05 || r < inner - 0.6 || r > outer + 0.6)
    )
      continue;
    if (u > 2.5 && Math.abs(r - outer) > 1.23) continue;
    if (u < -2.5 && Math.abs(r - inner) > 1.23) continue;
    if (Math.abs(u) > 3.25 && q.radial < 0.88) continue;
    content.add(q.v);
  }
  // In the axial section the angle bisectors r+s=constant separate
  // the shaft (1), shoulder (2) and collar (4). Shared vertices on
  // either side of the shoulder land on the two concentric circles.
  const label = surfaceLabels(scan, content, (mid) => {
    const { s, r } = coord(mid, 0);
    const score = r + s - level;
    return score < inner ? 1 : score > outer ? 4 : 2;
  });
  const project = (points: Float64Array, i: number, bits: number): Vec3 => {
    const q = coord(points, i);
    const r =
      bits & 1 ? inner : bits & 4 ? outer : Math.max(inner + 0.13, Math.min(outer - 0.13, q.r));
    const s =
      bits & 2 ? level : bits & 1 ? Math.min(q.s, level - 0.13) : Math.max(q.s, level + 0.13);
    return base.map(
      (u, k) => u + h * (s * dir[k] + r * (q.x * local.a[k] + q.y * local.b[k])),
    ) as Vec3;
  };
  const constraints = new Map<number, Constraint>();
  let inside = 0,
    outside = 0;
  for (const v of content) {
    const bits = label(v);
    if (!bits) continue;
    if ((bits & 5) === 5) return;
    const next = project(p, 3 * v, bits);
    const gain = ease((2.8 - dist(p, 3 * v, next, 0) / h) / 0.95);
    if (gain <= 0.001) continue;
    if (bits === 3) inside++;
    if (bits === 6) outside++;
    constraints.set(v, { bits, gain, next });
  }
  if (Math.min(inside, outside) < 10) return;
  fadeBoundary(scan, constraints, 4);
  return { constraints, project };
}

export function fitCollars(scan: Scan, field: Field, profiles: Profiles, reserved: Set<number>) {
  const fits: NonNullable<ReturnType<typeof collar>>[] = [];
  const vertices = new Set<number>();
  for (const tube of tubes(scan, field, reserved)) {
    for (const sign of [-1, 1]) {
      scan.check();
      if (tube.patch.some((v) => reserved.has(v))) break;
      const fit = collar(scan, field, tube, sign, reserved);
      if (!fit) continue;
      attachEdges(fit.constraints, profiles, reserved);
      fits.push(fit);
      for (const [v, c] of fit.constraints) if (c.gain > 0.5) vertices.add(v);
    }
  }
  return {
    vertices,
    finish: (result: Scan) => {
      for (const { constraints, project } of fits) relaxPatch(result, constraints, project);
    },
  };
}
