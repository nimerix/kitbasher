import { VertexNormals } from '../refine-curvature';
import type { Vec3 } from '../types';
import { ribbedTubes, type Vote } from './ribbed-tubes';
import { solveFit } from './quadratic';
import { along, at, cross, dist2, dot, ease, neighbourhood, rings, unit, type Scan } from './scan';

const pi = Math.PI;
// Only the frequency search uses quantized angles. Reuse one table in the
// inner loop rather than computing two transcendental functions per sample.
const cosine = Float64Array.from({ length: 2048 }, (_, i) => Math.cos((2 * pi * i) / 2048));

function sumWave(x: number[], y: number[], z: number[], a: number, b: number, out: Float64Array) {
  let u = 0,
    v = 0;
  for (let i = 0; i < x.length; i++) {
    const t = Math.round((x[i] * a + y[i] * b) * (1024 / pi));
    u += z[i] * cosine[t & 2047];
    v += z[i] * cosine[(512 - t) & 2047];
  }
  out[0] = u;
  out[1] = v;
}

/** Look for at least five consecutive half waves on a local tangent patch.
 * Remove the broad bend and limit the influence of any one large scan step.
 * x, y are in sampling intervals and z measures what fairing removed. */
function wave(x: number[], y: number[], z: number[]) {
  const n = x.length;
  if (n < 94) return;
  const rows = x.map((u, j) => [1, u, y[j], u * u, u * y[j], y[j] * y[j]]);
  const c = solveFit(
    rows,
    z,
    x.map(() => 1),
  );
  if (!c) return;
  let energy = 0;
  for (let i = 0; i < n; i++) {
    let value = z[i];
    for (let j = 0; j < 6; j++) value -= rows[i][j] * c[j];
    z[i] = Math.max(-0.58, Math.min(0.58, value));
    energy += z[i] * z[i];
  }
  if (!(energy >= n * 0.082 ** 2)) return;
  let best = 0,
    angle = 0,
    omega = 0,
    co = 0,
    si = 0;
  const out = new Float64Array(2);
  function vote(theta: number, w: number) {
    const a = Math.cos(theta) * w,
      b = Math.sin(theta) * w;
    sumWave(x, y, z, a, b, out);
    const u = out[0],
      v = out[1];
    const m = u * u + v * v;
    if (m > best) {
      angle = theta;
      omega = w;
      co = u;
      si = v;
      best = m;
    }
  }
  // Search near 4 to 8 samples per period, then refine the best direction
  // and frequency. Shorter waves seldom have a resolved crest and trough.
  for (let j = 0; j < 12; j++) for (const w of [0.91, 1.135, 1.36, 1.585]) vote((pi * j) / 12, w);
  if (2 * best < energy * n * 0.27) return;
  for (const step of [0.082, 0.038]) {
    const t = angle,
      w = omega;
    for (let i = -1; i <= 1; i++)
      for (let k = -1; k <= 1; k++) if (i || k) vote(t + i * step, w + 1.3 * k * step);
  }
  const coherence = Math.sqrt((2 * best) / (n * energy)),
    amplitude = (Math.sqrt(best) * 2) / n;
  if (amplitude < 0.105 || coherence < 0.6 || omega < 0.76) return;
  const a = Math.cos(angle) * omega,
    b = Math.sin(angle) * omega,
    phase = Math.atan2(si, co);
  const den = new Float32Array(6),
    num = new Float32Array(6);
  for (let i = 0; i < n; i++) {
    const t = a * x[i] + b * y[i],
      row = Math.floor(t / pi) + 3;
    if (row < 0 || row > 5) continue;
    const prediction = Math.cos(t - phase);
    den[row] += prediction * prediction;
    num[row] += prediction * z[i];
  }
  if (
    den.filter((w, j) => w > 4 && num[j] > 0.37 * amplitude * w).length < 5 ||
    den[0] + den[5] < 10
  )
    return;
  return { a, b, coherence, amplitude, phase, omega };
}

type Wave = NonNullable<ReturnType<typeof wave>> & { dir: Vec3 };

