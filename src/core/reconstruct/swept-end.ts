import type { Vec3 } from '../types';
import { postCoordinates, postFrame, type PostFrame } from './post-frame';
import { height, solveFit } from './quadratic';
import { along, dot, ease, type Field, type Scan } from './scan';

interface Sample {
  /** Distance from the centre, across the wall and towards the end face. */
  u: number;
  v: number;
  z: number;
  n: number;
  nv: number;
  nz: number;
}

/** Predict the offset of a wall at the cut end from its unrounded stretch.
 * Keep the quadratic terms small when the scan supplies little evidence for
 * a bend. Test both the measured positions and the slopes of the normals. */
function curvedWall(points: Sample[], broad: boolean) {
  const rows: number[][] = [],
    values: number[] = [],
    weights: number[] = [];
  let lo = Infinity,
    hi = -Infinity,
    zlo = Infinity,
    zhi = -Infinity;
  for (const { u, v, z, n } of points) {
    // Centre the depth coordinate in the middle of the sampling window.
    const t = z + 6;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
    zlo = Math.min(zlo, z);
    zhi = Math.max(zhi, z);
    rows.push([1, v, t, v * v, v * t, t * t]);
    values.push(u);
    weights.push((n - 0.78) ** 2);
  }
  if (points.length < (broad ? 33 : 16) || hi - lo < (broad ? 7.2 : 3.2) || zhi - zlo < 4.5) return;
  const penalty = [0, 0.002, 0.002, 0.61, 0.295, 0.285];
  for (let i = 1; i < penalty.length; i++) {
    rows.push(penalty.map((_, j) => Number(i === j)));
    weights.push(points.length * penalty[i]);
    values.push(0);
  }
  const q = solveFit(rows, values, weights);
  if (!q || q.some((x) => !Number.isFinite(x))) return;
  let total = 0,
    error = 0,
    slopeError = 0;
  for (let i = 0; i < points.length; i++) {
    const { u, v, z, n, nv, nz } = points[i],
      w = weights[i],
      t = z + 6;
    total += w;
    error += w * (u - height(q, v, t)) ** 2;
    slopeError +=
      w *
      ((nv / n + q[1] + 2 * q[3] * v + q[4] * t) ** 2 +
        (nz / n + q[2] + 2 * q[5] * t + q[4] * v) ** 2);
  }
  if (
    error > total * 0.22 ** 2 ||
    slopeError > total * 0.23 ** 2 ||
    q[0] < 2.7 ||
    q[0] > 11.6 ||
    Math.abs(q[1]) > 0.4 ||
    Math.abs(q[2]) > 0.43 ||
    Math.abs(q[3]) > 0.04 ||
    Math.abs(q[5]) > 0.042
  )
    return;
  const offset = (v: number, z: number) => height(q, v, z + 6);
  if (offset(0, 0) < 2.5 || offset(0, 0) > 10.4) return;
  return offset;
}

type Read = ReturnType<typeof postCoordinates>['read'];

/** The fourth wall may run into a groove after only a few rows of
 * samples. Estimate its plane jointly from positions and derivatives.
 * Stop at the near wall even if the next end is within the search radius. */
