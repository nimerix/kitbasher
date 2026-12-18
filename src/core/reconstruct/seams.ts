import { vertexNormal } from '../refine-mesh';
import type { Profiles } from './profiles';
import { height, solveFit } from './quadratic';
import { along, at, dist, dot, ease, neighbourhood, project, type Field, type Scan } from './scan';

type Patch = ReturnType<typeof neighbourhood>;

/** A step between two scans of a curved shell makes a crest followed by
 * a trough. Look past both turns. Fit one quadratic to the flanks, with
 * an independent height offset for the two sides. A groove that returns
 * to the original surface, a flat panel joint and a continuing wave fail
 * different parts of this test. Return the background mean bend. */
function section(
  scan: Scan,
  field: Field,
  patch: Patch,
  v: number,
  u: number,
  reserved: Set<number>,
) {
  const {
    mesh: { position: p },
    step: h,
  } = scan;
  const { ns, k1, tangent, across } = field;
  const i = 3 * v,
    j = 3 * u;
  const half = dist(p, i, p, j) / (2 * h);
  const centre = at(p, i).map((x, k) => (x + p[j + k]) / 2);
  const sign = Math.sign(along(p, j, p, i, across, i));
  const rows: number[][] = [],
    depth: number[] = [],
    slopes: number[] = [];
  let left = 0,
    bend = 0;
  for (const r of patch(v, 18.5 * h)) {
    const k = r * 3;
    const y = along(p, k, centre, 0, tangent, i) / h;
    if (Math.abs(y) > 3.8) continue;
    const x = (sign * along(p, k, centre, 0, across, i)) / h;
    if (Math.abs(x) > 13.5 || Math.abs(x) < half + 2.6 || reserved.has(r)) continue;
    const z = along(p, k, centre, 0, ns, i) / h;
    const c = dot(ns, k, ns, i);
    if (c < 0.73 || Math.abs(z) > 8) continue;
    if (x < 0) left++;
    rows.push([1, x, y, x * x, x * y, y * y, Math.sign(x) * 0.5]);
    depth.push(z);
    slopes.push((-sign * dot(ns, k, across, i)) / c);
    bend += Math.abs(k1[r]) * h;
  }
  const count = rows.length;
  if (Math.min(left, count - left) < 11 || bend > 0.049 * count) return;
  const q = solveFit(
    rows,
    depth,
    depth.map(() => 1),
  );
  if (
    !q ||
    !q.every(Number.isFinite) ||
    q[6] >= -1.05 ||
    q[6] < -5.65 ||
    q[3] > -0.004 ||
    q[5] > 0.006 ||
    Math.abs(q[4]) > 0.0095
  )
    return;
  let error = 0,
    turn = 0;
  for (let k = 0; k < count; k++) {
    const [, x, y] = rows[k];
    error += (depth[k] - height(q, x, y) - q[6] * rows[k][6]) ** 2;
    turn += (slopes[k] - q[1] - 2 * q[3] * x - q[4] * y) ** 2;
  }
  if (error > count * 0.14 ** 2 || turn > count * 0.095 ** 2) return;
  const [, a, b, c, d, e] = q;
  const curvature = ((1 + b * b) * c - a * b * d + (1 + a * a) * e) / (1 + a * a + b * b) ** 1.5;
  if (curvature < 0 && curvature > -0.045) return curvature;
}

/** Match opposing traces across the sheet, with several independent
 * sections supporting the same step. Keep fitted trim and deep cuts. */
