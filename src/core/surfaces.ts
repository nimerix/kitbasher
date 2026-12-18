import { BufferAttribute, BufferGeometry, Matrix3, Sphere, Triangle, Vector3 } from 'three';
import { packedVectors, setMeshBounds } from './mesh-arrays';
import { partMatrix, triangleCount, vec, worldNormal, worldPoint } from './geometry';
import type { BrushPlaneSettings, Part, SurfacePair, SurfacePatch, SurfacePoint } from './types';

export const contactColors = ['#eda763', '#80cbc4', '#bba3ed', '#e8bf67', '#88b4f1', '#e38faf'];

export function readFace(geometry: BufferGeometry, face: number, triangle = new Triangle()) {
  const positions = geometry.getAttribute('position'),
    index = geometry.index;
  const offset = face * 3;
  triangle.a.fromBufferAttribute(positions, index ? index.getX(offset) : offset);
  triangle.b.fromBufferAttribute(positions, index ? index.getX(offset + 1) : offset + 1);
  triangle.c.fromBufferAttribute(positions, index ? index.getX(offset + 2) : offset + 2);
  return triangle;
}

/** Preserve the first occurrence and summation order for both patch solvers.
 * Avoid a hash entry per face in broad strokes and a full-mesh allocation for tiny ones. */
export function patchFaceOrder(geometry: BufferGeometry, faces: number[], message: string) {
  const limit = triangleCount(geometry);
  const order = new Uint32Array(Math.min(faces.length, Math.ceil(limit)));
  const dense = limit <= faces.length * 8 ? new Uint8Array(Math.ceil(limit)) : undefined;
  const sparse = dense ? undefined : new Set<number>();
  let n = 0;
  for (const face of faces) {
    if (!Number.isInteger(face) || face < 0 || face >= limit) throw new Error(message);
    if (dense) {
      if (dense[face]) continue;
      dense[face] = 1;
    } else {
      if (sparse!.has(face)) continue;
      sparse!.add(face);
    }
    order[n++] = face;
  }
  return order.subarray(0, n);
}

// A broad stroke can still cover a whole scan, even when a BVH is available.
export const maxPaintTriangles = 10_000_000;

/**
 * The brush only needs the graph induced by its candidate faces. Weld their
 * edges on demand at the same tolerance as the whole scan, including across
 * duplicated STL vertices. Later dabs can reuse the edges already visited.
 */
interface BrushFace {
  id: number;
  edges: BrushFace[][];
  stroke: number;
}

interface BrushGraph {
  begin(): number;
  add(id: number): BrushFace;
  get(id: number): BrushFace | undefined;
}

const adjacencyCache = new WeakMap<BufferGeometry, BrushGraph | WeakRef<BrushGraph>>();

function brushGraph(geometry: BufferGeometry): BrushGraph {
  const count = triangleCount(geometry);
  const positions = geometry.getAttribute('position');
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const epsilon = Math.max(1e-7, geometry.boundingBox!.getSize(new Vector3()).length() * 1e-8);
  const vertices = new Map<string, number>();
  const edges = new Map<number | string, BrushFace[]>();
  const indexed = new Map<number, BrushFace>();
  let stroke = 0;
  const vertex = (corner: number) => {
    const i = geometry.index ? geometry.index.getX(corner) : corner;
    const key = `${Math.round(positions.getX(i) / epsilon)},${Math.round(positions.getY(i) / epsilon)},${Math.round(positions.getZ(i) / epsilon)}`;
    let id = vertices.get(key);
    if (id === undefined) {
      id = vertices.size;
      vertices.set(key, id);
    }
    return id;
  };
  const edge = (face: BrushFace, a: number, b: number) => {
    if (a === b) return;
    const low = Math.min(a, b),
      high = Math.max(a, b);
    const pair = low * (count * 3) + high;
    const key = Number.isSafeInteger(pair) ? pair : `${low}:${high}`;
    let incident = edges.get(key);
    if (!incident) edges.set(key, (incident = []));
    incident.push(face);
    face.edges.push(incident);
  };
  const add = (id: number) => {
    const known = indexed.get(id);
    if (known) return known;
    const i = id * 3,
      a = vertex(i),
      b = vertex(i + 1),
      c = vertex(i + 2);
    const face: BrushFace = { id, edges: [], stroke: 0 };
    indexed.set(id, face);
    edge(face, a, b);
    edge(face, b, c);
    edge(face, c, a);
    // Large masks can span much of a scan. Allow garbage collection after
    // the dab even if undo history still holds the underlying geometry.
    if (indexed.size === 131_072) adjacencyCache.set(geometry, new WeakRef(graph));
    if (indexed.size === count) {
      vertices.clear();
      edges.clear();
    }
    return face;
  };
  const graph: BrushGraph = {
    begin() {
      return ++stroke;
    },
    add,
    get: (face: number) => indexed.get(face),
  };
  return graph;
}

