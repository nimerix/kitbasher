import {
  BackSide,
  Box3,
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  FrontSide,
  Line3,
  MathUtils,
  Matrix4,
  Mesh,
  Quaternion,
  Sphere,
  Triangle,
  Vector3,
  type Intersection,
  type Raycaster,
} from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { refitSpatialIndex } from './spatial-index';
import { weldedVertexIndex } from './mesh-topology';
import {
  fitOpeningSurface,
  fitHealingSurface,
  healReach,
  maxHealOffset,
  type HealSurface,
} from './sculpt-heal';
import {
  coverOpening,
  openingGuard,
  pickOpening,
  sculptOpenings,
  shapeOpening,
  type Opening,
} from './sculpt-openings';
import { boxQuery } from './box-query';
import { directAttribute, packedVectors, positionBounds, setMeshBounds } from './mesh-arrays';
import type { SculptBrush } from './types';

export type { SculptBrush } from './types';

interface SculptHit {
  point: Vector3;
  normal: Vector3;
  face: number;
  tangent?: Vector3;
  grab?: Vector3;
  opening?: Opening;
}

export interface SculptDab extends SculptHit {
  radius: number;
  strength: number;
  detail: number;
  minEdge: number;
  brush: SculptBrush;
  falloff: 'soft' | 'linear' | 'hard';
  inverted?: boolean;
  pinch?: number;
  softenMask?: boolean;
  fillOpenings?: boolean;
  aspect?: number;
  mirror?: SculptHit;
}

type Face = [number, number, number];
type Attribute = ReturnType<BufferGeometry['getAttribute']>;
type AttributeArray = BufferAttribute['array'];
interface Split {
  vertexCount: number;
  weld: number;
  faces: { id: number; previous: Face; child: number }[];
}
interface SculptMove {
  weld: number;
  local: Vector3;
}
interface SculptSample {
  weld: number;
  footprint: Footprint;
  weight: number;
  mirrored: boolean;
}
interface Incidence {
  weldOf: Uint32Array<ArrayBuffer>;
  representative: Uint32Array<ArrayBuffer>;
  cornerStart: Uint32Array<ArrayBuffer>;
  incidentCorners: Uint32Array<ArrayBuffer>;
  adjacent: Int32Array<ArrayBuffer>;
  /** Welds whose faces an earlier stroke split, where `adjacent` no longer applies. */
  splitWelds: Uint8Array<ArrayBuffer>;
}

let latestIncidence:
  | {
      source: WeakRef<BufferGeometry>;
      position: Attribute;
      index: BufferAttribute | null;
      incidence: Incidence;
    }
  | undefined;

export function clearSculptIncidence() {
  latestIncidence = undefined;
}

function rememberIncidence(source: BufferGeometry, incidence: Incidence) {
  latestIncidence = {
    source: new WeakRef(source),
    position: source.getAttribute('position'),
    index: source.index,
    incidence,
  };
}

// Let the caller enforce a frame budget between batches on large footprints.
const batchMask = 511;

const maxSplitsPerDab = 192;
/** Strokes add detail up to this size. A larger mesh stays brushable at its own density. */
export const sculptFaceLimit = 1_200_000;

const maskName = 'sculptMask';

// Cap each index at 256 KiB. Above one eighth of a large mesh, scanning
// corners in face order avoids sorting a dense list of candidates.
const rimIndexLimit = (size: number) => Math.min(65_536, Math.max(1024, Math.floor(size / 8)));

function indexMarker<T extends Int32Array | Uint8Array>(marker: number) {
  const cache = new WeakMap<T, Uint32Array | null>();
  return (values: T) => {
    const known = cache.get(values);
    if (known !== undefined) return known;
    const offsets: number[] = [];
    const limit = rimIndexLimit(values.length);
    for (let i = values.indexOf(marker); i >= 0; i = values.indexOf(marker, i + 1)) {
      if (offsets.length === limit) {
        cache.set(values, null);
        return null;
      }
      offsets.push(i);
    }
    const result = Uint32Array.from(offsets);
    cache.set(values, result);
    return result;
  };
}

// These arrays are immutable once shared by committed strokes. Index only
// on the first Spot heal pick, retaining no positions or brush state.
const boundaryCorners = indexMarker<Int32Array>(-1);
const editedWelds = indexMarker<Uint8Array>(1);

// Keep the corner offsets in face order. Each offset gives both the
// incident face and its render vertex, even at a duplicated STL seam.
function buildCornerIncidence(weldOf: Uint32Array, weldCount: number, corners: ArrayLike<number>) {
  const cornerStart = new Uint32Array(weldCount + 1);
  for (let corner = 0; corner < corners.length; corner++) cornerStart[weldOf[corners[corner]]]++;
  for (let weld = 0; weld < weldCount; weld++) cornerStart[weld + 1] += cornerStart[weld];
  const incidentCorners = new Uint32Array(corners.length);
  for (let corner = corners.length - 1; corner >= 0; corner--)
    incidentCorners[--cornerStart[weldOf[corners[corner]]]] = corner;
  return { cornerStart, incidentCorners };
}

/** Link corners through edges, then give each disconnected fan its own render vertex. */
function weldSeams(geometry: BufferGeometry, corners: Uint32Array) {
  const position = geometry.getAttribute('position');
  const { indices: coordinateOf, vertices: count } = weldedVertexIndex(geometry);
  const parent = new Uint32Array(corners.length);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  function root(corner: number) {
    while (parent[corner] !== corner) {
      parent[corner] = parent[parent[corner]];
      corner = parent[corner];
    }
    return corner;
  }
  const adjacent = new Int32Array(corners.length).fill(-1);
  const valid = new Uint8Array(corners.length / 3);
  const raw = packedVectors(geometry, 'position');
  const point = new Vector3(),
    left = new Vector3(),
    right = new Vector3();
  function validTriangle(face: number) {
    if (valid[face]) return valid[face] === 1;
    const corner = face * 3;
    if (raw) {
      point.fromArray(raw, 3 * corners[corner]);
      left.fromArray(raw, 3 * corners[corner + 1]).sub(point);
      right.fromArray(raw, 3 * corners[corner + 2]).sub(point);
    } else {
      point.fromBufferAttribute(position, corners[corner]);
      left.fromBufferAttribute(position, corners[corner + 1]).sub(point);
      right.fromBufferAttribute(position, corners[corner + 2]).sub(point);
    }
    const area = left.cross(right).lengthSq();
    valid[face] = Number.isFinite(area) && area > 0 ? 1 : 2;
    return valid[face] === 1;
  }

  const nextCorner = (corner: number) => (corner % 3 === 2 ? corner - 2 : corner + 1);
  // Two linear passes over linked lists group all corners sharing the same
  // undirected edge. Each pass reverses the order so ties stay in face order.
  const byLow = new Uint32Array(count);
  const byHigh = new Uint32Array(count);
  const next = new Uint32Array(corners.length);
  const usedHigh: number[] = [];
  for (let i = 0; i < corners.length; i++) {
    const low = Math.min(coordinateOf[corners[i]], coordinateOf[corners[nextCorner(i)]]);
    next[i] = byLow[low];
    byLow[low] = i + 1;
  }

  // Collapsed triangles can repeat an edge. Count matching faces once, but
  // keep every connection between shared render vertices on that edge.
  function joinFan(first: number) {
    for (let corner = first; corner >= 0; corner = next[corner] - 1) {
      const end = nextCorner(corner),
        face = Math.floor(corner / 3);
      const u = corners[corner],
        v = corners[end];
      if (u === v) {
        parent[root(end)] = root(corner);
        continue;
      }
      const a = coordinateOf[u],
        b = coordinateOf[v];
      let reverse = -1,
        matchCount = 0,
        previous = -1;
      for (let p = first; p >= 0; p = next[p] - 1) {
        const neighbor = Math.floor(p / 3);
        if (neighbor === face) continue;
        if (neighbor !== previous) matchCount++;
        previous = neighbor;
        const q = nextCorner(p);
        const reversed = coordinateOf[corners[p]] === b;
        if (reversed) reverse = p;
        const from = reversed ? q : p,
          to = reversed ? p : q;
        if (neighbor > face && corners[from] === u && corners[to] === v) {
          parent[root(from)] = root(corner);
          parent[root(to)] = root(end);
        }
      }
      if (matchCount > 1) adjacent[corner] = -2;
      else if (a !== b && reverse !== -1) adjacent[corner] = reverse;
    }
  }

  for (let low = 0; low < count; low++) {
    let n = 0;
    for (let i = byLow[low] - 1; i >= 0;) {
      const high = Math.max(coordinateOf[corners[i]], coordinateOf[corners[nextCorner(i)]]);
      const prev = next[i];
      if (!byHigh[high]) usedHigh[n++] = high;
      next[i] = byHigh[high];
      byHigh[high] = i + 1;
      i = prev - 1;
    }
    for (let j = 0; j < n; j++) {
      const high = usedHigh[j],
        first = byHigh[high] - 1;
      byHigh[high] = 0;
      const second = next[first] - 1;
      if (low === high || (second >= 0 && next[second])) {
        joinFan(first);
        continue;
      }
      if (second < 0 || Math.floor(first / 3) === Math.floor(second / 3)) continue;
      const end = nextCorner(first);
      const reversed = coordinateOf[corners[first]] !== coordinateOf[corners[second]];
      const from = reversed ? nextCorner(second) : second;
      const to = reversed ? second : nextCorner(second);
      if (reversed) {
        adjacent[first] = second;
        adjacent[second] = first;
      }
      if (
        (corners[from] === corners[first] && corners[to] === corners[end]) ||
        (reversed && validTriangle(Math.floor(first / 3)) && validTriangle(Math.floor(second / 3)))
      ) {
        parent[root(from)] = root(first);
        parent[root(to)] = root(end);
      }
    }
  }

  const weldOf = coordinateOf;
  const weldByRoot = next.fill(0);
  const used = new Uint8Array(position.count);
  // All coordinates are normally a single fan. Only disconnected fans
  // at identical positions need more space than the edge buckets.
  let fanRepresentative = byHigh;
  let weldCount = 0;
  function addFan(vertex: number) {
    if (weldCount === fanRepresentative.length)
      fanRepresentative = resize(fanRepresentative, Math.max(32, weldCount * 2));
    fanRepresentative[weldCount] = vertex;
    return weldCount++;
  }
  const copies: number[] = [];
  const copyByFan = new Map<number, Map<number, number>>();
  for (let corner = 0; corner < corners.length; corner++) {
    const original = corners[corner];
    const fan = root(corner);
    if (!weldByRoot[fan]) weldByRoot[fan] = addFan(original) + 1;
    const weld = weldByRoot[fan] - 1;
    if (!used[original]) {
      used[original] = 1;
      weldOf[original] = weld;
    } else if (weldOf[original] !== weld) {
      let byVertex = copyByFan.get(weld);
      if (!byVertex) copyByFan.set(weld, (byVertex = new Map()));
      let duplicate = byVertex.get(original);
      if (duplicate === undefined) {
        duplicate = position.count + copies.length;
        copies.push(original);
        byVertex.set(original, duplicate);
        if (fanRepresentative[weld] === original) fanRepresentative[weld] = duplicate;
      }
      corners[corner] = duplicate;
    }
  }
  for (let vertex = 0; vertex < weldOf.length; vertex++) {
    if (used[vertex]) continue;
    weldOf[vertex] = addFan(vertex);
  }
  const vertices = copies.length ? resize(weldOf, position.count + copies.length) : weldOf;
  for (const [weld, byVertex] of copyByFan)
    for (const duplicate of byVertex.values()) vertices[duplicate] = weld;
  return {
    weldOf: vertices,
    representative: fanRepresentative.subarray(0, weldCount),
    adjacent,
    copies,
  };
}

