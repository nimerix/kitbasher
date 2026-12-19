import { DoubleSide, Triangle, Vector3, type Ray } from 'three';
import { MeshBVH, type HitPointInfo } from 'three-mesh-bvh';
import { intersectsNodeBounds } from 'three-mesh-bvh/src/core/utils/intersectUtils.js';
import { packedVectors } from './mesh-arrays';

type Query = (point: Vector3, target?: HitPointInfo, range?: number) => HitPointInfo | null;
interface SurfaceHit extends HitPointInfo {
  normal: Vector3;
}

export interface SurfaceQuery {
  closest: Query;
  first: (ray: Ray, target: SurfaceHit) => SurfaceHit | null;
  winding: (ray: Ray) => number;
}

const cache = new WeakMap<MeshBVH, SurfaceQuery & { positions: Float32Array; index: unknown }>();

/** Repeated local-space queries on a single v1 tree. Read the live buffers
 * so refits take effect without copying triangles or materializing node boxes.
 * Equal bounds visit the left child first. Equal distances keep the first hit. */
function makeQuery(tree: MeshBVH, positions: Float32Array): SurfaceQuery | null {
  const data = MeshBVH.serialize(tree, { cloneBuffers: false });
  const { roots, index, indirectBuffer } = data;
  if (!('version' in data) || data.version !== 1 || roots.length !== 1 || !roots[0].byteLength)
    return null;
  const bounds = new Float32Array(roots[0]);
  const words = new Uint32Array(roots[0]);
  const triangle = new Triangle();
  const temp = new Vector3();
  const match = new Vector3();
  const read = (i: number) => {
    const face = indirectBuffer ? indirectBuffer[i] : i;
    const first = face * 3;
    triangle.a.fromArray(positions, (index ? index[first] : first) * 3);
    triangle.b.fromArray(positions, (index ? index[first + 1] : first + 1) * 3);
    triangle.c.fromArray(positions, (index ? index[first + 2] : first + 2) * 3);
    return face;
  };

  const score = (p: Vector3, node: number) => {
    const dx = Math.max(0, bounds[node] - p.x, p.x - bounds[node + 3]);
    const dy = Math.max(0, bounds[node + 1] - p.y, p.y - bounds[node + 4]);
    const dz = Math.max(0, bounds[node + 2] - p.z, p.z - bounds[node + 5]);
    return dx * dx + dy * dy + dz * dz;
  };
  // Traverse the nearer child immediately and save only viable siblings. Their
  // original lower bounds can prune them after a closer triangle has been found.
  const siblings: number[] = [];
  const scores: number[] = [];
  const closest: Query = (point, target, range = Infinity) => {
    let best = Infinity;
    let faceIndex = 0;
    const max = range * range;
    let length = 0;
    let node = 0;
    for (;;) {
      const data = words[node + 6];
      const flag = words[node + 7];
      if (flag < 0xffff0000) {
        const left = node + 8;
        const right = node + data * 8;
        const a = score(point, left);
        const b = score(point, right);
        const rightFirst = b < a;
        const limit = Math.min(best, max);
        if (Math.min(a, b) < limit) {
          const farther = Math.max(a, b);
          if (farther < limit) {
            siblings[length] = rightFirst ? left : right;
            scores[length++] = farther;
          }
          node = rightFirst ? right : left;
          continue;
        }
      } else {
        // The range clips the traversal. Like MeshBVH, evaluate each visited
        // leaf in full, including an unsplit root outside the range.
        const end = data + (flag & 0xffff);
        for (let i = data; i < end; i++) {
          const face = indirectBuffer ? indirectBuffer[i] : i;
          const corner = face * 3;
          if (index)
            nearestFace(
              point,
              positions,
              index[corner] * 3,
              index[corner + 1] * 3,
              index[corner + 2] * 3,
              temp,
            );
          else nearestFace(point, positions, corner * 3, corner * 3 + 3, corner * 3 + 6, temp);
          const distance = point.distanceToSquared(temp);
          if (distance < best) {
            best = distance;
            faceIndex = face;
            match.copy(temp);
          }
        }
      }
      while (length && scores[length - 1] >= best) length--;
      if (!length) break;
      node = siblings[--length];
    }
    if (best === Infinity) return null;
    const distance = Math.sqrt(best);
    if (!target) return { point: match.clone(), distance, faceIndex };
    target.point.copy(match);
    target.distance = distance;
    target.faceIndex = faceIndex;
    return target;
  };

  // Contact probes only use the face normal and local point. Counting signed
  // crossings needs no intersection objects, shading normals, UVs or barycentrics.
  const normal = new Vector3();
  let crossings = 0;
  const trace = (node: number, ray: Ray, hit: SurfaceHit | null) => {
    if (!intersectsNodeBounds(node, bounds, ray, 0, Infinity)) return;
    const start = words[node + 6];
    const flag = words[node + 7];
    if (flag < 0xffff0000) {
      const left = node + 8;
      const right = node + start * 8;
      // First-hit ties are resolved by the direction along the split axis.
      const forward = !hit || ray.direction.getComponent(flag) >= 0;
      const second = forward ? right : left;
      const previous = hit?.distance;
      trace(forward ? left : right, ray, hit);
      if (hit && hit.distance !== previous) {
        const at = hit.point.getComponent(flag);
        if (forward ? at <= bounds[second + flag] : at >= bounds[second + flag + 3]) return;
      }
      trace(second, ray, hit);
      return;
    }
    const end = start + (flag & 0xffff);
    for (let i = start; i < end; i++) {
      const face = read(i);
      if (!ray.intersectTriangle(triangle.a, triangle.b, triangle.c, false, temp)) continue;
      if (!hit) {
        crossings += Math.sign(triangle.getNormal(normal).dot(ray.direction));
        continue;
      }
      const distance = ray.origin.distanceTo(temp);
      if (distance < hit.distance) {
        hit.point.copy(temp);
        hit.faceIndex = face;
        hit.distance = distance;
        triangle.getNormal(hit.normal);
      }
    }
  };
  return {
    closest,
    first(ray, target) {
      target.distance = Infinity;
      trace(0, ray, target);
      return target.distance === Infinity ? null : target;
    },
    winding(ray) {
      crossings = 0;
      trace(0, ray, null);
      return crossings;
    },
  };
}

