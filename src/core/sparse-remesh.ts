/**
 * Sparse voxel remesher for resolutions above meshoptimizer's dense 256³ grid.
 *
 * This follows meshoptimizer's `meshopt_remesh` (v1.3): surface sampling into voxels,
 * flood-filled interior, and corner-connected cube triangulation with the same case
 * tables and octant decider. It stores only occupied voxels and the empty runs between
 * them, so memory grows with surface area instead of the cube of the resolution, and it
 * returns an indexed mesh whose vertices are the occupied voxels.
 */

// Triangles are three corner codes in three nibbles; corner bits are XYZ.
const baseCases: [code: number, altmode: number, triangles: number[], alternate: number[]][] = [
  [0x00, 0, [], []],
  [0x01, 0, [], []],
  [0x03, 0, [], []],
  [0x06, 0, [], []],
  [0x07, 0, [0x120], []],
  [0x0f, 2, [0x130, 0x032], [0x321, 0x120]],
  [0x16, 1, [0x124, 0x142], []],
  [0x17, 0, [0x124], []],
  [0x18, 0, [], []],
  [0x19, 1, [0x043, 0x403], []],
  [0x1b, 1, [0x134, 0x430], [0x410, 0x013]],
  [0x1d, 1, [0x243, 0x340], [0x320, 0x024]],
  [0x1e, 1, [0x142, 0x432, 0x341], [0x132]],
  [0x1f, 2, [0x412, 0x213], [0x134, 0x432]],
  [0x3c, 1, [0x345, 0x324, 0x543, 0x423], []],
  [0x3d, 1, [0x253, 0x524, 0x350], [0x240, 0x504, 0x320]],
  [0x3f, 2, [0x325, 0x524], [0x243, 0x345]],
  [0x69, 1, [0x035, 0x560, 0x306, 0x536], []],
  [0x6b, 1, [0x063, 0x605, 0x365], [0x305]],
  [0x6f, 1, [0x365, 0x560], [0x530, 0x036]],
  [0x7e, 0, [0x142, 0x536], []],
  [0x7f, 0, [0x365], []],
  [0xf0, 2, [0x547, 0x746], [0x465, 0x567]],
  [0xff, 0, [], []],
];

const triangleTable: [number[], number[]][] = new Array(256);
const triangleAlt = new Uint8Array(256);

{
  const rotations = [
    [2, 3, 6, 7, 0, 1, 4, 5],
    [4, 0, 6, 2, 5, 1, 7, 3],
  ];
  const filled = new Uint8Array(256);
  for (const [code, altmode, triangles, alternate] of baseCases) {
    triangleTable[code] = [triangles, altmode ? alternate : triangles];
    triangleAlt[code] = altmode;
    filled[code] = 1;
  }
  for (let pass = 0; pass < 3; pass++)
    for (let code = 0; code < 256; code++) {
      if (filled[code] !== 1) continue;
      for (const rotation of rotations) {
        let rotated = 0;
        for (let i = 0; i < 8; i++) rotated |= ((code >> i) & 1) << rotation[i];
        if (filled[rotated]) continue;
        const rotate = (tri: number) =>
          (rotation[(tri >> 8) & 0xf] << 8) |
          (rotation[(tri >> 4) & 0xf] << 4) |
          rotation[tri & 0xf];
        triangleTable[rotated] = [
          triangleTable[code][0].map(rotate),
          triangleTable[code][1].map(rotate),
        ];
        triangleAlt[rotated] = triangleAlt[code];
        filled[rotated] = 1;
      }
      filled[code] = 2;
    }
}

export interface SparseRemeshOptions {
  /** Place each vertex at its voxel's quadric minimizer instead of the sample centroid. */
  solve?: boolean;
  maxTriangles?: number;
  maxVoxels?: number;
}