function resize<T extends AttributeArray>(array: T, length: number): T {
  const ArrayType = array.constructor as new (length: number) => T;
  const result = new ArrayType(length);
  result.set(array.subarray(0, length));
  return result;
}

function renderAttribute(name: string, source: Attribute) {
  // A stroke only changes positions, normals and its private mask. Splitting
  // a face allocates all new buffers before interpolating the extra vertices.
  if (name !== 'position' && name !== 'normal' && directAttribute(source)) {
    const view = new BufferAttribute(source.array, source.itemSize, source.normalized);
    view.name = source.name;
    view.gpuType = source.gpuType;
    return view.setUsage(DynamicDrawUsage);
  }
  const attribute = source.clone();
  return attribute.setUsage(DynamicDrawUsage);
}

class Footprint {
  heal?: HealSurface;
  readonly normal: Vector3;
  readonly tangent: Vector3;
  readonly cross: Vector3;
  private readonly aspect: number;
  private readonly triangle = new Triangle();
  private readonly offset = new Vector3();

  constructor(
    readonly hit: SculptHit,
    readonly radius: number,
    aspect: number,
  ) {
    this.aspect = MathUtils.clamp(aspect, 0.1, 1);
    this.normal = hit.normal.clone().normalize();
    this.tangent = hit.tangent?.clone() ?? new Vector3();
    this.tangent.addScaledVector(this.normal, -this.tangent.dot(this.normal));
    if (this.tangent.lengthSq() < 1e-8) {
      const axis = Math.abs(this.normal.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
      this.tangent.crossVectors(axis, this.normal);
    }
    this.tangent.normalize();
    this.cross = new Vector3().crossVectors(this.normal, this.tangent);
  }

  private project(point: Vector3, target: Vector3) {
    const offset = this.offset.subVectors(point, this.hit.point);
    return target.set(
      offset.dot(this.tangent),
      offset.dot(this.cross) / this.aspect,
      offset.dot(this.normal),
    );
  }

  overlaps(a: Vector3, b: Vector3, c: Vector3) {
    const triangle = this.triangle;
    const squared = this.radius ** 2;
    if (
      this.project(a, triangle.a).lengthSq() < squared ||
      this.project(b, triangle.b).lengthSq() < squared ||
      this.project(c, triangle.c).lengthSq() < squared
    )
      return true;
    return triangle.closestPointToPoint(origin, this.offset).lengthSq() < squared;
  }

  distance(point: Vector3) {
    return this.project(point, this.offset).length() / this.radius;
  }
}

const origin = new Vector3();
const identity = new Matrix4();

export class SculptMesh {
  readonly geometry = new BufferGeometry();
  detailLimited = false;
  healingIssue?: 'coverage' | 'mask' | 'obstructed' | 'radius' | 'limit';

  private readonly world: Matrix4;
  private readonly inverse: Matrix4;
  private readonly identity: boolean;
  private readonly orientation: number;
  private readonly source: BufferGeometry;
  private readonly initialVertices: number;
  private readonly initialFaces: number;
  private vertexCount: number;
  private faceCount: number;
  private weldCount = 0;
  private weldOf = new Uint32Array(0);
  private representative = new Uint32Array(0);
  private cornerStart = new Uint32Array(0);
  private incidentCorners = new Uint32Array(0);
  private adjacent = new Int32Array(0);
  private splitWelds = new Uint8Array(0);
  private incidentEdits = new Map<number, Set<number>>();
  private edited = new Uint8Array(0);
  private editedFaceCount = 0;
  private readonly editedFaceBuckets = new Map<number, { bounds: Box3; faces: number[] }>();
  private readonly editedPoint = new Vector3();
  private grabSamples: SculptSample[] | undefined;
  private openings?: Opening[];
  private rimFaces?: Map<number, Opening>;
  private changed = false;
  private readonly facePoints = [new Vector3(), new Vector3(), new Vector3()];
  private readonly faceEdges = [new Vector3(), new Vector3()];

  constructor(source: BufferGeometry, matrixWorld: Matrix4, mask?: Float32Array) {
    this.source = source;
    this.world = matrixWorld.clone();
    this.identity = matrixWorld.equals(identity);
    this.inverse = matrixWorld.clone().invert();
    this.orientation = Math.sign(matrixWorld.determinant());
    this.initialVertices = this.vertexCount = source.getAttribute('position').count;
    this.initialFaces = this.faceCount = Math.floor((source.index?.count ?? this.vertexCount) / 3);
    this.geometry.name = source.name;
    this.geometry.userData = { ...source.userData };
    for (const [name, attribute] of Object.entries(source.attributes))
      this.geometry.setAttribute(name, renderAttribute(name, attribute));
    const indices = new Uint32Array(this.faceCount * 3);
    if (source.index?.itemSize === 1 && !source.index.normalized)
      indices.set(source.index.array.subarray(0, indices.length));
    else
      for (let corner = 0; corner < indices.length; corner++)
        indices[corner] = source.index?.getX(corner) ?? corner;
    this.geometry.setIndex(new BufferAttribute(indices, 1).setUsage(DynamicDrawUsage));
    this.geometry.groups = source.groups.map((group) => ({ ...group }));
    this.geometry.setDrawRange(0, indices.length);
    const weights = new Float32Array(this.vertexCount);
    if (mask) weights.set(mask.subarray(0, this.vertexCount));
    this.geometry.setAttribute(
      maskName,
      new BufferAttribute(weights, 1).setUsage(DynamicDrawUsage),
    );
    this.geometry.boundingBox = source.boundingBox?.clone() ?? null;
    this.geometry.boundingSphere = source.boundingSphere?.clone() ?? null;
    const positions = !this.geometry.boundingSphere && packedVectors(this.geometry, 'position');
    if (positions) {
      const box = this.geometry.boundingBox;
      setMeshBounds(this.geometry, positions);
      if (box) this.geometry.boundingBox = box;
    } else {
      if (!this.geometry.boundingBox) this.geometry.computeBoundingBox();
      if (!this.geometry.boundingSphere) this.geometry.computeBoundingSphere();
    }
  }

  getMask() {
    return (this.geometry.getAttribute(maskName).array as Float32Array).slice(
      0,
      this.changed ? this.vertexCount : this.initialVertices,
    );
  }

  /** Build or reuse incidence before pen-down when the controller has an idle opportunity. */
  prepare() {
    if (this.cornerStart.length) return;
    const cached = latestIncidence;
    if (
      cached?.source.deref() === this.source &&
      cached.position === this.source.getAttribute('position') &&
      cached.index === this.source.index
    ) {
      const { weldOf, representative, cornerStart, incidentCorners, adjacent, splitWelds } =
        cached.incidence;
      this.weldOf = weldOf;
      this.representative = representative;
      this.weldCount = representative.length;
      this.cornerStart = cornerStart;
      this.incidentCorners = incidentCorners;
      this.adjacent = adjacent;
      this.splitWelds = splitWelds;
      return;
    }
    this.buildIncidence();
    if (this.vertexCount !== this.initialVertices) return;
    rememberIncidence(this.source, {
      weldOf: this.weldOf,
      representative: this.representative,
      cornerStart: this.cornerStart,
      incidentCorners: this.incidentCorners,
      adjacent: this.adjacent,
      splitWelds: this.splitWelds,
    });
  }

  private trackEditedFace(face: number) {
    // Keep recording touched faces until the next pick, even after the
    // first one invalidates the list. Other rims may still carry paint.
    if (this.rimFaces?.delete(face)) this.openings = undefined;
    const key = Math.floor(face / 128);
    let bucket = this.editedFaceBuckets.get(key);
    if (!bucket) this.editedFaceBuckets.set(key, (bucket = { bounds: new Box3(), faces: [] }));
    if (face >= this.edited.length)
      this.edited = resize(this.edited, this.geometry.index!.array.length / 3);
    if (!this.edited[face]) {
      this.edited[face] = 1;
      this.editedFaceCount++;
      bucket.faces.push(face);
    }
    const position = this.attribute('position');
    const index = this.geometry.index!.array;
    for (let corner = face * 3; corner < face * 3 + 3; corner++)
      bucket.bounds.expandByPoint(this.editedPoint.fromBufferAttribute(position, index[corner]));
  }

