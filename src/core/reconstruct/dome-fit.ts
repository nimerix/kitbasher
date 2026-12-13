import type { Vec3 } from '../types';
import { solveFit } from './quadratic';
import { frame, type Frame } from './radial';
import { along, dist, dot, unit, type Field, type Scan } from './scan';

const sectors = 64;
const quantile = (numbers: number[], t = 0.5) =>
  numbers.slice().sort((a, b) => a - b)[Math.floor(numbers.length * t)];
const turn = Math.PI * 2;

export interface Lug {
  bearing: number;
  /** Polar angle where the lug begins and bearings of its two flanks relative to its centre. */
  start: number;
  left: (theta: number) => number;
  right: (theta: number) => number;
  top: number;
}

/** A raised rib can interrupt a circular ledge. Require a second sphere
 * with the same centre and a traceable step up to it. Measure the two
 * sides independently on a contour halfway up that step. */
function fitLug(
  scan: Scan,
  { ns }: Field,
  group: Set<number>,
  axes: Frame,
  centre: Vec3,
  radius: number,
  lip: number,
  bearing: number,
  span: number,
): Lug | undefined {
  const {
    mesh: { position: p },
    step: h,
    topology: { neighbours: nb, neighbourStart: start },
  } = scan;
  const { a, b, axis } = axes;
  const u = a.map((x, i) => x * Math.sin(bearing) + b[i] * Math.cos(bearing)),
    v = a.map((x, i) => x * Math.cos(bearing) - b[i] * Math.sin(bearing));
  const local = new Map<number, { theta: number; phi: number; rho: number }>(),
    high: number[] = [];
  for (const w of group) {
    const i = 3 * w;
    const x = along(p, i, centre, 0, u, 0),
      y = along(p, i, centre, 0, v, 0),
      z = along(p, i, centre, 0, axis, 0);
    const r = Math.hypot(x, y),
      theta = Math.atan2(r, z),
      phi = Math.atan2(y, x),
      rho = Math.hypot(r, z);
    if (
      theta < 0.14 ||
      theta > 1.56 ||
      Math.abs(phi) > Math.max(0.74, span * 1.7) ||
      rho > radius * 1.65 ||
      rho < radius - 2 * h
    )
      continue;
    local.set(w, { theta, phi, rho });
    const normal = along(p, i, centre, 0, ns, i) / rho;
    if (
      theta < lip - 0.056 &&
      normal > 0.9 &&
      rho > radius + 2 * h &&
      rho < 1.52 * radius &&
      Math.abs(phi) < span * 0.52
    )
      high.push(rho);
  }
  if (high.length < 18) return;
  const top = quantile(high);
  if (top - radius < 2.7 * h || quantile(high, 0.8) - quantile(high, 0.2) > 0.73 * h) return;
  const mid = (top + radius) / 2,
    section: { theta: number; phi: number }[] = [];
  for (const [v, q] of local)
    if (q.rho >= mid) {
      for (let i = start[v]; i < start[v + 1]; i++) {
        const d = local.get(nb[i]);
        if (!d || d.rho >= mid) continue;
        const f = (q.rho - mid) / (q.rho - d.rho);
        const theta = q.theta + (d.theta - q.theta) * f,
          phi = q.phi + (d.phi - q.phi) * f;
        if (theta > lip - 0.08 || Math.abs(phi) > span * 0.95) continue;
        section.push({ theta, phi });
      }
    }
  if (section.length < 36) return;
  const tip = quantile(
    section.map((q) => q.theta),
    0.043,
  );
  if (tip < 0.21 || tip > lip - 0.35) return;
  function side(sign: number) {
    const samples = section.filter(
      (q) => q.theta > tip + 0.15 && q.phi * sign > 0.045 && q.phi * sign < span * 0.82,
    );
    if (samples.length < 9) return;
    const middle = (tip + lip) / 2;
    const rows = samples.map((q) => [1, q.theta - middle]),
      rhs = samples.map((q) => q.phi),
      weights = rhs.map(() => 1);
    rows.push([0, 1]);
    rhs.push(0);
    weights.push(0.006 * samples.length);
    let offset = 0,
      taper = 0;
    for (let j = 0; j < 5; j++) {
      const q = solveFit(rows, rhs, weights);
      if (!q) return;
      [offset, taper] = q;
      for (let i = 0; i < samples.length; i++)
        weights[i] = 1 / (1 + ((rhs[i] - offset - taper * rows[i][1]) / 0.026) ** 2);
    }
    const at = (theta: number) => offset + taper * (theta - middle);
    if (
      samples.filter((q) => Math.abs(q.phi - at(q.theta)) < 0.06).length < 0.65 * samples.length ||
      Math.abs(taper) > 0.27
    )
      return;
    return at;
  }
  const left = side(-1),
    right = side(1);
  if (!left || !right || right(tip) - left(tip) < 0.23 || right(lip) - left(lip) > 0.87) return;
  return { left, right, top, start: tip, bearing };
}

/** A spherical patch is only the seed. Require a ledge, a concave
 * intersection with the dome and a second bend at a consistent radius
 * over more than half a turn. Fit the ledge away from both roundovers. */