export class RemeshLimitError extends Error {
  constructor(readonly limit: 'voxels' | 'triangles') {
    super(`The remesh exceeded its ${limit === 'voxels' ? 'voxel' : 'triangle'} limit.`);
  }
}

const EMPTY = 0xffffffff;

/** Open-addressed map from packed voxel coordinates (below 2^30) to voxel indices. */
class VoxelTable {
  keys: Uint32Array;
  values: Int32Array;
  mask: number;
  shift: number;
  size = 0;
  constructor(capacity: number) {
    const size = 2 ** Math.ceil(Math.log2(Math.max(1024, capacity * 2)));
    this.keys = new Uint32Array(size).fill(EMPTY);
    this.values = new Int32Array(size);
    this.mask = size - 1;
    this.shift = Math.clz32(this.mask);
  }
  /** Returns the existing index, or stores `value` and returns -1. */
  insert(key: number, value: number) {
    if ((this.size + 1) * 2 > this.keys.length) this.grow();
    const keys = this.keys,
      mask = this.mask;
    // Use the high product bits. At power-of-two resolutions the low
    // bits discard Z and stack entire columns in one probe sequence.
    let slot = Math.imul(key, 0x9e3779b1) >>> this.shift;
    for (;;) {
      const k = keys[slot];
      if (k === key) return this.values[slot];
      if (k === EMPTY) {
        keys[slot] = key;
        this.values[slot] = value;
        this.size++;
        return -1;
      }
      slot = (slot + 1) & mask;
    }
  }
  private grow() {
    const { keys, values } = this;
    this.keys = new Uint32Array(keys.length * 2).fill(EMPTY);
    this.values = new Int32Array(keys.length * 2);
    this.mask = this.keys.length - 1;
    this.shift--;
    this.size = 0;
    for (let i = 0; i < keys.length; i++) if (keys[i] !== EMPTY) this.insert(keys[i], values[i]);
  }
}

/** Growable struct-of-arrays storage for per-voxel accumulators. */
class VoxelStore {
  count = 0;
  keys = new Uint32Array(0);
  octants = new Uint8Array(0);
  /** Per voxel: px, py, pz, w, then the quadric a00 a11 a22 a10 a20 a21 b0 b1 b2 c.
   * Single precision matches meshoptimizer and halves the largest allocation. */
  data = new Float32Array(0);
  constructor(
    readonly stride: number,
    private readonly limit: number,
    initial: number,
  ) {
    this.reserve(initial);
  }
  reserve(capacity: number) {
    if (capacity <= this.octants.length) return;
    // Grow by half, never past the voxel limit, to bound over-allocation.
    const size = Math.min(Math.max(capacity, Math.ceil(this.octants.length * 1.5)), this.limit);
    const keys = new Uint32Array(size);
    keys.set(this.keys);
    const octants = new Uint8Array(size);
    octants.set(this.octants);
    const data = new Float32Array(size * this.stride);
    data.set(this.data);
    this.keys = keys;
    this.octants = octants;
    this.data = data;
  }
}

function measureGrid(positions: Float32Array, resolution: number) {
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3)
    for (let j = 0; j < 3; j++) {
      const v = positions[i + j];
      if (v < min[j]) min[j] = v;
      if (v > max[j]) max[j] = v;
    }
  // Grid placement uses single precision like meshoptimizer, so both kernels sample alike.
  const f = Math.fround;
  let extent = Math.max(f(max[0] - min[0]), f(max[1] - min[1]), f(max[2] - min[2]), 0);
  // Subvoxel padding keeps vertices inside the last valid voxel.
  extent = f(extent * f(f(resolution + f(1e-2)) / resolution));
  // The first and last voxels on each axis are empty padding.
  const scale = extent === 0 ? 0 : f((resolution - 2) / extent);
  const offset = min.map((v, j) => f(v - f(f(extent - f(max[j] - min[j])) * 0.5)));
  return { scale, offset };
}