  /** Unedited faces remain in the source index. Test edited faces at their live positions. */
  raycast(raycaster: Raycaster, mesh: Mesh, hits: Intersection[]) {
    const tree = this.source.boundsTree;
    if (!(tree instanceof MeshBVH) || Array.isArray(mesh.material)) {
      const found: Intersection[] = [];
      Mesh.prototype.raycast.call(mesh, raycaster, found);
      found.sort((a, b) => a.distance - b.distance);
      hits.push(...(raycaster.firstHitOnly ? found.slice(0, 1) : found));
      return;
    }
    const world = mesh.matrixWorld;
    const ray = raycaster.ray.clone().applyMatrix4(this.inverse);
    if (this.geometry.boundingBox && !ray.intersectsBox(this.geometry.boundingBox)) return;
    const worldStep = ray.at(1, new Vector3()).applyMatrix4(world).distanceTo(raycaster.ray.origin);
    const near = raycaster.near / worldStep;
    const far = raycaster.far / worldStep;
    const side = mesh.material.side;
    let sourceHits: Intersection[] = [];
    if (raycaster.firstHitOnly) {
      const first = tree.raycastFirst(ray, side, near, far);
      if (first)
        sourceHits = this.edited[first.faceIndex!] ? tree.raycast(ray, side, near, far) : [first];
    } else sourceHits = tree.raycast(ray, side, near, far);
    const found: Intersection[] = [];
    for (const hit of sourceHits) {
      if (this.edited[hit.faceIndex!]) continue;
      hit.point.applyMatrix4(world);
      hit.distance = hit.point.distanceTo(raycaster.ray.origin);
      hit.object = mesh;
      found.push(hit);
    }

    const position = this.attribute('position');
    const a = new Vector3(),
      b = new Vector3(),
      c = new Vector3(),
      point = new Vector3();
    for (const bucket of this.editedFaceBuckets.values()) {
      if (!ray.intersectsBox(bucket.bounds)) continue;
      for (const faceIndex of bucket.faces) {
        const [ia, ib, ic] = this.face(faceIndex);
        a.fromBufferAttribute(position, ia);
        b.fromBufferAttribute(position, ib);
        c.fromBufferAttribute(position, ic);
        const contact =
          side === BackSide
            ? ray.intersectTriangle(c, b, a, true, point)
            : ray.intersectTriangle(a, b, c, side === FrontSide, point);
        if (!contact) continue;
        point.applyMatrix4(world);
        const distance = point.distanceTo(raycaster.ray.origin);
        if (distance < raycaster.near || distance > raycaster.far) continue;
        found.push({
          distance,
          point: point.clone(),
          object: mesh,
          faceIndex,
          face: {
            a: ia,
            b: ib,
            c: ic,
            normal: Triangle.getNormal(a, b, c, new Vector3()),
            materialIndex: 0,
          },
        });
      }
    }
    found.sort((a, b) => a.distance - b.distance);
    hits.push(...(raycaster.firstHitOnly ? found.slice(0, 1) : found));
  }

  invertMask() {
    return this.replaceMask((value) => 1 - value);
  }

  clearMask() {
    return this.replaceMask(() => 0);
  }

  private replaceMask(replace: (value: number) => number) {
    const attribute = this.attribute(maskName);
    let changed = false;
    for (let vertex = 0; vertex < this.vertexCount; vertex++) {
      const value = attribute.getX(vertex);
      const next = Math.fround(replace(value));
      if (value === next) continue;
      attribute.setX(vertex, next);
      changed = true;
    }
    if (changed) {
      attribute.addUpdateRange(0, this.vertexCount);
      attribute.needsUpdate = true;
    }
    return changed;
  }

  private attribute(name: string) {
    return this.geometry.attributes[name] as BufferAttribute;
  }

  private face(id: number): Face {
    const index = this.geometry.index!.array;
    const start = id * 3;
    return [index[start], index[start + 1], index[start + 2]];
  }

  private buildIncidence() {
    const faces = (this.geometry.index!.array as Uint32Array).subarray(0, this.faceCount * 3);
    const { weldOf, representative, adjacent, copies } = weldSeams(this.geometry, faces);
    if (copies.length) {
      this.ensureCapacity(this.vertexCount + copies.length, this.faceCount);
      for (const attribute of Object.values(this.geometry.attributes) as BufferAttribute[]) {
        const { array, itemSize } = attribute;
        for (let copy = 0; copy < copies.length; copy++) {
          const source = copies[copy] * itemSize;
          array.copyWithin((this.vertexCount + copy) * itemSize, source, source + itemSize);
        }
        attribute.needsUpdate = true;
      }
      this.vertexCount += copies.length;
      this.syncCounts();
      this.geometry.index!.needsUpdate = true;
    }
    const capacity = this.attribute('position').array.length / 3;
    this.weldOf = capacity === weldOf.length ? weldOf : resize(weldOf, capacity);
    this.representative =
      capacity === weldOf.length ? representative : resize(representative, capacity);
    this.adjacent = adjacent;
    this.weldCount = representative.length;
    const { cornerStart, incidentCorners } = buildCornerIncidence(
      weldOf,
      this.weldCount,
      this.geometry.index!.array.subarray(0, this.faceCount * 3),
    );
    this.cornerStart = cornerStart;
    this.incidentCorners = incidentCorners;
  }

  private *incidentFaces(weld: number): Iterable<number> {
    const edited = this.incidentEdits.get(weld);
    if (edited) {
      yield* edited;
      return;
    }
    if (weld + 1 >= this.cornerStart.length) return;
    for (let i = this.cornerStart[weld]; i < this.cornerStart[weld + 1]; i++)
      yield Math.floor(this.incidentCorners[i] / 3);
  }

  private editIncidence(id: number, vertices: Face, add: boolean) {
    for (const vertex of vertices) {
      const weld = this.weldOf[vertex];
      let faces = this.incidentEdits.get(weld);
      if (!faces) this.incidentEdits.set(weld, (faces = new Set(this.incidentFaces(weld))));
      if (add) faces.add(id);
      else faces.delete(id);
    }
  }

  private worldAt(vertex: number, target = new Vector3()) {
    target.fromBufferAttribute(this.geometry.attributes.position, vertex);
    return this.identity ? target : target.applyMatrix4(this.world);
  }

  private maskAt(weld: number) {
    const attribute = this.attribute(maskName);
    if (this.vertexCount === this.weldCount) return attribute.getX(this.representative[weld]);
    let protection = 0;
    if (this.incidentEdits.has(weld)) {
      for (const vertex of this.renderVertices(weld))
        protection = Math.max(protection, attribute.getX(vertex));
    } else {
      const index = this.geometry.index!.array;
      const values = attribute.array;
      for (let i = this.cornerStart[weld]; i < this.cornerStart[weld + 1]; i++)
        protection = Math.max(protection, values[index[this.incidentCorners[i]]]);
    }
    return protection;
  }

  private neighbors(a: number, b: number) {
    const faces: number[] = [];
    const index = this.geometry.index!.array;
    const weldOf = this.weldOf;
    let previous = -1;
    for (const id of this.incidentFaces(a)) {
      if (previous === id) continue;
      previous = id;
      const corner = id * 3;
      if (
        weldOf[index[corner]] === b ||
        weldOf[index[corner + 1]] === b ||
        weldOf[index[corner + 2]] === b
      )
        faces.push(id);
      if (faces.length > 2) break;
    }
    return faces;
  }

  private edgeSlot(vertices: Face, a: number, b: number) {
    return vertices.findIndex((vertex, i) => {
      const u = this.weldOf[vertex];
      const v = this.weldOf[vertices[(i + 1) % 3]];
      return (u === a && v === b) || (u === b && v === a);
    });
  }

  private validFace(vertices: Face) {
    const a = this.worldAt(vertices[0]);
    const ab = this.worldAt(vertices[1]).sub(a);
    const ac = this.worldAt(vertices[2]).sub(a);
    const area = ab.cross(ac).lengthSq();
    return Number.isFinite(area) && area > 0;
  }

  /** An edge with a third incident face, reversed adjacency, or a degenerate face is a boundary. */
  private splittableFaces(a: number, b: number) {
    const faces = this.neighbors(a, b);
    if (!faces.length || faces.length > 2) return [];
    const first = this.face(faces[0]);
    const start = this.edgeSlot(first, a, b);
    if (start === -1 || !this.validFace(first)) return [];
    if (faces.length === 2) {
      const second = this.face(faces[1]);
      const end = this.edgeSlot(second, a, b);
      if (
        end === -1 ||
        this.weldOf[first[start]] === this.weldOf[second[end]] ||
        !this.validFace(second)
      )
        return [];
    }
    return faces;
  }

  private overlaps(id: number, footprint: Footprint, values?: Float32Array, readFlanks = false) {
    const index = this.geometry.index!.array;
    const start = id * 3;
    const a = this.facePoints[0],
      b = this.facePoints[1],
      c = this.facePoints[2];
    if (values) {
      a.fromArray(values, index[start] * 3);
      b.fromArray(values, index[start + 1] * 3);
      c.fromArray(values, index[start + 2] * 3);
    } else {
      this.worldAt(index[start], a);
      this.worldAt(index[start + 1], b);
      this.worldAt(index[start + 2], c);
    }
    const normal = this.faceEdges[0].subVectors(b, a).cross(this.faceEdges[1].subVectors(c, a));
    const facing = normal.dot(footprint.normal) * this.orientation;
    // A pointer on a steep scratch wall may face away from the other wall.
    // Only the read pass can cross it. Edits still require front-facing faces.
    return (
      Number.isFinite(facing) &&
      (facing > 0 || (readFlanks && facing > -0.8 * normal.length())) &&
      footprint.overlaps(a, b, c)
    );
  }

  // The patch, sample and normal passes run sequentially. Share one stamp
  // per index so a tiny moving brush doesn't allocate mesh-sized arrays.
  private marks = new Uint8Array(0);
  private stamp = 0;
  private visit(count: number) {
    if (this.marks.length < count) this.marks = new Uint8Array(count);
    if (this.stamp === 255) {
      this.marks.fill(0);
      this.stamp = 0;
    }
    return { marks: this.marks, stamp: ++this.stamp };
  }