export function faceAdjacency(geometry: BufferGeometry) {
  const cached = adjacencyCache.get(geometry);
  const live = cached instanceof WeakRef ? cached.deref() : cached;
  if (live) return live;
  const graph = brushGraph(geometry);
  adjacencyCache.set(geometry, graph);
  return graph;
}

// Only faces marked in this stroke can be reached, even if intervening
// edges were indexed on an earlier one. Consuming a mark visits a face once.
function flood(seed: BrushFace | undefined, stroke: number) {
  if (seed?.stroke !== stroke) return [];
  seed.stroke = 0;
  const queue = [seed],
    faces: number[] = [];
  let fans: Set<BrushFace[]> | undefined;
  for (let i = 0; i < queue.length; i++) {
    const face = queue[i];
    faces.push(face.id);
    for (const edge of face.edges) {
      // Avoid walking an entire non-manifold fan from each of its faces.
      if (edge.length > 2) {
        fans ??= new Set();
        if (fans.has(edge)) continue;
        fans.add(edge);
      }
      for (const neighbor of edge)
        if (neighbor.stroke === stroke) {
          neighbor.stroke = 0;
          queue.push(neighbor);
        }
    }
  }
  return faces.sort((a, b) => a - b);
}

export function connectedFaces(geometry: BufferGeometry, eligible: Set<number>, seed: number) {
  if (!eligible.has(seed)) return [];
  const graph = faceAdjacency(geometry),
    stroke = graph.begin();
  for (const face of eligible) graph.add(face).stroke = stroke;
  return flood(graph.get(seed), stroke);
}

/** Reopened paint may have no adjacency cache yet. Build only the painted submesh in that
 * case so sliding on a small patch does not walk an entire scan. */
export function paintedIsland(geometry: BufferGeometry, faces: number[], seed: number) {
  if (adjacencyCache.has(geometry)) return new Set(connectedFaces(geometry, new Set(faces), seed));
  const patch = patchGeometry(geometry, faces);
  const island = connectedFaces(patch, new Set(faces.keys()), faces.indexOf(seed));
  patch.dispose();
  return new Set(island.map((i) => faces[i]));
}

/** Erasure must not leave islands, even if it removes the original seed. */
export function contiguousRemainder(geometry: BufferGeometry, faces: number[], seed?: number) {
  if (!faces.length) return [];
  const graph = faceAdjacency(geometry),
    stroke = graph.begin();
  for (const id of faces) graph.add(id).stroke = stroke;
  if (seed !== undefined && graph.get(seed)?.stroke === stroke)
    return flood(graph.get(seed), stroke);
  let largest: number[] = [];
  for (const face of faces) {
    const current = graph.get(face);
    if (current?.stroke !== stroke) continue;
    const component = flood(current, stroke);
    if (component.length > largest.length) largest = component;
  }
  return largest;
}

