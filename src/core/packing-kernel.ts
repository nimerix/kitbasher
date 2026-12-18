import { kernelFactory, page } from './geometry-kernel';
import binary from './packing-wasm';

const kernel = kernelFactory(binary);
type Pause = () => Promise<void>;

/** Null selects the portable search. Undefined means there were too few repeats to pack.
 * Only the table and outputs are long-lived. Stream the source through a small window. */
export async function positionTable(values: Uint32Array, pause: Pause) {
  const count = values.length / 3;
  if (count < 100_000 || !Number.isInteger(count)) return null;
  const limit = Math.floor(count / 2);
  let capacity = 4;
  // Keep even a three-million-triangle soup within the memory cap.
  while (capacity < limit * 2 && capacity < 2 ** 23) capacity *= 2;
  if (limit > capacity * 0.6) return null;
  const distinctAt = page + 4 * capacity;
  const mapAt = distinctAt + 12 * limit;
  const inputAt = mapAt + 4 * count;
  const block = 32768;
  const job = kernel(inputAt - page + 12 * block);
  if (!job) return null;

  const input = new Uint32Array(job.buffer, inputAt, block * 3);
  const search = job.exports.search as (...args: number[]) => number;
  let total = 0;
  for (let i = 0; i < count; i += block) {
    const n = Math.min(block, count - i);
    input.set(values.subarray(i * 3, (i + n) * 3));
    total = search(page, capacity - 1, distinctAt, limit, n, inputAt, mapAt + i * 4, total);
    if (!total) return undefined;
    if (i + block < count) await pause();
  }
  return {
    distinct: new Uint32Array(job.buffer, distinctAt, total * 3),
    map: new Uint32Array(job.buffer, mapAt, count),
  };
}

/** Compare a page of independent faces at a time. Do not keep a copy of the scan. */
export function matchesFlatNormals(
  positions: Float32Array,
  normals: Float32Array,
  tolerance: number,
) {
  const block = 9 * 8192;
  if (positions.length < block || positions.length % 9 || positions.length !== normals.length)
    return null;
  const job = kernel(8 * block);
  if (!job) return null;
  const input = new Float32Array(job.buffer, page, block);
  const stored = new Float32Array(job.buffer, page + 4 * block, block);
  const matches = job.exports.matches as (...args: number[]) => number;
  for (let i = 0; i < positions.length; i += block) {
    const end = Math.min(positions.length, i + block);
    input.set(positions.subarray(i, end));
    stored.set(normals.subarray(i, end));
    if (!matches(input.byteOffset, stored.byteOffset, end - i, tolerance ** 2)) return false;
  }
  return true;
}