  private *patch(footprint: Footprint, targetSquared: number, readFlanks = false) {
    let refine = false;
    const faces: number[] = [];
    let accepted = 0;
    const seed = footprint.hit.face;
    if (seed < 0 || seed >= this.faceCount || !Number.isInteger(seed)) return { faces, refine };
    const { marks, stamp } = this.visit(this.faceCount);
    marks[seed] = stamp;
    const values = this.identity ? packedVectors(this.geometry, 'position') : undefined;
    // Before any split, a boundary or a neighbor already queued for this
    // patch needs no endpoint lookups. Split edges can have new neighbors.
    const stable = !this.splitWelds.length && !this.incidentEdits.size;
    const queue = faces;
    queue.push(seed);
    const index = this.geometry.index!.array;
    const weldOf = this.weldOf;
    const enqueue = (neighbor: number) => {
      if (marks[neighbor] === stamp) return;
      marks[neighbor] = stamp;
      queue.push(neighbor);
    };
    for (let i = 0; i < queue.length; i++) {
      if (i && (i & batchMask) === 0) yield;
      const face = queue[i];
      if (!this.overlaps(face, footprint, values, readFlanks)) continue;
      // Keep accepted faces in the consumed prefix of the traversal queue.
      faces[accepted++] = face;
      // The overlap test has already transformed these points. Avoid a
      // second walk of a dense patch when no edge needs subdivision.
      if (!refine) {
        const a = this.facePoints[0],
          b = this.facePoints[1],
          c = this.facePoints[2];
        refine = !(
          a.distanceToSquared(b) <= targetSquared &&
          b.distanceToSquared(c) <= targetSquared &&
          c.distanceToSquared(a) <= targetSquared
        );
      }
      const start = face * 3;
      for (let edge = 0; edge < 3; edge++) {
        const reverse = this.adjacent[start + edge];
        if (
          stable &&
          (reverse === -1 || (reverse >= 0 && marks[Math.floor(reverse / 3)] === stamp))
        )
          continue;
        const a = weldOf[index[start + edge]];
        const b = weldOf[index[start + ((edge + 1) % 3)]];
        if (
          reverse === undefined ||
          reverse === -2 ||
          (!stable && (this.splitWelds[a] || this.incidentEdits.has(a)))
        ) {
          const incidents = this.splittableFaces(a, b);
          if (incidents.length === 2) enqueue(incidents[0] === face ? incidents[1] : incidents[0]);
        } else if (reverse >= 0) {
          const neighbor = Math.floor(reverse / 3);
          const end = neighbor * 3 + ((reverse + 1) % 3);
          if (weldOf[index[reverse]] === b && weldOf[index[end]] === a) enqueue(neighbor);
        }
      }
    }
    faces.length = accepted;
    return { faces, refine };
  }

  private setFace(id: number, vertices: Face) {
    const index = this.geometry.index!;
    index.array.set(vertices, id * 3);
    index.addUpdateRange(id * 3, 3);
  }

  private ensureCapacity(vertices: number, faces: number) {
    const position = this.attribute('position');
    const index = this.geometry.index!;
    if (vertices <= position.array.length / 3 && faces <= index.array.length / 3) return;
    // Three's GPU buffers cannot be resized. Release them only when the reserved capacity grows.
    this.geometry.dispose();
    const vertexCapacity = Math.max(
      vertices,
      Math.ceil((position.array.length / 3) * 1.25),
      this.initialVertices + 512,
    );
    const faceCapacity = Math.max(
      faces,
      Math.ceil((index.array.length / 3) * 1.25),
      this.initialFaces + 512,
    );
    for (const [name, attribute] of Object.entries(this.geometry.attributes)) {
      const old = attribute as BufferAttribute;
      const next = new BufferAttribute(
        resize(old.array, vertexCapacity * old.itemSize),
        old.itemSize,
        old.normalized,
      );
      next.name = old.name;
      this.geometry.setAttribute(name, next.setUsage(DynamicDrawUsage));
    }
    this.geometry.setIndex(
      new BufferAttribute(resize(index.array, faceCapacity * 3), 1).setUsage(DynamicDrawUsage),
    );
    this.weldOf = resize(this.weldOf, vertexCapacity);
    this.representative = resize(this.representative, vertexCapacity);
  }

  private syncCounts() {
    for (const attribute of Object.values(this.geometry.attributes))
      Object.assign(attribute, { count: this.vertexCount });
    const index = this.geometry.index!;
    Object.assign(index, { count: this.faceCount * 3 });
    this.geometry.setDrawRange(0, this.faceCount * 3);
  }

  private interpolateVertex(midpoint: number, a: number, b: number) {
    for (const attr of Object.values(this.geometry.attributes) as BufferAttribute[]) {
      for (let axis = 0; axis < attr.itemSize; axis++)
        attr.setComponent(
          midpoint,
          axis,
          (attr.getComponent(a, axis) + attr.getComponent(b, axis)) * 0.5,
        );
      attr.addUpdateRange(midpoint * attr.itemSize, attr.itemSize);
    }
  }

  private splitEdge(a: number, b: number, faces: number[]) {
    const edit: Split = { vertexCount: this.vertexCount, weld: this.weldCount, faces: [] };
    this.ensureCapacity(this.vertexCount + faces.length, this.faceCount + faces.length);
    const weld = this.weldCount++;
    const edges: { a: number; b: number; vertex: number }[] = [];
    const protection = (this.maskAt(a) + this.maskAt(b)) * 0.5;
    for (const id of faces) {
      const previous = this.face(id);
      const start = this.edgeSlot(previous, a, b);
      const u = previous[start];
      const v = previous[(start + 1) % 3];
      const w = previous[(start + 2) % 3];
      const repeated = edges.find((edge) => edge.a === v && edge.b === u);
      const midpoint = repeated?.vertex ?? this.vertexCount++;
      if (!repeated) {
        this.interpolateVertex(midpoint, u, v);
        const normals = this.geometry.getAttribute('normal');
        if (normals) {
          const normal = new Vector3().fromBufferAttribute(normals, midpoint).normalize();
          normals.setXYZ(midpoint, normal.x, normal.y, normal.z);
        }
        this.attribute(maskName).setX(midpoint, protection);
        this.weldOf[midpoint] = weld;
        this.representative[weld] = midpoint;
        edges.push({ a: u, b: v, vertex: midpoint });
      }
      const left: Face = [u, midpoint, w];
      const right: Face = [midpoint, v, w];
      this.editIncidence(id, previous, false);
      const child = this.faceCount++;
      this.setFace(id, left);
      this.setFace(child, right);
      this.editIncidence(id, left, true);
      this.editIncidence(child, right, true);
      this.appendGroups(id, child);
      edit.faces.push({ id, previous, child });
    }
    return edit;
  }

  private appendGroups(id: number, child: number) {
    const groups = this.geometry.groups;
    const matching = groups.filter(({ start, count }) => id * 3 >= start && id * 3 < start + count);
    for (const group of matching) this.geometry.addGroup(child * 3, 3, group.materialIndex);
  }

  private rollback(splits: Split[], groupCount: number) {
    for (let i = splits.length - 1; i >= 0; i--) {
      const { vertexCount, weld, faces } = splits[i];
      for (const { id, previous, child } of faces) {
        this.editIncidence(id, this.face(id), false);
        this.editIncidence(child, this.face(child), false);
        this.setFace(id, previous);
        this.editIncidence(id, previous, true);
      }
      this.incidentEdits.delete(weld);
      this.vertexCount = vertexCount;
      this.weldCount = weld;
      this.faceCount -= faces.length;
    }
    this.geometry.groups.length = groupCount;
    this.syncCounts();
  }

  private *refine(
    settings: SculptDab,
    brushes: { footprint: Footprint; faces: Set<number> }[],
    targetSquared: number,
  ): Generator<void, Split[], void> {
    const splits: Split[] = [];
    const minEdgeSquared = (settings.minEdge ?? 0) ** 2;
    const queue =
      brushes.length === 1
        ? [...brushes[0].faces]
        : [...new Set(brushes.flatMap(({ faces }) => [...faces]))];
    const edited = new Set<number>();
    const points = [new Vector3(), new Vector3(), new Vector3()];

    for (let i = 0; i < queue.length; i++) {
      if (i && (i & batchMask) === 0) yield;
      const id = queue[i];
      if (
        edited.has(id) &&
        !brushes.some(({ faces, footprint }) => faces.has(id) && this.overlaps(id, footprint))
      )
        continue;
      const vertices = this.face(id);
      for (let corner = 0; corner < 3; corner++) this.worldAt(vertices[corner], points[corner]);
      if (
        points[0].distanceToSquared(points[1]) <= targetSquared &&
        points[1].distanceToSquared(points[2]) <= targetSquared &&
        points[2].distanceToSquared(points[0]) <= targetSquared
      )
        continue;
      if (
        settings.brush !== 'mask' &&
        vertices.every((vertex) => this.maskAt(this.weldOf[vertex]) === 1)
      )
        continue;
      let longest = targetSquared;
      let choice: { a: number; b: number; faces: number[] } | undefined;
      for (let edge = 0; edge < 3; edge++) {
        const next = (edge + 1) % 3;
        const length = points[edge].distanceToSquared(points[next]);
        if (length <= longest) continue;
        const a = this.weldOf[vertices[edge]];
        const b = this.weldOf[vertices[next]];
        const faces = this.splittableFaces(a, b);
        if (!faces.length) continue;
        const middle = points[edge].clone().lerp(points[next], 0.5);
        if (
          faces.some((incident) =>
            this.face(incident).some((vertex) => {
              const weld = this.weldOf[vertex];
              return (
                weld !== a &&
                weld !== b &&
                this.worldAt(vertex).distanceToSquared(middle) < minEdgeSquared
              );
            }),
          )
        )
          continue;
        longest = length;
        choice = { a, b, faces };
      }
      if (!choice) continue;
      if (this.faceCount + choice.faces.length > sculptFaceLimit) {
        this.detailLimited = true;
        break;
      }
      if (splits.length >= maxSplitsPerDab) break;
      const split = this.splitEdge(choice.a, choice.b, choice.faces);
      splits.push(split);
      for (const { id: parent, child } of split.faces) {
        for (const { faces } of brushes) if (faces.has(parent)) faces.add(child);
        edited.add(parent);
        edited.add(child);
        queue.push(parent, child);
      }
    }
    for (const { faces, footprint } of brushes)
      for (const id of edited) if (faces.has(id) && !this.overlaps(id, footprint)) faces.delete(id);
    return splits;
  }

  private weight(footprint: Footprint, point: Vector3, settings: SculptDab) {
    const distance = footprint.distance(point);
    if (!(distance < 1)) return 0;
    // Heal the entire center of a dent, then feather the outer half.
    const weight =
      footprint.heal && settings.falloff === 'soft'
        ? Math.min(1, 2 * (1 - distance))
        : 1 - distance;
    switch (settings.falloff) {
      case 'linear':
        return weight;
      case 'hard':
        return 1;
      case 'soft':
        return weight * weight * (3 - 2 * weight);
    }
  }

