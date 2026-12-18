import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  Euler,
  Matrix3,
  Matrix4,
  Quaternion,
  Vector3,
} from 'three';
import { Matrix, SingularValueDecomposition } from 'ml-matrix';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { indicesInRange } from './topology-kernel';
import {
  computedNormals,
  directAttribute,
  finiteVectors,
  packedVectors,
  positionBounds,
  setMeshBounds,
} from './mesh-arrays';
import type {
  AssemblyOperation,
  BinaryGeometry,
  Part,
  Quat,
  SerializedGeometry,
  SurfacePoint,
  Vec3,
} from './types';

/** randomUUID needs a secure context; plain-HTTP LAN hosts still offer getRandomValues. */
export const uid = () =>
  crypto.randomUUID?.() ??
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
export const radians = (value: number) => (value * Math.PI) / 180;
export const degrees = (value: number) => (value * 180) / Math.PI;
export const vec = (value: Vec3) => new Vector3(...value);
export const quat = (value: Quat) => new Quaternion(...value);
export const partMatrix = (part: Pick<Part, 'position' | 'quaternion' | 'scale'>) =>
  new Matrix4().compose(vec(part.position), quat(part.quaternion), vec(part.scale));

export function transformFromMatrix<T extends Pick<Part, 'position' | 'quaternion' | 'scale'>>(
  part: T,
  matrix: Matrix4,
): T {
  const position = new Vector3(),
    quaternion = new Quaternion(),
    scale = new Vector3();
  matrix.decompose(position, quaternion, scale);
  return {
    ...part,
    position: position.toArray(),
    quaternion: quaternion.toArray(),
    scale: scale.toArray(),
  };
}

/** The part's largest side in world units, from its own box and scale, whichever way it is turned. */
export function partSize(part: Pick<Part, 'geometry' | 'scale'>) {
  if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
  const size = part.geometry.boundingBox!.getSize(new Vector3());
  return Math.max(
    size.x * Math.abs(part.scale[0]),
    size.y * Math.abs(part.scale[1]),
    size.z * Math.abs(part.scale[2]),
  );
}

/** Slider limits in mm for a brush, radius or width on a part of this size. */
export const fittedSizeRange = (size: number) => ({
  min: 0.1,
  max: Math.min(100, Math.max(2, Number((size / 4).toPrecision(2)))),
});

/** A connected anchor takes priority over a custom pivot, then the visible mesh center. */
export function partPivot(part: Part, localAnchor?: Vec3): Vector3 {
  const localPivot = localAnchor ?? part.pivot;
  if (localPivot) return vec(localPivot).applyMatrix4(partMatrix(part));
  if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
  return part.geometry.boundingBox!.getCenter(new Vector3()).applyMatrix4(partMatrix(part));
}

export function poseAtPivot(
  part: Part,
  patch: Pick<Partial<Part>, 'quaternion' | 'scale'>,
  localAnchor?: Vec3,
): Part {
  const pivot = partPivot(part, localAnchor);
  const localPivot = pivot.clone().applyMatrix4(partMatrix(part).invert());
  const next = { ...part, ...patch };
  next.position = pivot
    .sub(localPivot.multiply(vec(next.scale)).applyQuaternion(quat(next.quaternion)))
    .toArray();
  return next;
}

export function worldPoint(part: Part, surface: SurfacePoint): Vector3 {
  return vec(surface.point).applyMatrix4(partMatrix(part));
}

export function worldNormal(part: Part, surface: SurfacePoint): Vector3 {
  return vec(surface.normal)
    .applyMatrix3(new Matrix3().getNormalMatrix(partMatrix(part)))
    .normalize();
}

// Chrome rejects a larger WebGL buffer with a console error, and the mesh silently does not draw.
export const maxBufferBytes = 2 ** 31 - 1;
export const drawLimit =
  'One mesh can use at most 2 GB per GPU buffer, about 59 million triangles in STL or OBJ.';

