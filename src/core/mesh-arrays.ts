import { Box3, BufferAttribute, BufferGeometry, Sphere, Vector3 } from 'three';
import { extentsKernel, indexedNormals, radiusKernel } from './topology-kernel';

/** True when reading the backing array gives exactly the public component values. */
export function directAttribute(attribute: unknown): attribute is BufferAttribute {
  return (
    attribute instanceof BufferAttribute &&
    !attribute.normalized &&
    Number.isInteger(attribute.count) &&
    attribute.count * attribute.itemSize === attribute.array.length &&
    attribute.getX === BufferAttribute.prototype.getX &&
    attribute.getY === BufferAttribute.prototype.getY &&
    attribute.getZ === BufferAttribute.prototype.getZ &&
    attribute.getW === BufferAttribute.prototype.getW &&
    attribute.getComponent === BufferAttribute.prototype.getComponent
  );
}

/** Only bypass Three's attribute accessors for tightly packed XYZ floats. */
export function packedVectors(geometry: BufferGeometry, name: string) {
  const attribute = geometry.getAttribute(name);
  if (
    directAttribute(attribute) &&
    attribute.itemSize === 3 &&
    attribute.array instanceof Float32Array
  )
    return attribute.array;
}

/** Reuse prepared bounds. Three handles morph targets, custom geometry,
 * nonstandard attributes and diagnostics for invalid coordinates. */
export function meshBox(geometry: BufferGeometry) {
  if (geometry.boundingBox) return geometry.boundingBox;
  if (
    !geometry.morphAttributes?.position &&
    geometry.computeBoundingBox === BufferGeometry.prototype.computeBoundingBox
  ) {
    const points = packedVectors(geometry, 'position');
    if (points) {
      const box = positionBounds(points);
      if (!Number.isNaN(box.min.lengthSq())) {
        geometry.boundingBox = box;
        return box;
      }
    }
  }
  geometry.computeBoundingBox();
  return geometry.boundingBox!;
}

export function finiteVectors(values: ArrayLike<number>) {
  if (values instanceof Float32Array) {
    // SIMD minima and maxima propagate NaN and retain infinite extrema.
    const limits = extentsKernel(values);
    if (limits) return limits.every(Number.isFinite);
    // Three finite float32s cannot overflow a JS number when added.
    for (let i = 0; i < values.length; i += 3)
      if (!Number.isFinite(values[i] + values[i + 1] + values[i + 2])) return false;
    return true;
  }
  for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i])) return false;
  return true;
}

/** Preserve Three's handling of signed zero and non-finite components. */
export function positionBounds(values: Float32Array) {
  const result = extentsKernel(values);
  if (result) return new Box3(new Vector3().fromArray(result), new Vector3().fromArray(result, 3));
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (let i = 0; i < values.length; i += 3) {
    const x = values[i],
      y = values[i + 1],
      z = values[i + 2];
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }
  return new Box3(new Vector3(minX, minY, minZ), new Vector3(maxX, maxY, maxZ));
}

/** Three squares the radius to reject rays and points. Don't round a corner out of the sphere. */
export function enclosingRadius(radiusSquared: number) {
  const radius = Math.sqrt(radiusSquared);
  return radius * radius < radiusSquared ? radius * (1 + Number.EPSILON) : radius;
}

/** Center nonstandard attributes through Three's accessors and keep its updated bounds. */
export function centerWithThree(geometry: BufferGeometry) {
  geometry.computeBoundingBox();
  const center = geometry.boundingBox!.getCenter(new Vector3());
  geometry.translate(-center.x, -center.y, -center.z);
  // Translation remeasures an existing sphere. Three has already taken the square root.
  if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  geometry.boundingSphere!.radius *= 1 + Number.EPSILON;
  return center;
}