/** A single crease can resemble a short wave in one window. Require other
 * windows covering at least a period to agree on pitch, direction and
 * phase. The direction of travel may reverse as the tangent basis turns. */
function supported(
  { mesh: { position: p }, step: h }: Scan,
  v: number,
  neighbours: Uint32Array,
  depth: Uint8Array,
  ns: VertexNormals,
  anchors: Map<number, Wave>,
  fit: Wave,
) {
  const i = 3 * v;
  let support = 0,
    min = 0,
    max = 0;
  for (const u of neighbours) {
    const other = anchors.get(u);
    if (u === v || !other || !depth[u]) continue;
    const j = 3 * u;
    if (dot(ns.of(u), j, ns.normals, i) < 0.5) continue;
    const side = dot(fit.dir, 0, other.dir, 0) / (fit.omega * other.omega),
      s = Math.sign(side);
    if (Math.abs(side) < 0.89 || Math.abs(fit.omega / other.omega - 1) > 0.18) continue;
    const t = along(p, j, p, i, fit.dir, 0) / h;
    const phi = (t + (s * along(p, j, p, i, other.dir, 0)) / h) / 2 - fit.phase + s * other.phase;
    if (Math.cos(phi) < 0.47) continue;
    support++;
    min = Math.min(min, t);
    max = Math.max(max, t);
  }
  return support >= 3 && max - min >= 1.97 * pi;
}

/** Recover low-amplitude repeated ridges on a curved support. Compute the
 * target against the smooth surface, then blend it over the general detail
 * pass only where several windows agree. */