  private worldFaceCross(start: number) {
    const index = this.geometry.index!.array;
    const [a, b, c] = this.facePoints;
    this.worldAt(index[start], a);
    this.worldAt(index[start + 1], b).sub(a);
    this.worldAt(index[start + 2], c).sub(a);
    return b.cross(c);
  }

  private rimCorners() {
    const original = boundaryCorners(this.adjacent);
    const edits = this.incidentEdits;
    if (!original?.length || (!this.splitWelds.length && !edits.size)) return original;
    const split = editedWelds(this.splitWelds);
    const limit = rimIndexLimit(this.faceCount * 3);
    if (!split || edits.size > limit) return null;

    // A split can move an exposed edge to a new corner or face. Replace
    // every outgoing edge of an edited weld using its current incident
    // faces, including edges that used to be nonmanifold.
    const index = this.geometry.index!.array;
    const corners: number[] = [];
    for (const i of original) {
      const weld = this.weldOf[index[i]];
      if (!this.splitWelds[weld] && !edits.has(weld)) corners.push(i);
    }
    for (const weld of split) {
      if (edits.has(weld)) continue;
      const start = this.cornerStart[weld],
        end = this.cornerStart[weld + 1];
      if (corners.length + end - start > limit) return null;
      for (let j = start; j < end; j++) corners.push(this.incidentCorners[j]);
    }
    for (const [weld, faces] of edits) {
      if (corners.length + faces.size * 3 > limit) return null;
      for (const face of faces)
        for (let i = face * 3; i < face * 3 + 3; i++)
          if (this.weldOf[index[i]] === weld) corners.push(i);
    }
    // The first edge fixes the starting vertex and triangulation of each rim.
    return Uint32Array.from(corners).sort();
  }

  private *rimEdges() {
    const index = this.geometry.index!.array;
    const candidates = this.rimCorners();
    const count = candidates?.length ?? this.faceCount * 3;
    const stable = !this.splitWelds.length && !this.incidentEdits.size;
    for (let j = 0; j < count; j++) {
      const i = candidates ? candidates[j] : j;
      if (stable && this.adjacent[i] !== -1) continue;
      const face = Math.floor(i / 3);
      const vertex = index[i % 3 === 2 ? i - 2 : i + 1];
      const from = this.weldOf[vertex],
        to = this.weldOf[index[i]];
      if (from === to) continue;
      const edited = !stable && (this.splitWelds[to] || this.incidentEdits.has(to));
      if (edited ? this.neighbors(from, to).length !== 1 : this.adjacent[i] !== -1) continue;
      yield {
        vertex,
        from,
        to,
        face,
        normal: this.worldFaceCross(face * 3)
          .clone()
          .normalize(),
      };
    }
  }

  /** Read the rims once per draft. A stroke elsewhere on a large scan
   * must not have to re-scan every edge on every pointer sample. */
  prepareOpenings() {
    if (this.openings) return this.openings;
    this.prepare();
    const openings = sculptOpenings(
      this.rimEdges(),
      (vertex) => this.worldAt(vertex),
      this.rimFaces,
    );
    this.rimFaces = new Map();
    for (const hole of openings) for (const edge of hole.rim) this.rimFaces.set(edge.face, hole);
    this.openings = openings;
    return openings;
  }

  pickOpening(caster: Raycaster) {
    return pickOpening(this.prepareOpenings(), caster, this.orientation);
  }

  /** A stroke can start just outside a hole. Only snap to the rim on
   * the touched face, never to a nearby opening on another surface. */
  rimOpening(hit: SculptHit, radius: number) {
    const openings = this.prepareOpenings();
    if (!openings.length) return;
    const corners = this.face(hit.face).map((v) => this.weldOf[v]);
    const edge = new Line3();
    const point = new Vector3();
    let best = radius * 0.25;
    let nearest: Opening | undefined;
    for (const opening of openings) {
      if (
        opening.closed ||
        opening.bounds.distanceToPoint(hit.point) > best ||
        opening.normal.dot(hit.normal) * this.orientation < 0.5
      )
        continue;
      for (let i = 0; i < opening.rim.length; i++) {
        const { vertex, to } = opening.rim[i];
        if (!corners.includes(this.weldOf[vertex]) && !corners.includes(to)) continue;
        edge.set(opening.points[i], opening.points[(i + 1) % opening.points.length]);
        const distance = edge.closestPointToPoint(hit.point, true, point).distanceTo(hit.point);
        if (distance > best) continue;
        nearest = opening;
        best = distance;
      }
    }
    return nearest;
  }

  private *obstructed(patch: ReturnType<typeof openingGuard>) {
    const face = new Triangle();
    const position = this.attribute('position');
    const index = this.geometry.index!.array;
    const crosses = (id: number) => {
      face.a.fromBufferAttribute(position, index[3 * id]);
      face.b.fromBufferAttribute(position, index[3 * id + 1]);
      face.c.fromBufferAttribute(position, index[3 * id + 2]);
      return patch.intersects(face);
    };
    const tree = this.source.boundsTree;
    if (tree instanceof MeshBVH) {
      if (boxQuery(tree)(patch.bounds, (id) => !this.edited[id] && crosses(id))) return true;
      for (const bucket of this.editedFaceBuckets.values())
        if (bucket.bounds.intersectsBox(patch.bounds) && bucket.faces.some(crosses)) return true;
    } else {
      for (let id = 0; id < this.faceCount; id++) {
        if (id && (id & batchMask) === 0) yield;
        if (crosses(id)) return true;
      }
    }
    return false;
  }

  private *curveOpening(opening: Opening, settings: SculptDab) {
    const { normal, rim, points } = opening;
    if (
      rim.every((edge) => normal.dot(edge.normal) > 0.9999) ||
      rim.some((edge) => normal.dot(edge.normal) < 0.5)
    )
      return;
    const center = opening.bounds.getCenter(new Vector3());
    const radius = Math.max(...points.map((p) => p.distanceTo(center)));
    const read = new Footprint(
      { point: center, face: rim[0].face, normal: normal.clone().multiplyScalar(this.orientation) },
      radius * healReach,
      1,
    );
    const { faces } = yield* this.patch(read, Infinity);
    const samples: Vector3[] = [];
    const step = Math.max(1, faces.length / 384);
    const relative = (p: Vector3) => p.sub(center).divideScalar(radius);
    for (let i = 0; i < faces.length; i += step)
      for (const v of this.face(faces[Math.floor(i)])) samples.push(relative(this.worldAt(v)));
    const surface = fitOpeningSurface(samples, normal);
    if (!surface) return;
    const target = Math.max(
      2 * settings.minEdge,
      radius * MathUtils.lerp(0.9, 0.24, settings.detail),
    );
    return shapeOpening(
      opening,
      (p) => radius * surface.offset(relative(p.clone())),
      target,
      radius,
      settings.minEdge,
    );
  }

  private *fillOpening(opening: Opening, settings: SculptDab) {
    const { rim } = opening;
    if (opening.closed) return false;
    if (rim.some(({ vertex }) => this.maskAt(this.weldOf[vertex]) > 0)) {
      this.healingIssue = 'mask';
      return false;
    }
    if (this.faceCount + opening.triangles.length > sculptFaceLimit) {
      this.detailLimited = true;
      this.healingIssue = 'limit';
      return false;
    }
    let shaped = yield* this.curveOpening(opening, settings);
    if (shaped && this.faceCount + shaped.triangles.length > sculptFaceLimit) {
      this.detailLimited = true;
      shaped = undefined;
    }
    const triangles = shaped?.triangles ?? opening.triangles;
    // A rim edge must still be exposed. A new diagonal may not create
    // a third face on an existing edge, even on a folded scan.
    for (const triangle of triangles) {
      for (let i = 0; i < 3; i++) {
        const a = triangle[i],
          b = triangle[(i + 1) % 3];
        if (a >= rim.length || b >= rim.length) continue;
        const incident = this.neighbors(this.weldOf[rim[a].vertex], this.weldOf[rim[b].vertex]);
        if (incident.length !== ((a + 1) % rim.length === b ? 1 : 0)) return false;
      }
    }
    const vertices = rim.map((edge) => edge.vertex);
    const positions = this.attribute('position');
    const points = vertices.map((v) => new Vector3().fromBufferAttribute(positions, v));
    if (shaped) {
      for (const p of shaped.points.slice(rim.length)) {
        const local = p.applyMatrix4(this.inverse);
        if (positions.array instanceof Float32Array)
          local.set(Math.fround(local.x), Math.fround(local.y), Math.fround(local.z));
        points.push(local);
      }
    }
    if (yield* this.obstructed(openingGuard(points, triangles))) {
      this.healingIssue = 'obstructed';
      return false;
    }
    this.ensureCapacity(this.vertexCount + points.length, this.faceCount + triangles.length);
    if (shaped) {
      for (const [a, b] of shaped.parents) {
        const v = this.vertexCount++;
        this.interpolateVertex(v, vertices[a], vertices[b]);
        const p = points[vertices.length];
        this.attribute('position').setXYZ(v, p.x, p.y, p.z);
        this.geometry.boundingBox?.expandByPoint(p);
        const sphere = this.geometry.boundingSphere;
        if (sphere) sphere.radius = Math.max(sphere.radius, p.distanceTo(sphere.center));
        this.weldOf[v] = this.weldCount;
        this.representative[this.weldCount++] = v;
        vertices.push(v);
      }
      for (const attr of Object.values(this.geometry.attributes)) attr.needsUpdate = true;
    }
    const normals = this.attribute('normal');
    if (normals) {
      const sums = vertices.map(() => new Vector3());
      const a = new Vector3(),
        b = new Vector3();
      for (const [i, j, k] of triangles) {
        const cross = a.subVectors(points[j], points[i]).cross(b.subVectors(points[k], points[i]));
        for (const corner of [i, j, k]) sums[corner].add(cross);
      }
      // Reuse smooth rim vertices. At a hard edge give the patch its own
      // shading while keeping the exact weld, color and other attributes.
      for (let i = 0; i < vertices.length; i++) {
        const vertex = vertices[i],
          normal = sums[i].normalize();
        if (i >= rim.length) {
          normals.setXYZ(vertex, normal.x, normal.y, normal.z);
          continue;
        }
        if (normal.dot(a.fromBufferAttribute(normals, vertex)) > 0.95) continue;
        const copy = this.vertexCount++;
        for (const attr of Object.values(this.geometry.attributes) as BufferAttribute[]) {
          const size = attr.itemSize;
          attr.array.copyWithin(copy * size, vertex * size, (vertex + 1) * size);
          attr.addUpdateRange(copy * size, size);
          attr.needsUpdate = true;
        }
        normals.setXYZ(copy, normal.x, normal.y, normal.z);
        this.weldOf[copy] = this.weldOf[vertex];
        vertices[i] = copy;
      }
    }
    for (const [i, j, k] of triangles) {
      const id = this.faceCount++;
      const face: Face = [vertices[i], vertices[j], vertices[k]];
      this.setFace(id, face);
      this.editIncidence(id, face, true);
      this.appendGroups((rim[i] ?? rim[j] ?? rim[k] ?? rim[0]).face, id);
      this.trackEditedFace(id);
    }
    this.syncCounts();
    this.geometry.index!.needsUpdate = true;
    opening.closed = this.changed = true;
    return true;
  }

