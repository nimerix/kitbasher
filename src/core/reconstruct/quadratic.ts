import { Matrix, solve } from 'ml-matrix';
import { solveLinearSystem } from '../refine-lu';

export const height = (q: number[], x: number, y: number) =>
  q[0] + q[1] * x + q[2] * y + q[3] * x * x + q[4] * x * y + (q[5] ?? 0) * y * y;
export function solveFit(rows: number[][], rhs: number[], weights: number[]) {
  const n = rows[0].length,
    A = Matrix.zeros(n, n),
    r = Matrix.zeros(n, 1);
  for (let j = 0; j < rows.length; j++) {
    const row = rows[j];
    for (let k = 0; k < n; k++) {
      const w = weights[j] * row[k];
      r.set(k, 0, r.get(k, 0) + w * rhs[j]);
      for (let l = 0; l < n; l++) A.set(k, l, A.get(k, l) + w * row[l]);
    }
  }
  try {
    return solve(A, r).to1DArray();
  } catch {
    return null;
  }
}

// The tangent fit always uses the six columns 1, x, y, xx, xy, yy
// with unit weights. Accumulate the upper triangle in sample order,
// without building an array of rows for each candidate patch.
export function fitBend(x: number[], y: number[], z: number[]) {
  const a = new Float64Array(36),
    r = new Float64Array(6);
  a[0] = x.length;
  for (let i = 0; i < x.length; i++) {
    const u = x[i],
      v = y[i],
      h = z[i],
      xx = u * u,
      xy = u * v,
      yy = v * v;
    a[1] += u;
    a[2] += v;
    a[3] += xx;
    a[4] += xy;
    a[5] += yy;
    a[9] += u * xx;
    a[10] += u * xy;
    a[11] += u * yy;
    a[15] += v * xx;
    a[16] += v * xy;
    a[17] += v * yy;
    a[21] += xx * xx;
    a[22] += xx * xy;
    a[23] += xx * yy;
    a[28] += xy * xy;
    a[29] += xy * yy;
    a[35] += yy * yy;
    r[0] += h;
    r[1] += u * h;
    r[2] += v * h;
    r[3] += xx * h;
    r[4] += xy * h;
    r[5] += yy * h;
  }
  a[7] = a[3];
  a[8] = a[4];
  a[14] = a[5];
  for (let j = 1; j < 6; j++) for (let k = 0; k < j; k++) a[6 * j + k] = a[6 * k + j];
  return solveLinearSystem(a, r) ? r : null;
}

/** A narrow slot only constrains curvature along its length. Add the
 * transverse term when observations also span the face of a broad relief.
 * A robust reweighting keeps the softened edge out of the supporting surface. */
export function roof(samples: { x: number; y: number; z: number }[], transverse = false) {
  if (samples.length < 32) return;
  const rows = samples.map(({ x, y }) =>
      transverse ? [1, x, y, x * x, x * y, y * y] : [1, x, y, x * x, x * y],
    ),
    z = samples.map((sample) => sample.z),
    weights = z.map(() => 1);
  let solution: number[] = [];
  for (let i = 0; i < 5; i++) {
    const result = solveFit(rows, z, weights);
    if (!result || result.some((x) => !Number.isFinite(x))) return;
    solution = result;
    let good = 0;
    for (let j = 0; j < samples.length; j++) {
      const { x, y } = samples[j];
      const diff = height(result, x, y) - z[j];
      weights[j] = 1 / (1 + (diff / 0.51) ** 2);
      if (Math.abs(diff) < 0.47) good++;
    }
    if (i === 4 && good < samples.length * 0.57) return;
  }
  return solution;
}