export function exceedsDrawLimit(geometry: BufferGeometry) {
  return [geometry.index, ...Object.values(geometry.attributes)].some(
    (attribute) => attribute && attribute.array.byteLength > maxBufferBytes,
  );
}

export function triangleCount(geometry: BufferGeometry) {
  return (geometry.index?.count ?? geometry.getAttribute('position').count) / 3;
}

export function sceneBounds(parts: Part[]): Box3 {
  const bounds = new Box3();
  for (const part of parts.filter((p) => p.visible)) {
    if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
    bounds.union(part.geometry.boundingBox!.clone().applyMatrix4(partMatrix(part)));
  }
  return bounds.isEmpty() ? new Box3(new Vector3(-30, 0, -30), new Vector3(30, 80, 30)) : bounds;
}

function vectorList(geometry: BufferGeometry, name: string, digits: number) {
  const attribute = geometry.getAttribute(name);
  if (!attribute) return undefined;
  const values: number[] = [];
  for (let i = 0; i < attribute.count; i++)
    values.push(
      Number(attribute.getX(i).toPrecision(digits)),
      Number(attribute.getY(i).toPrecision(digits)),
      Number(attribute.getZ(i).toPrecision(digits)),
    );
  return values;
}

export function serializeGeometry(geometry: BufferGeometry): SerializedGeometry {
  return {
    // Nine significant digits restore every Float32 value exactly and shrink scene files.
    positions: vectorList(geometry, 'position', 9)!,
    indices: geometry.index ? Array.from(geometry.index.array) : undefined,
    colors: vectorList(geometry, 'color', 9),
    // Normals only affect shading, and six digits are far below a visible difference.
    normals: vectorList(geometry, 'normal', 6),
  };
}

function vectorArray(geometry: BufferGeometry, name: string) {
  const attribute = geometry.getAttribute(name);
  if (!attribute) return undefined;
  if (
    attribute instanceof BufferAttribute &&
    attribute.itemSize === 3 &&
    attribute.array instanceof Float32Array
  )
    return attribute.array;
  const values = new Float32Array(attribute.count * 3);
  for (let i = 0; i < attribute.count; i++) {
    values[i * 3] = attribute.getX(i);
    values[i * 3 + 1] = attribute.getY(i);
    values[i * 3 + 2] = attribute.getZ(i);
  }
  return values;
}

/** Shares the live buffers, which never change once a mesh is in a scene. */
export function binarySurface(geometry: BufferGeometry): BinaryGeometry {
  return {
    positions: vectorArray(geometry, 'position')!,
    indices: geometry.index?.array as BinaryGeometry['indices'],
    colors: vectorArray(geometry, 'color'),
  };
}

export function binaryGeometry(geometry: BufferGeometry): BinaryGeometry {
  const mesh = binarySurface(geometry);
  mesh.normals = vectorArray(geometry, 'normal');
  return mesh;
}

const isNumberList = (value: unknown): value is ArrayLike<number> =>
  Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView));

const floatAttribute = (values: ArrayLike<number>) =>
  new BufferAttribute(values instanceof Float32Array ? values : new Float32Array(values), 3);