  /** Walk the fan once, keeping the first front-facing encounter order.
   * As in splittableFaces, reject collapsed, same-direction or third faces. */
  private neighborsOf(weld: number, footprint: Footprint, surface?: Vector3) {
    const neighbors = new Set<number>();
    const directions = new Map<number, number>();
    const index = this.geometry.index!.array;
    let last = -1;
    for (const id of this.incidentFaces(weld)) {
      if (id === last) continue;
      last = id;
      const start = id * 3;
      const normal = this.worldFaceCross(start);
      surface?.add(normal);
      const area = normal.lengthSq();
      const valid = Number.isFinite(area) && area > 0;
      const facing = normal.dot(footprint.normal) * this.orientation > 0;
      for (let corner = 0; corner < 3; corner++) {
        const neighbor = this.weldOf[index[start + corner]];
        if (neighbor === weld) continue;
        const direction = this.weldOf[index[start + ((corner + 1) % 3)]] === weld ? 1 : 2;
        const seen = directions.get(neighbor) ?? 0;
        if (!valid || (seen & direction) !== 0) {
          directions.set(neighbor, 3);
          neighbors.delete(neighbor);
        } else {
          directions.set(neighbor, seen | direction);
          if (facing) neighbors.add(neighbor);
        }
      }
    }
    surface?.multiplyScalar(this.orientation).normalize();
    return neighbors;
  }

  private surfaceNormal(weld: number) {
    const normal = new Vector3();
    let last = -1;
    for (const id of this.incidentFaces(weld)) {
      if (id === last) continue;
      last = id;
      normal.add(this.worldFaceCross(id * 3));
    }
    return normal.multiplyScalar(this.orientation).normalize();
  }

  private displacement(
    weld: number,
    point: Vector3,
    footprint: Footprint,
    settings: SculptDab,
    strength: number,
    mirrored: boolean,
  ) {
    const { hit, normal } = footprint;
    const sign = settings.inverted ? -1 : 1;
    const relative = this.faceEdges[0].subVectors(point, hit.point);
    const height = relative.dot(normal);
    const depth = settings.radius * strength;
    switch (settings.brush) {
      case 'draw':
        return this.faceEdges[1].copy(normal).multiplyScalar(sign * depth * 0.2);
      case 'inflate':
        return this.surfaceNormal(weld).multiplyScalar(sign * depth * 0.2);
      case 'grab':
        return (
          (mirrored ? settings.mirror?.grab : settings.grab)?.clone().multiplyScalar(strength) ??
          new Vector3()
        );
      case 'flatten':
        return normal.clone().multiplyScalar(-height * strength);
      case 'heal': {
        const surface = footprint.heal;
        const offset = surface?.offset(relative.divideScalar(settings.radius)) ?? 0;
        if (!surface || Math.abs(offset) < 5e-4 || Math.abs(offset) > maxHealOffset)
          return this.faceEdges[1].set(0, 0, 0);
        return this.faceEdges[1].copy(surface.direction).multiplyScalar(depth * offset);
      }
      case 'clay': {
        const layer = Math.max(0, settings.radius * 0.16 - sign * height);
        return normal
          .clone()
          .multiplyScalar(sign * Math.min(layer, settings.radius * 0.22) * strength);
      }
      case 'crease':
      case 'ridge': {
        const toward = new Vector3().subVectors(hit.point, point);
        toward.addScaledVector(normal, -toward.dot(normal));
        if (hit.tangent) toward.addScaledVector(footprint.tangent, -toward.dot(footprint.tangent));
        const direction = settings.brush === 'ridge' ? sign : -sign;
        return toward
          .multiplyScalar(MathUtils.clamp(settings.pinch ?? 0.5, 0, 1) * strength * 0.4)
          .addScaledVector(normal, direction * depth * 0.22);
      }
      case 'smooth': {
        const surface = new Vector3();
        const neighbors = this.neighborsOf(weld, footprint, surface);
        if (neighbors.size < 2) return new Vector3();
        const center = new Vector3();
        for (const neighbor of neighbors) center.add(this.worldAt(this.representative[neighbor]));
        center.divideScalar(neighbors.size).sub(point);
        return surface.multiplyScalar(center.dot(surface) * strength * 0.65);
      }
      case 'mask':
        return new Vector3();
    }
  }

  private renderVertices(weld: number) {
    if (this.vertexCount === this.weldCount) return [this.representative[weld]];
    const edited = this.incidentEdits.get(weld);
    if (edited) {
      const vertices = new Set<number>();
      for (const face of edited)
        for (const vertex of this.face(face))
          if (this.weldOf[vertex] === weld) vertices.add(vertex);
      return vertices;
    }
    const start = this.cornerStart[weld],
      end = this.cornerStart[weld + 1];
    const index = this.geometry.index!.array;
    // Most fans have only a few corners. Bound linear searches for
    // high-valence vertices, such as the poles of a sphere.
    if (end - start <= 24) {
      const vertices: number[] = [];
      for (let i = start; i < end; i++) {
        const vertex = index[this.incidentCorners[i]];
        if (!vertices.includes(vertex)) vertices.push(vertex);
      }
      return vertices;
    }
    const vertices = new Set<number>();
    for (let i = start; i < end; i++) vertices.add(index[this.incidentCorners[i]]);
    return vertices;
  }

  private localFaceCross(id: number, cross: Vector3, values?: Float32Array) {
    const index = this.geometry.index!.array;
    const start = id * 3;
    if (values) {
      const a = index[start] * 3,
        b = index[start + 1] * 3,
        c = index[start + 2] * 3;
      const bx = values[b] - values[a],
        by = values[b + 1] - values[a + 1],
        bz = values[b + 2] - values[a + 2];
      const cx = values[c] - values[a],
        cy = values[c + 1] - values[a + 1],
        cz = values[c + 2] - values[a + 2];
      cross.set(by * cz - bz * cy, bz * cx - bx * cz, bx * cy - by * cx);
    } else {
      const position = this.attribute('position');
      const a = this.facePoints[0].fromBufferAttribute(position, index[start]);
      cross
        .fromBufferAttribute(position, index[start + 1])
        .sub(a)
        .cross(this.facePoints[1].fromBufferAttribute(position, index[start + 2]).sub(a));
    }
    return Number.isFinite(cross.lengthSq()) ? cross : cross.set(0, 0, 0);
  }

  private *applyMoves(moves: SculptMove[]): Generator<void, void, void> {
    const position = this.attribute('position');
    const bounds = this.geometry.boundingBox;
    const sphere = this.geometry.boundingSphere;
    let first = this.vertexCount;
    let last = -1;
    const batch = moves.length > 4096;
    let count = 0;
    for (const { weld, local } of moves) {
      if (count && (count & batchMask) === 0) yield;
      count++;
      for (const vertex of this.renderVertices(weld)) {
        position.setXYZ(vertex, local.x, local.y, local.z);
        if (batch) {
          first = Math.min(first, vertex);
          last = Math.max(last, vertex);
        } else position.addUpdateRange(vertex * 3, 3);
      }
      bounds?.expandByPoint(local);
      if (sphere) sphere.radius = Math.max(sphere.radius, local.distanceTo(sphere.center));
    }
    if (batch) position.addUpdateRange(first * 3, (last - first + 1) * 3);
    position.needsUpdate = true;
  }

  // Without an index or subdivisions each render vertex belongs to just
  // one face. Rotate its three authored normals by the same face rotation.
  private *deformUnindexed(
    moves: SculptMove[],
    faces: number[],
    output: BufferAttribute,
    batch: boolean,
  ): Generator<void, void, void> {
    const values = packedVectors(this.geometry, 'position');
    const before = new Float64Array(faces.length * 3);
    const current = new Vector3(),
      previous = new Vector3(),
      normal = new Vector3();
    const rotate = new Quaternion();

    let first = this.faceCount,
      last = -1;
    for (let i = 0; i < faces.length; i++) {
      if (i && (i & batchMask) === 0) yield;
      const face = faces[i];
      if (batch) {
        first = Math.min(first, face);
        last = Math.max(last, face);
      }
      // Add to zero just as in the indexed sum, including signed zeros.
      previous
        .set(0, 0, 0)
        .add(this.localFaceCross(face, current, values))
        .normalize()
        .toArray(before, i * 3);
    }
    yield* this.applyMoves(moves);
    for (let i = 0; i < faces.length; i++) {
      if (i && (i & batchMask) === 0) yield;
      const face = faces[i];
      previous.fromArray(before, i * 3);
      current
        .set(0, 0, 0)
        .add(this.localFaceCross(face, normal, values))
        .normalize();
      if (!previous.lengthSq() || !current.lengthSq()) continue;
      rotate.setFromUnitVectors(previous, current);
      for (let vertex = face * 3; vertex < face * 3 + 3; vertex++) {
        normal.fromBufferAttribute(output, vertex).applyQuaternion(rotate).normalize();
        output.setXYZ(vertex, normal.x, normal.y, normal.z);
      }
      if (!batch) output.addUpdateRange(face * 9, 9);
    }
    if (batch) output.addUpdateRange(first * 9, (last - first + 1) * 9);
    output.needsUpdate = true;
  }

