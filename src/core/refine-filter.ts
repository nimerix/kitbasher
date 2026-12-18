import { filterKernel } from './refine-kernel';

/** Build the ordered neighbourhood once. Each pair shares a distance weight,
 * but its two contributions still enter the sums in the original face order.
 * A face fan of degree d emits at most d * (d - 1) directed visits. */
export function normalPairs(faceStart: Uint32Array, faces: Uint32Array, corners: Uint32Array) {
  const n = corners.length / 3;
  if (n < 256) return null;
  let capacity = 0;
  for (let i = 1; i < faceStart.length; i++) {
    const degree = faceStart[i] - faceStart[i - 1];
    capacity += degree * (degree - 1);
  }
  // Two 32-bit indices per visit, two doubles per pair, and four face
  // tables. Keep walking fans directly on large or very high-valence meshes.
  if (capacity * 16 + 16 * n + 4 > 64 * 1024 * 1024) return null;
  const kernel = filterKernel(n, capacity);
  const start = kernel?.start ?? new Uint32Array(n + 1),
    ids = kernel?.ids ?? new Uint32Array(capacity),
    pair = kernel?.pair ?? new Uint32Array(capacity);
  const stamp = new Int32Array(n).fill(-1);
  // When f first sees a later face g, link its pair number into g's
  // incoming list. On reaching g, map those numbers by source face.
  // The list workspace holds the exponential weights during filtering.
  const prior = new Int32Array(n).fill(-1),
    lookup = new Uint32Array(n);
  const values = kernel?.values ?? new Float64Array(capacity / 2),
    links = new Int32Array(values.buffer, values.byteOffset, capacity);
  let count = 0,
    pairs = 0;
  for (let f = 0; f < n; f++) {
    for (let j = prior[f]; j !== -1; j = links[2 * j + 1]) lookup[links[2 * j]] = j;
    stamp[f] = f;
    for (let k = 3 * f; k < 3 * f + 3; k++) {
      const v = corners[k];
      for (let i = faceStart[v]; i < faceStart[v + 1]; i++) {
        const g = faces[i];
        if (stamp[g] === f) continue;
        stamp[g] = f;
        ids[count] = g;
        if (g > f) {
          links[2 * pairs] = f;
          links[2 * pairs + 1] = prior[g];
          prior[g] = pairs++;
        } else pair[count] = lookup[g];
        count++;
      }
    }
    start[f + 1] = count;
  }
  const bias = kernel?.bias.subarray(0, pairs) ?? new Float64Array(pairs);
  return { start, ids, pair, bias, values, kernel };
}

export function filterPairs(
  { start, ids, pair, bias, values, kernel }: NonNullable<ReturnType<typeof normalPairs>>,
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
      const g = ids[i];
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
        const g = ids[i];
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
        } else w = values[pair[i]];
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
