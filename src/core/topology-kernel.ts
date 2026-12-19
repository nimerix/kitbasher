import { kernelFactory, page } from './geometry-kernel';
import binary from './topology-wasm';

const kernel = kernelFactory(binary);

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

/** Accumulate normals from indexed triangles in file order. Stream the
 * indices and keep all partial sums private until the last tile succeeds. */
export function indexedNormals(
  positions: Float32Array,
  indices: ArrayLike<number>,
  normals: Float32Array,
) {
  const count = indices.length;
  if (
    count < 400_000 ||
    !(indices instanceof Uint32Array || indices instanceof Uint16Array) ||
    count % 3 ||
    positions.length % 3 ||
    positions.length / 3 > count ||
    normals.length % 3 ||
    normals.length > positions.length
  )
    return false;

  const tileSize = 3 * 16384;
  const job = kernel(positions.byteLength + normals.byteLength + 4 * tileSize);
  if (!job) return false;
  const points = new Float32Array(job.buffer, page, positions.length);
  const sums = new Float32Array(job.buffer, page + positions.byteLength, normals.length);
  const ids = new Uint32Array(job.buffer, sums.byteOffset + sums.byteLength, tileSize);
  points.set(positions);
  const run = job.exports.normals as (...args: number[]) => number;
  for (let i = 0; i < count; i += tileSize) {
    const block = indices.subarray(i, i + tileSize);
    ids.set(block);
    const ok = run(
      page,
      positions.length / 3,
      ids.byteOffset,
      block.length,
      sums.byteOffset,
      normals.length / 3,
      i + tileSize >= count ? 1 : 0,
    );
    if (!ok) return false;
  }
  normals.set(sums);
  return true;
}

// One page holds the extrema for four XYZ triples and a tile of complete
// groups of four points. The kernel's stack occupies a separate page.
function boundsPage() {
  const job = kernel(page);
  if (!job) return null;
  const lanes = new Float32Array(job.buffer, page, 24);
  const length = Math.floor((page - lanes.byteLength) / (12 * Float32Array.BYTES_PER_ELEMENT)) * 12;
  return {
    lanes,
    tile: new Float32Array(job.buffer, page + lanes.byteLength, length),
    extents: job.exports.extents as (...args: number[]) => void,
    radius2: job.exports.radius2 as (...args: number[]) => number,
  };
}

type BoundsPage = NonNullable<ReturnType<typeof boundsPage>>;
let availableBounds: BoundsPage | null = null;
let clearingBounds = false;

// Share scratch space across a synchronous batch, including the box and
// sphere passes for one mesh. No caller retains the page or a view into it.
function measureBounds<T>(values: Float32Array, measure: (scratch: BoundsPage) => T) {
  if (values.length < 3 * 32768 || values.length % 3 || !(values instanceof Float32Array))
    return null;
  const scratch = availableBounds ?? boundsPage();
  if (!scratch) return null;
  availableBounds = null;
  const result = measure(scratch);
  availableBounds = scratch;
  if (!clearingBounds) {
    clearingBounds = true;
    queueMicrotask(() => {
      clearingBounds = false;
      availableBounds = null;
    });
  }
  return result;
}

export function extentsKernel(values: Float32Array) {
  return measureBounds(values, ({ lanes, tile, extents }) => {
    lanes.fill(Infinity, 0, 12).fill(-Infinity, 12);
    const end = values.length - (values.length % 12);
    for (let i = 0; i < end; i += tile.length) {
      const input = values.subarray(i, Math.min(i + tile.length, end));
      tile.set(input);
      extents(lanes.byteOffset, tile.byteOffset, input.length / 12);
    }
    // Combine the four groups of extrema and up to three remaining points.
    const result = new Float32Array(6);
    for (let k = 0; k < 3; k++) {
      let lo = Math.min(lanes[k], lanes[k + 3], lanes[k + 6], lanes[k + 9]);
      let hi = Math.max(lanes[k + 12], lanes[k + 15], lanes[k + 18], lanes[k + 21]);
      for (let i = end + k; i < values.length; i += 3) {
        lo = Math.min(lo, values[i]);
        hi = Math.max(hi, values[i]);
      }
      result[k] = lo;
      result[k + 3] = hi;
    }
    return result;
  });
}

export function radiusKernel(values: Float32Array, center: { x: number; y: number; z: number }) {
  return measureBounds(values, ({ tile, radius2 }) => {
    let far = 0;
    const end = values.length - (values.length % 6);
    for (let i = 0; i < end; i += tile.length) {
      const input = values.subarray(i, Math.min(i + tile.length, end));
      tile.set(input);
      far = Math.max(far, radius2(tile.byteOffset, input.length / 6, center.x, center.y, center.z));
    }
    if (end < values.length) {
      const x = values[end] - center.x,
        y = values[end + 1] - center.y,
        z = values[end + 2] - center.z;
      far = Math.max(far, x * x + y * y + z * z);
    }
    return far;
  });
}
