import { filterKernel } from './refine-kernel';

/** Build the ordered neighbourhood once. Each pair shares a distance weight,
 * but its two contributions still enter the sums in the original face order.
 * A face fan of degree d emits at most d * (d - 1) directed visits. */
export function normalPairs(
  faceStart: Uint32Array,
  faces: Uint32Array,
  corners: Uint32Array,
  reuse?: ReturnType<typeof filterKernel>,
) {
  const n = corners.length / 3;
  // Each link has a 20-bit face ID and a 12-bit offset from the first
  // pair of that face. See bias and bilateral in native/refine.c.
  if (n < 256 || n > 2 ** 20) return null;
  let capacity = 0;
  for (let i = 1; i < faceStart.length; i++) {
    const degree = faceStart[i] - faceStart[i - 1];
    capacity += degree * (degree - 1);
  }
  // Most neighbours across an edge are counted twice by the degree
  // bound. Rebuild after a flip in the same allocation if the actual
  // number of pairs fits, even when the degree bound went up slightly.
  const kernel = reuse?.first.length === n ? reuse : filterKernel(n, capacity);
  if (kernel) {
    const size = kernel.buildPairs(faceStart, faces, corners);
    if (size !== null) {
      if (size < 0) return null;
      const { start, ids, first, values } = kernel;
      return { start, ids, first, values, bias: kernel.bias.subarray(0, size), kernel };
    }
  }
  // A compiled pass has one 128 MiB limit including its face geometry.
  // The portable pass keeps its separate adjacency budget.
  if (!kernel && capacity * 12 + 20 * n + 4 > 64 * 1024 * 1024) return null;
  const start = kernel?.start ?? new Uint32Array(n + 1),
    ids = kernel?.ids ?? new Uint32Array(capacity),
    first = kernel?.first ?? new Uint32Array(n);
  // Reuse face geometry until the first pass writes the normals.
  const scratch = kernel?.geometry.normal;
  const work = scratch
    ? new Int32Array(scratch.buffer, scratch.byteOffset, 3 * n)
    : new Int32Array(3 * n);
  const stamp = work.subarray(0, n).fill(-1);
  // When f first sees a later face g, link its pair number into g's
  // incoming list. On reaching g, map those numbers by source face.
  // The list workspace holds the exponential weights during filtering.
  const prior = work.subarray(n, 2 * n).fill(-1),
    lookup = work.subarray(2 * n);
  const values = kernel?.values ?? new Float64Array(capacity / 2),
    links = new Int32Array(values.buffer, values.byteOffset, 2 * values.length);
  let count = 0,
    pairs = 0;
  for (let f = 0; f < n; f++) {
    for (let j = prior[f]; j !== -1; j = links[2 * j + 1]) lookup[links[2 * j]] = j;
    stamp[f] = f;
    first[f] = pairs;
    for (let k = 3 * f; k < 3 * f + 3; k++) {
      const v = corners[k];
      for (let i = faceStart[v]; i < faceStart[v + 1]; i++) {
        const g = faces[i];
        if (stamp[g] === f) continue;
        stamp[g] = f;
        if (g > f) {
          if (pairs >= values.length || pairs - first[f] >= 4096) return null;
          ids[count] = g;
          links[2 * pairs] = f;
          links[2 * pairs + 1] = prior[g];
          prior[g] = pairs++;
        } else {
          const offset = lookup[g] - first[g];
          ids[count] = g | (offset << 20);
        }
        count++;
      }
    }
    start[f + 1] = count;
  }
  const bias = kernel?.bias.subarray(0, pairs) ?? new Float64Array(pairs);
  return { start, ids, first, bias, values, kernel };
}