export function fitRibbing(
  source: Scan,
  base: Scan,
  pin: Float32Array,
  reserved: Set<number>,
  detail: number,
  swept: Set<number>,
) {
  if (!detail) return;
  const {
    mesh: { position: p, weldedCount: n },
    step: h,
  } = source;
  const ns = new VertexNormals(base.mesh, base.topology),
    normals = ns.normals,
    q = base.mesh.position;
  const mask = new Uint8Array(n),
    nearby = neighbourhood(source),
    anchors = new Map<number, Wave>();
  // A fitted cylinder may itself be ribbed. Exclude only protected regions
  // and strong edges from the periodic fit.
  const fixed = [...reserved].filter((v) => !swept.has(v));
  for (let v = 0; v < n; v++) if (pin[v] > 0.22 && !reserved.has(v)) fixed.push(v);
  const depth = rings(source, fixed, 3);
  for (let j = 0; j < n; j++) {
    if (!(j % 1024)) source.check();
    if (mask[j] || depth[j] < 3) continue;
    const i = 3 * j;
    const loss = Math.abs(along(p, i, q, i, ns.of(j), i) / h);
    if (loss < 0.106 || loss > 0.55) continue;
    const normal = at(normals, i);
    const ax = unit(cross(normal, Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])),
      ay = cross(normal, ax);
    const x = [],
      y = [],
      z = [];
    const patch = nearby(j, 8.4 * h);
    for (let t = 0; t < patch.length; t++) {
      const v = patch[t],
        k = 3 * v;
      const dx = p[k] - p[i],
        dy = p[k + 1] - p[i + 1],
        dz = p[k + 2] - p[i + 2];
      if (dx * dx + dy * dy + dz * dz < h * h * 9) mask[v] = 1;
      if (!depth[v]) continue;
      ns.of(v);
      const nx = normals[k],
        ny = normals[k + 1],
        nz = normals[k + 2];
      if (nx * normal[0] + ny * normal[1] + nz * normal[2] < 0.66) continue;
      const r = ((p[k] - q[k]) * nx + (p[k + 1] - q[k + 1]) * ny + (p[k + 2] - q[k + 2]) * nz) / h;
      if (Math.abs(r) > 0.74) continue;
      x.push((dx * ax[0] + dy * ax[1] + dz * ax[2]) / h);
      y.push((dx * ay[0] + dy * ay[1] + dz * ay[2]) / h);
      z.push(r);
    }
    const fit = wave(x, y, z);
    if (!fit) continue;
    const dir = ax.map((v, k) => v * fit.a + ay[k] * fit.b) as Vec3;
    anchors.set(j, { dir, ...fit });
  }

  const votes = new Map<number, Vote>();
  for (const [j, fit] of anchors) {
    source.check();
    const i = 3 * j,
      patch = nearby(j, 8.7 * h);
    if (!supported(source, j, patch, depth, ns, anchors, fit)) continue;
    const { dir, coherence, amplitude, phase } = fit;
    const quality = ease((coherence - 0.55) / 0.23);
    for (const v of patch) {
      if (!depth[v]) continue;
      const k = 3 * v;
      const agreement = dot(ns.of(v), k, normals, i),
        r = Math.sqrt(dist2(p, k, p, i)) / h;
      const gain = ease((8.5 - r) / 5.2) * ease((agreement - 0.5) / 0.32) * quality;
      if (gain < 1e-4) continue;
      // Average the complex phase so a disagreement cancels the signal.
      const t = along(q, k, p, i, dir, 0) / h - phase;
      let state = votes.get(v);
      if (!state) {
        state = { c: 0, s: 0, dir: [0, 0, 0], weight: 0 };
        votes.set(v, state);
      }
      const sign = dot(state.dir, 0, dir, 0) < 0 ? -1 : 1;
      state.c += Math.cos(t) * gain * amplitude;
      state.s += sign * Math.sin(t) * gain * amplitude;
      for (let l = 0; l < 3; l++) state.dir[l] += gain * sign * dir[l];
      state.weight += gain;
    }
  }
  if (!votes.size) return;
  const targets = new Map<number, { gain: number; next: Vec3; dir: Vec3 }>();
  for (const [v, { dir, weight, s, c }] of votes) {
    const i = 3 * v,
      orient = dot(dir, 0, normals, i);
    for (let k = 0; k < 3; k++) dir[k] = (dir[k] - orient * normals[i + k]) / weight;
    const freq2 = dot(dir, 0, dir, 0);
    if (freq2 < 0.62 ** 2) continue;
    const theta = Math.atan2(s, c),
      amplitude = Math.hypot(c, s) / weight;
    const gain = ease(weight / 0.65) * ease((depth[v] - 0.36) / 2.2) * detail;
    // Bias the sample spacing slightly toward extrema to reduce faceting
    // without collapsing several rows onto a crest.
    const dt = -0.19 * Math.sin(2 * theta);
    const dr = Math.max(-0.63, Math.min(0.63, amplitude * Math.cos(theta + dt) * 1.16)) * h;
    const next = dir.map((d, k) => q[i + k] + dr * normals[i + k] + (dt * d * h) / freq2) as Vec3;
    targets.set(v, { gain, next, dir });
  }
  const { neighbourStart: from, neighbours: nb } = source.topology;
  const tubes = ribbedTubes(source, votes, reserved, swept, ns, detail);
  const vertices = [...tubes].filter(([, target]) => target.gain > 0.5 * detail).map(([v]) => v);
  function finish(p: Float64Array) {
    for (const [v, { gain, next }] of targets)
      for (let k = 0; k < 3; k++) p[3 * v + k] += gain * (next[k] - p[3 * v + k]);
    // Smooth along a rib more than across it.
    for (let round = 0; round < 2; round++)
      for (const [v, { gain, dir }] of targets) {
        let x = 0,
          y = 0,
          z = 0,
          w = 0;
        for (let k = from[v]; k < from[v + 1]; k++) {
          const u = nb[k];
          const delta = along(p, 3 * u, p, 3 * v, dir, 0) / h;
          const a = 1 / (0.19 + delta * delta);
          x += a * p[3 * u];
          y += a * p[3 * u + 1];
          z += a * p[3 * u + 2];
          w += a;
        }
        const t = 0.21 * gain;
        p[3 * v] += t * (x / w - p[3 * v]);
        p[3 * v + 1] += t * (y / w - p[3 * v + 1]);
        p[3 * v + 2] += t * (z / w - p[3 * v + 2]);
      }
    for (const [v, { gain, next }] of tubes) {
      for (let k = 0; k < 3; k++) p[3 * v + k] += gain * (next[k] - p[3 * v + k]);
    }
  }
  return { finish, vertices, tubes };
}
