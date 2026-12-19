import {
  BufferAttribute,
  BufferGeometry,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  type Matrix4,
  type TypedArray,
} from 'three';
import { sortNeighborList, weldedPositionIndex } from './mesh-topology';
import { packedVectors, setMeshBounds } from './mesh-arrays';
import { selectInPlace } from './refine-select';

const unused = 0xffffffff;

export interface RefineMesh {
  /** World position per welded vertex. Grows when triangles are cut. */
  position: Float64Array;
  weldedCount: number;
  /** Geometry vertex -> welded vertex. Grows with new geometry vertices. */
  weldOf: Uint32Array;
  vertexCount: number;
  /** Geometry vertex of each triangle corner. Triangle t of the mesh is face t of the written geometry. */
  corners: Uint32Array;
  triangleCount: number;
  /** Colour per geometry vertex, `colorSize` values each, or null. */
  color: Float32Array | null;
  colorSize: number;
  /** 1 once a welded vertex has moved or was created. */
  touched: Uint8Array;
  /** 1 when a welded vertex lies on a refined edge. */
  crease: Uint8Array;
  /** True when the part's world matrix mirrors, so triangle winding reads reversed. */
  flipped: boolean;
  /** Mesh-local to world transform, retained for placement-independent fitting. */
  placement: number[];
  sourceVertexCount: number;
  sourceTriangleCount: number;
  indexed: boolean;
  /**
   * World-space distance below which two distinct points could weld together once written back to
   * mesh-local coordinates and welded at 1e-5.
   */
  clearance: number;
}

export interface RefineTopology {
  /** CSR: triangles around each welded vertex. */
  triangleStart: Uint32Array;
  trianglesOf: Uint32Array;
  /** CSR: welded neighbours of each welded vertex, ascending. */
  neighbourStart: Uint32Array;
  neighbours: Uint32Array;
}

export function buildRefineMesh(geometry: BufferGeometry, matrixWorld: Matrix4): RefineMesh {
  const position = geometry.getAttribute('position');
  const index = geometry.index;
  const { indices, vertices: weldedCount } = weldedPositionIndex(geometry);
  const vertexCount = position.count;
  // For triangle soup each corner is its own vertex, so welding has already
  // produced the exact map needed by the editable mesh.
  const corners = index ? new Uint32Array(index.array) : new Uint32Array(indices.length);
  const weldOf = index ? new Uint32Array(vertexCount).fill(unused) : indices;
  if (index) {
    for (let i = 0; i < indices.length; i++) weldOf[corners[i]] = indices[i];
  } else {
    for (let i = 0; i < corners.length; i++) corners[i] = i;
  }
  const world = new Float64Array(weldedCount * 3);
  const seen = new Uint8Array(weldedCount);
  const e = matrixWorld.elements;
  let largest = 0;
  // Each welded vertex takes the lowest geometry vertex's position, as write-back's representative.
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    // Every stored vertex counts: an unreferenced one still sets the scale write-back rounds at.
    const x = position.getX(vertex),
      y = position.getY(vertex),
      z = position.getZ(vertex);
    largest = Math.max(largest, Math.abs(x), Math.abs(y), Math.abs(z));
    const welded = weldOf[vertex];
    if (welded === unused) continue;
    if (seen[welded]) continue;
    seen[welded] = 1;
    transform(x, y, z, e, world, welded * 3);
  }
  let frobenius = 0;
  for (const k of [0, 1, 2, 4, 5, 6, 8, 9, 10]) frobenius += e[k] * e[k];
  const source = geometry.getAttribute('color');
  const colorSize = source ? source.itemSize : 0;
  let color: Float32Array | null = null;
  const colors = packedVectors(geometry, 'color');
  if (colors && colors.length === vertexCount * 3) color = colors.slice();
  else if (source) {
    color = new Float32Array(vertexCount * colorSize);
    for (let v = 0; v < vertexCount; v++)
      for (let k = 0; k < colorSize; k++) color[v * colorSize + k] = decoded(source, v, k);
  }
  return {
    position: world,
    weldedCount,
    weldOf,
    vertexCount,
    corners,
    triangleCount: indices.length / 3,
    color,
    colorSize,
    touched: new Uint8Array(weldedCount),
    crease: new Uint8Array(weldedCount),
    flipped: matrixWorld.determinant() < 0,
    placement: e.slice(),
    sourceVertexCount: vertexCount,
    sourceTriangleCount: indices.length / 3,
    indexed: !!index,
    clearance: Math.max(1e-4, 16 * largest * 2 ** -23) * Math.sqrt(frobenius),
  };
}

/** World position of a source vertex, written at `offset` of `out`. */
function worldOf(
  position: Attribute,
  vertex: number,
  e: number[],
  out: Float64Array,
  offset: number,
) {
  transform(position.getX(vertex), position.getY(vertex), position.getZ(vertex), e, out, offset);
}

