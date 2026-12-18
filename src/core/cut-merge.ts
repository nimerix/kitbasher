import { weldPositions } from './topology-kernel';

// Manifold 4.0.0 sorts open vertices by 10-bit Morton cells, with x
// taking the high bit of each triplet. Only distinct seam points need it.
function morton(p: Float32Array, i: number, min: number[], max: number[]) {
  let code = 0;
  for (let k = 0; k < 3; k++) {
    const cell = Math.min(1023, 1024 * ((p[i + k] - min[k]) / (max[k] - min[k]))) | 0;
    for (let b = 0; b < 10; b++) code |= ((cell >> b) & 1) << (3 * b + 2 - k);
  }
  return code;
}

function bucket(x: number, y: number, z: number, mask: number) {
  const h = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca6b) ^ Math.imul(z, 0xc2b2ae35);
  return (h ^ (h >>> 16)) & mask;
}

/** Every corner of triangle soup has exactly one outgoing open edge.
 * Manifold's edge sort therefore returns the input vertex list. Group
 * equal positions first, then test only distinct points for tolerance
 * overlaps. Keep every original property vertex, including painted seams.
 * Indexed meshes, ambiguous clusters and large jobs use Mesh.merge(). */
export function mergeSoup(p: Float32Array) {
  const n = p.length / 3;
  // Bound the temporary maps independently of Manifold's own memory.
  if (p.length % 9 || n < 1024 || n > 3_000_000) return null;
  const exact = weldPositions(p, undefined, 0);
  if (!exact || exact.vertices > 1_000_000) return null;
  const { indices, vertices } = exact;
  const first = new Uint32Array(vertices),
    repeated = new Uint8Array(vertices);
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  let count = 0;
  for (let v = 0; v < n; v++) {
    const id = indices[v];
    if (id < count) {
      repeated[id] = 1;
      continue;
    }
    first[count++] = v;
    for (let k = 0; k < 3; k++) {
      const x = p[3 * v + k];
      min[k] = Math.min(min[k], x);
      max[k] = Math.max(max[k], x);
    }
  }
  const scale = Math.max(...max, -min[0], -min[1], -min[2]);
  if (!(scale > 0 && Number.isFinite(scale))) return null;
  // Two boxes of radius half a float epsilon times the box scale touch
  // inclusively. Use wider grid probes so bucket rounding cannot miss a pair.
  // One grid cell spans 64 tolerances. Probe out to twice the tolerance.
  const half = scale * 2 ** -24,
    grid = 2 ** 17 / scale,
    reach = 1 / 32;
  const mask = 2 ** Math.ceil(Math.log2(vertices * 2)) - 1;
  const heads = new Uint32Array(mask + 1),
    next = new Uint32Array(vertices);
  const paired = new Uint8Array(vertices);
  let probes = 0;
  const owner = first.slice();
  for (let id = 0; id < vertices; id++) {
    const at = 3 * first[id],
      x = p[at],
      y = p[at + 1],
      z = p[at + 2];
    const bx = x * grid + 0.5,
      by = y * grid + 0.5,
      bz = z * grid + 0.5;
    let other = -1;
    for (let a = Math.floor(bx - reach); a <= bx + reach; a++)
      for (let b = Math.floor(by - reach); b <= by + reach; b++)
        for (let c = Math.floor(bz - reach); c <= bz + reach; c++) {
          const key = bucket(a, b, c, mask);
          for (let link = heads[key]; link; link = next[link - 1]) {
            // Bound even an unusually dense cell or a long hash chain.
            if (++probes > 8 * vertices) return null;
            const j = link - 1,
              i = 3 * first[j];
            if (
              p[i] - half > x + half ||
              p[i] + half < x - half ||
              p[i + 1] - half > y + half ||
              p[i + 1] + half < y - half ||
              p[i + 2] - half > z + half ||
              p[i + 2] + half < z - half
            )
              continue;
            if (paired[j] || (other !== -1 && other !== j)) return null;
            other = j;
          }
        }
    if (other !== -1) {
      // Every corner of this pair overlaps every other. The first union chooses the
      // lower vertex ID, then all further corners join that root. When
      // both positions repeat, the earlier Morton subtree visits a
      // duplicate before the other subtree. A singleton can change that
      // order, so leave those mixed cases to the library.
      const earlier = morton(p, at, min, max) < morton(p, 3 * first[other], min, max);
      if (earlier && repeated[id] !== repeated[other]) return null;
      owner[id] = owner[other] = first[earlier && repeated[id] ? id : other];
      paired[id] = paired[other] = 1;
      count--;
    }
    const key = bucket(Math.floor(bx), Math.floor(by), Math.floor(bz), mask);
    next[id] = heads[key];
    heads[key] = id + 1;
  }
  const mergeFromVert = new Uint32Array(n - count),
    mergeToVert = new Uint32Array(n - count);
  let merged = 0;
  for (let v = 0; v < n; v++) {
    const to = owner[indices[v]];
    if (v !== to) {
      mergeFromVert[merged] = v;
      mergeToVert[merged++] = to;
    }
  }
  return { mergeFromVert, mergeToVert };
}