  /** Accumulate area-weighted render normals in flat buffers for widely affected surfaces. */
  private *deformDense(
    moves: SculptMove[],
    changedFaces: number[],
    output: BufferAttribute,
  ): Generator<void, void, void> {
    const index = this.geometry.index!.array;
    const affected = new Uint8Array(this.vertexCount);
    let first = this.vertexCount;
    let last = -1;
    let count = 0;
    for (const face of changedFaces) {
      if (count && (count & batchMask) === 0) yield;
      count++;
      for (let corner = face * 3; corner < face * 3 + 3; corner++) {
        const vertex = index[corner];
        affected[vertex] = 1;
        first = Math.min(first, vertex);
        last = Math.max(last, vertex);
      }
    }
    const size = (last - first + 1) * 3;
    const faceCross = new Vector3();
    const values = packedVectors(this.geometry, 'position');
    const accumulate = function* (this: SculptMesh): Generator<void, Float64Array, void> {
      const sums = new Float64Array(size);
      for (let face = 0; face < this.faceCount; face++) {
        if (face && (face & batchMask) === 0) yield;
        const corner = face * 3;
        const a = index[corner];
        const b = index[corner + 1];
        const c = index[corner + 2];
        if (!(affected[a] || affected[b] || affected[c])) continue;
        this.localFaceCross(face, faceCross, values);
        // Repeated corners form a zero-area face and contribute nothing.
        for (let offset = 0; offset < 3; offset++) {
          const vertex = index[corner + offset];
          if (!affected[vertex]) continue;
          const component = (vertex - first) * 3;
          sums[component] += faceCross.x;
          sums[component + 1] += faceCross.y;
          sums[component + 2] += faceCross.z;
        }
      }
      return sums;
    };
    const before = yield* accumulate.call(this);
    yield* this.applyMoves(moves);
    const after = yield* accumulate.call(this);
    const previous = new Vector3();
    const current = new Vector3();
    const normal = new Vector3();
    const rotate = new Quaternion();
    for (let vertex = first; vertex <= last; vertex++) {
      if (vertex !== first && (vertex & batchMask) === 0) yield;
      if (!affected[vertex]) continue;
      const component = (vertex - first) * 3;
      previous.fromArray(before, component);
      current.fromArray(after, component);
      if (!previous.lengthSq() || !current.lengthSq()) continue;
      rotate.setFromUnitVectors(previous.normalize(), current.normalize());
      normal.fromBufferAttribute(output, vertex).applyQuaternion(rotate).normalize();
      output.setXYZ(vertex, normal.x, normal.y, normal.z);
    }
    output.addUpdateRange(first * 3, size);
    output.needsUpdate = true;
  }

  private *deform(moves: SculptMove[]): Generator<void, void, void> {
    const outputNormals = this.geometry.getAttribute('normal') as BufferAttribute | undefined;
    const changedFaces: number[] = [];
    const { marks, stamp } = this.visit(this.faceCount);
    let count = 0;
    const mark = (face: number) => {
      if (marks[face] === stamp) return;
      marks[face] = stamp;
      changedFaces.push(face);
    };
    for (const { weld } of moves) {
      if (count && (count & batchMask) === 0) yield;
      count++;
      const edited = this.incidentEdits.get(weld);
      if (edited) for (const face of edited) mark(face);
      else
        for (let i = this.cornerStart[weld]; i < this.cornerStart[weld + 1]; i++)
          mark(Math.floor(this.incidentCorners[i] / 3));
    }
    const independent = !this.source.index && this.faceCount === this.initialFaces;
    const wide = changedFaces.length > Math.max(4096, this.faceCount / 8);
    if (outputNormals && (independent || wide)) {
      if (independent) yield* this.deformUnindexed(moves, changedFaces, outputNormals, wide);
      else yield* this.deformDense(moves, changedFaces, outputNormals);
      yield* this.trackEditedFaces(changedFaces);
      return;
    }
    const index = this.geometry.index!.array;
    const vertices: number[] = [];
    const normals: Vector3[] = [];
    const cross = new Vector3();
    const values = packedVectors(this.geometry, 'position');
    const sum = (vertex: number, normal: Vector3) => {
      const weld = this.weldOf[vertex];
      let last = -1;
      normal.set(0, 0, 0);
      const add = (face: number) => {
        // Repeated corners are adjacent in the original list. Edited lists
        // already contain each face once. Only sum this side of a seam.
        if (face === last) return;
        last = face;
        const start = face * 3;
        if (
          this.vertexCount !== this.weldCount &&
          index[start] !== vertex &&
          index[start + 1] !== vertex &&
          index[start + 2] !== vertex
        )
          return;
        normal.add(this.localFaceCross(face, cross, values));
      };
      const edited = this.incidentEdits.get(weld);
      if (edited) for (const face of edited) add(face);
      else
        for (let i = this.cornerStart[weld]; i < this.cornerStart[weld + 1]; i++)
          add(Math.floor(this.incidentCorners[i] / 3));
      return normal.normalize();
    };
    if (outputNormals) {
      const { marks, stamp } = this.visit(this.vertexCount);
      for (const face of changedFaces) {
        if ((count++ & batchMask) === 0) yield;
        for (let corner = face * 3; corner < face * 3 + 3; corner++) {
          const vertex = index[corner];
          if (marks[vertex] === stamp) continue;
          marks[vertex] = stamp;
          vertices.push(vertex);
          normals.push(sum(vertex, new Vector3()));
        }
      }
    }
    yield* this.applyMoves(moves);
    if (outputNormals) {
      const rotate = new Quaternion();
      const normal = new Vector3();
      const current = new Vector3();
      for (let i = 0; i < vertices.length; i++) {
        if ((count++ & batchMask) === 0) yield;
        const vertex = vertices[i];
        const previous = normals[i];
        sum(vertex, current);
        if (!previous.lengthSq() || !current.lengthSq()) continue;
        rotate.setFromUnitVectors(previous, current);
        normal.fromBufferAttribute(outputNormals, vertex).applyQuaternion(rotate).normalize();
        outputNormals.setXYZ(vertex, normal.x, normal.y, normal.z);
        outputNormals.addUpdateRange(vertex * 3, 3);
      }
      outputNormals.needsUpdate = true;
    }
    yield* this.trackEditedFaces(changedFaces);
  }

  private *trackEditedFaces(faces: number[]) {
    let count = 0;
    for (const face of faces) {
      if (count && (count & batchMask) === 0) yield;
      count++;
      this.trackEditedFace(face);
    }
  }

  /** Check the whole fan, including the fixed side of the brush and mask
   * borders. Back off a move if it would reverse or flatten a triangle. */
  private *limitHealing(moves: SculptMove[]) {
    const targets = new Map<number, Vector3>();
    for (const { weld, local } of moves) targets.set(weld, local);
    const position = this.attribute('position');
    const a = new Vector3(),
      b = new Vector3(),
      c = new Vector3(),
      before = new Vector3();
    const read = (vertex: number, out: Vector3) => {
      const target = targets.get(this.weldOf[vertex]);
      return target ? out.copy(target) : out.fromBufferAttribute(position, vertex);
    };
    for (let pass = 0; pass <= 6; pass++) {
      const reduce = new Set<number>();
      const { marks, stamp } = this.visit(this.faceCount);
      let count = 0;
      for (const weld of targets.keys()) {
        for (const id of this.incidentFaces(weld)) {
          if (marks[id] === stamp) continue;
          if ((++count & batchMask) === 0) yield;
          marks[id] = stamp;
          const face = this.face(id);
          this.localFaceCross(id, before);
          read(face[0], a);
          const after = read(face[1], b).sub(a).cross(read(face[2], c).sub(a));
          if (after.dot(before) >= 0.001 * before.lengthSq()) continue;
          for (const vertex of face) reduce.add(this.weldOf[vertex]);
        }
      }
      if (!reduce.size) return;
      if (pass === 6) {
        moves.length = 0;
        return;
      }
      for (const weld of reduce) {
        const target = targets.get(weld);
        if (!target) continue;
        // Leave a little height on vertical walls that would otherwise
        // collapse exactly. Larger reversals need more conservative steps.
        target.lerp(
          a.fromBufferAttribute(position, this.representative[weld]),
          pass === 0 ? 0.005 : 0.5,
        );
        if (position.array instanceof Float32Array)
          target.set(Math.fround(target.x), Math.fround(target.y), Math.fround(target.z));
      }
    }
  }

  dab(settings: SculptDab): boolean {
    const work = this.dabWork(settings);
    let result = work.next();
    while (!result.done) result = work.next();
    return result.value;
  }