export function pointQuery(tree: MeshBVH): SurfaceQuery {
  const { geometry } = tree;
  const positions = packedVectors(geometry, 'position');
  const index = geometry.index;
  if (positions && (!index || (index.itemSize === 1 && !index.normalized))) {
    const entry = cache.get(tree);
    if (entry?.positions === positions && entry.index === index?.array) return entry;
    const query = makeQuery(tree, positions);
    if (query) {
      const entry = { positions, index: index?.array, ...query };
      cache.set(tree, entry);
      return entry;
    }
  }
  return {
    closest: (point, target, range) => tree.closestPointToPoint(point, target, 0, range),
    first(ray, target) {
      const hit = tree.raycastFirst(ray, DoubleSide);
      if (!hit) return null;
      target.point.copy(hit.point);
      target.normal.copy(hit.face!.normal);
      target.faceIndex = hit.faceIndex!;
      target.distance = hit.distance;
      return target;
    },
    winding(ray) {
      let winding = 0;
      for (const hit of tree.raycast(ray, DoubleSide))
        winding += Math.sign(hit.face!.normal.dot(ray.direction));
      return winding;
    },
  };
}

/** Ericson's triangle regions, evaluated directly in packed coordinates. Keep
 * Three's region order (including a collapsed AB) and rounding at shared edges. */
function nearestFace(
  p: Vector3,
  positions: Float32Array,
  a: number,
  b: number,
  c: number,
  out: Vector3,
) {
  const ax = positions[a],
    ay = positions[a + 1],
    az = positions[a + 2];
  const bx = positions[b],
    by = positions[b + 1],
    bz = positions[b + 2];
  const cx = positions[c],
    cy = positions[c + 1],
    cz = positions[c + 2];
  const ux = bx - ax,
    uy = by - ay,
    uz = bz - az;
  const vx = cx - ax,
    vy = cy - ay,
    vz = cz - az;
  const d1 = ux * (p.x - ax) + uy * (p.y - ay) + uz * (p.z - az);
  const d2 = vx * (p.x - ax) + vy * (p.y - ay) + vz * (p.z - az);
  if (d1 <= 0 && d2 <= 0) return out.set(ax, ay, az);
  const d3 = ux * (p.x - bx) + uy * (p.y - by) + uz * (p.z - bz);
  const d4 = vx * (p.x - bx) + vy * (p.y - by) + vz * (p.z - bz);
  if (d3 >= 0 && d4 <= d3) return out.set(bx, by, bz);
  const wc = d1 * d4 - d3 * d2;
  if (wc <= 0 && d1 >= 0 && d3 <= 0 && d1 - d3 > 0) {
    const t = d1 / (d1 - d3);
    return out.set(ax + ux * t, ay + uy * t, az + uz * t);
  }
  const d5 = ux * (p.x - cx) + uy * (p.y - cy) + uz * (p.z - cz);
  const d6 = vx * (p.x - cx) + vy * (p.y - cy) + vz * (p.z - cz);
  if (d6 >= 0 && d5 <= d6) return out.set(cx, cy, cz);
  const wb = d5 * d2 - d1 * d6;
  if (wb <= 0 && d2 >= 0 && d6 <= 0) {
    const t = d2 / (d2 - d6);
    return out.set(ax + vx * t, ay + vy * t, az + vz * t);
  }
  const wa = d3 * d6 - d5 * d4;
  if (wa <= 0 && d4 >= d3 && d5 >= d6) {
    const t = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return out.set(bx + (cx - bx) * t, by + (cy - by) * t, bz + (cz - bz) * t);
  }
  const inverse = 1 / (wa + wb + wc);
  const s = wb * inverse,
    t = wc * inverse;
  return out.set(ax + ux * s + vx * t, ay + uy * s + vy * t, az + uz * s + vz * t);
}