// The sum of projected triangle areas approximates the number of grid
// cells touched by a surface. Cap the hint so folds and overlaps cannot
// turn it into unbounded allocation. The store still grows on demand.
function estimateSize(indices: Uint32Array, p: Float32Array, scale: number, limit: number) {
  let area = 0;
  const factor = scale * scale * 0.5;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3,
      b = indices[i + 1] * 3,
      c = indices[i + 2] * 3;
    const x = p[b] - p[a],
      y = p[b + 1] - p[a + 1],
      z = p[b + 2] - p[a + 2];
    const u = p[c] - p[a],
      v = p[c + 1] - p[a + 1],
      w = p[c + 2] - p[a + 2];
    area += Math.abs(y * w - z * v) + Math.abs(z * u - x * w) + Math.abs(x * v - y * u);
    if (area * factor >= limit) return limit;
  }
  return Math.min(limit, Math.max(1024, Math.ceil(area * factor) || 0));
}

function solveVoxel(d: Float32Array, o: number, lambda: number, out: Float64Array) {
  const w = d[o + 3];
  const rw = lambda * w;
  const a00 = rw + d[o + 4],
    a11 = rw + d[o + 5],
    a22 = rw + d[o + 6];
  const a10 = d[o + 7],
    a20 = d[o + 8],
    a21 = d[o + 9];
  const x0 = lambda * d[o] - d[o + 10],
    x1 = lambda * d[o + 1] - d[o + 11],
    x2 = lambda * d[o + 2] - d[o + 12];
  const eps = 1e-6 * w;
  const d0 = a00;
  const l10 = a10 / d0,
    l20 = a20 / d0;
  const d1 = a11 - a10 * l10;
  const dl21 = a21 - a20 * l10;
  const l21 = dl21 / d1;
  const d2 = a22 - a20 * l20 - dl21 * l21;
  const y0 = x0,
    y1 = x1 - l10 * y0,
    y2 = x2 - l20 * y0 - l21 * y1;
  const rz = y2 / d2;
  const ry = y1 / d1 - l21 * rz;
  const rx = y0 / d0 - l10 * ry - l20 * rz;
  out[0] = rx;
  out[1] = ry;
  out[2] = rz;
  return Math.abs(d0) > eps && Math.abs(d1) > eps && Math.abs(d2) > eps;
}

function quadricError(q: Float64Array, x: number, y: number, z: number) {
  // q: a00 a11 a22 a10 a20 a21 b0 b1 b2 c
  const rx = (q[6] + q[3] * y) * 2 + q[0] * x;
  const ry = (q[7] + q[5] * z) * 2 + q[1] * y;
  const rz = (q[8] + q[4] * x) * 2 + q[2] * z;
  return Math.abs(q[9] + rx * x + ry * y + rz * z);
}

