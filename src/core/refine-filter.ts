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
