import { BufferAttribute, BufferGeometry, Matrix3, Sphere, Triangle, Vector3 } from 'three';
import { packedVectors, setMeshBounds } from './mesh-arrays';
import { partMatrix, triangleCount, vec } from './geometry';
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
 * Weld only the corners under the brush, at the tolerance of the entire scan.
 * Each face has a stroke stamp and three links. Following a link around its
 * edge visits all incident faces, including non-manifold fans and STL seams.
 * Page by original face ID so a small dab needs no whole-mesh allocation.
 */
const pageShift = 9;
const pageMask = (1 << pageShift) - 1;
const adjacencyCache = new WeakMap<BufferGeometry, BrushGraph | WeakRef<BrushGraph>>();

class BrushGraph {
  private readonly pages: Uint32Array[] = [];
  private readonly vertices = new Map<string | number, number>();
  private readonly heads = new Map<number | string, number>();
  private readonly count: number;
  private readonly epsilon: number;
  private readonly positions;
  private stroke = 0;
  private indexed = 0;

  constructor(private readonly geometry: BufferGeometry) {
    this.count = triangleCount(geometry);
    this.positions = geometry.getAttribute('position');
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    this.epsilon = Math.max(1e-7, geometry.boundingBox!.getSize(new Vector3()).length() * 1e-8);
  }

  begin() {
    if (this.stroke === 0xffffffff) {
      this.stroke = 0;
      for (const page of this.pages) {
        if (!page) continue;
        for (let i = 0; i < page.length; i += 4) page[i] = 0;
      }
    }
    return ++this.stroke;
  }

  private vertex(corner: number) {
    const { geometry, positions, epsilon, vertices } = this;
    const i = geometry.index ? geometry.index.getX(corner) : corner;
    const x = Math.round(positions.getX(i) / epsilon),
      y = Math.round(positions.getY(i) / epsilon),
      z = Math.round(positions.getZ(i) / epsilon);
    const hash = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca6b) ^ Math.imul(z, 0xc2b2ae35);
    // Most buckets have one vertex. Check all three coordinates even when
    // their hash agrees and disambiguate collisions with the full triple.
    const first = vertices.get(hash);
    if (first === undefined) {
      vertices.set(hash, i);
      return i;
    }
    if (
      first === i ||
      (Math.round(positions.getX(first) / epsilon) === x &&
        Math.round(positions.getY(first) / epsilon) === y &&
        Math.round(positions.getZ(first) / epsilon) === z)
    )
      return first;
    const key = `${x},${y},${z}`;
    const prior = vertices.get(key);
    if (prior !== undefined) return prior;
    vertices.set(key, i);
    return i;
  }

  private edge(link: number, a: number, b: number) {
    const page = this.pages[link >>> pageShift];
    const pair = Math.min(a, b) * this.positions.count + Math.max(a, b);
    const key = Number.isSafeInteger(pair) ? pair : [Math.min(a, b), Math.max(a, b)].join(':');
    const head = a !== b ? this.heads.get(key) : undefined;
    if (head === undefined) {
      if (a !== b) this.heads.set(key, link);
      page[link & pageMask] = link;
    } else {
      const other = this.pages[head >>> pageShift];
      page[link & pageMask] = other[head & pageMask];
      other[head & pageMask] = link;
    }
  }

  mark(id: number, stroke: number) {
    const start = id * 4;
    const page = (this.pages[start >>> pageShift] ??= new Uint32Array(1 << pageShift));
    page[start & pageMask] = stroke;
    if (page[(start & pageMask) + 1]) return;
    const i = id * 3,
      a = this.vertex(i),
      b = this.vertex(i + 1),
      c = this.vertex(i + 2);
    this.edge(start + 1, a, b);
    this.edge(start + 2, b, c);
    this.edge(start + 3, c, a);
    // A broad mask can span a scan. Undo history should not pin the graph.
    if (++this.indexed === 131_072) adjacencyCache.set(this.geometry, new WeakRef(this));
    if (this.indexed === this.count) {
      this.vertices.clear();
      this.heads.clear();
    }
  }

  has(id: number, stroke: number) {
    const start = id * 4;
    return this.pages[start >>> pageShift]?.[start & pageMask] === stroke;
  }

  // Either test a patch boundary or grow the queue into all eligible neighbours.
  private walk(queue: number[], stroke: number, grow: boolean) {
    const pages = this.pages;
    let fans: Set<number> | undefined;
    for (let i = 0; i < queue.length; i++) {
      const start = queue[i] * 4;
      const page = pages[start >>> pageShift];
      if (!grow && page[start & pageMask] === stroke) return true;
      for (let e = start + 1; e <= start + 3; e++) {
        let link = page[e & pageMask];
        if (link === e) continue;
        // A reciprocal link has exactly one neighbor.
        const first = pages[link >>> pageShift],
          slot = link & pageMask;
        if (first[slot] === e) {
          if (first[slot & ~3] === stroke) {
            if (!grow) return true;
            first[slot & ~3] = 0;
            queue.push(link >>> 2);
          }
          continue;
        }
        // Consume each non-manifold fan once, including a face that repeats an edge.
        fans ??= new Set();
        if (fans.has(e)) continue;
        do {
          fans.add(link);
          const other = pages[link >>> pageShift],
            offset = link & pageMask & ~3;
          if (other[offset] === stroke) {
            if (!grow) return true;
            other[offset] = 0;
            queue.push(link >>> 2);
          }
          link = other[link & pageMask];
        } while (link !== e);
      }
    }
    return false;
  }

  touches(faces: number[], stroke: number) {
    return this.walk(faces, stroke, false);
  }

  // Consume a stamp on enqueue. Faces from an earlier dab cannot bridge
  // two disconnected groups, even though the links persist between dabs.
  flood(seed: number, stroke: number) {
    if (!this.has(seed, stroke)) return [];
    this.pages[(4 * seed) >>> pageShift][(4 * seed) & pageMask] = 0;
    const queue = [seed];
    this.walk(queue, stroke, true);
    if (queue.length < 32) return queue.sort((a, b) => a - b);
    const sorted = new Uint32Array(queue).sort();
    for (let i = 0; i < sorted.length; i++) queue[i] = sorted[i];
    return queue;
  }
}

