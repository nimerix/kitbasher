/**
 * In-place LU with partial pivoting and a single right-hand side. The matrix
 * is a small square array in row-major order. The solution overwrites b.
 * Keep the dot products in column order so rounding matches the general solver.
 */
export function solveLinearSystem(a: Float64Array, b: Float64Array) {
  const n = b.length;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = 0; row < n; row++) {
      const base = row * n;
      let sum = 0;
      for (let k = 0; k < Math.min(row, col); k++) sum += a[base + k] * a[k * n + col];
      a[base + col] -= sum;
      if (row > col && Math.abs(a[base + col]) > Math.abs(a[pivot * n + col])) pivot = row;
    }
    if (pivot !== col) {
      for (let k = 0; k < n; k++) {
        const t = a[pivot * n + k];
        a[pivot * n + k] = a[col * n + k];
        a[col * n + k] = t;
      }
      const t = b[pivot];
      b[pivot] = b[col];
      b[col] = t;
    }
    const diagonal = a[col * n + col];
    if (diagonal === 0) return false;
    for (let row = col + 1; row < n; row++) a[row * n + col] /= diagonal;
  }
  for (let col = 0; col < n; col++)
    for (let i = col + 1; i < n; i++) b[i] -= b[col] * a[i * n + col];
  for (let col = n - 1; col >= 0; col--) {
    b[col] /= a[col * n + col];
    for (let i = 0; i < col; i++) b[i] -= b[col] * a[i * n + col];
  }
  return true;
}
