import { type RefineMesh, triangleArea } from './refine-mesh';

/** A region repeats only when a strict majority of its area is covered. */
export const repeatedRegionShare = 0.5;

/** The share of the area of `triangles` that lies in `other`. */
export function insideShare(
  triangles: Uint32Array,
  other: Uint32Array | ReadonlySet<number>,
  mesh: RefineMesh,
): number {
  const covered = other instanceof Uint32Array ? new Set(other) : other;
  let total = 0,
    inside = 0;
  for (const t of triangles) {
    const area = triangleArea(mesh, t);
    total += area;
    if (covered.has(t)) inside += area;
  }
  return total > 0 ? inside / total : 0;
}

interface Region {
  min: number;
  max: number;
  sorted: boolean;
  total?: number;
}

/** Reuse triangle ID ranges and areas within one Detect reply, while the mesh and lists are fixed. */
export class RegionOverlap {
  private readonly regions = new Map<Uint32Array, Region>();

  constructor(private readonly mesh: RefineMesh) {}

  private region(triangles: Uint32Array): Region {
    const known = this.regions.get(triangles);
    if (known) return known;
    let min = Infinity,
      max = -Infinity,
      sorted = true;
    for (let i = 0; i < triangles.length; i++) {
      const t = triangles[i];
      if (t < max) sorted = false;
      min = Math.min(min, t);
      max = Math.max(max, t);
    }
    const region = { min, max, sorted };
    this.regions.set(triangles, region);
    return region;
  }

  share(triangles: Uint32Array, other: Uint32Array): number {
    const a = this.region(triangles),
      b = this.region(other);
    if (a.max < b.min || b.max < a.min) return 0;
    if (!a.sorted || !b.sorted) return insideShare(triangles, other, this.mesh);

    // Only advance past smaller IDs. Each occurrence in the first list counts,
    // while repetitions in the second list have no effect on membership.
    let inside = 0,
      matches = 0,
      j = 0;
    for (let i = 0; i < triangles.length; i++) {
      const t = triangles[i];
      while (j < other.length && other[j] < t) j++;
      if (j === other.length) break;
      if (other[j] === t) {
        inside += triangleArea(this.mesh, t);
        matches++;
      }
    }
    if (inside === 0) return 0;

    // Sum in source order to preserve rounding at the repeat threshold.
    if (matches === triangles.length) a.total = inside;
    if (a.total === undefined) {
      let total = 0;
      for (let i = 0; i < triangles.length; i++) total += triangleArea(this.mesh, triangles[i]);
      a.total = total;
    }
    return a.total > 0 ? inside / a.total : 0;
  }
}