export function filterPairs(
  { start, ids, first, bias, values, kernel }: NonNullable<ReturnType<typeof normalPairs>>,
  normal: Float64Array,
  centre: Float64Array,
  area: Float64Array,
  spatial: number,
  similar: number,
  rounds: number,
  progress: () => void,
) {
  if (kernel) return kernel.filter(normal, centre, area, spatial, similar, rounds, progress);
  const n = start.length - 1;
  let current = normal,
    next: Float64Array = new Float64Array(normal.length);
  // Centroids stay fixed for one filtering pass. Sharpen and polish
  // need fresh distances even when the connectivity stays the same.
  let cursor = 0;
  for (let f = 0; f < n; f++) {
    const cx = centre[3 * f],
      cy = centre[3 * f + 1],
      cz = centre[3 * f + 2];
    for (let i = start[f]; i < start[f + 1]; i++) {
      const g = ids[i] & 0xfffff;
      if (g > f) {
        const dx = centre[3 * g] - cx,
          dy = centre[3 * g + 1] - cy,
          dz = centre[3 * g + 2] - cz;
        bias[cursor++] = -(dx * dx + dy * dy + dz * dz) * spatial;
      }
    }
  }
  for (let round = 0; round < rounds; round++) {
    cursor = 0;
    for (let f = 0; f < n; f++) {
      const nx = current[3 * f],
        ny = current[3 * f + 1],
        nz = current[3 * f + 2];
      let sx = area[f] * nx,
        sy = area[f] * ny,
        sz = area[f] * nz;
      for (let i = start[f]; i < start[f + 1]; i++) {
        const g = ids[i] & 0xfffff;
        const x = current[3 * g],
          y = current[3 * g + 1],
          z = current[3 * g + 2];
        let w;
        if (g > f) {
          const mx = x - nx,
            my = y - ny,
            mz = z - nz;
          w = Math.exp(bias[cursor] - (mx * mx + my * my + mz * mz) * similar);
          values[cursor++] = w;
        } else w = values[first[g] + (ids[i] >>> 20)];
        w *= area[g];
        sx += w * x;
        sy += w * y;
        sz += w * z;
      }
      const length = Math.sqrt(sx * sx + sy * sy + sz * sz);
      const scale = length > 0 ? 1 / length : 0;
      next[f * 3] = sx * scale;
      next[f * 3 + 1] = sy * scale;
      next[f * 3 + 2] = sz * scale;
    }
    [current, next] = [next, current];
    progress();
  }
  return current;
}

export function faceNormals(
  work: Pick<TileMesh, 'corners' | 'sign'>,
  p: Float64Array,
  normal: Float64Array,
  area: Float64Array,
  subset?: number[],
) {
  const { corners, sign } = work;
  const count = subset?.length ?? area.length;
  for (let row = 0; row < count; row++) {
    const f = subset ? subset[row] : row;
    const a = corners[f * 3] * 3,
      b = corners[f * 3 + 1] * 3,
      c = corners[f * 3 + 2] * 3;
    const ux = p[b] - p[a],
      uy = p[b + 1] - p[a + 1],
      uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a],
      vy = p[c + 1] - p[a + 1],
      vz = p[c + 2] - p[a + 2];
    const x = uy * vz - uz * vy,
      y = uz * vx - ux * vz,
      z = ux * vy - uy * vx;
    const length = Math.sqrt(x * x + y * y + z * z);
    area[f] = length / 2;
    const scale = length > 0 ? sign / length : 0;
    normal[f * 3] = x * scale;
    normal[f * 3 + 1] = y * scale;
    normal[f * 3 + 2] = z * scale;
  }
}

export function faceCentres(
  work: Pick<TileMesh, 'corners'>,
  p: Float64Array,
  centre: Float64Array,
) {
  const { corners } = work;
  for (let f = 0; f < centre.length / 3; f++) {
    const a = corners[f * 3] * 3,
      b = corners[f * 3 + 1] * 3,
      c = corners[f * 3 + 2] * 3;
    for (let k = 0; k < 3; k++) centre[f * 3 + k] = (p[a + k] + p[b + k] + p[c + k]) / 3;
  }
}

interface TileMesh {
  corners: Uint32Array;
  faces: Uint32Array;
  faceStart: Uint32Array;
  weight: Float32Array;
  sign: number;
}

/**
 * The whole neighbour table for a scan can be larger than the mesh itself.
 * Solve connected regions in one reusable workspace, reading the original
 * position everywhere. Each filter round and each subsequent fit round can
 * carry information across at most one more ring of triangles. Include all
 * those rings, but keep only the central results. A sparse selection or a
 * large fan can outgrow a region. Discard all partial results in that case.
 */
