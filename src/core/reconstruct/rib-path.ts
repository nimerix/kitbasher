import type { Vec3 } from '../types';
import { solveFit } from './quadratic';
import { clamp, dot, norm, unit, type Scan } from './scan';

const tau = 2 * Math.PI;
const sampleStride = (count: number) => Math.ceil(count / 1250);

// One projection of the path polynomial, plus the section radius.
function row(t: number, n: number, d: Vec3, last: number) {
  const a = [];
  for (let k = 0, f = 1; k < n; k++, f *= t) a.push(f * d[0], f * d[1], f * d[2]);
  a.push(last);
  return a;
}

export interface Signal {
  v: number;
  angle: number;
  direction: Vec3;
  weight: number;
  normal: Vec3;
}

interface Observation {
  t: number;
  r: number;
  radial: Vec3;
  speed: number;
  tangent: Vec3;
  offset: number;
}

/** Measure a point normal to the fitted centreline. Start at the turn
 * suggested by the surrounding ridges, and stay on this stretch of cable. */
export function project(path: number[], p: ArrayLike<number>, i: number, t: number): Observation {
  const radial: Vec3 = [0, 0, 0],
    tangent: Vec3 = [0, 0, 0];
  let r = 0,
    speed = 0,
    offset = 0;
  for (let attempt = 0; attempt < 5; attempt++) {
    for (let k = 0; k < 3; k++) {
      let pos = 0,
        v = 0;
      for (let j = path.length - 3 + k; j >= 0; j -= 3) {
        v = v * t + pos;
        pos = pos * t + path[j];
      }
      radial[k] = p[i + k] - pos;
      tangent[k] = v;
    }
    r = norm(...radial);
    speed = norm(...tangent);
    offset = dot(tangent, 0, radial, 0) / (speed || 1);
    const dt = offset / (speed || 1);
    if (attempt === 4 || Math.abs(dt) < 1e-6) break;
    t = Math.max(-1.17, Math.min(1.17, t + Math.max(-0.2, Math.min(0.2, dt))));
  }
  return { t, r, radial: unit(radial), speed, tangent: unit(tangent), offset };
}

/** Resolve the number of turns again on the fitted path. Normal tilt
 * can bias the spacing measured on the inside or outside of a bend. */
function frequency(errors: number[], weights: number[], times: number[], span: number) {
  let best = 0,
    omega = 0,
    shift = 0;
  const den = weights.reduce((s, w) => s + w, 0);
  if (den < 0.17 * weights.length) return;
  for (let j = -42; j <= 42; j++) {
    let c = 0,
      s = 0;
    const f = (span + j * 0.03) * tau;
    for (let k = 0; k < weights.length; k++) {
      const w = weights[k] * errors[k],
        x = f * times[k];
      c += w * Math.cos(x);
      s += w * Math.sin(x);
    }
    if (c * c + s * s > best) {
      best = c * c + s * s;
      omega = f;
      shift = -Math.atan2(s, c);
    }
  }
  return { amp: (2 * Math.sqrt(best)) / den, omega, shift };
}

export const phase = (q: number[], t: number) => q[0] + t * (q[1] + t * (q[2] + t * q[3]));
export const frequencyAt = (q: number[], t: number) => q[1] + t * (2 * q[2] + 3 * t * q[3]);

/** Chords between samples fall inside the round section and attenuate
 * the peaks. Offset the vertices to center the error over each face. */
export const chordOffset = (step: number, radius: number, rise: number) =>
  (step * step) / (9 * radius) + 0.105 * rise;

/** A changing bend, circular section and periodic relief share one
 * parameter. Initial centres come from the positions and normal offsets.
 * Once the centres are close, minimize the radial errors with a free
 * amplitude and smoothly varying phase. */