function rasterize(
  indices: Uint32Array,
  positions: Float32Array,
  R: number,
  scale: number,
  offset: number[],
  store: VoxelStore,
  table: VoxelTable,
  maxVoxels: number,
) {
  const RR = R * R,
    stride = store.stride,
    solve = stride === 14;
  const cutoff = R - 3;
  const scale2 = Math.fround(scale * 2);

  // Rasterize triangles by sampling with two samples per voxel edge. Like meshoptimizer,
  // a triangle gets a square grid sized by its longest edge. A sliver instead gets a grid
  // sized by each of its two shorter edges, so a long thin triangle costs samples in
  // proportion to its length instead of its length squared.
  let lastKey = -1,
    lastIndex = -1;
  const corners = new Int32Array(3);
  const lengths = new Float64Array(3);
  const f = Math.fround;
  const length2 = (from: number, to: number) => {
    const dx = f(positions[to] - positions[from]),
      dy = f(positions[to + 1] - positions[from + 1]),
      dz = f(positions[to + 2] - positions[from + 2]);
    return f(f(f(dx * dx) + f(dy * dy)) + f(dz * dz));
  };
  const sampleCount = (length: number) =>
    Math.min(Math.max(Math.trunc(f(f(f(length) * scale) * 2)), 1), R * 2);
  // Round sliver counts up so neither grid step exceeds half a voxel.
  const sliverCount = (length2: number) =>
    Math.min(Math.max(Math.ceil(Math.sqrt(length2) * scale * 2), 1), R * 2);
  for (let i = 0; i < indices.length; i += 3) {
    corners[0] = indices[i] * 3;
    corners[1] = indices[i + 1] * 3;
    corners[2] = indices[i + 2] * 3;
    // Edge k runs from corner k to corner k + 1.
    const l0 = (lengths[0] = length2(corners[0], corners[1])),
      l1 = (lengths[1] = length2(corners[1], corners[2])),
      l2 = (lengths[2] = length2(corners[2], corners[0]));
    const samples = sampleCount(Math.sqrt(Math.max(l0, l1, l2)));
    let origin = 0,
      nu = samples,
      nv = samples;
    // Put the origin opposite the longest edge, keeping the winding.
    const longest = l0 >= l1 && l0 >= l2 ? 0 : l1 >= l2 ? 1 : 2;
    const across = (longest + 2) % 3;
    const su0 = sliverCount(lengths[across]),
      sv0 = sliverCount(lengths[(longest + 1) % 3]);
    // Compare edge lengths, not truncated counts, so ordinary triangles keep the square grid.
    if (lengths[across] * lengths[(longest + 1) % 3] * 16 < Math.max(l0, l1, l2) ** 2) {
      origin = across;
      nu = su0;
      nv = sv0;
    }
    const a = corners[origin],
      b = corners[(origin + 1) % 3],
      c = corners[(origin + 2) % 3];
    const ax = positions[a],
      ay = positions[a + 1],
      az = positions[a + 2];
    // e runs along the edge sampled nu times, f along the one sampled nv times.
    const ex = f(positions[b] - ax),
      ey = f(positions[b + 1] - ay),
      ez = f(positions[b + 2] - az);
    const fx = f(positions[c] - ax),
      fy = f(positions[c + 1] - ay),
      fz = f(positions[c + 2] - az);
    let nx = ey * fz - ez * fy,
      ny = ez * fx - ex * fz,
      nz = ex * fy - ey * fx;
    const area = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (!(area > 0)) continue;
    nx /= area;
    ny /= area;
    nz /= area;
    const sx = f(ax - offset[0]),
      sy = f(ay - offset[1]),
      sz = f(az - offset[2]);
    const ur = nu > 1 ? f(1 / nu) : 1,
      vr = nv > 1 ? f(1 / nv) : 1;
    let count = 0;
    for (let u = 0; u <= nu; u++) count += Math.floor(((nu - u) * nv) / nu) + 1;
    const weight = area / (2 * count);
    for (let u = 0; u <= nu; u++) {
      const last = Math.floor(((nu - u) * nv) / nu);
      for (let v = 0; v <= last; v++) {
        // Single-precision sample positions decide voxels exactly as meshoptimizer does.
        const su = f(u * ur),
          sv = f(v * vr);
        const px = f(f(sx + f(su * ex)) + f(sv * fx));
        const py = f(f(sy + f(su * ey)) + f(sv * fy));
        const pz = f(f(sz + f(su * ez)) + f(sv * fz));
        const hx = Math.trunc(f(px * scale2)),
          hy = Math.trunc(f(py * scale2)),
          hz = Math.trunc(f(pz * scale2));
        let x = hx >> 1,
          y = hy >> 1,
          z = hz >> 1;
        x = x < 0 ? 0 : x > cutoff ? cutoff : x;
        y = y < 0 ? 0 : y > cutoff ? cutoff : y;
        z = z < 0 ? 0 : z > cutoff ? cutoff : z;
        // Grid coordinates include one voxel of empty padding.
        const key = x + 1 + R * (y + 1) + RR * (z + 1);
        let index: number;
        if (key === lastKey) index = lastIndex;
        else {
          index = table.insert(key, store.count);
          if (index < 0) {
            index = store.count++;
            if (index >= maxVoxels) throw new RemeshLimitError('voxels');
            store.reserve(store.count);
            store.keys[index] = key;
          }
          lastKey = key;
          lastIndex = index;
        }
        store.octants[index] |= 1 << ((hx & 1) | ((hy & 1) << 1) | ((hz & 1) << 2));
        const d = store.data,
          o = index * stride;
        d[o] += px * weight;
        d[o + 1] += py * weight;
        d[o + 2] += pz * weight;
        d[o + 3] += weight;
        if (solve) {
          const dist = -(nx * px + ny * py + nz * pz);
          const aw = nx * weight,
            bw = ny * weight,
            cw = nz * weight,
            dw = dist * weight;
          d[o + 4] += nx * aw;
          d[o + 5] += ny * bw;
          d[o + 6] += nz * cw;
          d[o + 7] += nx * bw;
          d[o + 8] += nx * cw;
          d[o + 9] += ny * cw;
          d[o + 10] += nx * dw;
          d[o + 11] += ny * dw;
          d[o + 12] += nz * dw;
          d[o + 13] += dist * dw;
        }
      }
    }
  }
}

