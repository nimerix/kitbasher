import { solveFit } from './quadratic';
/** Local coordinates in sample spacings. t runs from the lip (0) to the floor (1). */
export type Sample = { v: number; x: number; y: number; z: number; t: number };
/** Signed distance in a sheared capsule frame and its Jacobian. The
 * centre (a,b), half length of the straight section l, and radius r all
 * vary linearly with depth. m is the slope of the centreline. sl and sr
 * let the ends lean independently on a curved support. */
export function slotDistance(par: number[], x: number, y: number, t: number, row?: number[]) {
  const [a, b, l, r, m, sl, sr, dx, dy, dl, dr] = par;
  const v = y - b - m * x - t * dy;
  const off = x - a - dx * t,
    s = off < 0 ? sl : sr;
  const u = off - v * s,
    ex = Math.max(0, Math.abs(u) - l - dl * t);
  const length = Math.sqrt(ex * ex + v * v);
  if (row) {
    const nx = (ex * Math.sign(u)) / (length || 1),
      ny = v / (length || 1) - s * nx;
    row.push(
      -nx,
      -ny,
      -Math.abs(nx),
      -1,
      -ny * x,
      off < 0 ? -nx * v : 0,
      off < 0 ? 0 : -nx * v,
      -nx * t,
      -ny * t,
      -Math.abs(nx) * t,
      -t,
    );
  }
  return length - r - dr * t;
}
/** Damped Gauss-Newton with a weak prior on each parameter to avoid an
 * implausible draft angle if a wall is undersampled. Fit all walls together,
 * with the same centreline and corner radii on both long sides. */
export function solveSlot(samples: Sample[], border: Sample[]) {
  if (samples.length < 80) return;
  const xs = border.map((q) => q.x),
    ys = border.map((q) => q.y);
  const low = Math.min(...xs),
    high = Math.max(...xs),
    bot = Math.min(...ys),
    top = Math.max(...ys),
    r0 = (top - bot) * 0.5;
  const base = [
    (high + low) / 2,
    (top + bot) / 2,
    (high - low) / 2 - r0,
    r0,
    0,
    0,
    0,
    0,
    0,
    0,
    -0.24 * r0,
  ];
  const reg = [2, 2, 2, 1.3, 0.105, 0.26, 0.26, 3.3, 2.4, 3.45, 2.2];
  const par = base.slice();
  for (let j = 0; j < 10; j++) {
    const rows: number[][] = [],
      error: number[] = [],
      weights: number[] = [];
    for (const i of samples) {
      const row: number[] = [];
      const d = slotDistance(par, i.x, i.y, i.t, row);
      rows.push(row);
      weights.push(1 / Math.sqrt(1 + (d / (j < 3 ? 0.9 : 0.35)) ** 2));
      error.push(-d);
    }
    for (let k = 0; k < base.length; k++) {
      const row = new Array(base.length).fill(0);
      row[k] = 1;
      rows.push(row);
      error.push(base[k] - par[k]);
      weights.push((0.94 / reg[k]) ** 2);
    }
    const delta = solveFit(rows, error, weights);
    if (!delta) return;
    for (let k = 0; k < delta.length; k++) par[k] += delta[k] * 0.84;
  }
  const err = Math.sqrt(
    samples.reduce((s, q) => s + slotDistance(par, q.x, q.y, q.t) ** 2, 0) / samples.length,
  );
  if (!(err < 0.44) || par.some((x) => !Number.isFinite(x))) return;
  const [, , l, r, m, sl, sr, dx, dy, dl, dr] = par;
  if (
    l < 0.8 * r ||
    l + dl < 1 ||
    r < 2.8 ||
    r + dr < 1.55 ||
    r + dr > r * 1.23 ||
    Math.abs(m) > 0.3 ||
    Math.abs(sl) > 0.83 ||
    Math.abs(sr) > 0.83 ||
    Math.abs(dx) > r * 1.3 ||
    Math.abs(dy) > 0.7 * r
  )
    return;
  // Require direct evidence from both ends and both long sides.
  const count = [0, 0, 0, 0];
  for (const { x, y, t } of samples) {
    const off = x - par[0] - dx * t;
    const v = y - par[1] - m * x - dy * t;
    const u = off - v * (off < 0 ? sl : sr);
    if (Math.abs(u) > l + dl * t) count[u > 0 ? 0 : 1]++;
    else count[v > 0 ? 2 : 3]++;
  }
  if (Math.min(...count) < 5) return;
  return par;
}
/** Project a point from the scan back out to the fitted wall at depth t. */
export function projectSlot(par: number[], x: number, y: number, t: number) {
  const [a, b, l, r, m, sl, sr, dx, dy, dl, dr] = par;
  const v = y - b - m * x - t * dy;
  const off = x - a - dx * t,
    s = off < 0 ? sl : sr;
  const u = off - v * s,
    bound = l + t * dl;
  const clamped = Math.max(-bound, Math.min(bound, u)),
    j = u - clamped;
  const d = (r + t * dr) / (Math.sqrt(j * j + v * v) || 1);
  const V = v * d,
    U = clamped + j * d;
  const X = U + a + dx * t + s * V;
  return [X, V + b + m * X + dy * t];
}
