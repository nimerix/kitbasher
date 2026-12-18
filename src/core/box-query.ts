import type { Box3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';

type Visit = (face: number) => boolean;

/** Visit face IDs in shapecast order. A fold check can reject neighbours
 * by index before reading any coordinates. The visitor can stop on a hit. */
export function boxQuery(tree: MeshBVH) {
  const data = MeshBVH.serialize(tree, { cloneBuffers: false });
  const { roots, indirectBuffer } = data;
  if (!('version' in data) || data.version !== 1 || roots.length !== 1 || !roots[0].byteLength)
    return (box: Box3, visit: Visit) =>
      tree.shapecast({
        intersectsBounds: (bounds) => bounds.intersectsBox(box),
        intersectsRange(offset, count) {
          for (let i = offset; i < offset + count; i++)
            if (visit(tree.resolveTriangleIndex(i))) return true;
          return false;
        },
      });

  // Version 1 stores six bounds, the face offset or relative right child,
  // and a leaf flag with the face count. Refit updates the same buffer.
  const bounds = new Float32Array(roots[0]);
  const words = new Uint32Array(roots[0]);
  const intersects = (box: Box3, node: number) =>
    bounds[node] <= box.max.x &&
    bounds[node + 3] >= box.min.x &&
    bounds[node + 1] <= box.max.y &&
    bounds[node + 4] >= box.min.y &&
    bounds[node + 2] <= box.max.z &&
    bounds[node + 5] >= box.min.z;
  function walk(node: number, box: Box3, visit: Visit): boolean {
    const word = words[node + 6],
      tag = words[node + 7];
    if (tag >= 0xffff0000) {
      const end = word + (tag & 0xffff);
      for (let i = word; i < end; i++)
        if (visit(indirectBuffer ? indirectBuffer[i] : i)) return true;
      return false;
    }
    const left = node + 8,
      right = node + word * 8;
    return (
      (intersects(box, left) && walk(left, box, visit)) ||
      (intersects(box, right) && walk(right, box, visit))
    );
  }
  // As in shapecast, a leaf at the root always goes to the visitor.
  return (box: Box3, visit: Visit) => walk(0, box, visit);
}