/** A connected world-size brush, optionally clipped to the patch's fixed seed plane. */
export function facesUnderBrush(
  part: Part,
  hit: SurfacePoint,
  radius: number,
  seedFace: number,
  options: { plane?: BrushPlaneSettings; patch?: SurfacePatch } = {},
) {
  if (
    !Number.isFinite(radius) ||
    radius <= 0 ||
    seedFace < 0 ||
    seedFace >= triangleCount(part.geometry)
  )
    return [];
  const matrix = partMatrix(part),
    normalMatrix = new Matrix3().getNormalMatrix(matrix);
  const center = worldPoint(part, hit),
    normal = worldNormal(part, hit);
  const reference = options.patch?.seed ?? hit;
  const planePoint = worldPoint(part, reference),
    planeNormal = worldNormal(part, reference);
  const plane = options.plane,
    cosine = Math.cos(((plane?.angle ?? 20) * Math.PI) / 180);
  const localSphere = new Sphere(vec(hit.point), radius / Math.min(...part.scale.map(Math.abs)));
  const closest = new Vector3(),
    side = new Vector3(),
    candidateNormal = new Vector3(),
    world = new Triangle();
  const outsidePlane = (point: Vector3) =>
    Math.abs(side.subVectors(point, planePoint).dot(planeNormal)) > plane!.distance + 1e-8;
  const graph = faceAdjacency(part.geometry),
    stroke = graph.begin();
  const test = (triangle: Triangle, face: number) => {
    // The same cross product gives both the area and the unit normal.
    candidateNormal
      .subVectors(triangle.c, triangle.b)
      .cross(side.subVectors(triangle.a, triangle.b));
    const twiceArea = candidateNormal.length();
    if (twiceArea < 2e-14) return false;
    candidateNormal
      .multiplyScalar(1 / twiceArea)
      .applyMatrix3(normalMatrix)
      .normalize();
    if (candidateNormal.dot(normal) < 0.2) return false;
    world.a.copy(triangle.a).applyMatrix4(matrix);
    world.b.copy(triangle.b).applyMatrix4(matrix);
    world.c.copy(triangle.c).applyMatrix4(matrix);
    if (
      plane?.enabled &&
      (candidateNormal.dot(planeNormal) < cosine - 1e-10 ||
        outsidePlane(world.a) ||
        outsidePlane(world.b) ||
        outsidePlane(world.c))
    )
      return false;
    world.closestPointToPoint(center, closest);
    if (closest.distanceToSquared(center) <= radius * radius) graph.add(face).stroke = stroke;
    return false;
  };
  if (part.geometry.boundsTree) {
    part.geometry.boundsTree.shapecast({
      intersectsBounds: (box) => localSphere.intersectsBox(box),
      intersectsTriangle: test,
    });
  } else {
    const triangle = new Triangle();
    for (let i = 0; i < triangleCount(part.geometry); i++)
      test(readFace(part.geometry, i, triangle), i);
  }
  const faces = flood(graph.get(seedFace), stroke);
  if (!faces.length) return faces;
  const previous = options.patch?.faces;
  if (previous?.length) {
    if (previous.includes(seedFace)) return faces;

    // Previously painted faces can touch the new component, but must never
    // bridge two disconnected groups of eligible faces.
    const selected = graph.begin();
    for (const id of previous) graph.add(id).stroke = selected;
    for (const id of faces) {
      const current = graph.get(id)!;
      if (current.stroke === selected) return faces;
      for (const edge of current.edges)
        if (edge.some((other) => other.stroke === selected)) return faces;
    }
    return [];
  }
  return faces;
}

/** Merge the sorted brush result with a mask in one pass. Imported snap
 * masks may list faces out of order. Leave their original array intact. */
export function paintFaces(previous: number[], touched: number[], erase: boolean) {
  if (!touched.length) return previous;
  if (!previous.length) return erase ? previous : touched;
  const ordered = previous.every((id, i) => !i || id > previous[i - 1])
    ? previous
    : [...new Set(previous)].sort((a, b) => a - b);
  const result: number[] = [];
  let i = 0;
  for (const id of touched) {
    while (i < ordered.length && ordered[i] < id) result.push(ordered[i++]);
    if (ordered[i] === id) i++;
    if (!erase) result.push(id);
  }
  while (i < ordered.length) result.push(ordered[i++]);
  return result.length === ordered.length ? ordered : result;
}

export function patchGeometry(geometry: BufferGeometry, faces: number[]) {
  const positions = new Float32Array(faces.length * 9);
  const packed = packedVectors(geometry, 'position');
  if (packed) {
    const index = geometry.index?.array;
    let target = 0;
    for (const face of faces) {
      for (let i = face * 3; i < face * 3 + 3; i++) {
        const start = (index ? index[i] : i) * 3;
        positions[target++] = packed[start];
        positions[target++] = packed[start + 1];
        positions[target++] = packed[start + 2];
      }
    }
  } else {
    const triangle = new Triangle();
    faces.forEach((face, i) => {
      readFace(geometry, face, triangle);
      triangle.a.toArray(positions, i * 9);
      triangle.b.toArray(positions, i * 9 + 3);
      triangle.c.toArray(positions, i * 9 + 6);
    });
  }
  const patch = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3));
  setMeshBounds(patch, positions);
  return patch;
}

export function patchCenter(part: Part, patch: SurfacePatch) {
  const center = new Vector3(),
    triangle = new Triangle(),
    midpoint = new Vector3();
  let area = 0;
  for (const face of patch.faces) {
    readFace(part.geometry, face, triangle);
    const weight = triangle.getArea();
    center.addScaledVector(triangle.getMidpoint(midpoint), weight);
    area += weight;
  }
  return area ? center.divideScalar(area) : null;
}

export const completedSurfacePairs = (pairs: SurfacePair[]) =>
  pairs.filter((pair) => pair.source?.faces.length && pair.target?.faces.length);
