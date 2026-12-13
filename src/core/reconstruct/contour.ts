import { shortcuts } from './profiles';
import { next, type Scan } from './scan';

/** Find the oriented mesh edges separating two sets of faces. A cut that
 * reaches an open border or branches cannot safely describe a raised stamp. */
export function boundaries(
  { index, opposite }: Scan,
  faces: Set<number>,
  onBoundary: (v: number) => boolean = () => true,
) {
  let open = false;
  const links = new Map<number, number>();
  for (const t of faces) {
    for (let e = 3 * t; e < 3 * t + 3; e++) {
      if (opposite[e] < 0) {
        open = true;
        continue;
      }
      if (faces.has(Math.floor(opposite[e] / 3))) continue;
      const v = index[e];
      if (links.has(v)) open = true;
      if (onBoundary(v)) links.set(v, index[next(e)]);
    }
  }
  const loops: number[][] = [];
  for (const v of links.keys()) {
    const path: number[] = [];
    let j = v;
    while (links.has(j)) {
      path.push(j);
      const prev = j;
      j = links.get(j)!;
      links.delete(prev);
    }
    if (j === v) loops.push(path);
    else open = true;
  }
  return { loops: loops.sort((a, b) => b.length - a.length), open };
}

/** Recompute the enclosed area after shortcutting tiny triangles. A
 * detached speck would pass the containment test without reaching a loop. */
export function enclosed(
  { topology: { neighbourStart: start, neighbours: nb } }: Scan,
  edge: Set<number>,
  pole: number,
  contains: (v: number) => boolean,
) {
  if (pole < 0 || edge.has(pole) || !contains(pole)) return null;
  const inside = new Set(edge),
    queue = [pole];
  inside.add(pole);
  let reached = false;
  for (let j = 0; j < queue.length; j++) {
    const v = queue[j];
    for (let k = start[v]; k < start[v + 1]; k++) {
      const u = nb[k];
      if (inside.has(u)) {
        if (!reached && edge.has(u)) reached = true;
        continue;
      }
      if (!contains(u)) return null;
      inside.add(u);
      queue.push(u);
    }
  }
  return reached ? inside : null;
}

/** A socket or recess needs just its longest closed contour. */
export function closedContour(
  scan: Scan,
  faces: Set<number>,
  pole: number,
  contains: (v: number) => boolean,
  onBoundary?: (v: number) => boolean,
) {
  const { loops } = boundaries(scan, faces, onBoundary);
  if (!loops.length) return null;
  const chain = shortcuts(scan, loops[0], true);
  if (chain.length < 16) return null;
  const inside = enclosed(scan, new Set(chain), pole, contains);
  return inside ? { chain, inside } : null;
}
