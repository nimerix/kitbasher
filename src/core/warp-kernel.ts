import { kernelFactory, page } from './geometry-kernel';
import binary from './warp-wasm';

const createKernel = kernelFactory(binary);

/** Build the free-node matrix and its work vectors once per constraint
 * pattern. Both solvers read the same arrays. There is no per-frame copy. */
export function warpLinearSystem(
  diagonalValues: Float64Array,
  starts: Uint32Array,
  cols: number[],
  entries: number[],
) {
  const count = diagonalValues.length;
  const bytes =
    8 * (2 * count + entries.length + 5 * 3 * count) + 4 * (starts.length + cols.length);
  const kernel = count >= 128 ? createKernel(bytes) : null;
  const buffer = kernel?.buffer ?? new ArrayBuffer(bytes);
  let offset = kernel ? page : 0;
  const doubles = (n: number) => {
    const out = new Float64Array(buffer, offset, n);
    offset += out.byteLength;
    return out;
  };
  const diagonal = doubles(count);
  const inverseDiagonal = doubles(count);
  const values = doubles(entries.length);
  const rhs = doubles(count * 3),
    x = doubles(count * 3),
    r = doubles(count * 3),
    p = doubles(count * 3),
    q = doubles(count * 3);
  const rowStart = new Uint32Array(buffer, offset, starts.length);
  const columns = new Uint32Array(buffer, offset + rowStart.byteLength, cols.length);
  diagonal.set(diagonalValues);
  for (let k = 0; k < count; k++) inverseDiagonal[k] = diagonal[k] > 0 ? 1 / diagonal[k] : 0;
  rowStart.set(starts);
  columns.set(cols);
  values.set(entries);
  const solve = kernel?.exports.solve as ((...args: number[]) => void) | undefined;
  const run = solve
    ? (iterations: number, tolerance: number) =>
        solve(
          count,
          diagonal.byteOffset,
          inverseDiagonal.byteOffset,
          rowStart.byteOffset,
          columns.byteOffset,
          values.byteOffset,
          rhs.byteOffset,
          x.byteOffset,
          r.byteOffset,
          p.byteOffset,
          q.byteOffset,
          iterations,
          tolerance,
        )
    : null;
  return { diagonal, inverseDiagonal, rowStart, columns, values, rhs, x, r, p, q, run };
}
