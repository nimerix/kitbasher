import { BufferAttribute, Vector3 } from 'three';
import type { BufferGeometry, InterleavedBufferAttribute, Matrix4, TypedArray } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { enclosingRadius, setMeshBounds } from './mesh-arrays';
import { type RefineMesh, type RefineTopology, refillRefinedGeometry } from './refine-mesh';
import { refitSpatialIndex } from './spatial-index';

const unused = 0xffffffff;

type Attribute = BufferAttribute | InterleavedBufferAttribute;

const getters = ['getX', 'getY', 'getZ', 'getW'] as const;

/** Component `k` of item `i`, decoded as writeRefinedGeometry decodes it. */
const decoded = (attribute: Attribute, i: number, k: number): number =>
  k < 4 ? attribute[getters[k]](i) : attribute.getComponent(i, k);

function storedItem(attribute: Attribute, i: number): TypedArray {
  const size = attribute.itemSize;
  if (!('isInterleavedBufferAttribute' in attribute))
    return attribute.array.subarray(i * size, i * size + size);
  const start = i * attribute.data.stride + attribute.offset;
  return attribute.data.array.subarray(start, start + size);
}

/** Writes item `from` of `source` into item `to` of `target` as writeRefinedGeometry copies. */
function copyItem(source: Attribute, target: BufferAttribute, from: number, to: number) {
  const size = source.itemSize;
  if (target.array.constructor === source.array.constructor)
    target.array.set(storedItem(source, from), to * size);
  else for (let k = 0; k < size; k++) target.array[to * size + k] = decoded(source, from, k);
}

const anyTouched = (mesh: Pick<RefineMesh, 'touched'>, count: number) =>
  mesh.touched.subarray(0, count).includes(1);

const accessors = [
  'getX',
  'getY',
  'getZ',
  'getW',
  'getComponent',
  'setX',
  'setY',
  'setZ',
  'setXYZ',
  'setComponent',
] as const;

/**
 * Whether the writer stores an attribute the same way whether it keeps the source's storage or
 * writes its own: a plain float array read and written through BufferAttribute's own accessors.
 */
const plainFloat = (attribute: Attribute) =>
  !('isInterleavedBufferAttribute' in attribute) &&
  !attribute.normalized &&
  (attribute.array instanceof Float32Array || attribute.array instanceof Float64Array) &&
  accessors.every((name) => attribute[name] === BufferAttribute.prototype[name]);

/** The writer copies a colour attribute into one of its own; an interleaved one changes stride. */
const plainColor = (attribute: Attribute | undefined) =>
  !attribute || !('isInterleavedBufferAttribute' in attribute);

/** Per picking tree: the leaf node of each triangle and the parent of each node, by node id. */
const treeLeaves = new WeakMap<object, { leafOf: Uint32Array; parent: Int32Array } | null>();

/** Bytes and 32-bit words of one node of a three-mesh-bvh node buffer. */
const nodeBytes = 32,
  nodeWords = 8;

/**
 * The leaf of each triangle and the parent of each node, read from the tree's serialized node
 * buffers; null, touching nothing, when they are not laid out as this reads them.
 */
function leavesOf(tree: MeshBVH) {
  if (treeLeaves.has(tree)) return treeLeaves.get(tree)!;
  let leaves: { leafOf: Uint32Array; parent: Int32Array } | null;
  try {
    leaves = readLeaves(tree);
  } catch {
    leaves = null;
  }
  treeLeaves.set(tree, leaves);
  return leaves;
}