/** Two stable 15-bit passes keep each sorted voxel paired with its
 * original accumulator. The table is no longer needed after sampling. */
function sortVoxels(store: VoxelStore, table: VoxelTable) {
  const { count, keys } = store;
  const order = table.keys.subarray(0, count);
  const indices = table.values.subarray(0, count);
  const lo = new Uint32Array(1 << 15),
    hi = new Uint32Array(1 << 15);
  for (let i = 0; i < count; i++) {
    lo[keys[i] & 0x7fff]++;
    hi[keys[i] >>> 15]++;
  }
  for (let i = 1; i < lo.length; i++) {
    lo[i] += lo[i - 1];
    hi[i] += hi[i - 1];
  }
  for (let i = count - 1; i >= 0; i--) order[--lo[keys[i] & 0x7fff]] = i;
  for (let i = count - 1; i >= 0; i--) {
    const id = order[i];
    indices[--hi[keys[id] >>> 15]] = id;
  }
  for (let i = 0; i < count; i++) order[i] = keys[indices[i]];
  return { order, indices };
}

function fillInterior(order: Uint32Array, R: number) {
  // Group occupied voxels into rows along X, sorted by X.
  const RR = R * R;
  const voxelCount = order.length;
  const rowOf = new Int32Array(RR).fill(-1);
  const rowFirst: number[] = [],
    rowLast: number[] = [];
  const intervalStart: number[] = [],
    intervalEnd: number[] = [],
    rowIntervals: number[] = [0];
  const intervalRow: number[] = [];
  for (let i = 0; i < voxelCount;) {
    const row = Math.floor(order[i] / R);
    const r = rowFirst.length;
    rowOf[row] = r;
    let previous = order[i] - row * R;
    rowFirst.push(previous);
    let j = i + 1;
    for (; j < voxelCount && Math.floor(order[j] / R) === row; j++) {
      const x = order[j] - row * R;
      if (x > previous + 1) {
        intervalStart.push(previous + 1);
        intervalEnd.push(x - 1);
        intervalRow.push(r);
      }
      previous = x;
    }
    rowLast.push(previous);
    rowIntervals.push(intervalStart.length);
    i = j;
  }
  const rowKeys = new Int32Array(rowFirst.length);
  for (let row = 0; row < RR; row++) if (rowOf[row] >= 0) rowKeys[rowOf[row]] = row;

  // Interval state: 1 is enclosed (inside), 0 is reachable from the grid boundary.
  const inside = new Uint8Array(intervalStart.length).fill(1);
  const queue = new Int32Array(intervalStart.length);
  let head = 0,
    tail = 0;
  const neighbourRows = (row: number, visit: (neighbour: number) => void) => {
    const y = row % R,
      z = (row - y) / R;
    if (y > 0) visit(row - 1);
    if (y < R - 1) visit(row + 1);
    if (z > 0) visit(row - R);
    if (z < R - 1) visit(row + R);
  };
  /** First interval index in row `r` whose end is at or after `x`. */
  const firstInterval = (r: number, x: number) => {
    let lo = rowIntervals[r],
      hi = rowIntervals[r + 1];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (intervalEnd[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  for (let i = 0; i < intervalStart.length; i++) {
    const a = intervalStart[i],
      b = intervalEnd[i];
    let outside = false;
    neighbourRows(rowKeys[intervalRow[i]], (neighbour) => {
      if (outside) return;
      const r = rowOf[neighbour];
      // Rows without occupied voxels are empty and reachable from the boundary.
      if (r < 0 || a < rowFirst[r] || b > rowLast[r]) outside = true;
    });
    if (outside) {
      inside[i] = 0;
      queue[tail++] = i;
    }
  }
  while (head < tail) {
    const i = queue[head++];
    const a = intervalStart[i],
      b = intervalEnd[i];
    neighbourRows(rowKeys[intervalRow[i]], (neighbour) => {
      const r = rowOf[neighbour];
      if (r < 0) return;
      const end = rowIntervals[r + 1];
      for (let k = firstInterval(r, a); k < end && intervalStart[k] <= b; k++)
        if (inside[k]) {
          inside[k] = 0;
          queue[tail++] = k;
        }
    });
  }

  return { rowOf, rowIntervals, intervalStart, intervalEnd, inside };
}

function placeVertices(store: VoxelStore, scale: number, R: number) {
  const solve = store.stride === 14;
  // Final vertex positions, relative to the grid offset.
  const { data, count: voxelCount, stride, keys } = store;
  const RR = R * R,
    rscale = 1 / scale;
  const solved = new Float64Array(3);
  const regularization = 3e-2;
  const solveCutoff = 3 / (scale * scale);
  for (let i = 0; i < voxelCount; i++) {
    const o = i * stride;
    const w = data[o + 3];
    let px = data[o] / w,
      py = data[o + 1] / w,
      pz = data[o + 2] / w;
    if (solve && solveVoxel(data, o, regularization, solved)) {
      const [sx, sy, sz] = solved;
      const d = (sx - px) ** 2 + (sy - py) ** 2 + (sz - pz) ** 2;
      if (d < solveCutoff) {
        // Clamp to the voxel to reduce intersections.
        const key = keys[i],
          gx = key % R,
          gy = ((key - gx) / R) % R,
          gz = Math.floor(key / RR);
        const cx = (gx - 1) * rscale,
          cy = (gy - 1) * rscale,
          cz = (gz - 1) * rscale;
        px = Math.min(Math.max(sx, cx), cx + rscale);
        py = Math.min(Math.max(sy, cy), cy + rscale);
        pz = Math.min(Math.max(sz, cz), cz + rscale);
      }
    }
    data[o] = px;
    data[o + 1] = py;
    data[o + 2] = pz;
  }
}

/**
 * Remesh a closed indexed mesh on a sparse voxel grid of `resolution` cells along its
 * longest axis. Returns an indexed triangle mesh.
 */
export function sparseRemesh(
  indices: Uint32Array,
  positions: Float32Array,
  resolution: number,
  options: SparseRemeshOptions = {},
) {
  const R = resolution;
  // Packed voxel keys stay below 2^30.
  if (!(Number.isInteger(R) && R >= 4 && R <= 1024))
    throw new Error('Voxel resolution is out of range.');
  const solve = !!options.solve;
  const maxTriangles = options.maxTriangles ?? Infinity;
  const maxVoxels = options.maxVoxels ?? Infinity;
  const { scale, offset } = measureGrid(positions, R);
  const stride = solve ? 14 : 4;
  const RR = R * R;
  const initial = estimateSize(indices, positions, scale, Math.min(maxVoxels, 4 * RR));
  const store = new VoxelStore(stride, Math.min(maxVoxels, 2 ** 31), initial);
  const table = new VoxelTable(initial);
  rasterize(indices, positions, R, scale, offset, store, table, maxVoxels);
  const { count: voxelCount, data } = store;
  const { order, indices: ids } = sortVoxels(store, table);
  const { rowOf, rowIntervals, intervalStart, intervalEnd, inside } = fillInterior(order, R);
  placeVertices(store, scale, R);
  const rscale = 1 / scale;
  // Polygonize every cell that has an occupied corner, visiting each cell once from
  // its lowest occupied corner.
  let triangles = new Uint32Array(Math.min(Math.max(1024, voxelCount * 6), maxTriangles * 3));
  let triangleLength = 0;
  const corner = new Int32Array(8);
  const quadric = new Float64Array(10);
  const octantDecider = (cube: number) => {
    for (let c = 0; c < 8; c++)
      if (cube & (1 << c) && corner[c] >= 2 && store.octants[corner[c] - 2] & (1 << (7 - c)))
        return 0;
    return 1;
  };
  const mid = (p: number, r: number, k: number) => (data[p + k] + data[r + k]) * 0.5;
  const quadricDecider = (cube: number) => {
    const triangles = triangleTable[cube][0];
    const t = triangles[0];
    const a = (corner[t >> 8] - 2) * stride;
    const b = (corner[(t >> 4) & 0xf] - 2) * stride;
    const c = (corner[t & 0xf] - 2) * stride;
    const d = (corner[triangles[1] & 0xf] - 2) * stride;
    // Keep the original diagonal-first sum order for nearly equal errors.
    for (let k = 4; k < 14; k++)
      quadric[k - 4] = data[a + k] + data[d + k] + data[b + k] + data[c + k];
    const w = data[a + 3] + data[d + 3] + data[b + 3] + data[c + 3];
    const error0 = quadricError(quadric, mid(b, c, 0), mid(b, c, 1), mid(b, c, 2));
    const error1 = quadricError(quadric, mid(a, d, 0), mid(a, d, 1), mid(a, d, 2));
    return error0 > w * (0.1 * 0.1 * rscale * rscale) && error1 < error0 * (0.85 * 0.85) ? 1 : 0;
  };
  // Sorted voxels need only the preceding, current and following Z
  // slices. Decode each occupied voxel and enclosed interval once before
  // testing the eight adjoining cells. At 1024 this uses at most 12 MiB.
  // 0 is exterior, 1 is enclosed, and 2 + the voxel ID is a surface sample.
  const slices = new Uint32Array(3 * RR);
  let loaded = -1,
    cursor = 0;
  const first = [0, 0, 0],
    last = [0, 0, 0];
  const load = (z: number) => {
    const slot = z % 3,
      base = slot * RR;
    // The empty Z margin and rows outside the former occupied span stay zero.
    slices.fill(0, first[slot], last[slot]);
    const start = cursor;
    for (let y = 0; y < R; y++) {
      const r = rowOf[z * R + y];
      if (r < 0) continue;
      const row = base + y * R;
      for (let i = rowIntervals[r]; i < rowIntervals[r + 1]; i++)
        if (inside[i]) slices.fill(1, row + intervalStart[i], row + intervalEnd[i] + 1);
    }
    const offset = z * RR,
      end = offset + RR;
    while (cursor < voxelCount && order[cursor] < end) {
      const key = order[cursor];
      slices[base + key - offset] = 2 + ids[cursor++];
    }
    first[slot] = start === cursor ? 0 : base + order[start] - offset;
    last[slot] = start === cursor ? 0 : base + order[cursor - 1] - offset + 1;
  };
  const shifts = [0, 1, R, R + 1, 0, 1, R, R + 1];
  for (let s = 0; s < voxelCount; s++) {
    const key = order[s];
    const z = Math.floor(key / RR);
    if (loaded < z + 1) {
      for (let layer = Math.max(z - 1, loaded + 1); layer <= z + 1; layer++) load(layer);
      loaded = z + 1;
    }
    const xy = key - z * RR;
    const previous = ((z - 1) % 3) * RR,
      current = (z % 3) * RR,
      next = ((z + 1) % 3) * RR;
    for (let c = 0; c < 8; c++) {
      const low = (c < 4 ? current : previous) + xy - shifts[c];
      const high = (c < 4 ? next : current) + xy - shifts[c];
      // Reject cells already emitted by a lower corner. States 0 and 1
      // are both unoccupied, so their bitwise OR is also below 2.
      const v0 = slices[low],
        v1 = slices[low + 1],
        v2 = slices[low + R],
        v3 = slices[low + R + 1];
      if (c >= 4 && (v0 | v1 | v2 | v3) >= 2) continue;
      const v4 = slices[high],
        v5 = slices[high + 1],
        v6 = slices[high + R],
        v7 = slices[high + R + 1];
      const inPlane = c & 3;
      if (
        (inPlane >= 1 && (c < 4 ? v0 : v4) >= 2) ||
        (inPlane >= 2 && (c < 4 ? v1 : v5) >= 2) ||
        (inPlane >= 3 && (c < 4 ? v2 : v6) >= 2)
      )
        continue;
      const cube =
        (v0 ? 1 : 0) |
        (v1 ? 2 : 0) |
        (v2 ? 4 : 0) |
        (v3 ? 8 : 0) |
        (v4 ? 16 : 0) |
        (v5 ? 32 : 0) |
        (v6 ? 64 : 0) |
        (v7 ? 128 : 0);
      if (cube === 0xff || !triangleTable[cube][0].length) continue;
      corner[0] = v0;
      corner[1] = v1;
      corner[2] = v2;
      corner[3] = v3;
      corner[4] = v4;
      corner[5] = v5;
      corner[6] = v6;
      corner[7] = v7;
      const altmode = triangleAlt[cube];
      const alt =
        altmode === 1 ? octantDecider(cube) : altmode === 2 && solve ? quadricDecider(cube) : 0;
      for (const tri of triangleTable[cube][alt]) {
        if (triangleLength / 3 >= maxTriangles) throw new RemeshLimitError('triangles');
        if (triangleLength + 3 > triangles.length) {
          const grown = new Uint32Array(Math.min(triangles.length * 2, maxTriangles * 3));
          grown.set(triangles);
          triangles = grown;
        }
        triangles[triangleLength++] = corner[(tri >> 8) & 0xf] - 2;
        triangles[triangleLength++] = corner[(tri >> 4) & 0xf] - 2;
        triangles[triangleLength++] = corner[tri & 0xf] - 2;
      }
    }
  }

  // Keep only voxels that became vertices.
  const remap = ids.fill(-1);
  const outIndices = new Uint32Array(triangleLength);
  let vertices = 0;
  for (let i = 0; i < triangleLength; i++) {
    const v = triangles[i];
    if (remap[v] < 0) remap[v] = vertices++;
    outIndices[i] = remap[v];
  }
  const outPositions = new Float32Array(vertices * 3);
  for (let v = 0; v < voxelCount; v++) {
    const r = remap[v];
    if (r < 0) continue;
    outPositions[r * 3] = data[v * stride] + offset[0];
    outPositions[r * 3 + 1] = data[v * stride + 1] + offset[1];
    outPositions[r * 3 + 2] = data[v * stride + 2] + offset[2];
  }
  return { positions: outPositions, indices: outIndices, voxels: voxelCount };
}
