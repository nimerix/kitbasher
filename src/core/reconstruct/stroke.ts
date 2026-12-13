import { VertexNormals } from '../refine-curvature';
import type { Vec3 } from '../types';
import { solveFit } from './quadratic';
import { along, at, dist2, dot, ease, neighbourhood, norm, rings, unit, type Scan } from './scan';

/** The signed field is quadratic in coordinates measured in local edge lengths.
 * Its zero set can bend through the stroke in either direction. */
const evalAt = (q: number[], x: number, y: number, z: number) =>
  q[0] +
  x * (q[1] + x * q[4] + y * q[7] + z * q[8]) +
  y * (q[2] + y * q[5] + z * q[9]) +
  z * (q[3] + z * q[6]);
function gradient(q: number[], x: number, y: number, z: number): Vec3 {
  return [
    q[1] + 2 * x * q[4] + y * q[7] + z * q[8],
    q[2] + 2 * y * q[5] + x * q[7] + z * q[9],
    q[3] + 2 * z * q[6] + x * q[8] + y * q[9],
  ];
}

/** Infer an implicit patch using unpainted samples. Each constrains the
 * field to vanish at the sample and its gradient to match the unit normal.
 * Exclude the ring whose normals still depend on the seam. */
function fit(
  scan: Scan,
  ns: VertexNormals,
  i: number,
  patch: Uint32Array,
  distance: Uint8Array,
  r: number,
) {
  const {
    mesh: { position: p },
    step: h,
  } = scan;
  const rows: number[][] = [],
    rhs: number[] = [],
    w: number[] = [];
  // Minimum curvature in a direction missing from the samples (e.g. the
  // normal to a flat surface).
  for (let j = 4; j < 10; j++) {
    const a = Array(10).fill(0);
    a[j] = 1;
    rows.push(a);
    rhs.push(0);
    w.push(12);
  }
  let sx = 0,
    sy = 0,
    sz = 0,
    den = 0,
    count = 0;
  for (const u of patch) {
    if (distance[u] < 2) continue;
    const j = 3 * u;
    const x = (p[j] - p[i]) / h,
      y = (p[j + 1] - p[i + 1]) / h,
      z = (p[j + 2] - p[i + 2]) / h;
    const a = 1 - (x * x + y * y + z * z) / (r * r);
    if (a < 0.015) continue;
    const b = a * a,
      slope = b * 6;
    const field = ns.of(u);
    sx += b * field[j];
    sy += b * field[j + 1];
    sz += b * field[j + 2];
    den += b;
    count++;
    rows.push(
      [1, x, y, z, x * x, y * y, z * z, x * y, x * z, y * z],
      [0, 1, 0, 0, 2 * x, 0, 0, y, z, 0],
      [0, 0, 1, 0, 0, 2 * y, 0, x, 0, z],
      [0, 0, 0, 1, 0, 0, 2 * z, 0, x, y],
    );
    rhs.push(0, field[j], field[j + 1], field[j + 2]);
    w.push(b, slope, slope, slope);
  }
  if (count < 27 || den < 4 || norm(sx, sy, sz) < 0.6 * den) return;
  // Reduce the influence of nearby edges and imperfect stroke ends.
  const orig = w.slice();
  for (let pass = 0; pass < 2; pass++) {
    const q = solveFit(rows, rhs, w);
    if (!q) return;
    for (let l = 6; l < rows.length; l += 4) {
      const [, x, y, z] = rows[l],
        a = gradient(q, x, y, z);
      const b = evalAt(q, x, y, z);
      const turn = (a[0] - rhs[l + 1]) ** 2 + (a[1] - rhs[l + 2]) ** 2 + (a[2] - rhs[l + 3]) ** 2;
      const c = 1 / (1 + (b / 0.21) ** 2 + turn / 0.19 ** 2);
      for (let k = l; k < l + 4; k++) w[k] = orig[k] * c;
    }
  }
  const q = solveFit(rows, rhs, w);
  if (!q || !q.every(Number.isFinite)) return;
  const full = den;
  den = 0;
  const n = norm(q[1], q[2], q[3]);
  if (n < 0.45 || n > 1.8 || Math.abs(q[0]) > 5 * n) return;
  let residual = 0,
    variation = 0,
    ax = 0,
    ay = 0,
    az = 0;
  for (let l = 6; l < rows.length; l += 4) {
    const [, x, y, z] = rows[l];
    den += w[l];
    residual += w[l] * evalAt(q, x, y, z) ** 2;
    const g = gradient(q, x, y, z);
    variation +=
      w[l] * ((g[0] - rhs[l + 1]) ** 2 + (g[1] - rhs[l + 2]) ** 2 + (g[2] - rhs[l + 3]) ** 2);
    const d = (x * q[1] + y * q[2] + z * q[3]) / (n * n);
    const [a, b, c] = unit([x - d * q[1], y - d * q[2], z - d * q[3]]);
    ax += w[l] * a;
    ay += w[l] * b;
    az += w[l] * c;
  }
  // Reject a one-sided extrapolation. The projected directions to
  // good samples should roughly balance in the tangent plane.
  if (
    den < full * 0.23 ||
    residual > den * 0.36 ** 2 ||
    variation > den * 0.31 ** 2 ||
    norm(ax, ay, az) > 0.67 * den
  )
    return;
  return { q, quality: 1 / (1 + (residual / den / 0.117 ** 2) ** 2) };
}

const minWeight = 0.015;

/** Rebuild a narrow strip only where its surroundings support a common
 * surface. A broad selection or a separate shell can lack that evidence. */