export function filterTiles(
  work: TileMesh,
  position: Float64Array,
  local: Int32Array,
  spatial: number,
  similar: number,
  rounds: number,
  fit: number,
  progress: (fraction: number) => void,
  limit = 2 ** 18,
) {
  const { corners, faces, faceStart, weight, sign } = work;
  const n = corners.length / 3;
  // Under 77 MiB of compiled workspace and 49 MiB of JS scratch.
  // Reuse the caller's face stamps for the global-to-local map. The output
  // replaces the next-normal buffer of the full pass.
  if (
    limit > 2 ** 18 ||
    n < limit * 2 ||
    rounds < 2 ||
    faceStart.length > 8 * 2 ** 20 ||
    weight.length > n
  )
    return null;
  const kernel = filterKernel(limit, 20 * limit);
  if (!kernel) return null;
  const { normal, centre, area } = kernel.geometry;
  const row = new Uint32Array(limit + 1),
    nearby = new Uint32Array(3 * limit),
    corner = new Uint32Array(3 * limit),
    order = new Uint32Array(limit),
    vertices = new Uint32Array(limit),
    index = new Int32Array(faceStart.length),
    xyz = new Float64Array(3 * limit),
    weights = new Float32Array(limit);
  const output = fit ? position.slice() : new Float64Array(n * 3);
  // The high bit marks completed faces. A completed face can still belong to
  // the margin of a later region. The low bits hold a one-based local ID.
  const completed = 0x80000000,
    mask = 0x7fffffff;
  local.fill(0);
  // Leave room for the surrounding rings and for vertices with long fans.
  const target = Math.floor(limit / 2);
  const depth = rounds + fit;
  const ends = new Uint32Array(rounds);
  let seed = 0,
    done = 0;
  while (done < n) {
    const count = Math.ceil((n - done) / Math.ceil((n - done) / target));
    let size = 0,
      head = 0;
    // Grow the interior by connectivity, even for shuffled STL faces. Visit
    // each vertex fan once. Start another island when the queue empties.
    grow: while (size < count) {
      if (head === size) {
        while (local[seed]) seed++;
        order[size] = seed;
        local[seed++] = ++size;
        if (size === count) break;
      }
      const f = order[head++];
      for (let k = 3 * f; k < 3 * f + 3; k++) {
        const v = corners[k];
        if (index[v]) continue;
        index[v] = -1;
        for (let i = faceStart[v]; i < faceStart[v + 1]; i++) {
          const g = faces[i];
          if (!local[g]) {
            order[size] = g;
            local[g] = ++size;
            if (size === count) break grow;
          }
        }
      }
    }
    // Copy each fan in its original summation order. Append all adjacent
    // faces except at the outermost ring, which only supplies initial values.
    let vertexCount = 0,
      links = 0,
      first = 0,
      inside = 0;
    for (let ring = 0; ring <= depth; ring++) {
      const end = size;
      if (ring === 1) inside = vertexCount;
      if (ring >= fit && ring < depth) ends[depth - 1 - ring] = end;
      for (; first < end; first++) {
        const f = order[first];
        for (let k = 0; k < 3; k++) {
          const v = corners[3 * f + k];
          if (index[v] <= 0) {
            if (vertexCount === limit) return null;
            vertices[vertexCount] = v;
            index[v] = ++vertexCount;
            for (let i = faceStart[v]; i < faceStart[v + 1]; i++) {
              const g = faces[i];
              if (!(local[g] & mask)) {
                if (ring === depth) continue;
                if (size === limit) return null;
                order[size] = g;
                local[g] |= ++size;
              }
              nearby[links++] = (local[g] & mask) - 1;
            }
            row[vertexCount] = links;
          }
          corner[3 * first + k] = index[v] - 1;
        }
      }
    }
    const rows = row.subarray(0, vertexCount + 1);
    const around = nearby.subarray(0, links);
    const cs = corner.subarray(0, 3 * size);
    const pairs = kernel.buildPairs(rows, around, cs);
    if (pairs === null || pairs < 0) return null;
    for (let i = 0; i < vertexCount; i++) {
      const v = vertices[i];
      weights[i] = weight[v];
      for (let a = 0; a < 3; a++) xyz[i * 3 + a] = position[v * 3 + a];
    }
    const tile = { corners: cs, sign };
    faceNormals(tile, xyz, normal, area.subarray(0, size));
    faceCentres(tile, xyz, centre.subarray(0, 3 * size));
    let round = 0;
    const result = kernel.filter(
      normal,
      centre,
      area,
      spatial,
      similar,
      rounds,
      () => {
        progress((done + (count * ++round) / rounds) / n);
      },
      ends,
    );
    if (fit) {
      const points = xyz.subarray(0, 3 * vertexCount);
      if (!kernel.fit(points, result, weights.subarray(0, vertexCount), cs, rows, around, fit))
        return null;
      for (let i = 0; i < inside; i++)
        for (let a = 0; a < 3; a++) output[3 * vertices[i] + a] = xyz[3 * i + a];
    } else {
      for (let i = 0; i < count; i++)
        for (let a = 0; a < 3; a++) output[3 * order[i] + a] = result[3 * i + a];
    }
    for (let i = 0; i < count; i++) local[order[i]] = completed;
    for (let i = count; i < size; i++) local[order[i]] &= completed;
    for (let i = 0; i < vertexCount; i++) index[vertices[i]] = 0;
    done += count;
  }
  return fit ? { position: output } : { normals: output };
}
