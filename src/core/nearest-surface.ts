import { Box3, Matrix3, Matrix4, Triangle, Vector3 } from 'three';
import { pointQuery } from './point-query';
import type { MeshBVH } from 'three-mesh-bvh';
import { readFace } from './surfaces';
import type { Part } from './types';

export interface IndexedSurface {
  part: Part;
  tree: MeshBVH;
  matrix: Matrix4;
  inverse: Matrix4;
  /** Restrict the query to original mesh triangles in this painted patch. */
  faces?: ReadonlySet<number>;
}

export interface SurfaceHit {
  owner: IndexedSurface;
  face: number;
  point: Vector3;
  normal: Vector3;
}

const local = new Vector3();
const normalMatrix = new Matrix3();
const worldTriangle = new Triangle();
const worldHit = new Vector3();

/** Squared distance to a world AABB enclosing the affine image of a local BVH box. */
function worldBoundsDistanceSquared(box: Box3, m: number[], px: number, py: number, pz: number) {
  const x = (box.min.x + box.max.x) / 2,
    hx = box.max.x - x;
  const y = (box.min.y + box.max.y) / 2,
    hy = box.max.y - y;
  const z = (box.min.z + box.max.z) / 2,
    hz = box.max.z - z;
  const dx = Math.max(
    0,
    Math.abs(px - (m[0] * x + m[4] * y + m[8] * z)) -
      (Math.abs(m[0]) * hx + Math.abs(m[4]) * hy + Math.abs(m[8]) * hz),
  );
  const dy = Math.max(
    0,
    Math.abs(py - (m[1] * x + m[5] * y + m[9] * z)) -
      (Math.abs(m[1]) * hx + Math.abs(m[5]) * hy + Math.abs(m[9]) * hz),
  );
  const dz = Math.max(
    0,
    Math.abs(pz - (m[2] * x + m[6] * y + m[10] * z)) -
      (Math.abs(m[2]) * hx + Math.abs(m[6]) * hy + Math.abs(m[10]) * hz),
  );
  return dx * dx + dy * dy + dz * dz;
}

/** Orthogonal transform axes make this exact even for a rotated, non-uniformly scaled box. */
function scaledBoundsDistanceSquared(
  box: Box3,
  point: Vector3,
  sx: number,
  sy: number,
  sz: number,
) {
  const dx = sx * Math.max(0, box.min.x - point.x, point.x - box.max.x);
  const dy = sy * Math.max(0, box.min.y - point.y, point.y - box.max.y);
  const dz = sz * Math.max(0, box.min.z - point.z, point.z - box.max.z);
  return dx * dx + dy * dy + dz * dz;
}

/** Nearest triangle in world millimeters, including on mirrored and nonuniformly scaled parts. */
export function nearestSurface(
  point: Vector3,
  neighbours: IndexedSurface[],
  range: number,
): SurfaceHit | null {
  const closest: { owner: IndexedSurface | null; face: number } = { owner: null, face: 0 };
  let bestSquared = range ** 2;
  const nearest = new Vector3();
  for (const n of neighbours) {
    const [sx, sy, sz] = n.part.scale.map(Math.abs);
    const [qx, qy, qz, qw] = n.part.quaternion;
    const unit = Math.abs(qx * qx + qy * qy + qz * qz + qw * qw - 1) < 1e-15;
    if (unit) local.copy(point).applyMatrix4(n.inverse);
    if (!n.faces && sx === sy && sx === sz && unit) {
      const hit = pointQuery(n.tree).closest(
        local,
        undefined,
        (Math.sqrt(bestSquared) + 1e-12) / sx,
      );
      if (!hit) continue;
      const world = hit.point.applyMatrix4(n.matrix);
      const distanceSquared = world.distanceToSquared(point);
      if (distanceSquared > bestSquared) continue;
      bestSquared = distanceSquared;
      closest.owner = n;
      closest.face = hit.faceIndex;
      nearest.copy(world);
      continue;
    }
    // For orthogonal axes, use distances along the scaled axes. For a more general affine
    // transform, bound with the enclosing world AABB and test exact triangle distances.
    const m = n.matrix.elements;
    const px = point.x - m[12],
      py = point.y - m[13],
      pz = point.z - m[14];
    n.tree.shapecast({
      boundsTraverseOrder: unit
        ? (box) => scaledBoundsDistanceSquared(box, local, sx, sy, sz)
        : (box) => worldBoundsDistanceSquared(box, m, px, py, pz),
      intersectsBounds: (_box, _leaf, score) => score! <= bestSquared + 1e-10,
      intersectsTriangle: (tri, index) => {
        if (n.faces && !n.faces.has(index)) return false;
        worldTriangle.a.copy(tri.a).applyMatrix4(n.matrix);
        worldTriangle.b.copy(tri.b).applyMatrix4(n.matrix);
        worldTriangle.c.copy(tri.c).applyMatrix4(n.matrix);
        worldTriangle.closestPointToPoint(point, worldHit);
        const distanceSquared = worldHit.distanceToSquared(point);
        if (distanceSquared <= bestSquared) {
          bestSquared = distanceSquared;
          closest.owner = n;
          closest.face = index;
          nearest.copy(worldHit);
        }
        return distanceSquared === 0;
      },
    });
  }
  const { owner, face } = closest;
  if (!owner) return null;
  const normal = readFace(owner.part.geometry, face, worldTriangle).getNormal(new Vector3());
  normal.applyMatrix3(normalMatrix.getNormalMatrix(owner.matrix)).normalize();
  return { owner, face, point: nearest, normal };
}