export function replaceStroke(scan: Scan, paint: Uint8Array, report: (fraction: number) => void) {
  const {
    step: h,
    mesh: { position: p, weldedCount: n },
    check,
    topology: { neighbours: nb, neighbourStart: start },
  } = scan;
  const marked: number[] = [],
    border: number[] = [];
  for (let v = 0; v < n; v++) {
    if (paint[v]) marked.push(v);
    else
      for (let j = start[v]; j < start[v + 1]; j++)
        if (paint[nb[j]]) {
          border.push(v);
          break;
        }
  }
  if (!border.length || !marked.length) return;
  const ns = new VertexNormals(scan.mesh, scan.topology);
  const distance = rings(scan, marked, 2),
    depth = rings(scan, border, 18);
  const confidence = new Float32Array(n),
    covered = new Uint8Array(n),
    weight = new Float32Array(n);
  const target = new Float64Array(3 * n),
    normals = new Float32Array(3 * n);
  const near = neighbourhood(scan);
  // Start near the middle of the stroke. Overlap the patches so their
  // projections blend even where the stroke varies in width or turns.
  marked.sort((a, b) => depth[b] - depth[a]);
  for (let m = 0; m < marked.length; m++) {
    const v = marked[m];
    if (!(m % 256)) {
      check();
      report((0.8 * m) / marked.length);
    }
    if (covered[v] || depth[v] >= 17) continue;
    const i = 3 * v;
    const r = Math.min(20, 1.21 * depth[v] + 8);
    const patch = near(v, r * h);
    const trial = fit(scan, ns, i, patch, distance, r);
    const range = r * 0.57;
    for (const u of patch) {
      if (!paint[u]) continue;
      const j = 3 * u,
        d2 = dist2(p, i, p, j) / (h * h);
      if (d2 < (trial ? 0.24 * r : 1.8) ** 2) covered[u] = 1;
      if (!trial || d2 >= range * range) continue;
      const { q, quality } = trial;
      let x = (p[j] - p[i]) / h,
        y = (p[j + 1] - p[i + 1]) / h,
        z = (p[j + 2] - p[i + 2]) / h;
      // Project to the zero set along the gradient.
      for (let l = 0; l < 4; l++) {
        const normal = gradient(q, x, y, z),
          a = evalAt(q, x, y, z) / Math.max(0.13, dot(normal, 0, normal, 0));
        x -= a * normal[0];
        y -= a * normal[1];
        z -= a * normal[2];
      }
      const w = (1 - d2 / (range * range)) ** 2;
      const pt = [x * h + p[i], y * h + p[i + 1], z * h + p[i + 2]];
      if (!(dist2(pt, 0, p, j) <= (4.7 * h) ** 2)) continue;
      const normal = unit(gradient(q, x, y, z));
      for (let k = 0; k < 3; k++) {
        target[j + k] += w * (pt[k] - p[j + k]);
        normals[j + k] += w * normal[k];
      }
      confidence[u] += w * quality;
      weight[u] += w;
    }
  }
  const next = p.slice(),
    region: number[] = [];
  for (const v of marked) {
    if (weight[v] < minWeight) continue;
    const i = 3 * v;
    const len = norm(...at(normals, i));
    if (len < 0.5 * weight[v]) {
      weight[v] = 0;
      continue;
    }
    region.push(v);
    confidence[v] /= weight[v];
    for (let k = i; k < i + 3; k++) {
      normals[k] /= len;
      next[k] += (target[k] / weight[v]) * ease(weight[v] / 0.46);
      target[k] = next[k];
    }
  }
  if (!region.length) return;
  // Integrate the fitted normals with the unpainted boundary fixed. A
  // smooth edge is perpendicular to the sum of its endpoint normals.
  // Weaken the pull to the projected position when the sides disagree
  // in height, and carry their slopes farther into the stroke instead.
  const edgeWeight = Float32Array.from({ length: 19 }, (_, i) => 8 * Math.exp(-i / 1.4));
  for (let pass = 0; pass < 90; pass++) {
    if (pass % 10 === 0) {
      check();
      report(0.8 + (0.2 * pass) / 90);
    }
    for (const v of region) {
      const i = 3 * v;
      let w = 0,
        delta = 0,
        dx = 0,
        dy = 0,
        dz = 0;
      for (let k = start[v]; k < start[v + 1]; k++) {
        const u = nb[k],
          j = 3 * u;
        const normal = weight[u] >= minWeight ? normals : ns.of(u);
        const a = next[j] - next[i],
          b = next[j + 1] - next[i + 1],
          c = next[j + 2] - next[i + 2];
        const cosine = dot(normal, j, normals, i);
        if (cosine < 0.48) continue;
        const wt =
          (1 + (1 - confidence[v]) * edgeWeight[Math.min(depth[v], depth[u])]) /
          (0.45 + (a * a + b * b + c * c) / (h * h));
        delta +=
          (wt *
            (a * (normal[j] + normals[i]) +
              b * (normal[j + 1] + normals[i + 1]) +
              c * (normal[j + 2] + normals[i + 2]))) /
          (1 + cosine);
        w += wt;
        dx += a * wt;
        dy += b * wt;
        dz += c * wt;
      }
      if (w < 0.5) continue;
      delta += w * (0.00021 + 0.089 * confidence[v] ** 2) * along(target, i, next, i, normals, i);
      const normal = normals[i] * dx + normals[i + 1] * dy + normals[i + 2] * dz;
      // Initially even out the spacing only in the tangent plane.
      const blend = pass < 10 ? 0.31 : 0;
      const shift = (1.16 * delta - blend * normal) / w;
      next[i] += normals[i] * shift + (blend * dx) / w;
      next[i + 1] += normals[i + 1] * shift + (blend * dy) / w;
      next[i + 2] += normals[i + 2] * shift + (blend * dz) / w;
    }
  }

  report(1);
  return { position: next, region };
}