function readLeaves(tree: MeshBVH) {
  const { roots, indirectBuffer } = MeshBVH.serialize(tree, { cloneBuffers: false });
  if (!indirectBuffer || !roots.length) return null;
  if (roots.some((root) => !root.byteLength || root.byteLength % nodeBytes)) return null;
  const triangles = indirectBuffer.length;
  const leafOf = new Uint32Array(triangles).fill(unused);
  const parent = new Int32Array(roots.reduce((sum, root) => sum + root.byteLength / nodeBytes, 0));
  let first = 0,
    seen = 0;
  for (const root of roots) {
    const words = new Uint32Array(root),
      halves = new Uint16Array(root);
    const nodes = root.byteLength / nodeBytes;
    const id = (n32: number) => first + n32 / nodeWords;
    parent[first] = -1;
    const stack = [0];
    let visited = 0;
    while (stack.length) {
      const n32 = stack.pop()!;
      if (++visited > nodes) return null;
      if (halves[n32 * 2 + 15] === 0xffff) {
        const offset = words[n32 + 6],
          count = halves[n32 * 2 + 14];
        if (offset + count > triangles) return null;
        for (let i = offset; i < offset + count; i++) {
          const t = tree.resolveTriangleIndex(i);
          if (!(t >= 0 && t < triangles) || leafOf[t] !== unused) return null;
          leafOf[t] = id(n32);
          seen++;
        }
        continue;
      }
      const left = n32 + nodeWords,
        right = n32 + words[n32 + 6] * nodeWords;
      if (right <= left || right >= nodes * nodeWords) return null;
      parent[id(left)] = parent[id(right)] = id(n32);
      stack.push(left, right);
    }
    first += nodes;
  }
  return seen === triangles ? { leafOf, parent } : null;
}

/**
 * Refits the leaves at moved vertices and their ancestors. Fall back to a full refit for
 * direct trees, a different triangle count or an unexpected layout.
 */
function refitTriangles(
  tree: MeshBVH,
  moved: number[],
  topology: RefineTopology,
  triangleCount: number,
) {
  if (!tree.indirect) {
    tree.refit();
    return;
  }
  const leaves = leavesOf(tree);
  if (leaves?.leafOf.length !== triangleCount) {
    tree.refit();
    return;
  }
  const { leafOf, parent } = leaves;
  const { triangleStart, trianglesOf } = topology;
  const nodes = new Set<number>();
  for (const v of moved)
    for (let i = triangleStart[v]; i < triangleStart[v + 1]; i++)
      for (let n = leafOf[trianglesOf[i]]; n >= 0 && !nodes.has(n); n = parent[n]) nodes.add(n);
  tree.refit(nodes);
}

const representatives = new WeakMap<
  Uint32Array,
  { vertexCount: number; weldedCount: number; first: Uint32Array }
>();
const fanOwners = new WeakMap<BufferGeometry, Int32Array>();

/** The lowest source vertex of each welded vertex, which a written vertex copies its bits from. */
function representativeOf(mesh: RefineMesh) {
  const cached = representatives.get(mesh.weldOf);
  if (cached?.vertexCount === mesh.vertexCount && cached.weldedCount === mesh.weldedCount)
    return cached.first;
  const first = new Uint32Array(mesh.weldedCount).fill(unused);
  for (let g = 0; g < mesh.sourceVertexCount; g++) {
    const v = mesh.weldOf[g];
    if (v !== unused && first[v] === unused) first[v] = g;
  }
  representatives.set(mesh.weldOf, {
    vertexCount: mesh.vertexCount,
    weldedCount: mesh.weldedCount,
    first,
  });
  return first;
}

/** As in writeRefinedGeometry, join triangles across edges away from creases.
 * Only the first triangles.length entries are valid, until the next call. */
function fansAround(
  mesh: RefineMesh,
  welded: number,
  triangles: Uint32Array,
  scratch: { owner: Int32Array; fan: Int32Array },
) {
  if (scratch.fan.length < triangles.length)
    scratch.fan = new Int32Array(Math.max(triangles.length, 2 * scratch.fan.length));
  const { owner, fan } = scratch;
  for (let i = 0; i < triangles.length; i++) fan[i] = i;
  const root = (i: number) => {
    while (fan[i] !== i) i = fan[i] = fan[fan[i]];
    return i;
  };
  const corner = (t: number, k: number) => mesh.weldOf[mesh.corners[t * 3 + k]];
  const blocked = mesh.crease[welded] === 1;
  for (let i = 0; i < triangles.length; i++)
    for (let k = 0; k < 3; k++) {
      const w = corner(triangles[i], k);
      if (w === welded || (blocked && mesh.crease[w])) continue;
      if (owner[w] < 0) owner[w] = i;
      else fan[root(i)] = root(owner[w]);
    }
  for (let i = 0; i < triangles.length; i++) {
    for (let k = 0; k < 3; k++) owner[corner(triangles[i], k)] = -1;
    fan[i] = root(i);
  }
  return fan;
}

