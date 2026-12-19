import { kernelFactory, page } from './geometry-kernel';
import binary from './packing-wasm';

const kernel = kernelFactory(binary);
type Pause = () => Promise<void>;

export interface PositionTable {
  distinct: Uint32Array;
  map: Uint32Array;
  encodeMap?: (start: number, size: number) => Uint8Array | null;
  encodePositions?: typeof encodeValues;
}

type Job = NonNullable<ReturnType<typeof kernel>>;

function writeValues(job: Job, block: Uint8Array, output: number, room: number) {
  if (block.buffer !== job.buffer || block.byteLength % 12 || block.byteOffset < page) return null;
  const vertices = job.exports.vertices as (...args: number[]) => number;
  const bytes = vertices(block.byteOffset, block.byteLength / 12, output, room);
  return bytes ? new Uint8Array(job.buffer, output, bytes).slice() : null;
}

/** Large attributes without a position table. Each block holds at most
 * 1M triples, so this workspace never exceeds 25 MiB. */
export function encodeValues(block: Uint8Array) {
  const count = block.byteLength / 12;
  if (!Number.isInteger(count) || count < 4096 || count > 2 ** 20) return null;
  const room = block.byteLength + 3 * Math.ceil(count / 256) + 25;
  const job = kernel(block.byteLength + room);
  if (!job) return null;
  const input = new Uint8Array(job.buffer, page, block.byteLength);
  input.set(block);
  return writeValues(job, input, page + block.byteLength, room);
}

/** Null selects the portable search. Undefined means there were too few repeats to pack.
 * Only the table and outputs are long-lived. Stream the source through a small window. */
export async function positionTable(
  values: Uint32Array,
  pause: Pause,
  mode: 'pack' | 'sample' = 'pack',
) {
  const count = values.length / 3;
  if (count < (mode === 'sample' ? 65536 : 100_000) || !Number.isInteger(count)) return null;
  // The indexed prefix only rules out meshes unlikely to benefit. A full
  // table still has to reduce the number of positions by at least half.
  const limit = Math.floor(count * (mode === 'sample' ? 0.75 : 0.5));
  let capacity = 4;
  // Keep even a three-million-triangle soup within the memory cap.
  while (capacity < limit * 2 && capacity < 2 ** 23) capacity *= 2;
  if (limit > capacity * 0.6) return null;
  const distinctAt = page + 4 * capacity;
  const mapAt = distinctAt + 12 * limit;
  const inputAt = mapAt + 4 * count;
  // Keep consecutive triangles together for the shared-edge check.
  const block = 3 * 8192;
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
  // The map block is copied out before reusing the bucket space. No
  // extra scan of every index is needed to find an allocation bound.
  const sequence = job.exports.sequence as (...args: number[]) => number;
  const encodeMap = (start: number, size: number) => {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(size) ||
      start < 0 ||
      size < 0 ||
      start + size > count
    )
      return null;
    const bytes = sequence(mapAt + 4 * start, size, page, capacity * 4);
    return bytes ? new Uint8Array(job.buffer, page, bytes).slice() : null;
  };
  return {
    encodeMap,
    encodePositions: (block: Uint8Array) =>
      block.byteOffset >= distinctAt &&
      block.byteOffset + block.byteLength <= distinctAt + total * 12
        ? writeValues(job, block, page, capacity * 4)
        : null,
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

// The mesh decoder writes the shared positions directly into private
// kernel memory. A tile expands the positions regardless of how normals
// are stored. Generate flat normals only on a non-indexed mesh without them.
export function packedPositionReader(vertices: number, distinctCount: number, compute = true) {
  const block = 3 * 2048;
  if (
    !Number.isSafeInteger(vertices) ||
    vertices < 100_000 ||
    (compute && vertices % 3) ||
    !Number.isSafeInteger(distinctCount) ||
    distinctCount < 1 ||
    distinctCount > vertices
  )
    return null;
  const job = kernel(distinctCount * 12 + (compute ? 28 : 16) * block);
  if (!job) return null;
  const distinct = new Float32Array(job.buffer, page, distinctCount * 3);
  const ids = new Uint32Array(job.buffer, page + distinct.byteLength, block);
  const pos = new Float32Array(job.buffer, ids.byteOffset + ids.byteLength, block * 3);
  const norm = compute
    ? new Float32Array(job.buffer, pos.byteOffset + pos.byteLength, block * 3)
    : undefined;
  const faces = job.exports.faces as (...args: number[]) => number;
  function expand(map: Uint32Array, positions: Float32Array) {
    if (map.length !== vertices || positions.length !== 3 * vertices) return;
    const normals = compute ? new Float32Array(positions.length) : undefined;
    let next = 0;
    for (let i = 0; i < map.length; i += block) {
      const n = Math.min(block, map.length - i);
      ids.set(map.subarray(i, i + n));
      next = faces(
        page,
        distinct.length / 3,
        ids.byteOffset,
        n,
        pos.byteOffset,
        norm?.byteOffset ?? 0,
        next,
      );
      if (next < 0) return;
      positions.set(n === block ? pos : pos.subarray(0, n * 3), i * 3);
      if (normals && norm) normals.set(n === block ? norm : norm.subarray(0, n * 3), i * 3);
    }
    return { normals, next };
  }
  return { distinct, expand };
}
