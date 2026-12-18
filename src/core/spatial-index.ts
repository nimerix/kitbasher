import { Box3, BufferAttribute, type BufferGeometry } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { directAttribute } from './mesh-arrays';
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

/** Large indexed refits share vertices. For independent corners the
 * extra copy of every position costs as much as the scalar walk. */
function refitIndexed(
  root: ArrayBufferLike,
  order: Uint16Array | Uint32Array,
  positions: Float32Array,
  index: Uint16Array | Uint32Array,
) {
  const faces = order.length;
  if (faces < 40_000 || index.length !== faces * 3 || positions.length % 3) return false;
  const nodes = root.byteLength / bytesPerNode;
  const orderAt = page + root.byteLength;
  const indexAt = orderAt + 4 * faces;
  const pointsAt = indexAt + 4 * index.length;
  // One extra lane for the last XYZ load, then one changed flag per node.
  const flagsAt = pointsAt + positions.byteLength + 4;
  const job = createKernel(flagsAt - page + nodes);
  if (!job) return false;
  const { buffer } = job;
  const data = new Uint8Array(buffer, page, root.byteLength);
  data.set(new Uint8Array(root));
  new Uint32Array(buffer, orderAt, faces).set(order);
  new Uint32Array(buffer, indexAt, index.length).set(index);
  new Float32Array(buffer, pointsAt, positions.length).set(positions);
  const refit = job.exports.refit as (...args: number[]) => number;
  if (!refit(page, nodes, orderAt, faces, indexAt, pointsAt, positions.length / 3, flagsAt))
    return false;
  new Uint8Array(root).set(data);
  return true;
}

/** Refit an unchanged triangle layout in three-mesh-bvh's version 1 format.
 * Parents precede both children, so a reverse pass can merge each changed
 * pair once. Keep all node IDs, face order and the existing buffers intact. */
export function refitSpatialIndex(tree: MeshBVH) {
  const { geometry } = tree;
  const position = geometry.getAttribute('position');
  const index = geometry.index?.array;
  if (
    !tree.indirect ||
    (index?.length ?? position.count) < 4096 * 3 ||
    !directAttribute(position) ||
    position.itemSize !== 3 ||
    !(position.array instanceof Float32Array || position.array instanceof Float64Array)
  )
    return tree.refit();

  const data = MeshBVH.serialize(tree, { cloneBuffers: false });
  const { roots, indirectBuffer: order } = data;
  if (
    !order ||
    !('version' in data) ||
    data.version !== 1 ||
    roots.length !== 1 ||
    !roots[0].byteLength ||
    roots[0].byteLength % bytesPerNode
  )
    return tree.refit();

  const points = position.array;
  if (
    points instanceof Float32Array &&
    (index instanceof Uint32Array || index instanceof Uint16Array) &&
    refitIndexed(roots[0], order, points, index)
  )
    return;
  const bounds = new Float32Array(roots[0]),
    words = new Uint32Array(roots[0]);
  const changed = new Uint8Array(bounds.length / 8);
  for (let at = bounds.length - 8; at >= 0; at -= 8) {
    const tag = words[at + 7],
      offset = words[at + 6];
    if (tag < 0xffff0000) {
      const left = at + 8,
        right = at + 8 * offset;
      if (!changed[left / 8] && !changed[right / 8]) continue;
      for (let k = 0; k < 3; k++) {
        const a = bounds[left + k],
          b = bounds[right + k],
          c = bounds[left + k + 3],
          d = bounds[right + k + 3];
        bounds[at + k] = a < b ? a : b;
        bounds[at + k + 3] = c > d ? c : d;
      }
    } else {
      let x0 = Infinity,
        y0 = Infinity,
        z0 = Infinity,
        x1 = -Infinity,
        y1 = -Infinity,
        z1 = -Infinity;
      const end = offset + (tag & 0xffff);
      for (let f = offset; f < end; f++) {
        const t = 3 * order[f];
        const a = index ? 3 * index[t] : t * 3;
        const b = index ? 3 * index[t + 1] : a + 3;
        const c = index ? 3 * index[t + 2] : a + 6;
        x0 = Math.min(x0, points[a], points[b], points[c]);
        x1 = Math.max(x1, points[a], points[b], points[c]);
        y0 = Math.min(y0, points[a + 1], points[b + 1], points[c + 1]);
        y1 = Math.max(y1, points[a + 1], points[b + 1], points[c + 1]);
        z0 = Math.min(z0, points[a + 2], points[b + 2], points[c + 2]);
        z1 = Math.max(z1, points[a + 2], points[b + 2], points[c + 2]);
      }
      if (sameBounds(bounds, at, x0, y0, z0, x1, y1, z1)) continue;
      // The library keeps the sign of the first zero and skips NaN.
      // Only changed leaves with such an extremum need the ordered walk.
      if (!x0 || !y0 || !z0 || !x1 || !y1 || !z1) {
        x0 = y0 = z0 = Infinity;
        x1 = y1 = z1 = -Infinity;
        for (let f = offset; f < end; f++) {
          const t = 3 * order[f];
          for (let j = t; j < t + 3; j++) {
            const v = index ? index[j] * 3 : j * 3;
            const x = points[v],
              y = points[v + 1],
              z = points[v + 2];
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
            if (z < z0) z0 = z;
            if (z > z1) z1 = z;
          }
        }
        if (sameBounds(bounds, at, x0, y0, z0, x1, y1, z1)) continue;
      }
      bounds[at] = x0;
      bounds[at + 1] = y0;
      bounds[at + 2] = z0;
      bounds[at + 3] = x1;
      bounds[at + 4] = y1;
      bounds[at + 5] = z1;
    }
    changed[at / 8] = 1;
  }
}

function sameBounds(
  bounds: Float32Array,
  at: number,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
) {
  return (
    bounds[at] === x0 &&
    bounds[at + 1] === y0 &&
    bounds[at + 2] === z0 &&
    bounds[at + 3] === x1 &&
    bounds[at + 4] === y1 &&
    bounds[at + 5] === z1
  );
}