export function deserializeGeometry(
  data: SerializedGeometry | BinaryGeometry,
  prepare = true,
): BufferGeometry {
  const positions = data?.positions as ArrayLike<number> | undefined;
  if (!isNumberList(positions) || positions.length < 9 || positions.length % 3 !== 0)
    throw new Error('The mesh has invalid vertex positions.');
  // A non-finite coordinate propagates to an extremum. On the normal
  // binary path this validates the input while finding its bounds.
  const box = prepare && positions instanceof Float32Array ? positionBounds(positions) : undefined;
  if (box ? !Number.isFinite(box.min.lengthSq() + box.max.lengthSq()) : !finiteVectors(positions)) {
    throw new Error('The mesh has invalid vertex positions.');
  }
  const geometry = new BufferGeometry();
  const points = positions instanceof Float32Array ? positions : new Float32Array(positions);
  geometry.setAttribute('position', new BufferAttribute(points, 3));
  const vertexCount = positions.length / 3;
  if (data.indices) {
    const indices: ArrayLike<number> = data.indices;
    if (!isNumberList(indices) || indices.length % 3 !== 0 || !indicesInRange(indices, vertexCount))
      throw new Error('The mesh has invalid triangle indices.');
    geometry.setIndex(
      new BufferAttribute(
        indices instanceof Uint16Array || indices instanceof Uint32Array
          ? indices
          : vertexCount > 65535
            ? new Uint32Array(indices)
            : new Uint16Array(indices),
        1,
      ),
    );
  } else if (positions.length % 9) throw new Error('The mesh has incomplete triangles.');
  for (const [name, values] of [
    ['color', data.colors],
    ['normal', data.normals],
  ] as const) {
    if (!values) continue;
    if (!isNumberList(values) || values.length !== positions.length || !finiteVectors(values))
      throw new Error(`The mesh has invalid vertex ${name}s.`);
    geometry.setAttribute(name, floatAttribute(values));
  }
  // Scenes saved before normals were stored fall back to computed shading.
  if (prepare) {
    if (!data.normals)
      geometry.setAttribute(
        'normal',
        new BufferAttribute(computedNormals(points, geometry.index?.array), 3),
      );
    setMeshBounds(geometry, points, box);
  }
  return geometry;
}

type RegistrationOptions = { weights?: number[]; centers?: [Vector3, Vector3] };

function centroid(points: Vector3[], total: number, weights?: number[]) {
  const sum = new Vector3();
  for (let i = 0; i < points.length; i++) sum.addScaledVector(points[i], weights?.[i] ?? 1);
  return sum.multiplyScalar(1 / total);
}

function crossCovariance(
  source: Vector3[],
  target: Vector3[],
  aCenter: Vector3,
  bCenter: Vector3,
  weights?: number[],
) {
  // Accumulate the weighted outer products in input order. A surface fit
  // solves this repeatedly with thousands of points at every iteration.
  let xx = 0,
    xy = 0,
    xz = 0,
    yx = 0,
    yy = 0,
    yz = 0,
    zx = 0,
    zy = 0,
    zz = 0;
  for (let i = 0; i < source.length; i++) {
    const a = source[i],
      b = target[i],
      weight = weights?.[i] ?? 1;
    const ax = weight * (a.x - aCenter.x),
      ay = weight * (a.y - aCenter.y),
      az = weight * (a.z - aCenter.z);
    const bx = b.x - bCenter.x,
      by = b.y - bCenter.y,
      bz = b.z - bCenter.z;
    xx += ax * bx;
    xy += ax * by;
    xz += ax * bz;
    yx += ay * bx;
    yy += ay * by;
    yz += ay * bz;
    zx += az * bx;
    zy += az * by;
    zz += az * bz;
  }
  return new Matrix([
    [xx, xy, xz],
    [yx, yy, yz],
    [zx, zy, zz],
  ]);
}