export function faceAdjacency(geometry: BufferGeometry) {
  const cached = adjacencyCache.get(geometry);
  const live = cached instanceof WeakRef ? cached.deref() : cached;
  if (live) return live;
  const graph = new BrushGraph(geometry);
  adjacencyCache.set(geometry, graph);
  return graph;
}

export function connectedFaces(geometry: BufferGeometry, eligible: Set<number>, seed: number) {
  if (!eligible.has(seed)) return [];
  const graph = faceAdjacency(geometry),
    stroke = graph.begin();
  for (const face of eligible) graph.mark(face, stroke);
  return graph.flood(seed, stroke);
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
  for (const id of faces) graph.mark(id, stroke);
  if (seed !== undefined && graph.has(seed, stroke)) return graph.flood(seed, stroke);
  let largest: number[] = [];
  for (const face of faces) {
    if (!graph.has(face, stroke)) continue;
    const component = graph.flood(face, stroke);
    if (component.length > largest.length) largest = component;
  }
  return largest;
}

function brushNormal(triangle: Triangle, normalMatrix: Matrix3, out: Vector3) {
  // The same cross product gives both the area and the unit normal.
  const ux = triangle.c.x - triangle.b.x,
    uy = triangle.c.y - triangle.b.y,
    uz = triangle.c.z - triangle.b.z;
  const vx = triangle.a.x - triangle.b.x,
    vy = triangle.a.y - triangle.b.y,
    vz = triangle.a.z - triangle.b.z;
  const nx = uy * vz - uz * vy,
    ny = uz * vx - ux * vz,
    nz = ux * vy - uy * vx;
  const twiceArea = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (twiceArea < 2e-14) return false;
  // Preserve the rounding of Triangle.getNormal followed by applying
  // the normal matrix, including at brush and seed-plane thresholds.
  const inverseArea = 1 / twiceArea,
    x = nx * inverseArea,
    y = ny * inverseArea,
    z = nz * inverseArea,
    e = normalMatrix.elements;
  const tx = e[0] * x + e[3] * y + e[6] * z,
    ty = e[1] * x + e[4] * y + e[7] * z,
    tz = e[2] * x + e[5] * y + e[8] * z;
  const scale = 1 / (Math.sqrt(tx * tx + ty * ty + tz * tz) || 1);
  out.set(tx * scale, ty * scale, tz * scale);
  return true;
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
  const center = vec(hit.point).applyMatrix4(matrix),
    normal = vec(hit.normal).applyMatrix3(normalMatrix).normalize();
  const reference = options.patch?.seed ?? hit;
  const planePoint = reference === hit ? center : vec(reference.point).applyMatrix4(matrix),
    planeNormal =
      reference === hit ? normal : vec(reference.normal).applyMatrix3(normalMatrix).normalize();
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
    if (!brushNormal(triangle, normalMatrix, candidateNormal) || candidateNormal.dot(normal) < 0.2)
      return false;
    world.a.copy(triangle.a).applyMatrix4(matrix);
    // Any vertex inside proves intersection. A constrained brush still
    // needs all three vertices to stay within the seed plane's tolerance.
    if (!plane?.enabled && world.a.distanceToSquared(center) < radius * radius) {
      graph.mark(face, stroke);
      return false;
    }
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
    if (closest.distanceToSquared(center) <= radius * radius) graph.mark(face, stroke);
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
  const faces = graph.flood(seedFace, stroke);
  if (!faces.length) return faces;
  const previous = options.patch?.faces;
  if (previous?.length) {
    if (previous.includes(seedFace)) return faces;

    // Previously painted faces can touch the new component, but must never
    // bridge two disconnected groups of eligible faces.
    const selected = graph.begin();
    for (const id of previous) graph.mark(id, selected);
    return graph.touches(faces, selected) ? faces : [];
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
