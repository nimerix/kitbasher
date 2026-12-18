import { Triangle, Vector3 } from 'three';
import { MeshBVH, type HitPointInfo } from 'three-mesh-bvh';
import { packedVectors } from './mesh-arrays';

type Query = (point: Vector3, target?: HitPointInfo, range?: number) => HitPointInfo | null;
const cache = new WeakMap<
  MeshBVH,
  {
    positions: Float32Array;
    index: unknown;
    closest: Query;
  }
>();

/** Repeated local-space queries on a single v1 tree. Read the live buffers
 * so refits take effect without copying triangles or materializing node boxes.
 * Equal bounds visit the left child first. Equal distances keep the first hit. */
function makeQuery(tree: MeshBVH, positions: Float32Array): Query | null {
  const data = MeshBVH.serialize(tree, { cloneBuffers: false });
  const { roots, index, indirectBuffer } = data;
  if (!('version' in data) || data.version !== 1 || roots.length !== 1 || !roots[0].byteLength)
    return null;
  const bounds = new Float32Array(roots[0]);
  const words = new Uint32Array(roots[0]);
  const triangle = new Triangle();
  const temp = new Vector3();
  const match = new Vector3();
  let best = Infinity;
  let faceIndex = 0;

  const score = (p: Vector3, node: number) => {
    const dx = Math.max(0, bounds[node] - p.x, p.x - bounds[node + 3]);
    const dy = Math.max(0, bounds[node + 1] - p.y, p.y - bounds[node + 4]);
    const dz = Math.max(0, bounds[node + 2] - p.z, p.z - bounds[node + 5]);
    return dx * dx + dy * dy + dz * dz;
  };
  const visit = (node: number, point: Vector3, max: number) => {
    const data = words[node + 6];
    const flag = words[node + 7];
    if (flag < 0xffff0000) {
      const left = node + 8;
      const right = node + data * 8;
      const a = score(point, left);
      const b = score(point, right);
      if (b < a) {
        if (b < best && b < max) visit(right, point, max);
        if (a < best && a < max) visit(left, point, max);
      } else {
        if (a < best && a < max) visit(left, point, max);
        if (b < best && b < max) visit(right, point, max);
      }
      return;
    }
    // The range clips the traversal. Like MeshBVH, evaluate each visited
    // leaf in full, including an unsplit root outside the range.
    const end = data + (flag & 0xffff);
    for (let i = data; i < end; i++) {
      const face = indirectBuffer ? indirectBuffer[i] : i;
      const first = face * 3;
      triangle.a.fromArray(positions, (index ? index[first] : first) * 3);
      triangle.b.fromArray(positions, (index ? index[first + 1] : first + 1) * 3);
      triangle.c.fromArray(positions, (index ? index[first + 2] : first + 2) * 3);
      triangle.closestPointToPoint(point, temp);
      const distance = point.distanceToSquared(temp);
      if (distance < best) {
        best = distance;
        faceIndex = face;
        match.copy(temp);
      }
    }
  };
  return (point, target, range = Infinity) => {
    best = Infinity;
    visit(0, point, range * range);
    if (best === Infinity) return null;
    const distance = Math.sqrt(best);
    if (!target) return { point: match.clone(), distance, faceIndex };
    target.point.copy(match);
    target.distance = distance;
    target.faceIndex = faceIndex;
    return target;
  };
}

export function pointQuery(tree: MeshBVH): { closest: Query } {
  const { geometry } = tree;
  const positions = packedVectors(geometry, 'position');
  const index = geometry.index;
  if (positions && (!index || (index.itemSize === 1 && !index.normalized))) {
    const entry = cache.get(tree);
    if (entry?.positions === positions && entry.index === index?.array) return entry;
    const closest = makeQuery(tree, positions);
    if (closest) {
      const entry = { positions, index: index?.array, closest };
      cache.set(tree, entry);
      return entry;
    }
  }
  return { closest: (point, target, range) => tree.closestPointToPoint(point, target, 0, range) };
}