  /** A cancellable draft operation. The source geometry remains immutable between batches. */
  *dabWork(settings: SculptDab): Generator<void, boolean, void> {
    if (!(settings.radius > 0 && settings.strength > 0) || !this.orientation) return false;
    if (settings.brush !== 'grab') this.grabSamples = undefined;
    else if (!settings.grab?.lengthSq() && !settings.mirror?.grab?.lengthSq()) return false;
    this.prepare();
    let filled = false;
    let groupCount = 0;
    let samples = this.grabSamples;
    let splits: Split[] = [];
    let count = 0;
    const moves: SculptMove[] = [];
    // Keep weld and weight pairs together without an object per sample.
    const masks: number[] = [];
    const before = new Vector3();
    const sample = (weld: number, footprint: Footprint, weight: number, mirrored: boolean) => {
      const protection = this.maskAt(weld);
      const strength = Math.min(1, settings.strength) * weight;
      if (settings.brush === 'mask') {
        let next = protection + (settings.inverted ? -strength : strength);
        if (settings.softenMask) {
          const neighbors = this.neighborsOf(weld, footprint);
          if (!neighbors.size) return;
          let mean = 0;
          for (const neighbor of neighbors) mean += this.maskAt(neighbor);
          next = MathUtils.lerp(protection, mean / neighbors.size, strength);
        }
        next = Math.fround(MathUtils.clamp(next, 0, 1));
        if (next !== protection) masks.push(weld, next);
      } else if (protection < 1) {
        const vertex = this.representative[weld];
        const point = this.worldAt(vertex);
        const displacement = this.displacement(
          weld,
          point,
          footprint,
          settings,
          strength * (1 - protection),
          mirrored,
        );
        if (!(displacement.lengthSq() > 1e-24)) return;
        const local = point.add(displacement).applyMatrix4(this.inverse);
        const position = this.attribute('position');
        before.fromBufferAttribute(position, vertex);
        if (!Number.isFinite(local.x) || !Number.isFinite(local.y) || !Number.isFinite(local.z))
          return;
        if (position.array instanceof Float32Array)
          local.set(Math.fround(local.x), Math.fround(local.y), Math.fround(local.z));
        if (!local.equals(before)) moves.push({ weld, local });
      }
    };
    if (!samples) {
      const hits: SculptHit[] = [settings];
      if (settings.mirror) hits.push(settings.mirror);
      const target = Math.max(
        settings.minEdge * 2,
        settings.radius * MathUtils.lerp(0.95, 0.22, settings.detail),
      );
      const patches = [];
      const targetSquared = target ** 2;
      for (const hit of hits) {
        let footprint: Footprint;
        if (settings.brush === 'heal') {
          if (hit.opening && settings.fillOpenings === false) continue;
          const hole =
            settings.fillOpenings !== false
              ? (hit.opening ?? this.rimOpening(hit, settings.radius))
              : undefined;
          if (hole) {
            if (hole.closed || !this.prepareOpenings().includes(hole)) continue;
            if (!coverOpening(hole, hit.point, settings.radius)) this.healingIssue = 'coverage';
            else if (yield* this.fillOpening(hole, settings)) filled = true;
            continue;
          }
          const read = new Footprint(hit, settings.radius * healReach, 1);
          const support = yield* this.patch(read, Infinity, true);
          const surface = fitHealingSurface(hit.point, settings.radius, support.faces, (face) =>
            this.face(face).map((vertex) => this.worldAt(vertex)),
          );
          if (!surface || Math.abs(surface.offset(origin)) > maxHealOffset) {
            this.healingIssue = 'radius';
            continue;
          }
          const normal = surface.direction.clone().multiplyScalar(this.orientation);
          footprint = new Footprint({ ...hit, normal }, settings.radius, 1);
          footprint.heal = surface;
        } else footprint = new Footprint(hit, settings.radius, settings.aspect ?? 1);
        const patch = yield* this.patch(footprint, targetSquared);
        patches.push({ footprint, ...patch, mirrored: hit === settings.mirror });
      }
      let brushes: { footprint: Footprint; faces: Iterable<number>; mirrored: boolean }[] = patches;
      if (patches.some((p) => p.refine)) {
        groupCount = this.geometry.groups.length;
        const mutable = patches.map((p) => ({ ...p, faces: new Set(p.faces) }));
        splits = yield* this.refine(settings, mutable, targetSquared);
        brushes = mutable;
      }
      // Grab reuses its footprint on subsequent moves. Symmetry resolves
      // overlaps before applying the brush. Otherwise evaluate each weld now.
      if (settings.mirror || settings.brush === 'grab') samples = [];
      // Each pass visits a weld once. Only a mirrored overlap can replace
      // an earlier sample, and only when its weight is strictly greater.
      const direct = settings.mirror ? new Map<number, number>() : undefined;
      const index = this.geometry.index!.array;
      const point = new Vector3();
      for (const { footprint, faces, mirrored } of brushes) {
        const { marks, stamp } = this.visit(this.weldCount);
        for (const face of faces) {
          if (count && (count & batchMask) === 0) yield;
          count++;
          for (let i = face * 3; i < face * 3 + 3; i++) {
            const vertex = index[i];
            const weld = this.weldOf[vertex];
            if (marks[weld] === stamp) continue;
            marks[weld] = stamp;
            const weight = this.weight(footprint, this.worldAt(vertex, point), settings);
            if (!(weight > 0)) continue;
            if (!samples) {
              sample(weld, footprint, weight, mirrored);
              continue;
            }
            const previous = mirrored ? direct?.get(weld) : undefined;
            if (previous === undefined) {
              if (!mirrored) direct?.set(weld, samples.length);
              samples.push({ weld, footprint, weight, mirrored });
            } else if (weight > samples[previous].weight)
              samples[previous] = { weld, footprint, weight, mirrored };
          }
        }
      }
    }
    if (samples)
      for (const { weld, footprint, weight, mirrored } of samples) {
        if (count && (count & batchMask) === 0) yield;
        count++;
        sample(weld, footprint, weight, mirrored);
      }
    if (settings.brush === 'heal' && moves.length) yield* this.limitHealing(moves);
    if (!moves.length && !masks.length) {
      if (splits.length) this.rollback(splits, groupCount);
      return filled;
    }
    if (settings.brush === 'grab') this.grabSamples = samples;
    if (splits.length) {
      this.syncCounts();
      for (const attribute of Object.values(this.geometry.attributes) as BufferAttribute[])
        attribute.needsUpdate = true;
      this.geometry.index!.needsUpdate = true;
      for (const split of splits)
        for (const { id, child } of split.faces) {
          this.trackEditedFace(id);
          this.trackEditedFace(child);
        }
    }
    if (moves.length) yield* this.deform(moves);
    if (masks.length) {
      const mask = this.attribute(maskName);
      const batch = masks.length > 2 * 4096;
      let first = this.vertexCount;
      let last = -1;
      for (let i = 0; i < masks.length; i += 2) {
        const weld = masks[i],
          value = masks[i + 1];
        if (count && (count & batchMask) === 0) yield;
        count++;
        for (const vertex of this.renderVertices(weld)) {
          mask.setX(vertex, value);
          if (batch) {
            first = Math.min(first, vertex);
            last = Math.max(last, vertex);
          } else mask.addUpdateRange(vertex, 1);
        }
      }
      if (batch) mask.addUpdateRange(first, last - first + 1);
      mask.needsUpdate = true;
    }
    this.changed ||= moves.length > 0 || this.vertexCount !== this.initialVertices;
    return true;
  }

  private refitPicking(geometry: BufferGeometry) {
    const sourceTree = this.source.boundsTree;
    if (
      !(sourceTree instanceof MeshBVH) ||
      this.faceCount !== this.initialFaces ||
      !this.editedFaceCount
    )
      return;
    const data = MeshBVH.serialize(sourceTree, { cloneBuffers: false });
    const roots = data.roots.map((root) => root.slice(0));
    const tree = MeshBVH.deserialize({ ...data, roots }, geometry, { setIndex: false });
    if (this.editedFaceCount * 4 > this.faceCount) refitSpatialIndex(tree);
    else {
      const dirtyBounds = new Box3();
      const sourcePosition = this.source.getAttribute('position');
      const point = new Vector3();
      for (const bucket of this.editedFaceBuckets.values())
        for (const face of bucket.faces) {
          for (let offset = 0; offset < 3; offset++) {
            const corner = face * 3 + offset;
            const vertex = this.source.index?.getX(corner) ?? corner;
            dirtyBounds.expandByPoint(point.fromBufferAttribute(sourcePosition, vertex));
          }
        }
      const nodes = new Set<number>();
      sourceTree.shapecast({
        intersectsBounds: (bounds, _leaf, _score, _depth, node) => {
          if (!bounds.intersectsBox(dirtyBounds)) return false;
          nodes.add(node);
          return true;
        },
      });
      tree.refit(nodes);
    }
    geometry.boundsTree = tree;
  }

  finish() {
    if (!this.changed) return null;
    const geometry = new BufferGeometry();
    geometry.name = this.geometry.name;
    geometry.userData = { ...this.geometry.userData };
    for (const [name, attribute] of Object.entries(this.geometry.attributes)) {
      if (name === maskName) continue;
      const { array, itemSize, normalized } = attribute;
      const original = this.source.getAttribute(name);
      if (
        name !== 'position' &&
        name !== 'normal' &&
        this.vertexCount === this.initialVertices &&
        original instanceof BufferAttribute &&
        original.count === this.vertexCount
      ) {
        geometry.setAttribute(name, new BufferAttribute(original.array, itemSize, normalized));
        continue;
      }
      geometry.setAttribute(
        name,
        new BufferAttribute(array.slice(0, this.vertexCount * itemSize), itemSize, normalized),
      );
    }
    if (
      this.source.index?.itemSize === 1 &&
      !this.source.index.normalized &&
      this.source.index.count === this.faceCount * 3 &&
      this.source.index.array instanceof (this.vertexCount <= 65_536 ? Uint16Array : Uint32Array) &&
      this.vertexCount === this.initialVertices &&
      this.faceCount === this.initialFaces
    ) {
      geometry.setIndex(new BufferAttribute(this.source.index.array, 1));
    } else if (this.source.index || this.faceCount !== this.initialFaces) {
      const index = this.geometry.index!.array.subarray(0, this.faceCount * 3) as Uint32Array;
      geometry.setIndex(
        new BufferAttribute(
          this.vertexCount <= 65_536 ? Uint16Array.from(index) : index.slice(),
          1,
        ),
      );
    }
    geometry.groups = this.geometry.groups.map((group) => ({ ...group }));
    const positions = packedVectors(geometry, 'position');
    if (positions) geometry.boundingBox = positionBounds(positions);
    else geometry.computeBoundingBox();
    if (geometry.boundingBox && this.geometry.boundingSphere) {
      const bounds = this.geometry.boundingSphere;
      geometry.boundingSphere = new Sphere(bounds.center.clone(), bounds.radius);
    }
    this.refitPicking(geometry);
    if (this.cornerStart.length) {
      const weldOf =
        this.weldOf.length === this.vertexCount
          ? this.weldOf
          : this.weldOf.slice(0, this.vertexCount);
      let { cornerStart, incidentCorners, splitWelds } = this;
      if (this.incidentEdits.size) {
        // Fold this stroke's splits into the compact tables, so a long session carries no
        // per-vertex sets from one stroke to the next.
        ({ cornerStart, incidentCorners } = buildCornerIncidence(
          weldOf,
          this.weldCount,
          this.geometry.index!.array.subarray(0, this.faceCount * 3),
        ));
        splitWelds = new Uint8Array(this.weldCount);
        splitWelds.set(this.splitWelds);
        for (const weld of this.incidentEdits.keys()) splitWelds[weld] = 1;
      }
      rememberIncidence(geometry, {
        weldOf,
        representative:
          this.representative.length === this.weldCount
            ? this.representative
            : this.representative.slice(0, this.weldCount),
        cornerStart,
        incidentCorners,
        adjacent: this.adjacent,
        splitWelds,
      });
    }
    return geometry;
  }
}