/** Least-squares rigid registration (Kabsch); reflects neither shape nor scale. */
export function rigidMatrix(
  source: Vector3[],
  target: Vector3[],
  stabilize = false,
  options: RegistrationOptions = {},
) {
  if (source.length !== target.length || source.length < (stabilize ? 1 : 3))
    throw new Error('Pick at least three matching point pairs.');
  const weights = options.weights;
  const total = weights?.reduce((sum, weight) => sum + weight, 0) ?? source.length;
  if (
    (weights &&
      (weights.length !== source.length || !weights.every((w) => Number.isFinite(w) && w >= 0))) ||
    !(total > 0)
  )
    throw new Error('Alignment weights must be finite, nonnegative, and have a positive sum.');
  const aCenter = options.centers?.[0] ?? centroid(source, total, weights);
  const bCenter = options.centers?.[1] ?? centroid(target, total, weights);
  const h = crossCovariance(source, target, aCenter, bCenter, weights);
  // A tiny preference for the current orientation resolves free twist for one,
  // two, or collinear anchors without introducing arbitrary SVD rotations.
  if (stabilize) {
    const bias = Math.max(...h.to1DArray().map(Math.abs), 1e-12) * 1e-10;
    for (let i = 0; i < 3; i++) h.set(i, i, h.get(i, i) + bias);
  }
  const svd = new SingularValueDecomposition(h, { autoTranspose: true });
  if (!stabilize && svd.diagonal[1] < Math.max(svd.diagonal[0], 1) * 1e-8)
    throw new Error('Points are on one line or too close together. Pick a wider triangle.');
  const u = svd.leftSingularVectors,
    v = svd.rightSingularVectors;
  let rotation = v.mmul(u.transpose());
  const asMatrix4 = (m: Matrix) =>
    new Matrix4().set(
      m.get(0, 0),
      m.get(0, 1),
      m.get(0, 2),
      0,
      m.get(1, 0),
      m.get(1, 1),
      m.get(1, 2),
      0,
      m.get(2, 0),
      m.get(2, 1),
      m.get(2, 2),
      0,
      0,
      0,
      0,
      1,
    );
  if (asMatrix4(rotation).determinant() < 0) {
    for (let r = 0; r < 3; r++) v.set(r, 2, -v.get(r, 2));
    rotation = v.mmul(u.transpose());
  }
  const matrix = asMatrix4(rotation);
  matrix.setPosition(bCenter.clone().sub(aCenter.clone().applyMatrix4(matrix)));
  return matrix;
}

export function rigidAlignment(
  source: Vector3[],
  target: Vector3[],
  stabilize = false,
  options: RegistrationOptions = {},
) {
  const matrix = rigidMatrix(source, target, stabilize, options);
  const { weights } = options;
  const total = weights?.reduce((sum, weight) => sum + weight, 0) ?? source.length;
  const moved = new Vector3();
  let squared = 0;
  for (let i = 0; i < source.length; i++)
    squared +=
      (weights?.[i] ?? 1) * moved.copy(source[i]).applyMatrix4(matrix).distanceToSquared(target[i]);
  const rms = Math.sqrt(squared / total);
  return { matrix, rms };
}

export function alignmentTransform(source: Part, target: Part, operation: AssemblyOperation) {
  const { pairs, mode } = operation;
  if (!pairs.length) throw new Error('Pick a point on each part first.');
  if (mode === 'multi') {
    return rigidAlignment(
      pairs.map((p) => worldPoint(source, p.source)),
      pairs.map((p) => worldPoint(target, p.target)),
    );
  }
  const pair = pairs[0];
  const from = worldPoint(source, pair.source),
    to = worldPoint(target, pair.target);
  const normal = worldNormal(target, pair.target);
  to.addScaledVector(normal, operation.offset);
  const matrix = new Matrix4();
  if (mode === 'plane') {
    const rotation = new Quaternion().setFromUnitVectors(
      worldNormal(source, pair.source),
      normal.clone().multiplyScalar(operation.flipNormal ? -1 : 1),
    );
    matrix.makeRotationFromQuaternion(rotation);
    matrix.setPosition(to.clone().sub(from.clone().applyMatrix4(matrix)));
  } else if (mode === 'point-plane') {
    matrix.makeTranslation(normal.multiplyScalar(to.clone().sub(from).dot(normal)));
  } else matrix.makeTranslation(to.sub(from));
  return { matrix, rms: 0 };
}

export const isMirrored = (part: Part) => part.scale[0] * part.scale[1] * part.scale[2] < 0;