export function measureDome(
  scan: Scan,
  field: Field,
  vertices: number[],
  centre: Vec3,
  radius: number,
) {
  const {
    mesh: { position: p },
    step: h,
    topology: { neighbours: nb, neighbourStart: start },
  } = scan;
  const { ns, k1 } = field;
  let axis = unit(centre.map((x, k) => vertices.reduce((s, v) => s + p[3 * v + k] - x, 0)) as Vec3);
  const initial = frame({ axis, centre, height: 0 }),
    { a, b } = initial;
  const group = new Set(vertices),
    rows: number[][] = [],
    rhs: number[] = [];
  for (const v of group) {
    if (group.size > 32000) return;
    const i = 3 * v,
      { r, z, x, y } = initial.polar(p, i);
    if (r > 1.63 * radius || z < -0.08 * radius || z > radius * 1.25) continue;
    if (
      r > 0.9 * radius &&
      r < 1.27 * radius &&
      z > 0.11 * radius &&
      z < 0.78 * radius &&
      dot(ns, i, axis, 0) > 0.76 &&
      Math.abs(k1[v] * h) < 0.17
    ) {
      rows.push([1, (x * r) / radius, (y * r) / radius]);
      rhs.push(z / radius);
    }
    for (let j = start[v]; j < start[v + 1]; j++) group.add(nb[j]);
  }
  if (rows.length < 40) return;
  let q = [quantile(rhs), 0, 0];
  for (let t = 0; t < 7; t++) {
    const scale = t < 3 ? 0.95 : 0.34;
    const weights = rhs.map(
      (d, i) => 1 / (1 + (((dot(rows[i], 0, q, 0) - d) * radius) / h / scale) ** 2) ** 2,
    );
    const fitted = solveFit(rows, rhs, weights);
    if (!fitted) return;
    q = fitted;
  }
  if (Math.hypot(q[1], q[2]) > 0.32) return;
  const height = (q[0] * radius) / Math.hypot(1, q[1], q[2]);
  if (!(height > 0.08 * radius && height < 0.8 * radius)) return;
  const inner = Math.sqrt(radius * radius - height * height);
  axis = unit(axis.map((n, k) => n - a[k] * q[1] - b[k] * q[2]) as Vec3);
  const axes = frame({ axis, centre, height });
  const bins = Array.from({ length: sectors }, () => ({
    flat: false,
    raised: false,
    down: false,
    rise: [] as number[],
  }));
  const points = new Map<number, { r: number; z: number; sector: number }>();
  for (const v of group) {
    const i = v * 3,
      { r, z, x, y } = axes.polar(p, i);
    const sector = Math.floor((Math.atan2(x, y) / turn + 1) * sectors) % sectors;
    points.set(v, { r, z, sector });
    const bin = bins[sector];
    if (
      Math.abs(z) < 0.6 * h &&
      r > inner + 0.9 * h &&
      r < inner + 4 * h &&
      dot(ns, i, axis, 0) > 0.8
    )
      bin.flat = true;
    if (Math.abs(z) < 1.75 * h && Math.abs(r - inner) < 1.75 * h && k1[v] * h < -0.088)
      bin.down = true;
    if (Math.abs(z) < 1.5 * h && r > inner + 2.7 * h && r < inner + 7 * h && k1[v] * h > 0.095)
      bin.rise.push(r);
  }
  const ridges = bins.filter((q) => q.rise.length > 0).map((q) => quantile(q.rise));
  if (
    ridges.length < 0.51 * sectors ||
    bins.filter((q) => q.down).length < 0.5 * sectors ||
    bins.filter((q) => q.flat).length < 0.53 * sectors
  )
    return;
  const rim = quantile(ridges);
  if (quantile(ridges.map((r) => Math.abs(r - rim))) > 1.15 * h) return;
  // Leave an unsupported decoration alone. Each break in the ledge must
  // have its own evidence for a raised section before replacing any edges.
  for (const [v, { r, z, sector }] of points)
    if (
      z > 1.35 * h &&
      r > inner - 0.52 * h &&
      r < rim + 0.35 * h &&
      dist(p, 3 * v, centre, 0) > radius + 1.5 * h
    )
      bins[sector].raised = true;
  const lugs: Lug[] = [];
  const lip = Math.acos(height / radius);
  if (bins.every((b) => b.raised)) return;
  for (let i = 0; i < sectors; i++)
    if (bins[i].raised && !bins[(i + sectors - 1) % sectors].raised) {
      let j = 1;
      while (bins[(i + j) % sectors].raised) j++;
      const span = (j * turn) / sectors;
      if (j === 1) continue;
      // The face mask uses three bits per lug in addition to the three main surfaces.
      if (span > 1.23 || lugs.length >= 8) return;
      const lug = fitLug(
        scan,
        field,
        group,
        axes,
        centre,
        radius,
        lip,
        ((i + j * 0.5) * turn) / sectors,
        span,
      );
      if (!lug || Math.abs(lug.top - Math.hypot(height, rim)) > 1.45 * h) return;
      lugs.push(lug);
    }
  const top = lugs.length
    ? lugs.reduce((n, f) => n + f.top, 0) / lugs.length
    : Math.hypot(height, rim);
  if (lugs.some((l) => Math.abs(top - l.top) > h)) return;
  const outer = Math.sqrt(top * top - height * height);
  return { centre, radius, inner, outer, height, top, axes, points, lugs };
}
export type Dome = NonNullable<ReturnType<typeof measureDome>>;
