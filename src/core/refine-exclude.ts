import { weldedCorner, type RefineMesh, type RefineTopology } from './refine-mesh';
import { Heap } from './refine-paint';

/** Advance the brush boundary over a triangle. Interpolate the distance
 * along the settled edge AB and minimise the path to C. Walking only mesh
 * edges would make the blend wider along some triangle directions. */
function throughFace(p: Float64Array, a: number, b: number, c: number, da: number, db: number) {
  const x = p[b] - p[a],
    y = p[b + 1] - p[a + 1],
    z = p[b + 2] - p[a + 2];
  const u = p[c] - p[a],
    v = p[c + 1] - p[a + 1],
    w = p[c + 2] - p[a + 2];
  const length = Math.sqrt(x * x + y * y + z * z);
  if (!(length > Math.abs(db - da))) return Infinity;
  const slope = (db - da) / length;
  const rise = Math.sqrt(1 - slope * slope);
  const along = (u * x + v * y + w * z) / length;
  const height = Math.sqrt(Math.max(0, u * u + v * v + w * w - along * along));
  const foot = along - (height * slope) / rise;
  if (foot < 0 || foot > length) return Infinity;
  const d = da + slope * along + height * rise;
  return d >= Math.max(da, db) ? d : Infinity;
}

/** The protected faces and all their welded corners stay at zero. Grow a
 * band outward in world millimetres on this sheet only. A nearby cable
 * across empty space is unaffected. Keep both ends tangent to the input
 * and the full fit, respectively. */
export function exclusionWeights(
  mesh: RefineMesh,
  { triangleStart, trianglesOf, neighbours, neighbourStart }: RefineTopology,
  excluded: ArrayLike<number>,
  width: number,
  check?: () => void,
) {
  const { weldedCount: n, position: p } = mesh;
  const distance = new Float64Array(n).fill(Infinity);
  const heap = new Heap();
  for (let i = 0; i < excluded.length; i++) {
    const t = excluded[i];
    if (t >= mesh.triangleCount) continue;
    for (const k of [0, 1, 2] as const) distance[weldedCorner(mesh, t, k)] = 0;
  }
  const done = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (distance[i]) continue;
    done[i] = 1;
    for (let j = neighbourStart[i]; j < neighbourStart[i + 1]; j++) {
      if (!distance[neighbours[j]]) continue;
      heap.push(0, i);
      break;
    }
  }

  function visit(a: number, b: number, c: number) {
    if (done[c]) return;
    const x = 3 * a,
      y = 3 * c;
    const d =
      distance[a] +
      Math.sqrt((p[x] - p[y]) ** 2 + (p[x + 1] - p[y + 1]) ** 2 + (p[x + 2] - p[y + 2]) ** 2);
    const best = done[b] ? Math.min(d, throughFace(p, x, 3 * b, y, distance[a], distance[b])) : d;
    if (best >= width || best >= distance[c]) return;
    distance[c] = best;
    heap.push(best, c);
  }
  let count = 0;
  while (heap.size) {
    if (!(count++ % 4096)) check?.();
    const i = heap.pop();
    if (heap.top !== distance[i]) continue;
    done[i] = 1;
    for (let j = triangleStart[i]; j < triangleStart[i + 1]; j++) {
      const t = trianglesOf[j];
      const a = weldedCorner(mesh, t, 0),
        b = weldedCorner(mesh, t, 1),
        c = weldedCorner(mesh, t, 2);
      const u = i === a ? b : a,
        v = i === c ? b : c;
      visit(i, u, v);
      visit(i, v, u);
    }
  }
  return Float32Array.from(distance, (d) => {
    if (!d) return 0;
    if (!(d < width)) return 1;
    const x = d / width;
    return x * x * (3 - 2 * x);
  });
}
