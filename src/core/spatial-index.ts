import { Box3, BufferAttribute, type BufferGeometry } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { kernelFactory, page } from './geometry-kernel';
import binary from './spatial-wasm';

// Dense index builds belong off the render thread, including before the first grab in VR.
export const workerIndexTriangles = 100_000;
export const spatialIndexOptions = { indirect: true, targetLeafSize: 10 } as const;

const createKernel = kernelFactory(binary);
const bytesPerNode = 32;

interface IndexOptions {
  targetLeafSize?: number;
  onProgress?: (fraction: number) => void;
  setBoundingBox?: boolean;
}

function completeMesh(geometry: BufferGeometry, corners: number) {
  if (geometry.drawRange.start !== 0 || geometry.drawRange.count < corners) return false;
  if (!geometry.groups.length) return true;
  let next = 0;
  for (const group of geometry.groups) {
    if (group.start !== next || group.count % 3 || group.count < 0) return false;
    next += group.count;
  }
  return next === corners;
}

/** Pack the midpoint tree consumed by three-mesh-bvh 0.9.18. The kernel
 * partitions centroid records with their original face IDs, so it never
 * needs the position or index buffers and cannot reorder the source mesh. */
function packedIndex(geometry: BufferGeometry, leaf: number) {
  const position = geometry.getAttribute('position');
  const index = geometry.index?.array;
  const corners = index?.length ?? position.count;
  const count = corners / 3;
  if (
    count < 4096 ||
    !Number.isInteger(count) ||
    !Number.isInteger(leaf) ||
    leaf < 3 ||
    leaf > 32 ||
    !(position instanceof BufferAttribute) ||
    position.itemSize !== 3 ||
    position.normalized ||
    !(position.array instanceof Float32Array || position.array instanceof Float64Array) ||
    !completeMesh(geometry, corners)
  )
    return null;

  // Two nodes per leaf at half occupancy. Very uneven trees can outgrow
  // the estimate. The kernel then returns zero and the general builder runs.
  const capacity = Math.ceil((4 * count) / leaf);
  const kernel = createKernel(count * 28 + capacity * bytesPerNode);
  if (!kernel) return null;
  const { buffer } = kernel;
  const centers = new Float32Array(buffer, page, count * 4);
  const ids = new Uint32Array(buffer, page, count * 4);
  const radii = new Float32Array(buffer, page + centers.byteLength, count * 3);
  const output = radii.byteOffset + radii.byteLength;
  const points = position.array;
  for (let i = 0; i < count; i++) {
    const a = index ? index[i * 3] * 3 : i * 9;
    const b = index ? index[i * 3 + 1] * 3 : a + 3;
    const c = index ? index[i * 3 + 2] * 3 : a + 6;
    for (let d = 0; d < 3; d++) {
      const x = points[a + d],
        y = points[b + d],
        z = points[c + d];
      const low = Math.min(x, y, z);
      const half = (Math.max(x, y, z) - low) * 0.5;
      // Match the library's conservative expansion before Float32 rounding.
      centers[4 * i + d] = low + half;
      radii[3 * i + d] = half + (Math.abs(low) + half) * 2 ** -24;
      if (!Number.isFinite(centers[4 * i + d] + radii[3 * i + d])) return null;
    }
    ids[4 * i + 3] = i;
  }
  const build = kernel.exports.build as (...args: number[]) => number;
  const nodes = build(page, radii.byteOffset, output, count, capacity, leaf);
  if (!nodes) return null;
  const indirectBuffer = count > 65536 ? new Uint32Array(count) : new Uint16Array(count);
  for (let i = 0; i < count; i++) indirectBuffer[i] = ids[4 * i + 3];
  const root = buffer.slice(output, output + nodes * bytesPerNode);
  return { version: 1, roots: [root], indirectBuffer, index: null };
}

/** Indirect midpoint trees only. Partial draws and unusual attributes stay
 * with the library, as do platforms without WebAssembly SIMD. */
export function buildSpatialIndex(geometry: BufferGeometry, options: IndexOptions = {}) {
  const data = packedIndex(geometry, options.targetLeafSize ?? spatialIndexOptions.targetLeafSize);
  if (!data) return new MeshBVH(geometry, { ...spatialIndexOptions, ...options });
  const tree = MeshBVH.deserialize(data, geometry, { setIndex: false });
  if (!geometry.boundingBox && options.setBoundingBox !== false)
    geometry.boundingBox = tree.getBoundingBox(new Box3());
  options.onProgress?.(1);
  return tree;
}
