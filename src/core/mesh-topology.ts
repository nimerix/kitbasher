import { directAttribute, packedVectors } from './mesh-arrays';
import { weldPositions } from './topology-kernel';
import type { BufferGeometry } from 'three';

/** First-use vertex order without strings or copied attributes. Closed-edge
 * checks use the 1e-5 tolerance of Three.js mergeVertices. Export uses exact
 * positions so even very close printable surfaces stay distinct. */
export function weldedPositionIndex(
  geometry: BufferGeometry,
  mode: 'closed' | 'csg' | 'exact' = 'closed',
) {
  return positionIndex(geometry, geometry.index, mode);
}

/** Sculpt needs one ID per render vertex, including unused vertices. Its
 * separate fan pass uses the original corners to determine connectivity. */
export function weldedVertexIndex(geometry: BufferGeometry) {
  return positionIndex(geometry, null, 'exact');
}

function positionIndex(
  geometry: BufferGeometry,
  source: BufferGeometry['index'],
  mode: 'closed' | 'csg' | 'exact',
) {
  const position = geometry.getAttribute('position');
  const count = source?.count ?? position.count;
  if (count >= 65_536 && position.count > 0 && position.count <= count) {
    const packed = packedVectors(geometry, 'position');
    const order = source?.array;
    if (
      packed &&
      (!source || (directAttribute(source) && source.itemSize === 1)) &&
      (!order || order instanceof Uint32Array || order instanceof Uint16Array)
    ) {
      const scale = mode === 'exact' ? 0 : mode === 'csg' ? 1_000_000 : 100_000;
      const fast = weldPositions(packed, order, scale);
      if (fast) return fast;
    }
  }
  const capacity = 2 ** Math.ceil(Math.log2(Math.max(16, Math.min(count, position.count) * 1.5)));
  const table = new Uint32Array(capacity);
  // Each non-indexed vertex occurs exactly once, so its output is the remap.
  const remap = source ? new Uint32Array(position.count) : null;
  const indices = new Uint32Array(count);
  const mask = capacity - 1;
  const exact = mode === 'exact',
    wrap = mode === 'csg';
  // CSG's half-edge map intentionally uses a different tolerance and int32 wrapping.
  const coordinate = (value: number) =>
    exact ? value : wrap ? (value * 1_000_000 + 0.5) | 0 : Math.trunc(value * 100_000 + 0.5);
  const word = new Float64Array(1);
  const bits = new Uint32Array(word.buffer);
  const hash = (value: number) => {
    // Fold large coordinates and fractions as well as the low integer bits.
    // Both signs of zero compare equal and must land in the same bucket.
    if (!exact && (value | 0) === value) return value | 0;
    word[0] = value || 0;
    return bits[0] ^ bits[1];
  };
  let vertices = 0;
  for (let i = 0; i < count; i++) {
    const vertex = source ? source.getX(i) : i;
    if (source && (!Number.isInteger(vertex) || vertex < 0 || vertex >= position.count))
      throw new Error('The mesh has invalid triangle indices.');
    if (remap && remap[vertex]) {
      indices[i] = remap[vertex] - 1;
      continue;
    }
    const x = coordinate(position.getX(vertex));
    const y = coordinate(position.getY(vertex));
    const z = coordinate(position.getZ(vertex));
    let mixed =
      Math.imul(hash(x), 0x9e3779b1) ^
      Math.imul(hash(y), 0x85ebca6b) ^
      Math.imul(hash(z), 0xc2b2ae35);
    mixed = Math.imul(mixed ^ (mixed >>> 15), 0x2c1b3c6d);
    let slot = (mixed ^ (mixed >>> 12)) & mask;
    while (table[slot]) {
      const candidate = table[slot] - 1;
      if (
        coordinate(position.getX(candidate)) === x &&
        coordinate(position.getY(candidate)) === y &&
        coordinate(position.getZ(candidate)) === z
      )
        break;
      slot = (slot + 1) & mask;
    }
    let id: number;
    if (table[slot]) {
      const candidate = table[slot] - 1;
      id = remap ? remap[candidate] - 1 : indices[candidate];
    } else {
      table[slot] = vertex + 1;
      id = vertices++;
    }
    if (remap) remap[vertex] = id + 1;
    indices[i] = id;
  }
  return { indices, vertices };
}

