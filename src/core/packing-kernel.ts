import { kernelFactory, page } from './geometry-kernel';
import binary from './packing-wasm';

const kernel = kernelFactory(binary);
type Pause = () => Promise<void>;

/** Validate a tile of unsigned indices at a time. A 16-bit buffer cannot
 * address past a mesh that already contains all 65,536 possible vertices. */
export function indicesInRange(indices: ArrayLike<number>, vertices: number) {
  if (!Number.isSafeInteger(vertices) || vertices < 0) return false;
  if (indices instanceof Uint16Array || indices instanceof Uint32Array) {
    if (vertices >= 2 ** (8 * indices.BYTES_PER_ELEMENT)) return true;
    if (indices.length >= 65536) {
      const job = kernel(4 * page);
      if (job) {
        const tile =
          indices instanceof Uint16Array
            ? new Uint16Array(job.buffer, page)
            : new Uint32Array(job.buffer, page);
        const fits = job.exports.fits as (...args: number[]) => number;
        for (let i = 0; i < indices.length; i += tile.length) {
          const chunk = indices.subarray(i, i + tile.length);
          tile.set(chunk);
          if (!fits(page, chunk.length, vertices, indices.BYTES_PER_ELEMENT)) return false;
        }
        return true;
      }
    }
    for (let i = 0; i < indices.length; i++) if (indices[i] >= vertices) return false;
    return true;
  }
  for (let i = 0; i < indices.length; i++)
    if (!Number.isInteger(indices[i]) || indices[i] < 0 || indices[i] >= vertices) return false;
  return true;
}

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

/** Hash positions in first-corner order. For a soup, stream the positions.
 * For indexed meshes, keep the positions available and stream triangle indices.
 * Only the output array leaves this job. */
export function weldPositions(
  positions: Float32Array,
  source: Uint32Array | Uint16Array | undefined,
  scale: number,
) {
  const size = positions.length / 3;
  if (!Number.isInteger(size) || size < 1) return null;
  const count = source?.length ?? size;
  const block = 32768;
  // At most 16 MiB of hash buckets and 30 MB of distinct XYZ keys.
  // Overflow returns to the general lookup with the original input intact.
  const limit = Math.min(size, 2_500_000);
  const capacity = 2 ** Math.ceil(Math.log2(limit * 1.65));
  const distinct = page + capacity * 4;
  const input = distinct + limit * 12;
  const mapAt = input + (source ? positions.byteLength : 12 * block);
  const seen = mapAt + 4 * block;
  const job = kernel(seen - page + (source ? size * 4 : 0));
  if (!job) return null;
  const raw = new Float32Array(job.buffer, input, source ? positions.length : 3 * block);
  const map = new Uint32Array(job.buffer, mapAt, block);
  if (source) raw.set(positions);
  const weld = job.exports.weld as (...args: number[]) => number;
  const indices = new Uint32Array(count);
  let vertices = 0;
  for (let i = 0; i < count; i += block) {
    const n = Math.min(block, count - i);
    if (source) map.set(source.subarray(i, i + n));
    else raw.set(positions.subarray(3 * i, 3 * (i + n)));
    vertices = weld(
      page,
      capacity - 1,
      distinct,
      limit,
      n,
      input,
      mapAt,
      vertices,
      scale,
      size,
      source ? seen : 0,
    );
    if (vertices === -1) throw new Error('The mesh has invalid triangle indices.');
    if (!vertices) return null;
    indices.set(n === block ? map : map.subarray(0, n), i);
  }
  return { indices, vertices };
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