function canKeepIndex(geometry: BufferGeometry) {
  if (!geometry.index || !geometry.getAttribute('normal')) return false;
  // Expanding used to discard unreferenced vertices. Keeping outliers would change
  // the merged bounds/pivot, and generating indexed normals would smooth flat faces.
  const used = new Uint8Array(geometry.getAttribute('position').count);
  const index = geometry.index;
  if (directAttribute(index) && index.itemSize === 1) {
    const ids = index.array;
    for (let i = 0; i < ids.length; i++) used[ids[i]] = 1;
  } else {
    for (let i = 0; i < index.count; i++) used[index.getX(i)] = 1;
  }
  return !used.includes(0);
}

/** Bake the common worker input directly into its final buffers. Keep the
 * general Three path for unusual attribute storage and flat normal generation. */
function bakePacked(parts: Part[]) {
  let vertices = 0,
    corners = 0,
    indexed = false;
  const inputs = [];
  // Copies in this merge share an index scan. Don't retain it across edits.
  const coverage = parts.length > 1 ? new Map<BufferGeometry, boolean>() : undefined;
  for (const part of parts) {
    const geometry = part.geometry;
    const points = packedVectors(geometry, 'position');
    const normals = packedVectors(geometry, 'normal');
    const colors = packedVectors(geometry, 'color');
    const index = geometry.index;
    if (
      !points ||
      !normals ||
      normals.length !== points.length ||
      (geometry.hasAttribute('color') && colors?.length !== points.length) ||
      Object.keys(geometry.morphAttributes).length ||
      (index && (index.normalized || index.itemSize !== 1))
    )
      return;
    // Unreferenced vertices must stay out of the merged bounds. Expand the
    // referenced corners directly, without materializing all source attributes.
    let keep = coverage?.get(geometry);
    if (index && keep === undefined) {
      keep = canKeepIndex(geometry);
      coverage?.set(geometry, keep);
    }
    const expand = index && !keep ? index.array : null;
    const count = expand?.length ?? points.length / 3;
    vertices += count;
    corners += index?.count ?? count;
    indexed ||= !!index && !expand;
    inputs.push({
      part,
      points,
      normals,
      colors,
      index: expand ? undefined : index?.array,
      expand,
      count,
    });
  }
  if (!inputs.length) return;
  const positions = new Float32Array(vertices * 3);
  const normals = new Float32Array(vertices * 3);
  const colors = new Float32Array(vertices * 3);
  const indices = indexed
    ? vertices > 65535
      ? new Uint32Array(corners)
      : new Uint16Array(corners)
    : null;
  let base = 0,
    offset = 0;
  for (const input of inputs) {
    const { part, index, count } = input;
    const matrix = partMatrix(part);
    const m = matrix.elements,
      n = new Matrix3().getNormalMatrix(matrix).elements;
    const tint = new Color(part.color);
    const mirrored = isMirrored(part);
    const reverse = mirrored && !index;
    for (let i = 0; i < count; i++) {
      // Reflect either the order of the expanded corners or the indices, once.
      const vertex = reverse ? i + (i % 3 === 1 ? 1 : i % 3 === 2 ? -1 : 0) : i;
      const from = (input.expand ? input.expand[vertex] : vertex) * 3,
        to = (base + i) * 3;
      // Part matrices are affine. Match Vector3's operation order, including
      // normalization after applying the inverse transpose.
      const x = input.points[from],
        y = input.points[from + 1],
        z = input.points[from + 2];
      positions[to] = m[0] * x + m[4] * y + m[8] * z + m[12];
      positions[to + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
      positions[to + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      const a = input.normals[from],
        b = input.normals[from + 1],
        c = input.normals[from + 2];
      const nx = n[0] * a + n[3] * b + n[6] * c;
      const ny = n[1] * a + n[4] * b + n[7] * c;
      const nz = n[2] * a + n[5] * b + n[8] * c;
      const inv = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
      normals[to] = nx * inv;
      normals[to + 1] = ny * inv;
      normals[to + 2] = nz * inv;
      colors[to] = (input.colors?.[from] ?? 1) * tint.r;
      colors[to + 1] = (input.colors?.[from + 1] ?? 1) * tint.g;
      colors[to + 2] = (input.colors?.[from + 2] ?? 1) * tint.b;
    }
    if (indices) {
      if (index && !mirrored && !base) {
        indices.set(index, offset);
        offset += index.length;
      } else if (index) {
        for (let i = 0; i < index.length; i += 3) {
          indices[offset++] = base + index[i];
          indices[offset++] = base + index[i + (mirrored ? 2 : 1)];
          indices[offset++] = base + index[i + (mirrored ? 1 : 2)];
        }
      } else {
        for (let i = 0; i < count; i++) indices[offset++] = base + i;
      }
    }
    base += count;
  }
  const geometry = new BufferGeometry()
    .setAttribute('position', new BufferAttribute(positions, 3))
    .setAttribute('normal', new BufferAttribute(normals, 3))
    .setAttribute('color', new BufferAttribute(colors, 3));
  if (indices) geometry.setIndex(new BufferAttribute(indices, 1));
  return geometry;
}

export function bakedPartGeometry(part: Part, preserveIndex = false) {
  if (preserveIndex) {
    const packed = bakePacked([part]);
    if (packed) return packed;
  }
  const indexed = preserveIndex && canKeepIndex(part.geometry);
  const geometry = (
    part.geometry.index && !indexed ? part.geometry.toNonIndexed() : part.geometry.clone()
  ).applyMatrix4(partMatrix(part));
  if (isMirrored(part)) {
    // A baked reflection needs its triangle winding reversed as well.
    if (geometry.index) {
      const index = geometry.index;
      for (let i = 0; i < index.count; i += 3) {
        const b = index.getX(i + 1);
        index.setX(i + 1, index.getX(i + 2));
        index.setX(i + 2, b);
      }
    } else
      for (const attribute of Object.values(geometry.attributes)) {
        for (let i = 0; i < attribute.count; i += 3)
          for (let component = 0; component < attribute.itemSize; component++) {
            const a = attribute.getComponent(i + 1, component);
            attribute.setComponent(i + 1, component, attribute.getComponent(i + 2, component));
            attribute.setComponent(i + 2, component, a);
          }
      }
  }
  const tint = new Color(part.color),
    count = geometry.getAttribute('position').count,
    original = geometry.getAttribute('color'),
    colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = (original?.getX(i) ?? 1) * tint.r;
    colors[i * 3 + 1] = (original?.getY(i) ?? 1) * tint.g;
    colors[i * 3 + 2] = (original?.getZ(i) ?? 1) * tint.b;
  }
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  for (const name of Object.keys(geometry.attributes))
    if (!['position', 'normal', 'color'].includes(name)) geometry.deleteAttribute(name);
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  geometry.clearGroups();
  return geometry;
}

export function combineParts(parts: Part[]): BufferGeometry {
  const packed = bakePacked(parts);
  if (packed) return packed;
  const geometries: BufferGeometry[] = [];
  // Use a shared index format when mixing scans and indexed meshes. This preserves
  // every triangle, including its order, without duplicating indexed vertex data.
  try {
    for (const part of parts) geometries.push(bakedPartGeometry(part, true));
    const indexed = geometries.some((geometry) => !!geometry.index);
    for (const geometry of geometries) {
      if (indexed && !geometry.index) {
        const count = geometry.getAttribute('position').count;
        const indices = count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
        for (let i = 0; i < count; i++) indices[i] = i;
        geometry.setIndex(new BufferAttribute(indices, 1));
      }
    }
    const combined = mergeGeometries(geometries);
    if (!combined) throw new Error('These mesh attributes could not be combined.');
    return combined;
  } finally {
    geometries.forEach((geometry) => geometry.dispose());
  }
}

export function rotationDegrees(part: Part): Vec3 {
  const rotation = new Euler().setFromQuaternion(quat(part.quaternion), 'XYZ');
  return [degrees(rotation.x), degrees(rotation.y), degrees(rotation.z)];
}