/** Use the farthest point from the box center. A packed list can omit duplicate positions. */
export function setMeshBounds(
  geometry: BufferGeometry,
  values = packedVectors(geometry, 'position'),
  box?: Box3,
) {
  if (!values) {
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    // Three has already taken the square root, so allow for downward rounding.
    geometry.boundingSphere!.radius *= 1 + Number.EPSILON;
    return;
  }
  box ??= positionBounds(values);
  const center = box.getCenter(new Vector3());
  let radiusSquared = radiusKernel(values, center);
  if (radiusSquared === null) {
    radiusSquared = 0;
    for (let i = 0; i < values.length; i += 3) {
      const x = values[i] - center.x,
        y = values[i + 1] - center.y,
        z = values[i + 2] - center.z;
      radiusSquared = Math.max(radiusSquared, x * x + y * y + z * z);
    }
  }
  geometry.boundingBox = box;
  geometry.boundingSphere = new Sphere(center, enclosingRadius(radiusSquared));
}

export function flatNormals(positions: Float32Array, normals: Float32Array) {
  // Every triangle stands alone, so each gets its own normal on all three corners.
  for (let at = 0; at < positions.length; at += 9) {
    const ax = positions[at] - positions[at + 3],
      ay = positions[at + 1] - positions[at + 4],
      az = positions[at + 2] - positions[at + 5];
    const cx = positions[at + 6] - positions[at + 3],
      cy = positions[at + 7] - positions[at + 4],
      cz = positions[at + 8] - positions[at + 5];
    const x = Math.fround(cy * az - cz * ay),
      y = Math.fround(cz * ax - cx * az),
      z = Math.fround(cx * ay - cy * ax);
    const scale = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    normals[at] = normals[at + 3] = normals[at + 6] = x * scale;
    normals[at + 1] = normals[at + 4] = normals[at + 7] = y * scale;
    normals[at + 2] = normals[at + 5] = normals[at + 8] = z * scale;
  }
}

/**
 * The normals a mesh saved without any is given. These are the ones three.js computes, to the
 * last bit, but its own pass over a dense mesh with an index holds the page for seconds.
 */
export function computedNormals(
  positions: Float32Array,
  indices?: ArrayLike<number>,
  limit = positions.length,
) {
  // With a lower `limit`, only the vertices before it are computed, from every triangle on them.
  const normals = new Float32Array(limit);
  if (!indices) {
    flatNormals(positions.subarray(0, limit), normals);
    return normals;
  }
  if (indexedNormals(positions, indices, normals)) return normals;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3,
      b = indices[i + 1] * 3,
      c = indices[i + 2] * 3;
    const hasA = a < limit,
      hasB = b < limit,
      hasC = c < limit;
    if (!hasA && !hasB && !hasC) continue;
    const ax = positions[a] - positions[b],
      ay = positions[a + 1] - positions[b + 1],
      az = positions[a + 2] - positions[b + 2];
    const cx = positions[c] - positions[b],
      cy = positions[c + 1] - positions[b + 1],
      cz = positions[c + 2] - positions[b + 2];
    const x = cy * az - cz * ay,
      y = cz * ax - cx * az,
      z = cx * ay - cy * ax;
    // Every sum is taken before any is stored, so a triangle naming a vertex twice adds once.
    const bx = hasB ? normals[b] + x : 0,
      by = hasB ? normals[b + 1] + y : 0,
      bz = hasB ? normals[b + 2] + z : 0;
    const sx = hasC ? normals[c] + x : 0,
      sy = hasC ? normals[c + 1] + y : 0,
      sz = hasC ? normals[c + 2] + z : 0;
    if (hasA) {
      normals[a] += x;
      normals[a + 1] += y;
      normals[a + 2] += z;
    }
    if (hasB) {
      normals[b] = bx;
      normals[b + 1] = by;
      normals[b + 2] = bz;
    }
    if (hasC) {
      normals[c] = sx;
      normals[c + 1] = sy;
      normals[c + 2] = sz;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const x = normals[i],
      y = normals[i + 1],
      z = normals[i + 2];
    const scale = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    normals[i] = x * scale;
    normals[i + 1] = y * scale;
    normals[i + 2] = z * scale;
  }
  return normals;
}
