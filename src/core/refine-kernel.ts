import type { VertexNormals } from './refine-curvature';
import type { RefineMesh, RefineTopology } from './refine-mesh';
import binary from './refine-wasm';

const page = 65536;
const maxBytes = 128 * 1024 * 1024;
let compiled: WebAssembly.Module | undefined;

/** Share only the compiled code. Release each job's private memory with the job. */
function createKernel(bytes: number) {
  // Page zero holds the kernel stack. The build checks that it fits.
  if (bytes + page > maxBytes || typeof WebAssembly === 'undefined') return null;
  try {
    if (!compiled) {
      const source = atob(binary);
      compiled = new WebAssembly.Module(Uint8Array.from(source, (c) => c.charCodeAt(0)));
    }
    const memory = new WebAssembly.Memory({ initial: 1 + Math.ceil(bytes / page) });
    const instance = new WebAssembly.Instance(compiled, { env: { memory } });
    return { buffer: memory.buffer, exports: instance.exports };
  } catch {
    // Content policy or memory pressure can preclude WebAssembly.
    return null;
  }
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
  let offset = page + out.byteLength;
  const copy = (array: ArrayBufferView) => {
    const address = offset;
    new Uint8Array(buffer, offset, array.byteLength).set(
      new Uint8Array(array.buffer, array.byteOffset, array.byteLength),
    );
    offset += array.byteLength;
    return address;
  };
  for (let i = 0; i < count; i++) if (neighbourStart[i] !== neighbourStart[i + 1]) normals.of(i);
  const points = copy(position),
    directions = copy(n),
    starts = copy(neighbourStart),
    links = copy(neighbours);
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
