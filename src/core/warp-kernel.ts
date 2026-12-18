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

/** Preserve the same order for equally distant nodes. Compute edge lengths
 * once with Math.hypot so both paths queue the same double precision values.
 * Larger frontiers or insufficient memory fall back to the growable JS heap. */
export function nearestWarpNodes(
  starts: Uint32Array,
  neighbors: Uint32Array,
  nodes: Uint32Array,
  rest: Float32Array | Float64Array,
  slots: number,
) {
  const n = starts.length - 1;
  if (
    neighbors.length < 20000 ||
    starts[0] !== 0 ||
    starts[n] !== neighbors.length ||
    rest.length < 3 * n ||
    !Number.isInteger(slots) ||
    slots < 1 ||
    slots > 255
  )
    return null;
  for (const node of nodes) if (node >= n) return null;
  const capacity = Math.min(750000, Math.max(65536, neighbors.length, nodes.length));
  const bytes =
    neighbors.length * 12 +
    4 * (starts.length + nodes.length) +
    n * (slots * 8 + 1) +
    capacity * 16;
  const kernel = createKernel(bytes);
  if (!kernel) return null;
  const { buffer } = kernel;
  const heap = page;
  let offset = heap + capacity * 16;
  const length = new Float64Array(buffer, offset, neighbors.length);
  offset += length.byteLength;
  const copy = (array: Uint32Array) => {
    const address = offset;
    new Uint32Array(buffer, offset, array.length).set(array);
    offset += array.byteLength;
    return address;
  };
  const adjacencyStart = copy(starts),
    adjacency = copy(neighbors),
    sources = copy(nodes);
  const foundNode = new Uint32Array(buffer, offset, n * slots);
  offset += foundNode.byteLength;
  const foundDist = new Float32Array(buffer, offset, n * slots);
  offset += foundDist.byteLength;
  const count = new Uint8Array(buffer, offset, n);
  for (let v = 0; v < n; v++) {
    if (starts[v + 1] < starts[v] || starts[v + 1] > neighbors.length) return null;
    for (let e = starts[v]; e < starts[v + 1]; e++) {
      const u = neighbors[e];
      if (u >= n) return null;
      length[e] = Math.hypot(
        rest[u * 3] - rest[v * 3],
        rest[u * 3 + 1] - rest[v * 3 + 1],
        rest[u * 3 + 2] - rest[v * 3 + 2],
      );
    }
  }
  const run = kernel.exports.nearest as (...args: number[]) => number;
  return run(
    slots,
    adjacencyStart,
    adjacency,
    length.byteOffset,
    nodes.length,
    sources,
    count.byteOffset,
    foundNode.byteOffset,
    foundDist.byteOffset,
    heap,
    capacity,
  )
    ? { foundNode, foundDist, count }
    : null;
}