export function fitRibPath(
  { mesh: { position: p }, step: h, check }: Scan,
  patch: Signal[],
  adjacent = false,
) {
  let lo = Infinity,
    hi = -Infinity;
  for (const { angle } of patch) {
    lo = Math.min(lo, angle);
    hi = Math.max(hi, angle);
  }
  const mid = (lo + hi) / 2,
    span = (hi - lo) / (2 * tau);
  if (!(span >= (adjacent ? 2.2 : 3.9) && span <= 18)) return;
  const parameter = (angle: number) => (angle - mid) / (span * tau);
  // A run partly hidden behind another cable can be short. Use a
  // quadratic there and limit the degree even on oversampled surfaces.
  const n = Math.max(adjacent ? 3 : 4, Math.min(7, 1 + Math.round(span / 1.7)));
  const m = 3 * n,
    stride = sampleStride(patch.length),
    sample = patch.filter((_, i) => i % stride === 0);
  const times = sample.map((x) => parameter(x.angle));
  const weights = sample.map((x) => x.weight / (1 + x.weight));
  // The part of the normal perpendicular to travel points radially
  // even on the rising and falling flanks of a rib.
  const data = sample.map(({ v, direction, normal }) => {
    const a = dot(normal, 0, direction, 0);
    return { i: 3 * v, normal: unit(normal.map((x, k) => x - a * direction[k]) as Vec3) };
  });
  // A corrugated panel can have the same pitch. Require the normals in
  // several separate sections to wrap far enough to constrain a radius.
  const bands = Array.from({ length: 10 }, () => [0, 0, 0, 0]);
  for (let j = 0; j < data.length; j++) {
    // The first observation can round just below -1 after normalization.
    const band = bands[Math.max(0, Math.min(9, Math.floor(5 * (1 + times[j]))))];
    for (let k = 0; k < 3; k++) band[k] += data[j].normal[k];
    band[3]++;
  }
  const wrap = adjacent ? 0.96 : 0.91;
  if (bands.filter(([x, y, z, count]) => count > 12 && norm(x, y, z) < wrap * count).length < 5)
    return;
  const rhs: number[] = [],
    rows: number[][] = [],
    w: number[] = [];
  for (let j = 0; j < sample.length; j++) {
    const { i, normal } = data[j];
    for (let k = 0; k < 3; k++) {
      const d: Vec3 = [0, 0, 0];
      d[k] = 1;
      rows.push(row(times[j], n, d, normal[k]));
      rhs.push(p[i + k]);
      w.push(weights[j]);
    }
  }
  let path: number[] = [],
    radius = 0;
  for (let pass = 0; pass < 4; pass++) {
    check();
    const sol = solveFit(rows, rhs, w);
    if (!sol || !(sol[m] > 2.6 * h && sol[m] < 40 * h)) return;
    path = sol.slice(0, m);
    radius = sol[m];
    for (let j = 0; j < data.length; j++) {
      let d2 = 0;
      for (let k = j * 3; k < j * 3 + 3; k++) {
        let d = rhs[k];
        for (let a = 0; a <= m; a++) d -= rows[k][a] * sol[a];
        d2 += d * d;
      }
      w.fill(weights[j] / (1 + d2 / (2.35 * h) ** 2), 3 * j, 3 * j + 3);
    }
  }
  // Stabilise the bend first. Then fit a cubic phase to allow the pitch
  // to change gradually. Tangential motion changes the parameterization
  // without affecting the radial error, so damp it in a second row.
  let amp = 0;
  const q = [0, 0, 0, 0];
  for (let pass = 0; pass < 13; pass++) {
    check();
    rows.length = rhs.length = w.length = 0;
    for (let j = 0; j < sample.length; j++) {
      const { i, normal } = data[j],
        target = sample[j];
      const { t, r, radial, tangent } = project(path, p, i, times[j]);
      times[j] = t;
      const agreement =
        clamp((dot(radial, 0, normal, 0) - 0.58) / 0.34) *
        clamp((dot(tangent, 0, target.direction, 0) - 0.62) / 0.28);
      const wt = (agreement * (0.2 + 0.8 * weights[j])) / (1 + ((r - radius) / h) ** 2);
      const a = row(t, n, radial, 1),
        b = row(t, n, tangent, 0);
      let error = r - radius;
      if (pass >= 5) {
        const phi = phase(q, t),
          c = Math.cos(phi),
          d = -amp * Math.sin(phi);
        error -= amp * c;
        a.push(c, d, d * t, d * t * t, d * t * t * t);
        b.push(0, 0, 0, 0, 0);
      }
      rows.push(a, b);
      rhs.push(error, 0);
      w.push(pass >= 5 ? wt / (1 + (error / (0.51 * h)) ** 2) : wt, wt * 0.35);
    }
    const sol = solveFit(rows, rhs, w);
    if (!sol || !sol.every(Number.isFinite)) return;
    for (let k = 0; k < m; k++) path[k] += sol[k];
    radius += sol[m];
    if (!(radius > 3.7 * h && radius < 32 * h)) return;
    if (pass === 4) {
      const fit = frequency(
        rhs.filter((_, k) => !(k % 2)),
        w.filter((_, k) => !(k % 2)),
        times,
        span,
      );
      if (!fit || fit.amp < 0.085 * h) return;
      q[0] = fit.shift;
      q[1] = fit.omega;
      amp = fit.amp;
    }
    if (pass >= 5) {
      amp += sol[m + 1];
      for (let k = 0; k < 4; k++) q[k] += sol[m + 2 + k];
    }
  }
  const support = w.filter((a, k) => !(k % 2) && a > 0.15).length;
  const residual = Math.sqrt(
    rhs.reduce((sum, x, k) => sum + w[k] * x * x, 0) /
      w.reduce((s, a, k) => s + (k % 2 ? 0 : a), 0),
  );
  if (!(
    amp > 0.113 * h &&
    amp < 0.59 * h &&
    residual < 0.32 * h &&
    support >= sample.length * 0.425
  ))
    return;
  return { path, radius, amp, q, parameter, stride, support: support / sample.length };
}

export type RibPath = NonNullable<ReturnType<typeof fitRibPath>>;
