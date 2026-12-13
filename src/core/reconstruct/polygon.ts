import { fitCircle, lineRms, principalAxes } from '../refine-polyline';
import type { Vec3 } from '../types';
import { dist } from './scan';

/** Test whether a loop in the support's XY coordinates is a polygon.
 * Coordinates are in sample spacings. Split at sustained turns, merge
 * redundant breaks, then intersect straight fits away from rounded corners.
 * The result has one point per input vertex, with corners on mesh vertices. */
export function polygon(points: Vec3[]) {
  const n = points.length;
  if (n < 36) return;
  const circle = fitCircle(points.flat());
  if (circle && circle.rms < 0.6) return;
  let smooth = points;
  for (let step = 0; step < 4; step++) {
    smooth = smooth.map(
      (p, i) =>
        p.map(
          (x, j) => 0.5 * x + 0.25 * (smooth[(i + n - 1) % n][j] + smooth[(i + 1) % n][j]),
        ) as Vec3,
    );
  }
  const far = (p: Vec3) => {
    let pick = 0;
    for (let j = 1; j < n; j++)
      if (dist(smooth[j], 0, p, 0) > dist(smooth[pick], 0, p, 0)) pick = j;
    return pick;
  };
  const a = far(smooth[0]),
    b = far(smooth[a]);
  const first = Math.min(a, b),
    second = Math.max(a, b);
  const corners: number[] = [];
  function split(i: number, j: number) {
    if (corners.length > 24) return;
    const [x, y] = smooth[i % n],
      [u, v] = smooth[j % n],
      length = Math.hypot(x - u, y - v);
    let at = -1,
      worst = 1.85;
    for (let k = i + 4; k <= j - 4; k++) {
      const [p, q] = smooth[k % n],
        d = Math.abs((x - p) * (v - y) - (y - q) * (u - x)) / length;
      if (d > worst) {
        worst = d;
        at = k;
      }
    }
    if (at < 0) corners.push(i);
    else {
      split(i, at);
      split(at, j);
    }
  }
  split(first, second);
  split(second, first + n);
  if (corners.length < 3 || corners.length > 24) return;
  function strip(i: number, j: number) {
    const pts: number[] = [];
    for (let k = i + 2; k < j - 1; k++) pts.push(...points[(k + n) % n]);
    return pts;
  }
  while (corners.length > 3) {
    let pick = -1,
      best = 0.42;
    for (let k = 0; k < corners.length; k++) {
      const i = corners[k - 1] ?? corners[corners.length - 1] - n,
        j = corners[k + 1] ?? corners[0] + n;
      const loss = lineRms(strip(i, j));
      if (loss < best) {
        pick = k;
        best = loss;
      }
    }
    if (pick < 0) break;
    corners.splice(pick, 1);
  }
  const lines = [];
  for (const [k, i] of corners.entries()) {
    const j = corners[k + 1] ?? corners[0] + n;
    if (j - i < 8) return;
    const pts = strip(i, j);
    if (lineRms(pts) > 0.38) return;
    const {
      mean,
      vectors: [t],
    } = principalAxes(pts);
    lines.push({ mean, t, i });
  }
  const det = (a: Vec3, b: Vec3) => a[0] * b[1] - a[1] * b[0];
  const vertices = [];
  for (const [k, { mean, t, i }] of lines.entries()) {
    const { mean: p, t: u } = lines[(k + lines.length - 1) % lines.length];
    const sine = det(t, u);
    if (Math.abs(sine) < 0.38) return;
    const distance = det([p[0] - mean[0], p[1] - mean[1], 0], u) / sine;
    const point = mean.map((x, k) => x + t[k] * distance) as Vec3;
    let index = -1,
      error = 1.6;
    for (let j = i - 5; j <= i + 5; j++) {
      const d = dist(points[(j + n) % n], 0, point, 0);
      if (d < error) {
        index = (j + n) % n;
        error = d;
      }
    }
    if (index < 0) return;
    vertices.push({ point, index });
  }
  const result: Vec3[] = [];
  for (const [k, { point, index }] of vertices.entries()) {
    const end = vertices[(k + 1) % vertices.length];
    const count = (end.index - index + n) % n;
    if (count < 5) return;
    // Keep the sample density along each side. Uniform spacing can drag
    // vertices several edges away when one end was scanned more densely.
    const s = new Float64Array(count + 1);
    for (let j = 1; j <= count; j++) {
      const i = index + j;
      s[j] = s[j - 1] + dist(smooth[(i - 1) % n], 0, smooth[i % n], 0);
    }
    if (s[count] < 4) return;
    for (let j = 0; j < count; j++) {
      const i = (index + j) % n;
      if (result[i]) return;
      const u = (0.84 * s[j]) / s[count] + (0.16 * j) / count;
      result[i] = point.map((x, k) => x + (end.point[k] - x) * u) as Vec3;
    }
  }
  return { samples: result, corners: vertices.map(({ point }) => point) };
}