function transform(
  x: number,
  y: number,
  z: number,
  e: number[],
  out: Float64Array,
  offset: number,
) {
  out[offset] = e[0] * x + e[4] * y + e[8] * z + e[12];
  out[offset + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
  out[offset + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
}

/** Copies position, touched and crease; copies weldOf, corners and colour only when `topology` is true. */
export function cloneRefineMesh(mesh: RefineMesh, topology: boolean): RefineMesh {
  return {
    ...mesh,
    position: mesh.position.slice(),
    touched: mesh.touched.slice(),
    crease: mesh.crease.slice(),
    weldOf: topology ? mesh.weldOf.slice() : mesh.weldOf,
    corners: topology ? mesh.corners.slice() : mesh.corners,
    color: topology && mesh.color ? mesh.color.slice() : mesh.color,
  };
}

/** `mesh` with each array cut to what its counts use, for keeping: a cut leaves room to grow. */
export function trimRefineMesh(mesh: RefineMesh): RefineMesh {
  const fit = <T extends Float32Array | Float64Array | Uint32Array | Uint8Array>(
    array: T,
    length: number,
  ) => (array.length === length ? array : (array.slice(0, length) as T));
  const { weldedCount, vertexCount, triangleCount, color, colorSize } = mesh;
  return {
    ...mesh,
    position: fit(mesh.position, weldedCount * 3),
    touched: fit(mesh.touched, weldedCount),
    crease: fit(mesh.crease, weldedCount),
    weldOf: fit(mesh.weldOf, vertexCount),
    corners: fit(mesh.corners, triangleCount * 3),
    color: color && fit(color, vertexCount * colorSize),
  };
}

export function weldedCorner(mesh: RefineMesh, triangle: number, corner: 0 | 1 | 2): number {
  return mesh.weldOf[mesh.corners[triangle * 3 + corner]];
}

export function triangleArea(mesh: RefineMesh, t: number) {
  const p = mesh.position;
  const a = weldedCorner(mesh, t, 0) * 3,
    b = weldedCorner(mesh, t, 1) * 3,
    c = weldedCorner(mesh, t, 2) * 3;
  const ux = p[b] - p[a],
    uy = p[b + 1] - p[a + 1],
    uz = p[b + 2] - p[a + 2];
  const vx = p[c] - p[a],
    vy = p[c + 1] - p[a + 1],
    vz = p[c + 2] - p[a + 2];
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
}

/** A nonzero face whose altitude is under 4% of its longest side. */
export function sliverTriangle(mesh: RefineMesh, t: number, twiceArea = 2 * triangleArea(mesh, t)) {
  const p = mesh.position;
  const a = 3 * weldedCorner(mesh, t, 0),
    b = 3 * weldedCorner(mesh, t, 1),
    c = 3 * weldedCorner(mesh, t, 2);
  const length2 = (i: number, j: number) =>
    (p[i] - p[j]) ** 2 + (p[i + 1] - p[j + 1]) ** 2 + (p[i + 2] - p[j + 2]) ** 2;
  return twiceArea > 0 && twiceArea < 0.04 * Math.max(length2(a, b), length2(b, c), length2(a, c));
}

// Bound each scan so an unoptimized pass during JIT compilation cannot
// stall a whole multi-million-corner edit. Return false to stop early.
function scanInBlocks(length: number, visit: (first: number, end: number) => void | false) {
  const block = 32768;
  for (let i = 0; i < length; i += block)
    if (visit(i, Math.min(i + block, length)) === false) return false;
  return true;
}

function trianglesAround(mesh: RefineMesh, painted?: Uint8Array) {
  const { weldedCount, triangleCount, weldOf, corners } = mesh;
  const start = new Uint32Array(weldedCount + 1);
  scanInBlocks(triangleCount, (first, end) => {
    for (let t = first; t < end; t++) {
      if (painted && !painted[t]) continue;
      const a = weldOf[corners[t * 3]],
        b = weldOf[corners[t * 3 + 1]],
        c = weldOf[corners[t * 3 + 2]];
      start[a]++;
      if (b !== a) start[b]++;
      if (c !== a && c !== b) start[c]++;
    }
  });
  for (let v = 1; v <= weldedCount; v++) start[v] += start[v - 1];
  const triangles = new Uint32Array(start[weldedCount]);
  // Fill in reverse so each list stays in triangle order and the final
  // write pointer is the start of that vertex's incidence list.
  scanInBlocks(triangleCount, (first, end) => {
    for (let t = triangleCount - 1 - first; t >= triangleCount - end; t--) {
      if (painted && !painted[t]) continue;
      const a = weldOf[corners[t * 3]],
        b = weldOf[corners[t * 3 + 1]],
        c = weldOf[corners[t * 3 + 2]];
      triangles[--start[a]] = t;
      if (b !== a) triangles[--start[b]] = t;
      if (c !== a && c !== b) triangles[--start[c]] = t;
    }
  });
  return { triangleStart: start, trianglesOf: triangles };
}

/** Median length of the mesh's triangle edges, from at most 20,000 evenly spaced triangles. */
export function medianEdgeLength(mesh: RefineMesh): number {
  const { position, triangleCount } = mesh;
  const stride = Math.max(1, Math.ceil(triangleCount / 20000));
  const lengths = new Float64Array(3 * Math.ceil(triangleCount / stride));
  let at = 0;
  for (let t = 0; t < triangleCount; t += stride)
    for (let k = 0; k < 3; k++) {
      const a = weldedCorner(mesh, t, k as 0 | 1 | 2) * 3,
        b = weldedCorner(mesh, t, ((k + 1) % 3) as 0 | 1 | 2) * 3;
      lengths[at++] = Math.hypot(
        position[a] - position[b],
        position[a + 1] - position[b + 1],
        position[a + 2] - position[b + 2],
      );
    }
  if (!lengths.length) return 0;
  const middle = lengths.length >> 1;
  // Float64Array.sort places NaNs last. Keep that ordering for malformed input.
  return lengths.includes(NaN) ? lengths.sort()[middle] : selectInPlace(lengths, middle);
}

/** Topology of the mesh or just the marked triangles, retaining global IDs. */
export function buildTopology(mesh: RefineMesh, painted?: Uint8Array): RefineTopology {
  return connect(mesh, trianglesAround(mesh, painted));
}

/** A cut or an edge flip only changes the neighbourhoods at the
 * endpoints of the triangles it rewrites. Compare welded IDs, since
 * two geometry vertices may share the same position. */
export function rebuildTopology(
  mesh: RefineMesh,
  source: RefineMesh,
  topology: RefineTopology,
): RefineTopology {
  const { weldedCount, triangleCount, corners, weldOf } = mesh;
  if (
    triangleCount < 16384 ||
    source === mesh ||
    source.weldedCount > weldedCount ||
    source.triangleCount > triangleCount ||
    topology.neighbourStart.length !== source.weldedCount + 1
  )
    return buildTopology(mesh);

  const dirty = new Uint8Array(weldedCount);
  const last = source.triangleCount * 3;
  const old = source.corners,
    ids = source.weldOf;
  // Comparing and copying rows only pays off for a local change.
  const limit = triangleCount / 8;
  let changed = triangleCount - source.triangleCount;
  if (changed > limit) return buildTopology(mesh);
  const local = scanInBlocks(source.triangleCount, (first, end) => {
    for (let i = first * 3; i < end * 3; i += 3) {
      const a = ids[old[i]],
        b = ids[old[i + 1]],
        c = ids[old[i + 2]];
      const x = weldOf[corners[i]],
        y = weldOf[corners[i + 1]],
        z = weldOf[corners[i + 2]];
      if (a === x && b === y && c === z) continue;
      if (++changed > limit) return false;
      dirty[a] = dirty[b] = dirty[c] = 1;
      dirty[x] = dirty[y] = dirty[z] = 1;
    }
  });
  if (!local) return buildTopology(mesh);
  for (let i = last; i < triangleCount * 3; i++) dirty[weldOf[corners[i]]] = 1;
  dirty.fill(1, source.weldedCount);
  const rows = trianglesAround(mesh);
  if (topology.trianglesOf.length !== last) {
    for (let v = 0; v < source.weldedCount; v++) {
      // A scoped topology may have omitted triangles on an unchanged vertex.
      if (
        rows.triangleStart[v + 1] - rows.triangleStart[v] !==
        topology.triangleStart[v + 1] - topology.triangleStart[v]
      )
        dirty[v] = 1;
    }
  }
  return connect(mesh, rows, { dirty, topology });
}

function connect(
  mesh: RefineMesh,
  { triangleStart, trianglesOf }: Pick<RefineTopology, 'triangleStart' | 'trianglesOf'>,
  reuse?: { dirty: Uint8Array; topology: RefineTopology },
): RefineTopology {
  const { weldedCount, weldOf, corners } = mesh;
  // Each incident triangle contributes at most two neighbours. Remove
  // duplicates while gathering so only unique neighbours need sorting.
  const raw = new Uint32Array(trianglesOf.length * 2);
  const seen = new Uint32Array(weldedCount);
  const neighbourStart = new Uint32Array(weldedCount + 1);
  let written = 0;
  for (let v = 0; v < weldedCount;) {
    if (reuse && !reuse.dirty[v]) {
      // A whole run of clean rows shares the same shift in the new array.
      const offsets = reuse.topology.neighbourStart;
      const start = offsets[v];
      const delta = written - start;
      do {
        neighbourStart[v] = offsets[v] + delta;
        v++;
      } while (v < weldedCount && !reuse.dirty[v]);
      const end = offsets[v];
      if (end - start < 64) {
        for (let k = start; k < end; k++) raw[k + delta] = reuse.topology.neighbours[k];
      } else raw.set(reuse.topology.neighbours.subarray(start, end), written);
      written += end - start;
      continue;
    }
    const from = written;
    neighbourStart[v] = from;
    const mark = v + 1;
    seen[v] = mark;
    for (let j = triangleStart[v]; j < triangleStart[v + 1]; j++) {
      const at = trianglesOf[j] * 3;
      for (let k = at; k < at + 3; k++) {
        const w = weldOf[corners[k]];
        if (seen[w] === mark) continue;
        seen[w] = mark;
        raw[written++] = w;
      }
    }
    sortNeighborList(raw, from, written);
    v++;
  }
  neighbourStart[weldedCount] = written;
  return { triangleStart, trianglesOf, neighbourStart, neighbours: raw.slice(0, written) };
}

/** Unnormalized outward normal of a triangle at `position`: twice its area in length. */
function faceCross(
  mesh: RefineMesh,
  position: Float64Array,
  triangle: number,
  out: Float32Array | Float64Array,
) {
  const a = weldedCorner(mesh, triangle, 0) * 3,
    b = weldedCorner(mesh, triangle, 1) * 3,
    c = weldedCorner(mesh, triangle, 2) * 3;
  const ux = position[b] - position[a],
    uy = position[b + 1] - position[a + 1],
    uz = position[b + 2] - position[a + 2];
  const vx = position[c] - position[a],
    vy = position[c + 1] - position[a + 1],
    vz = position[c + 2] - position[a + 2];
  const sign = mesh.flipped ? -1 : 1;
  out[0] = sign * (uy * vz - uz * vy);
  out[1] = sign * (uz * vx - ux * vz);
  out[2] = sign * (ux * vy - uy * vx);
}

/**
 * A bit survives at a vertex if all its incident faces point within 60°
 * of the same signed axis. Those faces cannot turn over 120° relative
 * to each other. Recompute after moving vertices or changing faces.
 */
export function sharedNormalAxes(mesh: RefineMesh, check?: () => void) {
  const { triangleCount, corners, weldOf } = mesh;
  const axes = new Uint8Array(mesh.weldedCount).fill(63);
  const cross = new Float64Array(3);
  const bit = (value: number, squared: number, limit: number) =>
    Number(squared > limit) << Number(value < 0);
  for (let t = 0; t < triangleCount; t++) {
    if ((t & 16383) === 0) check?.();
    faceCross(mesh, mesh.position, t, cross);
    const x = cross[0],
      y = cross[1],
      z = cross[2];
    const xx = x * x,
      yy = y * y,
      zz = z * z;
    // cos²(60°) is 0.25. Leave a margin for Float32 normal rounding.
    // Tiny, degenerate or nonfinite faces always take the full test.
    const limit = 0.26 * (xx + yy + zz);
    const mask =
      limit > 1e-280 ? bit(x, xx, limit) | (bit(y, yy, limit) << 2) | (bit(z, zz, limit) << 4) : 0;
    axes[weldOf[corners[3 * t]]] &= mask;
    axes[weldOf[corners[3 * t + 1]]] &= mask;
    axes[weldOf[corners[3 * t + 2]]] &= mask;
  }
  return axes;
}

function normalizeInto(x: number, y: number, z: number, out: Float32Array) {
  const length = Math.hypot(x, y, z);
  if (length > 0) {
    out[0] = x / length;
    out[1] = y / length;
    out[2] = z / length;
  } else out.fill(0);
}

/** Outward unit normal of a triangle, honouring `flipped`. */
export function triangleNormal(
  mesh: RefineMesh,
  triangle: number,
  out: Float32Array,
  cross = new Float64Array(3),
): void {
  faceCross(mesh, mesh.position, triangle, cross);
  normalizeInto(cross[0], cross[1], cross[2], out);
}

/** Area-weighted mean of the outward normals of the triangles around a welded vertex. */
export function vertexNormal(
  mesh: RefineMesh,
  topology: RefineTopology,
  welded: number,
  out: Float32Array,
  cross = new Float64Array(3),
): void {
  let x = 0,
    y = 0,
    z = 0;
  for (let i = topology.triangleStart[welded]; i < topology.triangleStart[welded + 1]; i++) {
    faceCross(mesh, mesh.position, topology.trianglesOf[i], cross);
    x += cross[0];
    y += cross[1];
    z += cross[2];
  }
  normalizeInto(x, y, z, out);
}

/** Sets a welded vertex's position and marks it touched. */
export function moveVertex(
  mesh: RefineMesh,
  welded: number,
  x: number,
  y: number,
  z: number,
): void {
  mesh.position[welded * 3] = x;
  mesh.position[welded * 3 + 1] = y;
  mesh.position[welded * 3 + 2] = z;
  mesh.touched[welded] = 1;
}

/** Grow by whole items so the next complete position, colour or face fits. */
function room<T extends Float32Array | Float64Array | Uint32Array | Uint8Array>(
  array: T,
  count: number,
  width = 1,
): T {
  const length = count * width;
  if (array.length >= length) return array;
  // Large cuts usually add only a small fraction of new vertices.
  const extra =
    array.byteLength < 1024 * 1024 ? array.length : width * Math.ceil(array.length / (8 * width));
  const grown = new (array.constructor as new (length: number) => T)(
    Math.max(length, array.length + extra),
  );
  grown.set(array);
  return grown;
}

/** Appends a welded vertex at a world position, marked touched. */
export function addWeldedVertex(mesh: RefineMesh, x: number, y: number, z: number): number {
  const welded = mesh.weldedCount++;
  mesh.position = room(mesh.position, mesh.weldedCount, 3);
  mesh.touched = room(mesh.touched, mesh.weldedCount);
  mesh.crease = room(mesh.crease, mesh.weldedCount);
  mesh.crease[welded] = 0;
  moveVertex(mesh, welded, x, y, z);
  return welded;
}

/** Appends a geometry vertex of `welded`, with `color` when the mesh carries colour. */
export function addGeometryVertex(
  mesh: RefineMesh,
  welded: number,
  color?: ArrayLike<number>,
): number {
  const vertex = mesh.vertexCount++;
  mesh.weldOf = room(mesh.weldOf, mesh.vertexCount);
  mesh.weldOf[vertex] = welded;
  if (mesh.color) {
    mesh.color = room(mesh.color, mesh.vertexCount, mesh.colorSize);
    for (let k = 0; k < mesh.colorSize; k++)
      mesh.color[vertex * mesh.colorSize + k] = color ? color[k] : 0;
  }
  return vertex;
}

/** Sets the geometry vertices of a triangle's corners. */
export function setTriangle(mesh: RefineMesh, triangle: number, a: number, b: number, c: number) {
  mesh.corners[triangle * 3] = a;
  mesh.corners[triangle * 3 + 1] = b;
  mesh.corners[triangle * 3 + 2] = c;
}

/** Appends a triangle of three geometry vertices. */
export function addTriangle(mesh: RefineMesh, a: number, b: number, c: number): number {
  const triangle = mesh.triangleCount++;
  mesh.corners = room(mesh.corners, mesh.triangleCount, 3);
  setTriangle(mesh, triangle, a, b, c);
  return triangle;
}

/** Triangles among those around `vertices` whose normal now opposes its normal at `before`. */
export function foldedTriangles(
  mesh: RefineMesh,
  topology: RefineTopology,
  before: Float64Array,
  vertices: Uint32Array,
): Uint32Array {
  const was = new Float64Array(3),
    now = new Float64Array(3);
  const checked = new Set<number>();
  const folded: number[] = [];
  for (const v of vertices)
    for (let i = topology.triangleStart[v]; i < topology.triangleStart[v + 1]; i++) {
      const t = topology.trianglesOf[i];
      if (checked.has(t)) continue;
      checked.add(t);
      faceCross(mesh, before, t, was);
      faceCross(mesh, mesh.position, t, now);
      if (was[0] * now[0] + was[1] * now[1] + was[2] * now[2] < 0) folded.push(t);
    }
  return Uint32Array.from(folded.sort((a, b) => a - b));
}

/**
 * Splits the triangles around one welded vertex into fans: triangles joined across an edge from
 * `welded`, except an edge whose two ends both have `crease`. Returns the fan of each triangle.
 * `owner` is scratch space of -1 per welded vertex, left as found.
 */
function fansAround(mesh: RefineMesh, welded: number, triangles: Uint32Array, owner: Int32Array) {
  const fan = new Int32Array(triangles.length);
  for (let i = 0; i < fan.length; i++) fan[i] = i;
  const root = (i: number) => {
    while (fan[i] !== i) i = fan[i] = fan[fan[i]];
    return i;
  };
  const blocked = mesh.crease[welded] === 1;
  for (let i = 0; i < triangles.length; i++)
    for (const k of [0, 1, 2] as const) {
      const w = weldedCorner(mesh, triangles[i], k);
      if (w === welded || (blocked && mesh.crease[w])) continue;
      if (owner[w] < 0) owner[w] = i;
      else fan[root(i)] = root(owner[w]);
    }
  for (const t of triangles)
    for (const k of [0, 1, 2] as const) owner[weldedCorner(mesh, t, k)] = -1;
  for (let i = 0; i < fan.length; i++) fan[i] = root(i);
  return fan;
}

type Attribute = BufferAttribute | InterleavedBufferAttribute;
type ArrayType = new (length: number) => TypedArray;

const isInterleaved = (attribute: Attribute): attribute is InterleavedBufferAttribute =>
  'isInterleavedBufferAttribute' in attribute;

const getters = ['getX', 'getY', 'getZ', 'getW'] as const;
const setters = ['setX', 'setY', 'setZ', 'setW'] as const;

/** Component `k` of item `i`, decoded from normalized integers or half floats. */
function decoded(attribute: Attribute, i: number, k: number): number {
  return k < 4 ? attribute[getters[k]](i) : attribute.getComponent(i, k);
}

/** Encodes `value` into component `k` of item `i` through the attribute's setters. */
function encode(attribute: Attribute, i: number, k: number, value: number) {
  if (k < 4) attribute[setters[k]](i, value);
  else attribute.setComponent(i, k, value);
}

/** The stored components of item `i`, as a view into the attribute's array. */
function storedItem(attribute: Attribute, i: number): TypedArray {
  const size = attribute.itemSize;
  if (!isInterleaved(attribute)) return attribute.array.subarray(i * size, i * size + size);
  const start = i * attribute.data.stride + attribute.offset;
  return attribute.data.array.subarray(start, start + size);
}

/** An empty attribute of `count` items with the class, array type, item size and normalization. */
function blankLike(attribute: Attribute, count: number): Attribute {
  const size = attribute.itemSize;
  const array = new (attribute.array.constructor as ArrayType)(count * size);
  if (isInterleaved(attribute)) {
    // The source's own classes, so a subclass keeps its accessors.
    const Buffer = attribute.data.constructor as typeof InterleavedBuffer;
    const Interleaved = attribute.constructor as typeof InterleavedBufferAttribute;
    return new Interleaved(new Buffer(array, size), size, 0, attribute.normalized);
  }
  const Class = attribute.constructor as new (
    array: TypedArray,
    itemSize: number,
    normalized: boolean,
  ) => BufferAttribute;
  return new Class(array, size, attribute.normalized);
}

const isFloat = (array: TypedArray) =>
  array instanceof Float32Array || array instanceof Float64Array;

/**
 * Output for a position or normal attribute. Without `promote` it keeps the source's storage. With
 * it, a plain float attribute keeps its array type and any other becomes a plain float attribute
 * wide enough that no two distinct source values round together.
 */
function vertexOutput(attribute: Attribute, count: number, promote: boolean, existing?: Attribute) {
  const size = attribute.itemSize;
  let target: Attribute;
  if (existing) target = existing;
  else if (!promote) target = blankLike(attribute, count);
  else {
    const array = attribute.array;
    const Array = isFloat(array)
      ? (array.constructor as ArrayType)
      : array instanceof Int32Array || array instanceof Uint32Array
        ? Float64Array
        : Float32Array;
    const normalized = Array === array.constructor && attribute.normalized;
    target = new BufferAttribute(new Array(count * size), size, normalized);
  }
  const bitwise = target.array.constructor === attribute.array.constructor;
  const words = bitwise && copyWords(attribute, target);
  const copy = words
    ? words
    : (from: number, to: number) => {
        if (bitwise) target.array.set(storedItem(attribute, from), to * size);
        else
          for (let k = 0; k < size; k++) target.array[to * size + k] = decoded(attribute, from, k);
      };
  return { target, copy };
}

/**
 * For two plain attributes of one array type and item size: copies item `from` of `source` to item
 * `to` of `target` as unsigned words, so every bit is kept, NaN payloads included. Null otherwise.
 */
function copyWords(source: Attribute, target: Attribute) {
  if (isInterleaved(source) || isInterleaved(target)) return null;
  const a = source.array,
    b = target.array;
  if (a.constructor !== b.constructor || source.itemSize !== target.itemSize) return null;
  const bytes = a.BYTES_PER_ELEMENT;
  const View = bytes === 1 ? Uint8Array : bytes === 2 ? Uint16Array : Uint32Array;
  const per = Math.max(1, bytes / 4);
  const view = (array: TypedArray) =>
    new View(array.buffer as ArrayBuffer, array.byteOffset, array.length * per);
  const from = view(a),
    to = view(b);
  const size = source.itemSize * per;
  return (i: number, j: number) => {
    const f = i * size,
      t = j * size;
    for (let k = 0; k < size; k++) to[t + k] = from[f + k];
  };
}

/** True when nothing was moved, created or rewired, so the source can be returned as it is. */
function unchanged(mesh: RefineMesh) {
  if (mesh.vertexCount !== mesh.sourceVertexCount) return false;
  if (mesh.triangleCount !== mesh.sourceTriangleCount) return false;
  for (let v = 0; v < mesh.weldedCount; v++) if (mesh.touched[v]) return false;
  if (!mesh.indexed)
    for (let c = 0; c < mesh.triangleCount * 3; c++) if (mesh.corners[c] !== c) return false;
  return true;
}

/** Compact a newly written geometry after omitting whole disconnected
 * components. None of the surviving normal fans share vertices with them.
 * Drop unused positions too, so a speck can't affect bounds or export. */
function omitDetached(result: BufferGeometry, omit: Uint32Array) {
  const count = result.getAttribute('position').count;
  const index = result.index?.array;
  const slots = new Uint32Array(count).fill(unused);
  let next = 0,
    corner = 0,
    vertices = 0;
  const length = index?.length ?? count;
  for (let c = 0; c < length; c += 3) {
    if (omit[next] === c / 3) {
      next++;
      continue;
    }
    for (let k = c; k < c + 3; k++) {
      const v = index ? index[k] : k;
      if (slots[v] === unused) slots[v] = vertices++;
      if (index) index[corner++] = slots[v];
    }
  }
  if (index) result.setIndex(new BufferAttribute(index.slice(0, corner), 1));
  for (const [name, attribute] of Object.entries(result.attributes)) {
    const { target, copy } = vertexOutput(attribute, vertices, false);
    for (let v = 0; v < count; v++) if (slots[v] !== unused) copy(v, slots[v]);
    result.setAttribute(name, target);
  }
}

/**
 * `topology`, when given, is the one `buildTopology` made for `mesh`'s weld map and corners, whose
 * triangle lists are then read instead of built again.
 * `omit` is an optional sorted list of detached triangles, used only at Apply.
 */
export function writeRefinedGeometry(
  source: BufferGeometry,
  matrixWorld: Matrix4,
  mesh: RefineMesh,
  topology?: Pick<RefineTopology, 'triangleStart' | 'trianglesOf'>,
  omit?: Uint32Array,
): BufferGeometry {
  const result = new BufferGeometry();
  const index = mesh.indexed ? mesh.corners.slice(0, mesh.triangleCount * 3) : null;
  if (unchanged(mesh)) {
    const sourcePosition = source.getAttribute('position');
    const sourceNormal = source.getAttribute('normal');
    const sourceColor = mesh.color ? source.getAttribute('color') : undefined;
    // Shared so attributes interleaved in one buffer stay together in the clone.
    const data = {};
    const clone = (attribute: Attribute) =>
      isInterleaved(attribute) ? attribute.clone(data) : attribute.clone();
    result.setAttribute('position', clone(sourcePosition));
    result.setAttribute('normal', clone(sourceNormal));
    if (sourceColor) result.setAttribute('color', clone(sourceColor));
  } else fillRefinedGeometry(result, source, matrixWorld, mesh, index, topology);
  if (index) result.setIndex(new BufferAttribute(index, 1));
  if (omit?.length) omitDetached(result, omit);
  const positions = packedVectors(result, 'position');
  if (positions) setMeshBounds(result, positions);
  else {
    result.computeBoundingBox();
    result.computeBoundingSphere();
  }
  return result;
}

/** Reuse the preview's position and normal arrays for a large edit that
 * preserves its layout. A different fan split can change the index, so the
 * writer checks it before touching either array. The caller refits picking. */
export function refillRefinedGeometry(
  preview: BufferGeometry,
  source: BufferGeometry,
  matrixWorld: Matrix4,
  mesh: RefineMesh,
  topology: RefineTopology,
) {
  const positions = packedVectors(preview, 'position');
  if (
    !positions ||
    !packedVectors(preview, 'normal') ||
    !packedVectors(source, 'position') ||
    !packedVectors(source, 'normal')
  )
    return false;
  const index = mesh.indexed ? mesh.corners.slice(0, mesh.triangleCount * 3) : null;
  if (!fillRefinedGeometry(preview, source, matrixWorld, mesh, index, topology, true)) return false;
  for (const name of ['position', 'normal']) {
    const attribute = preview.getAttribute(name) as BufferAttribute;
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0, attribute.array.length);
    attribute.needsUpdate = true;
  }
  setMeshBounds(preview, positions);
  return true;
}

function fillRefinedGeometry(
  result: BufferGeometry,
  source: BufferGeometry,
  matrixWorld: Matrix4,
  mesh: RefineMesh,
  index: Uint32Array | null,
  topology?: Pick<RefineTopology, 'triangleStart' | 'trianglesOf'>,
  refill = false,
) {
  const sourcePosition = source.getAttribute('position');
  const sourceNormal = source.getAttribute('normal');
  const sourceColor = mesh.color ? source.getAttribute('color') : undefined;
  const { weldOf, corners, touched, triangleCount, vertexCount, weldedCount } = mesh;
  const sourceVertexCount = mesh.sourceVertexCount;
  const cornerCount = triangleCount * 3;

  // Keep the first source vertex for each weld. New corners can copy its attributes.
  const representative = new Uint32Array(weldedCount).fill(unused);
  scanInBlocks(sourceVertexCount, (first, end) => {
    for (let g = first; g < end; g++) {
      const v = weldOf[g];
      if (v !== unused && representative[v] === unused) representative[v] = g;
    }
  });
  // A touched vertex back at its source's world position writes the source's own bits.
  const e = matrixWorld.elements;
  const start = new Float64Array(3);
  const restored = new Uint8Array(weldedCount);
  for (let v = 0; v < weldedCount; v++) {
    if (!touched[v] || representative[v] === unused) continue;
    worldOf(sourcePosition, representative[v], e, start, 0);
    restored[v] = +(
      start[0] === mesh.position[v * 3] &&
      start[1] === mesh.position[v * 3 + 1] &&
      start[2] === mesh.position[v * 3 + 2]
    );
  }

  // Mesh-local position of every moved welded vertex, computed once so duplicates share bits.
  const inverse = matrixWorld.clone().invert().elements;
  const local = new Float64Array(weldedCount * 3);
  for (let v = 0; v < weldedCount; v++) {
    if ((!touched[v] && representative[v] !== unused) || restored[v]) continue;
    const x = mesh.position[v * 3],
      y = mesh.position[v * 3 + 1],
      z = mesh.position[v * 3 + 2];
    local[v * 3] = inverse[0] * x + inverse[4] * y + inverse[8] * z + inverse[12];
    local[v * 3 + 1] = inverse[1] * x + inverse[5] * y + inverse[9] * z + inverse[13];
    local[v * 3 + 2] = inverse[2] * x + inverse[6] * y + inverse[10] * z + inverse[14];
  }

  const { triangleStart, trianglesOf } = topology ?? trianglesAround(mesh);
  const owner = new Int32Array(weldedCount).fill(-1);
  // Indexed faces may need extra vertices where a crease splits a normal
  // fan. On triangle soup each corner already has an independent normal.
  let from: Uint32Array;
  const triangleFan = index ? new Int32Array(trianglesOf.length) : null;
  if (index && triangleFan) {
    const cornerFan = new Int32Array(cornerCount).fill(-1);
    for (let v = 0; v < weldedCount; v++) {
      if (!touched[v]) continue;
      const triangles = trianglesOf.subarray(triangleStart[v], triangleStart[v + 1]);
      const fan = fansAround(mesh, v, triangles, owner);
      triangleFan.set(fan, triangleStart[v]);
      for (let i = 0; i < triangles.length; i++)
        for (let k = 0; k < 3; k++) {
          const c = triangles[i] * 3 + k;
          if (weldOf[corners[c]] === v) cornerFan[c] = fan[i];
        }
    }
    const vertexOf = index;
    const claimed = new Int32Array(vertexCount).fill(-1);
    const appended = new Map<number, number>();
    const appendedFrom: number[] = [];
    for (let c = 0; c < cornerCount; c++) {
      const g = corners[c];
      const fan = cornerFan[c];
      if (fan < 0 || claimed[g] === fan) continue;
      if (claimed[g] < 0) {
        claimed[g] = fan;
        continue;
      }
      const key = g * cornerCount + fan;
      let vertex = appended.get(key);
      if (vertex === undefined) {
        vertex = vertexCount + appendedFrom.length;
        appended.set(key, vertex);
        appendedFrom.push(g);
      }
      vertexOf[c] = vertex;
    }
    from = new Uint32Array(vertexCount + appendedFrom.length);
    for (let g = 0; g < vertexCount; g++) from[g] = g;
    from.set(appendedFrom, vertexCount);
  } else {
    // One output vertex per corner, so an unsplit source triangle keeps its own slots.
    from = corners.subarray(0, cornerCount);
  }

  const count = from.length;
  if (refill) {
    const current = result.index?.array;
    if (index) {
      if (!current || current.length !== index.length) return false;
      for (let i = 0; i < index.length; i++) if (current[i] !== index[i]) return false;
    } else if (current) return false;
    if (result.attributes.position.count !== count || result.attributes.normal.count !== count)
      return false;
  }
  // Promoted only when a moved or created vertex must be written; otherwise storage stays as is.
  let promote = false;
  for (let v = 0; v < weldedCount && !promote; v++) promote = touched[v] === 1;
  const position = vertexOutput(
    sourcePosition,
    count,
    promote,
    refill ? result.attributes.position : undefined,
  );
  const outPosition = position.target;
  const normal = vertexOutput(
    sourceNormal,
    count,
    promote,
    refill ? result.attributes.normal : undefined,
  );

  // Most output vertices are still in their source slots after a small cut.
  // Seed plain arrays in bulk, then repair changed and reordered corners below.
  const points = count >= 32768 ? packedVectors(source, 'position') : undefined;
  const normals = points && packedVectors(source, 'normal');
  const prefilled =
    points &&
    normals &&
    sourceVertexCount <= count &&
    points.length === 3 * sourceVertexCount &&
    normals.length === points.length;
  if (prefilled) {
    outPosition.array.set(points);
    normal.target.array.set(normals);
  }
  for (let i = 0; i < count; i++) {
    const g = from[i];
    const v = weldOf[g];
    if (prefilled && g === i && g < sourceVertexCount) {
      if (v !== unused && touched[v] && !restored[v])
        outPosition.setXYZ(i, local[v * 3], local[v * 3 + 1], local[v * 3 + 2]);
      continue;
    }
    const slot = g < sourceVertexCount || v === unused ? g : representative[v];
    const moved = slot === unused || (v !== unused && touched[v] !== 0);
    if (!moved || restored[v]) position.copy(slot, i);
    else outPosition.setXYZ(i, local[v * 3], local[v * 3 + 1], local[v * 3 + 2]);
    if (!moved || g < sourceVertexCount) normal.copy(slot, i);
    else if (refill || prefilled) normal.target.setXYZ(i, 0, 0, 0);
  }

  // Normal of each corner at a moved vertex: area-weighted over its fan, from positions as written.
  const stride = outPosition.itemSize;
  const at = (c: number, axis: number) =>
    outPosition.array[(index ? index[c] : c) * stride + axis] as number;
  const cross = (t: number, out: Float64Array, offset: number) => {
    const a = t * 3;
    const ux = at(a + 1, 0) - at(a, 0),
      uy = at(a + 1, 1) - at(a, 1),
      uz = at(a + 1, 2) - at(a, 2);
    const wx = at(a + 2, 0) - at(a, 0),
      wy = at(a + 2, 1) - at(a, 1),
      wz = at(a + 2, 2) - at(a, 2);
    out[offset] += uy * wz - uz * wy;
    out[offset + 1] += uz * wx - ux * wz;
    out[offset + 2] += ux * wy - uy * wx;
  };
  // Only moved vertices need new normals. Write them directly to the
  // result, keeping the original float32 rounding even on promoted output.
  const unit = new Float32Array(3);
  let sum = new Float64Array(48);
  for (let v = 0; v < weldedCount; v++) {
    if (!touched[v]) continue;
    const begin = triangleStart[v],
      end = triangleStart[v + 1];
    const triangles = trianglesOf.subarray(begin, end);
    const fan = triangleFan
      ? triangleFan.subarray(begin, end)
      : fansAround(mesh, v, triangles, owner);
    const size = triangles.length * 3;
    if (sum.length < size) sum = new Float64Array(size);
    else sum.fill(0, 0, size);
    for (let i = 0; i < triangles.length; i++) cross(triangles[i], sum, fan[i] * 3);
    for (let i = 0; i < triangles.length; i++) {
      const f = fan[i] * 3;
      normalizeInto(sum[f], sum[f + 1], sum[f + 2], unit);
      for (let k = 0; k < 3; k++) {
        const c = triangles[i] * 3 + k;
        if (weldOf[corners[c]] !== v) continue;
        normal.target.setXYZ(index ? index[c] : c, unit[0], unit[1], unit[2]);
      }
    }
  }

  if (refill) return true;
  result.setAttribute('position', outPosition);
  result.setAttribute('normal', normal.target);
  if (mesh.color && sourceColor) {
    const size = mesh.colorSize;
    const color = blankLike(sourceColor, count);
    const words = copyWords(sourceColor, color);
    for (let i = 0; i < count; i++) {
      const g = from[i];
      if (g >= sourceVertexCount)
        for (let k = 0; k < size; k++) encode(color, i, k, mesh.color[g * size + k]);
      else if (words) words(g, i);
      else color.array.set(storedItem(sourceColor, g), i * size);
    }
    result.setAttribute('color', color);
  }
  return true;
}

/** The region's triangles split into edge-connected patches, ordered by smallest triangle. */
export function patchesOf(mesh: RefineMesh, topology: RefineTopology, triangles: Uint32Array) {
  const slot = new Int32Array(mesh.triangleCount).fill(-1);
  const sorted = Uint32Array.from(triangles).sort();
  let count = 0;
  for (const t of sorted) if (slot[t] < 0) sorted[(slot[t] = count++)] = t;
  const parent = Int32Array.from({ length: count }, (_, n) => n);
  const root = (n: number): number => {
    while (parent[n] !== n) n = parent[n] = parent[parent[n]];
    return n;
  };
  const { triangleStart, trianglesOf } = topology;
  const { corners, weldOf } = mesh;
  for (let n = 0; n < count; n++) {
    const t = sorted[n];
    for (let k = 0; k < 3; k++) {
      const a = weldOf[corners[t * 3 + k]],
        b = weldOf[corners[t * 3 + ((k + 1) % 3)]];
      for (let j = triangleStart[a]; j < triangleStart[a + 1]; j++) {
        const u = trianglesOf[j];
        const m = slot[u];
        if (m < 0 || u === t) continue;
        const shares =
          weldOf[corners[u * 3]] === b ||
          weldOf[corners[u * 3 + 1]] === b ||
          weldOf[corners[u * 3 + 2]] === b;
        if (!shares) continue;
        const x = root(n),
          y = root(m);
        if (x !== y) parent[Math.max(x, y)] = Math.min(x, y);
      }
    }
  }
  const groups = new Map<number, number[]>();
  for (let n = 0; n < count; n++) {
    const r = root(n);
    const list = groups.get(r);
    if (list) list.push(sorted[n]);
    else groups.set(r, [sorted[n]]);
  }
  return [...groups.values()].map((list) => Uint32Array.from(list));
}