/**
 * Writes `next` into `preview`, which holds writeRefinedGeometry(source, matrixWorld, shown), so
 * that it equals writeRefinedGeometry(source, matrixWorld, next). Local changes grow the bounds
 * over what moved and refit only the affected nodes. Whole-surface changes rewrite both arrays
 * and refit the tree. Returns false without writing if a fresh preview is needed.
 */
export function patchRefinedGeometry(
  preview: BufferGeometry,
  source: BufferGeometry,
  matrixWorld: Matrix4,
  shown: RefineMesh,
  next: RefineMesh,
  topology: RefineTopology,
): boolean {
  if (!sameLayout(shown, next, topology)) return false;
  const moved: number[] = [];
  const creased: number[] = [];
  const [from, to] = [shown.position, next.position];
  const [wasTouched, isTouched] = [shown.touched, next.touched];
  const [wasCrease, isCrease] = [shown.crease, next.crease];
  const count = next.weldedCount;
  if (from !== to || wasTouched !== isTouched)
    for (let v = 0, p = 0; v < count; v++, p += 3)
      if (
        from[p] !== to[p] ||
        from[p + 1] !== to[p + 1] ||
        from[p + 2] !== to[p + 2] ||
        wasTouched[v] !== isTouched[v]
      ) {
        moved.push(v);
        // Building neighbourhood sets and walking the tree once per moved vertex
        // costs more than a full pass when much of the surface has changed.
        if (moved.length > 256 && moved.length * 5 > count) {
          if (
            !plainColor(next.color ? source.getAttribute('color') : undefined) ||
            !refillRefinedGeometry(preview, source, matrixWorld, next, topology)
          )
            return false;
          const tree = preview.boundsTree;
          if (tree instanceof MeshBVH) refitSpatialIndex(tree);
          else tree?.refit();
          return true;
        }
      }
  if (wasCrease !== isCrease)
    for (let v = 0; v < count; v++) if (wasCrease[v] !== isCrease[v]) creased.push(v);
  return writeChanges(preview, source, matrixWorld, shown, next, topology, moved, creased);
}

/**
 * As patchRefinedGeometry when `next` differs from what the preview shows only at the welded
 * vertices `changed`, which costs time in proportion to them rather than to the mesh. `shown` gives
 * the touched and crease flags the preview was written with; its positions are not read, so `next`
 * may be the very mesh the preview was written from, moved in place since.
 */
export function patchRefinedVertices(
  preview: BufferGeometry,
  source: BufferGeometry,
  matrixWorld: Matrix4,
  shown: Pick<RefineMesh, 'touched' | 'crease'>,
  next: RefineMesh,
  topology: RefineTopology,
  changed: Iterable<number>,
): boolean {
  if (!sameLayout(next, next, topology)) return false;
  const moved = [...new Set(changed)];
  const creased = moved.filter((v) => shown.crease[v] !== next.crease[v]);
  return writeChanges(preview, source, matrixWorld, shown, next, topology, moved, creased);
}

const sameLayout = (shown: RefineMesh, next: RefineMesh, topology: RefineTopology) =>
  next.corners === shown.corners &&
  next.weldOf === shown.weldOf &&
  next.triangleCount === shown.triangleCount &&
  next.vertexCount === shown.vertexCount &&
  next.weldedCount === shown.weldedCount &&
  next.flipped === shown.flipped &&
  topology.triangleStart.length === next.weldedCount + 1;