export function bridgeSteps(
  scan: Scan,
  field: Field,
  paths: number[][],
  { pin, angle }: Profiles,
  weight: Float32Array,
  reserved: Set<number>,
) {
  const {
    mesh: { position: p, weldedCount: n },
    step: h,
    check,
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const { k1, k2, ns, tangent } = field;
  const patch = neighbourhood(scan);
  const usable = (v: number) =>
    !reserved.has(v) &&
    weight[v] < 0.6 &&
    Math.abs(k1[v]) * h < 0.225 &&
    Math.abs(k2[v]) * h < 0.054;
  function partner(v: number) {
    const i = v * 3;
    let best = 0,
      other = -1;
    for (const u of patch(v, 9.8 * h)) {
      const j = u * 3;
      if (k1[u] * h > -0.039 || !usable(u)) continue;
      const a = Math.abs(dot(tangent, j, tangent, i)),
        d = Math.abs(along(p, j, p, i, tangent, i)) / h;
      const r = dist(p, i, p, j) / h;
      if (a < 0.74 || d > 2.8 || r < 2.5 || dot(ns, i, ns, j) < 0.76) continue;
      const score = (-k1[u] * a) / (1 + d * d * 0.35 + ((r - 5.75) / 5) ** 2);
      if (score > best) {
        best = score;
        other = u;
      }
    }
    return other;
  }
  const seeds = new Map<number, number>();
  for (const path of paths) {
    if (path.length < 7) continue;
    check();
    const pairs = [];
    for (const v of path) {
      if (k1[v] * h < 0.077 || !usable(v)) continue;
      const u = partner(v);
      if (u >= 0) pairs.push({ v, u });
    }
    if (pairs.length < 0.55 * path.length) continue;
    const matches = [];
    for (const { v, u } of pairs) {
      const value = section(scan, field, patch, v, u, reserved);
      if (value !== undefined) matches.push({ v, u, value });
    }
    if (matches.length < Math.max(5, path.length * 0.42)) continue;
    matches.sort((a, b) => a.value - b.value);
    const bend = matches[matches.length >> 1].value / (2 * h);
    for (const { v, u } of matches) {
      seeds.set(v, bend);
      seeds.set(u, bend);
    }
  }
  if (!seeds.size) return;

  // Spread only on the connected shell. Stop at any other feature.
  const radius = 22,
    depth = new Uint8Array(n).fill(radius);
  const bend = new Float32Array(n),
    region = [...seeds.keys()];
  for (const [v, c] of seeds) {
    depth[v] = 0;
    bend[v] = c;
    pin[v] = 0;
  }
  for (const v of region) {
    const d = depth[v] + 1;
    if (d >= radius) break;
    for (let j = start[v]; j < start[v + 1]; j++) {
      const u = nb[j];
      if (
        depth[u] <= d ||
        reserved.has(u) ||
        Math.abs(k1[u]) * h > 0.24 ||
        Math.abs(k2[u]) * h > 0.13
      )
        continue;
      if (d <= 4 && angle[u] < 1.1) pin[u] = 0;
      if (pin[u] > 0.25) continue;
      depth[u] = d;
      bend[u] = bend[v];
      region.push(u);
    }
  }

  // Relax in the normal direction with the measured curvature as the
  // source term. Fade into the existing fit outside the overlap strip.
  return (result: Scan) => {
    const q = result.mesh.position,
      base = q.slice();
    const normals = new Float32Array(3 * n),
      normal = new Float32Array(3);
    for (let t = 0; t < 240; t++) {
      if (t % 6 === 0) {
        check();
        for (const v of region) {
          vertexNormal(result.mesh, result.topology, v, normal);
          normals.set(normal, v * 3);
        }
      }
      for (const v of region) {
        let sum = 0,
          length = 0;
        const i = v * 3;
        const x = q[i],
          y = q[i + 1],
          z = q[i + 2];
        for (let j = start[v]; j < start[v + 1]; j++) {
          const k = nb[j] * 3;
          const dx = q[k] - x,
            dy = q[k + 1] - y,
            dz = q[k + 2] - z;
          sum += project(dx, dy, dz, normals, i);
          length += Math.min(dx * dx + dy * dy + dz * dz, 4 * h * h);
        }
        const change = (sum - bend[v] * length) / Math.max(1, start[v + 1] - start[v]);
        const offset = project(base[i] - x, base[i + 1] - y, base[i + 2] - z, normals, i);
        const w = ease((radius - depth[v]) / (radius - 3));
        const delta = 0.88 * (w * change + (1 - w) ** 2 * 0.055 * offset);
        for (let j = i; j < i + 3; j++) q[j] += delta * normals[j];
      }
    }
    return region.filter((v) => depth[v] <= 4);
  };
}
