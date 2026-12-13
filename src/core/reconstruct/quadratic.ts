import { Matrix, solve } from 'ml-matrix';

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