function shortWall(
  { mesh: { position: p } }: Scan,
  { ns, k1 }: Field,
  { patch, axis, h }: PostFrame,
  x: Vec3,
  y: Vec3,
  read: Read,
) {
  const rows: number[][] = [],
    values: number[] = [],
    weights: number[] = [];
  let total = 0,
    lo = Infinity,
    hi = -Infinity;
  for (const w of patch) {
    const j = 3 * w,
      nx = dot(ns, j, x, 0),
      ny = dot(ns, j, y, 0),
      nz = dot(ns, j, axis, 0);
    if (nx > -0.61 || Math.abs(ny) > 0.43 || nz < 0.32 || nz > 0.82) continue;
    const [u, v, z] = read(p, j);
    if (z < -3.7 || z > -0.1 || u > -2.8 || u < -13 || Math.abs(v) > 6.1) continue;
    const weight = (nx + 0.55) ** 2 / (1 + ((k1[w] * h) / 0.24) ** 4);
    total += weight;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
    rows.push([1, v, z], [0, 1, 0], [0, 0, 1]);
    values.push(-u, ny / nx, nz / nx);
    weights.push(weight, weight * 0.65, weight * 0.75);
  }
  if (rows.length < 27 || hi - lo < 3 || total < 0.075) return;
  const q = solveFit(rows, values, weights);
  if (!q || q.some((x) => !Number.isFinite(x))) return;
  const offset = (v: number, z: number) => q[0] + q[1] * v + q[2] * z;
  let error = 0;
  for (let j = 0; j < rows.length; j += 3)
    error += weights[j] * (offset(rows[j][1], rows[j][2]) - values[j]) ** 2;
  if (
    error > total * 0.245 ** 2 ||
    q[0] < 3.5 ||
    q[0] > 10.25 ||
    Math.abs(q[1]) > 0.41 ||
    q[2] > -0.4 ||
    q[2] < -1.45
  )
    return;
  return offset;
}

/** A strip with a curved centreline and a short chamfered return.
 * Identify the two broad walls first, then the outer wall and the return
 * across the groove. The intersections define the four end corners. */
export function sweptEnd(scan: Scan, field: Field, cap: number[], scale: number) {
  const basis = postFrame(scan, field, cap, scale);
  if (!basis) return;
  const { axis, h, side, patch, centre, x: xx, y: yy } = basis;
  const { ns } = field,
    p = scan.mesh.position;
  const dirs = [xx, yy, xx.map((x) => -x) as Vec3, yy.map((x) => -x) as Vec3];
  const data = dirs.map((d, i) => {
    const f = dirs[(i + 1) % 4];
    return side
      .map((v) => {
        const j = v * 3;
        return {
          u: along(p, j, centre, 0, d, 0) / h,
          v: along(p, j, centre, 0, f, 0) / h,
          z: along(p, j, centre, 0, axis, 0) / h,
          n: dot(ns, j, d, 0),
          nv: dot(ns, j, f, 0),
          nz: dot(ns, j, axis, 0),
        };
      })
      .filter(({ n, u }) => n > 0.86 && u > 2.4);
  });
  const long = data.map((pts) => curvedWall(pts, true));
  for (let i = 0; i < 4; i++) {
    const upper = long[(i + 1) % 4],
      lower = long[(i + 3) % 4];
    if (!upper || !lower || long[(i + 2) % 4] || data[(i + 2) % 4].length > data[i].length * 0.7)
      continue;
    const outer = curvedWall(data[i], false);
    if (!outer) continue;
    const x = dirs[i],
      y = dirs[(i + 1) % 4];
    const { read, write, alignment } = postCoordinates(basis, field, x, y);
    const inner = shortWall(scan, field, basis, x, y, read);
    if (!inner) continue;
    const classify = ([u, v, z]: Vec3) => {
      const scores = [
        z,
        u - outer(v, z),
        v - upper(-u, z),
        (-u - inner(v, z)) * 0.8,
        -v - lower(u, z),
      ];
      return 1 << scores.indexOf(Math.max(...scores));
    };
    const project = ([u, v, z]: Vec3, bits: number) => {
      if (bits & 1) z = 0;
      // At a shared edge each wall's offset depends on the other.
      for (let j = 0; j < 5; j++) {
        if (bits & 2) u = outer(v, z);
        if (bits & 8) u = -inner(v, z);
        if (bits & 4) v = upper(-u, z);
        if (bits & 16) v = -lower(u, z);
      }
      return write([u, v, z]);
    };
    const fade = ([u, v, z]: Vec3) => {
      const end = ease((z + 3.2) / 2);
      const dist = ease((inner(v, z) + u + 0.84) / 1.15);
      return ease((z + 12) / 9) * Math.max(ease((u + 7.2) / 5), end * dist);
    };
    const local = new Set(
      [...patch].filter((w) => {
        const [u, v, z] = read(p, 3 * w);
        return inner(v, z) + u > -1.45 && u > -11.05;
      }),
    );
    return { patch: local, read, project, classify, alignment, fade };
  }
}