function writeChanges(
  preview: BufferGeometry,
  source: BufferGeometry,
  matrixWorld: Matrix4,
  shownFlags: Pick<RefineMesh, 'touched' | 'crease'>,
  next: RefineMesh,
  topology: RefineTopology,
  moved: number[],
  creased: number[],
): boolean {
  const { weldOf, corners, weldedCount } = next;
  const { triangleStart, trianglesOf, neighbourStart, neighbours } = topology;
  const shown: RefineMesh = { ...next, touched: shownFlags.touched, crease: shownFlags.crease };
  const sourcePosition = source.getAttribute('position');
  const sourceNormal = source.getAttribute('normal');
  // Without a moved vertex the writer keeps the source's storage, which differs unless plain float.
  if (
    !(
      plainFloat(sourcePosition) &&
      plainFloat(sourceNormal) &&
      plainColor(next.color ? source.getAttribute('color') : undefined)
    ) &&
    !(anyTouched(shown, weldedCount) && anyTouched(next, weldedCount))
  )
    return false;
  if (!moved.length && !creased.length) return true;
  // The tree's layout is read before anything is written, so a refit can never fail halfway.
  const tree = preview.boundsTree as MeshBVH | undefined;
  if (tree?.indirect) leavesOf(tree);

  const owner = fanOwners.get(preview);
  // Each fan resets the entries it uses.
  const owners = owner?.length === weldedCount ? owner : new Int32Array(weldedCount).fill(-1);
  if (owner !== owners) fanOwners.set(preview, owners);
  const scratch = { owner: owners, fan: new Int32Array(16) };
  const index = preview.index?.array as Uint32Array | undefined;
  const output = (c: number) => (index ? index[c] : c);
  const around = (v: number) => trianglesOf.subarray(triangleStart[v], triangleStart[v + 1]);
  // The written vertex of each corner at `v` follows its source vertex and, once moved, its fan.
  const grouping = (mesh: RefineMesh, v: number) => {
    const triangles = around(v);
    const fan = mesh.touched[v] ? fansAround(mesh, v, triangles, scratch) : null;
    const base = triangles.length + 1;
    const first = new Map<number, number>();
    const groups: number[] = [];
    for (let i = 0; i < triangles.length; i++)
      for (let k = 0; k < 3; k++) {
        const c = triangles[i] * 3 + k;
        if (weldOf[corners[c]] !== v) continue;
        const key = corners[c] * base + (fan ? fan[i] : base - 1);
        if (!first.has(key)) first.set(key, first.size);
        groups.push(first.get(key)!);
      }
    return groups;
  };
  const normals = new Set<number>(creased);
  const addNeighbours = (v: number) => {
    for (let i = neighbourStart[v]; i < neighbourStart[v + 1]; i++) normals.add(neighbours[i]);
  };
  for (const v of creased) addNeighbours(v);
  // A cut can reuse a source vertex across faces. On triangle soup every corner still has its
  // own normal, so a different fan only changes the layout on indexed geometry.
  if (index) {
    for (const v of moved) if (shown.touched[v] !== next.touched[v]) normals.add(v);
    for (const v of normals) {
      const before = grouping(shown, v),
        after = grouping(next, v);
      if (before.some((group, i) => group !== after[i])) return false;
    }
  }

  const position = preview.getAttribute('position') as BufferAttribute;
  const normal = preview.getAttribute('normal') as BufferAttribute;
  const representative = representativeOf(next);
  const sourceCount = next.sourceVertexCount;
  const e = matrixWorld.elements;
  const inverse = matrixWorld.clone().invert().elements;
  const range = { position: [Infinity, -1], normal: [Infinity, -1] };
  const mark = (which: number[], o: number) => {
    which[0] = Math.min(which[0], o);
    which[1] = Math.max(which[1], o);
  };
  const eachCorner = (v: number, visit: (c: number, i: number) => void) => {
    const begin = triangleStart[v];
    for (let i = begin; i < triangleStart[v + 1]; i++)
      for (let k = 0; k < 3; k++) {
        const c = trianglesOf[i] * 3 + k;
        if (weldOf[corners[c]] === v) visit(c, i - begin);
      }
  };

  const { boundingBox: box, boundingSphere: sphere } = preview;
  const point = new Vector3();
  let farthestSquared = 0;
  for (const v of moved) {
    normals.add(v);
    addNeighbours(v);
    const p = v * 3;
    const r = representative[v];
    let copies = r !== unused;
    if (next.touched[v] && copies) {
      // A moved vertex back at its source's world position writes the source's own bits.
      const x = sourcePosition.getX(r),
        y = sourcePosition.getY(r),
        z = sourcePosition.getZ(r);
      copies =
        e[0] * x + e[4] * y + e[8] * z + e[12] === next.position[p] &&
        e[1] * x + e[5] * y + e[9] * z + e[13] === next.position[p + 1] &&
        e[2] * x + e[6] * y + e[10] * z + e[14] === next.position[p + 2];
    }
    const x = next.position[p],
      y = next.position[p + 1],
      z = next.position[p + 2];
    const lx = inverse[0] * x + inverse[4] * y + inverse[8] * z + inverse[12],
      ly = inverse[1] * x + inverse[5] * y + inverse[9] * z + inverse[13],
      lz = inverse[2] * x + inverse[6] * y + inverse[10] * z + inverse[14];
    eachCorner(v, (c) => {
      const o = output(c),
        g = corners[c],
        slot = g < sourceCount ? g : r;
      if (copies) copyItem(sourcePosition, position, slot, o);
      else position.setXYZ(o, lx, ly, lz);
      mark(range.position, o);
      if (box && sphere) {
        point.fromBufferAttribute(position, o);
        box.expandByPoint(point);
        farthestSquared = Math.max(farthestSquared, point.distanceToSquared(sphere.center));
      }
      // Undo restores the source normal on each corner, including either side of a seam.
      if (!next.touched[v]) {
        if (slot !== unused) copyItem(sourceNormal, normal, slot, o);
        else normal.setXYZ(o, 0, 0, 0);
        mark(range.normal, o);
      }
    });
  }

  // Normals at moved vertices follow their fans, read from the written positions of the triangles.
  const stride = position.itemSize;
  const written = position.array;
  let sum = new Float64Array(3 * scratch.fan.length);
  for (const v of normals) {
    if (!next.touched[v]) continue;
    const triangles = around(v);
    const fan = fansAround(next, v, triangles, scratch);
    if (sum.length < 3 * triangles.length) sum = new Float64Array(3 * fan.length);
    else sum.fill(0, 0, 3 * triangles.length);
    for (let i = 0; i < triangles.length; i++) {
      const c = triangles[i] * 3,
        a = output(c) * stride,
        b = output(c + 1) * stride,
        d = output(c + 2) * stride,
        f = fan[i] * 3;
      const ux = written[b] - written[a],
        uy = written[b + 1] - written[a + 1],
        uz = written[b + 2] - written[a + 2];
      const wx = written[d] - written[a],
        wy = written[d + 1] - written[a + 1],
        wz = written[d + 2] - written[a + 2];
      sum[f] += uy * wz - uz * wy;
      sum[f + 1] += uz * wx - ux * wz;
      sum[f + 2] += ux * wy - uy * wx;
    }
    // Normalize each fan once. The full writer rounds to float32 even for promoted attributes.
    for (let i = 0; i < triangles.length; i++) {
      if (fan[i] !== i) continue;
      const f = i * 3;
      const length = Math.hypot(sum[f], sum[f + 1], sum[f + 2]);
      if (length > 0) {
        sum[f] = Math.fround(sum[f] / length);
        sum[f + 1] = Math.fround(sum[f + 1] / length);
        sum[f + 2] = Math.fround(sum[f + 2] / length);
      } else sum.fill(0, f, f + 3);
    }
    eachCorner(v, (c, i) => {
      const f = fan[i] * 3;
      const o = output(c);
      normal.setXYZ(o, sum[f], sum[f + 1], sum[f + 2]);
      mark(range.normal, o);
    });
  }

  for (const [attribute, [low, high]] of [
    [position, range.position],
    [normal, range.normal],
  ] as const) {
    if (high < 0) continue;
    attribute.addUpdateRange(low * attribute.itemSize, (high - low + 1) * attribute.itemSize);
    attribute.needsUpdate = true;
  }
  // Moving the center can round an untouched corner out of the sphere. Grow only
  // the radius during the stroke, then remeasure the whole surface on release.
  if (!box || !sphere) setMeshBounds(preview);
  else if (farthestSquared > sphere.radius * sphere.radius)
    sphere.radius = enclosingRadius(farthestSquared);
  if (tree && moved.length) refitTriangles(tree, moved, topology, next.triangleCount);
  return true;
}
