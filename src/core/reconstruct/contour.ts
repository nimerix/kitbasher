import { shortcuts } from './profiles';
import { next, type Scan } from './scan';

/** Extract the longest closed boundary between the two sets of labelled faces.
 * Flood from an interior sample to reject leaks or loops on another sheet. */
export function closedContour(
  scan: Scan,
  faces: Set<number>,
  pole: number,
  contains: (v: number) => boolean,
  onBoundary: (v: number) => boolean = () => true,
) {
  const {
    index,
    opposite,
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  if (pole < 0 || !contains(pole)) return null;
  const links = new Map<number, number>();
  for (const t of faces) {
    for (let e = 3 * t; e < 3 * t + 3; e++) {
      if (opposite[e] < 0 || faces.has(Math.floor(opposite[e] / 3))) continue;
      const v = index[e];
      if (onBoundary(v)) links.set(v, index[next(e)]);
    }
  }
  let boundary: number[] = [];
  for (const v of links.keys()) {
    const path: number[] = [];
    let j = v;
    while (links.has(j)) {
      path.push(j);
      const prev = j;
      j = links.get(j)!;
      links.delete(prev);
    }
    if (j === v && path.length > boundary.length) boundary = path;
  }
  const chain = shortcuts(scan, boundary, true);
  if (chain.length < 16 || chain.includes(pole)) return null;
  // A disconnected mark on the rim or a path with a leak cannot enclose the pole.
  const edge = new Set(chain),
    inside = new Set(edge),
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
  // The pole must actually be on the enclosed sheet. A detached speck
  // would also pass the flood above without reaching the boundary.
  return reached ? { chain, inside } : null;
}
