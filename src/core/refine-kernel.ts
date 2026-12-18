import { kernelFactory, page } from './geometry-kernel';
import type { VertexNormals } from './refine-curvature';
import type { RefineMesh, RefineTopology } from './refine-mesh';
import binary from './refine-wasm';

const createKernel = kernelFactory(binary);

function copyArrays(buffer: ArrayBuffer, offset: number, arrays: ArrayBufferView[]) {
  const addresses = arrays.map((array) => {
    const address = offset;
    new Uint8Array(buffer, offset, array.byteLength).set(
      new Uint8Array(array.buffer, array.byteOffset, array.byteLength),
    );
    offset += array.byteLength;
    return address;
  });
  addresses.push(offset);
  return addresses;
}

/** The normal and position snapshots stay fixed until every sharpen displacement is known. */
export function sharpenKernel(
  position: Float64Array,
  normal: Float64Array,
  start: Uint32Array,
  neighbours: Uint32Array,
  radius2: number,
  rings: number,
  strength: number,
  limit: number,
) {
  const count = start.length - 1;
  if (count < 4096) return null;
  const arrays = [position, normal, start, neighbours];
  const kernel = createKernel(arrays.reduce((bytes, a) => bytes + a.byteLength, count * 8));
  if (!kernel) return null;
  const [p, n, offsets, links, queue] = copyArrays(kernel.buffer, page, arrays);
  const stamps = queue + count * 4;
  const sharpen = kernel.exports.sharpen as (...params: number[]) => number;
  return (v: number) =>
    sharpen(v, radius2, rings, strength, limit, p, n, offsets, links, queue, stamps);
}

/** Use the compiled inner loop only for meshes large enough to amortize copying. */
export function curvatureKernel(
  mesh: RefineMesh,
  topology: RefineTopology,
  normals: VertexNormals,
) {
  const count = mesh.weldedCount;
  if (count < 4096) return null;
  const { neighbourStart, neighbours } = topology;
  const position = mesh.position.subarray(0, count * 3);
  const n = normals.normals;
  const bytes =
    56 +
    position.byteLength +
    n.byteLength +
    neighbourStart.byteLength +
    neighbours.byteLength +
    count * 8;
  const kernel = createKernel(bytes);
  if (!kernel) return null;
  const { buffer } = kernel;
  const ring = kernel.exports.ring as (...params: number[]) => void;
  const out = new Float64Array(buffer, page, 7);
  for (let i = 0; i < count; i++) if (neighbourStart[i] !== neighbourStart[i + 1]) normals.of(i);
  const [points, directions, starts, links, offset] = copyArrays(buffer, page + out.byteLength, [
    position,
    n,
    neighbourStart,
    neighbours,
  ]);
  // Each vertex can be enqueued at most once per ring. The stamp array
  // starts at zero. Give repeated visits to the same vertex independent marks.
  let mark = 0;
  const queue = offset,
    stamps = queue + count * 4;
  return (
    v: number,
    limit: number,
    ex: number,
    ey: number,
    ez: number,
    fx: number,
    fy: number,
    fz: number,
  ) => {
    ring(
      v,
      ++mark,
      limit,
      ex,
      ey,
      ez,
      fx,
      fy,
      fz,
      points,
      directions,
      starts,
      links,
      queue,
      stamps,
      out.byteOffset,
    );
    return out;
  };
}

/**
 * The local smoothing graph is built directly in the kernel's memory.
 * Each anchor has at most one queue entry per local vertex and each
 * gathered vertex is returned once, in first-discovery order.
 */
export function smoothingKernel(count: number, edges: number, radius: number) {
  if (count < 4096) return null;
  const kernel = createKernel(12 * edges + 22 * count + 4);
  if (!kernel) return null;
  const { buffer } = kernel;
  const gather = kernel.exports.gather as (...params: number[]) => number;
  const length = new Float64Array(buffer, page, edges);
  const distance = new Float64Array(buffer, page + length.byteLength, count).fill(radius);
  const neighbours = new Uint32Array(buffer, distance.byteOffset + distance.byteLength, edges);
  const start = new Uint32Array(buffer, neighbours.byteOffset + neighbours.byteLength, count + 1);
  const gathered = new Uint32Array(buffer, start.byteOffset + start.byteLength, count);
  const queue = gathered.byteOffset + gathered.byteLength;
  const barrier = new Uint8Array(buffer, queue + count * 4, count);
  const queued = barrier.byteOffset + barrier.byteLength;
  return {
    length,
    distance,
    neighbours,
    start,
    gathered,
    barrier,
    search(v: number) {
      return gather(
        v,
        radius,
        count,
        start.byteOffset,
        neighbours.byteOffset,
        length.byteOffset,
        barrier.byteOffset,
        queue,
        queued,
        distance.byteOffset,
        gathered.byteOffset,
      );
    },
  };
}