/** Bucket undirected edges by the smaller endpoint. Solid validation needs
 * the other endpoint; Boolean matching needs the original directed corner. */
export function edgeBuckets(
  indices: ArrayLike<number>,
  vertexCount: number,
  mode: 'endpoints' | 'corners',
  skipDegenerate = false,
) {
  const valid = (vertex: number) => Number.isInteger(vertex) && vertex >= 0 && vertex < vertexCount;
  const start = new Uint32Array(vertexCount + 1);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i],
      b = indices[i + 1],
      c = indices[i + 2];
    if (!valid(a) || !valid(b) || !valid(c)) return null;
    if (skipDegenerate && (a === b || b === c || a === c)) continue;
    start[Math.min(a, b)]++;
    start[Math.min(b, c)]++;
    start[Math.min(c, a)]++;
  }
  for (let i = 1; i <= vertexCount; i++) start[i] += start[i - 1];
  const entries = new Uint32Array(start[vertexCount]);
  // Filling backwards leaves the start offsets in place and retains face
  // order, including at seams with several possible matches.
  const corners = mode === 'corners';
  for (let i = indices.length - 3; i >= 0; i -= 3) {
    const a = indices[i],
      b = indices[i + 1],
      c = indices[i + 2];
    if (skipDegenerate && (a === b || b === c || a === c)) continue;
    entries[--start[Math.min(c, a)]] = corners ? i + 2 : Math.max(c, a);
    entries[--start[Math.min(b, c)]] = corners ? i + 1 : Math.max(b, c);
    entries[--start[Math.min(a, b)]] = corners ? i : Math.max(a, b);
  }
  return { start, entries };
}

/** Group undirected edges by their smaller endpoint, then count the other
 * endpoints in each group. Every edge of a closed mesh must occur twice. */
export function hasClosedEdges(
  indices: ArrayLike<number>,
  vertexCount: number,
  skipDegenerate = false,
) {
  if (vertexCount * vertexCount > Number.MAX_SAFE_INTEGER)
    throw new Error('This mesh is too large to check its edges safely.');
  if (indices.length % 3) return false;
  // A sparse input can reference just a few vertices of a very large scan.
  // Bound temporary memory by the number of corners in that case too.
  if (vertexCount > Math.max(65536, indices.length * 2)) {
    const used = new Map<number, number>();
    const dense = new Uint32Array(indices.length);
    for (let i = 0; i < indices.length; i++) {
      const id = indices[i];
      if (!Number.isInteger(id) || id < 0 || id >= vertexCount) return false;
      if (!used.has(id)) used.set(id, used.size);
      dense[i] = used.get(id)!;
    }
    return hasClosedEdges(dense, used.size, skipDegenerate);
  }
  const buckets = edgeBuckets(indices, vertexCount, 'endpoints', skipDegenerate);
  if (!buckets) return false;
  const { start, entries: ends } = buckets;
  const counts = new Uint8Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) {
    const from = start[i],
      to = start[i + 1];
    if ((to - from) % 2) return false;
    for (let j = from; j < to; j++) if (++counts[ends[j]] > 2) return false;
    for (let j = from; j < to; j++) {
      if (counts[ends[j]] === 1) return false;
      counts[ends[j]] = 0;
    }
  }
  return true;
}

/** Most vertices have just a few neighbors. Avoid allocating a view per
 * vertex but leave large fans to the native typed-array sort. */
export function sortNeighborList(raw: Uint32Array, from: number, end: number) {
  if (end - from >= 24) raw.subarray(from, end).sort();
  else
    for (let i = from + 1; i < end; i++) {
      const value = raw[i];
      let j = i - 1;
      for (; j >= from && raw[j] > value; j--) raw[j + 1] = raw[j];
      raw[j + 1] = value;
    }
}
