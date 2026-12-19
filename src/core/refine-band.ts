import {
  type EdgeCurve,
  type GuideKind,
  closestOnCurve,
  curveProjector,
  curveTangent,
  drawnCurve,
  tangentSampler,
} from './refine-curve';
import { type Shape, type ShapeKind, fitAuto, fitShape, shapeDistance } from './refine-fit';
import { selectInPlace } from './refine-select';
import { type RefineMesh, type RefineTopology, vertexNormal, weldedCorner } from './refine-mesh';
import type { PointLock } from './refine-sketch';
import type { Vec3 } from './types';

export interface GuidePoint {
  triangle: number;
  position: Vec3;
  /** How the user locked the point; the solve never reads it. */
  lock?: PointLock;
}
export const enum BandZone {
  Soft = 0,
  Left = 1,
  Right = 2,
  Beyond = 3,
}
/** How a flank was fitted: one shape over the whole flank, or a straight profile per slice. */
export type BandFit = ShapeKind | 'profile';
/** A flank's fitted surface, in world space, for rebuilding the edge without refitting it. */
export interface BandFlank {
  kind: BandFit;
  /** Robust scale of the flank's residuals, mm: the tolerance its vertices were classified with. */
  local: number;
  /** Unsigned distance from the surface. */
  distance(x: number, y: number, z: number): number;
  project(x: number, y: number, z: number, out: Float32Array | Float64Array): void;
  /** Unit normal of the surface at the point nearest to (x, y, z), facing out of the part. */
  normal(x: number, y: number, z: number, out: Float32Array | Float64Array): void;
}
export interface EdgeBand {
  /** Welded vertices within `width` of the solved edge, connected over the surface to the clicked triangles. */
  vertices: Uint32Array;
  /**
   * Per band vertex: distance along the drawn guide, signed offset across it (the distance from the
   * guide along the surface, positive on the Left), and zone. `zone` is what moves and what is cut:
   * a slice without a flank of its own takes its zones from the slices with one either side of it.
   * `foundZone` is each vertex's zone as its own slices found it, without that filling: everything
   * that fits, orients or decides where a free end goes reads it. Neither makes a vertex standing off
   * its flank's surface Soft where `split` reads it as detail, such as a rivet.
   */
  station: Float32Array;
  cross: Float32Array;
  zone: Uint8Array;
  foundZone: Uint8Array;
  drawn: EdgeCurve;
  /** Half-width of the softened zone, mm: the larger distance from the solved edge to a flank's start. */
  soft: number;
  /** The Left and Right flank fits. */
  fits: [BandFit, BandFit];
  /** The Left and Right flank surfaces. */
  flanks: [BandFlank, BandFlank];
  /**
   * The edge where the two flank surfaces meet, xyz per slice of the guide, in order along it; a
   * slice where they do not meet takes a point interpolated along the guide.
   */
  edge: Float64Array;
  /**
   * Per slice, in order along the guide: the solved edge's signed offset from the guide along the
   * surface, positive on the Left. In a slice that did not find the edge on both sides it is held
   * within the furthest of those that did. The band holds the vertices within `width` of it. Only
   * tests read it.
   */
  offset: Float64Array;
  /** Median angle between the two flank surfaces' normals along `edge`, degrees. */
  angle: number;
  /** The width the band holds, mm: the one asked for, or what its gather covers if that is less. */
  width: number;
}

/** Fewest degrees between the two flanks' normals at the solved edge for the band to show an edge. */
export const minBandAngle = 10;
/**
 * Least `flankFlatness` of an edge: on the two reference scans smooth surfaces score up to 1.98 and
 * every edge of 50 degrees and over at least 2.46.
 */
export const minFlankFlatness = 2.2;
/**
 * Largest ratio of the residual scale of one cylinder or sphere fitted to the whole band, its soft
 * zone and both flanks, to the flanks' larger tolerance, at which the band is one smooth surface and
 * not an edge. A Line slanting across a cylinder wall of radius 0.7 scores 0.59 and 0.71 (measured);
 * no single cylinder or sphere fits the narrow groove wall's band at all.
 */
const oneSurfaceRatio = 1;

/** Degrees added to the flanks' own turn, so that noise on two flat flanks cannot score unbounded. */
const flatNoise = 4;
/** Fewest vertices in each half of a flank for its own turn to be measured. */
const flatHalf = 3;
/** A flank's own turn is read from this many edge lengths past the solved edge outward. */
const flatFrom = 1.5;
/**
 * Fewest edge lengths a flank must run outward from where it starts, in half of the slices; also
 * the most a flank that ends at a second transition gives up to it.
 */
const flankRun = 3;
/**
 * A flank ending at a second transition gives up to it no more than leaves this many edge lengths,
 * and at least `marginFloor`: on a face 0.3 mm wide a full margin would leave no flank to read.
 */
const keptRun = 4.5;
const marginFloor = 0.5;
/** A flank vertex off its surface within this many edge lengths of the flank's start is Soft. */
const shoulderEdges = 1;
/** Fewest vertices a flank may have. */
const minimumFlank = 12;
/** Stations per slice of the frame normals, the solved edge and the zone boundaries. */
const sliceSteps = 4;
/** Rounds of reseeding both flanks from the solved edge. */
const rounds = 3;
/** Seeds run outward from this many edge lengths past the edge, over `seedEdges` edge lengths. */
const seedStart = 2;
const seedEdges = 6;
/** Shortest seed, mm, so that on a fine mesh a seed spans more than the turn of a fillet. */
const seedSpan = 0.3;
/** The solved edge lies within this many mm of the guide, or `reachEdges` edge lengths if more. */
const reachWidth = 0.35;
const reachEdges = 6;
/** Most degrees the measured normals may turn across a flank's first seed. */
const flatTurn = 15;
/** Fewest bins, each a sixth of a seed, over which the normals stop turning to start a first seed. */
const flatBins = 3;
/** Penalty, in vertices, for each change of zone along a slice. */
const switchCost = 1;
/** Weight of a vertex off its side's surface that its run counts as flank. */
const farCost = 2;
/** Most vertices a flank fit reads. */
const fitPoints = 1024;
/** Robust scale of a residual per unit of median absolute residual. */
const madScale = 1.4826;
/** Widest width `estimateWidth` returns, mm, unless the edge cannot be read within it. */
export const widestEstimate = 1;
const unset = -1;

/** Min-heap of (distance, index) pairs on typed arrays that grow as needed. */
class Heap {
  private key = new Float64Array(1024);
  private value = new Uint32Array(1024);
  size = 0;
  /** Key of the entry `pop` last removed. */
  top = 0;

  push(k: number, v: number) {
    if (this.size === this.key.length) {
      const key = new Float64Array(this.size * 2),
        value = new Uint32Array(this.size * 2);
      key.set(this.key);
      value.set(this.value);
      this.key = key;
      this.value = value;
    }
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.key[p] <= k) break;
      this.key[i] = this.key[p];
      this.value[i] = this.value[p];
      i = p;
    }
    this.key[i] = k;
    this.value[i] = v;
  }

  /** Removes the smallest entry; returns its value and leaves its key in `top`. */
  pop() {
    const v = this.value[0];
    this.top = this.key[0];
    const last = --this.size;
    const k = this.key[last],
      u = this.value[last];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= last) break;
      if (c + 1 < last && this.key[c + 1] < this.key[c]) c++;
      if (this.key[c] >= k) break;
      this.key[i] = this.key[c];
      this.value[i] = this.value[c];
      i = c;
    }
    this.key[i] = k;
    this.value[i] = u;
    return v;
  }
}

/** Open-addressed map from welded vertex to a small integer, sized by what it holds, not by the mesh. */
class VertexMap {
  private bits = 10;
  private keys = new Int32Array(1 << this.bits).fill(unset);
  private values = new Int32Array(1 << this.bits);
  private size = 0;

  private home(v: number) {
    return Math.imul(v, 0x9e3779b1) >>> (32 - this.bits);
  }

  get(v: number) {
    const mask = (1 << this.bits) - 1;
    for (let h = this.home(v); ; h = (h + 1) & mask) {
      if (this.keys[h] === v) return this.values[h];
      if (this.keys[h] === unset) return unset;
    }
  }

  set(v: number, value: number) {
    if (2 * (this.size + 1) > this.keys.length) {
      const { keys, values } = this;
      this.bits++;
      this.keys = new Int32Array(1 << this.bits).fill(unset);
      this.values = new Int32Array(1 << this.bits);
      this.size = 0;
      for (let h = 0; h < keys.length; h++) if (keys[h] !== unset) this.set(keys[h], values[h]);
    }
    const mask = (1 << this.bits) - 1;
    let h = this.home(v);
    while (this.keys[h] !== unset && this.keys[h] !== v) h = (h + 1) & mask;
    if (this.keys[h] === unset) this.size++;
    this.keys[h] = v;
    this.values[h] = value;
  }
}

const length3 = (p: Float64Array, a: number, b: number) =>
  Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);

/** Mean length of the edges at the corners of the clicked triangles. */
export function localEdge(mesh: RefineMesh, topology: RefineTopology, points: GuidePoint[]) {
  const { neighbourStart, neighbours } = topology;
  let sum = 0,
    count = 0;
  for (const { triangle } of points)
    for (const k of [0, 1, 2] as const) {
      const v = weldedCorner(mesh, triangle, k);
      for (let j = neighbourStart[v]; j < neighbourStart[v + 1]; j++) {
        sum += length3(mesh.position, v, neighbours[j]);
        count++;
      }
    }
  return count ? sum / count : 0;
}

/** Median of a non-empty list. */
function median(values: ArrayLike<number>) {
  const sorted = new Float64Array(values);
  const middle = sorted.length >> 1;
  if (sorted.length >= 64 && !sorted.includes(NaN)) {
    const hi = selectInPlace(sorted, middle);
    if (sorted.length % 2) return hi;
    // Selection puts the other middle value in the lower partition.
    let lo = sorted[0];
    for (let i = 1; i < middle; i++) lo = Math.max(lo, sorted[i]);
    return (lo + hi) / 2;
  }
  sorted.sort();
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * The closest point of a curve to a point, searched from a nearby segment: the distance along the
 * curve is unimodal within a band much narrower than the curve's radius, so a local descent finds it.
 */
class CurveWalker {
  private readonly p: Float64Array;
  private readonly count: number;
  readonly segments: number;
  segment = 0;
  station = 0;
  readonly at = new Float64Array(3);

  constructor(private readonly curve: EdgeCurve) {
    this.p = curve.points;
    this.count = this.p.length / 3;
    this.segments = curve.closed ? this.count : this.count - 1;
  }

  private wrap(i: number) {
    if (this.curve.closed) return ((i % this.segments) + this.segments) % this.segments;
    return i < 0 || i >= this.segments ? unset : i;
  }

  /** Squared distance to segment i, leaving its parameter in `f`. */
  private f = 0;
  private distance(i: number, x: number, y: number, z: number) {
    const { p } = this;
    const j = (i + 1) % this.count;
    const ax = p[i * 3],
      ay = p[i * 3 + 1],
      az = p[i * 3 + 2];
    const dx = p[j * 3] - ax,
      dy = p[j * 3 + 1] - ay,
      dz = p[j * 3 + 2] - az;
    const dd = dx * dx + dy * dy + dz * dz;
    const f =
      dd > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy + (z - az) * dz) / dd)) : 0;
    this.f = f;
    return (ax + dx * f - x) ** 2 + (ay + dy * f - y) ** 2 + (az + dz * f - z) ** 2;
  }

  /** Measures a point from the segment at `hint`; leaves the segment, station and closest point. */
  measure(x: number, y: number, z: number, hint: number) {
    let best = this.wrap(hint);
    if (best === unset) best = Math.min(this.segments - 1, Math.max(0, hint));
    let bestD = this.distance(best, x, y, z),
      bestF = this.f;
    // Walk while a neighbour is closer, then confirm two segments either way past the minimum.
    for (const direction of [1, -1]) {
      let misses = 0;
      for (let i = this.wrap(best + direction); i !== unset && misses < 3;) {
        const d = this.distance(i, x, y, z);
        if (d < bestD) {
          bestD = d;
          bestF = this.f;
          best = i;
          misses = 0;
        } else misses++;
        const next = this.wrap(i + direction);
        if (next === best) break;
        i = next;
      }
    }
    const { p } = this;
    const j = (best + 1) % this.count;
    for (let a = 0; a < 3; a++)
      this.at[a] = p[best * 3 + a] + (p[j * 3 + a] - p[best * 3 + a]) * bestF;
    const span = Math.hypot(
      p[j * 3] - p[best * 3],
      p[j * 3 + 1] - p[best * 3 + 1],
      p[j * 3 + 2] - p[best * 3 + 2],
    );
    this.segment = best;
    this.station = this.curve.lengths[best] + span * bestF;
    return Math.sqrt(bestD);
  }

  /** The point at a distance along the curve. */
  pointAt(station: number) {
    const i = this.segmentAt(station);
    const j = (i + 1) % this.count;
    const { p } = this;
    const span = this.curve.lengths[i + 1] ?? this.curve.lengths[i];
    const f =
      span > this.curve.lengths[i]
        ? (station - this.curve.lengths[i]) / (span - this.curve.lengths[i])
        : 0;
    const w = Math.min(1, Math.max(0, f));
    return [0, 1, 2].map((a) => p[i * 3 + a] + (p[j * 3 + a] - p[i * 3 + a]) * w);
  }

  /** The segment holding a distance along the curve. */
  segmentAt(station: number) {
    const { lengths } = this.curve;
    let low = 0,
      high = this.count - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (lengths[middle] <= station) low = middle;
      else high = middle - 1;
    }
    return Math.min(low, this.segments - 1);
  }
}

/**
 * The band: welded vertices whose distance from the drawn curve along the surface, `g`, is at most
 * `width`. The search starts from the seeds, each at its own straight-line distance: the clicked
 * triangles' corners and the vertices joined to them that lie within their own edge length of the
 * curve across the surface. Vertices farther than `width` from the curve in space, or past an end of
 * an open guide, are never entered, except seeds. The working edge length is the seeds' median.
 */
function gather(
  mesh: RefineMesh,
  topology: RefineTopology,
  drawn: EdgeCurve,
  total: number,
  points: GuidePoint[],
  widthFor: (edge: number) => number,
  noise: number,
  limit?: { curve: EdgeCurve; width: number },
) {
  const { position } = mesh;
  const { neighbourStart, neighbours } = topology;
  const walker = new CurveWalker(drawn);
  // A direct table is cheaper on modest meshes. Keep the sparse lookup
  // for a small edit on a large scan.
  const direct = mesh.weldedCount <= 1_000_000 ? new Uint32Array(mesh.weldedCount) : null;
  const slots = new VertexMap();
  const slot = (v: number) => (direct ? direct[v] - 1 : slots.get(v));
  const welded: number[] = [],
    station: number[] = [],
    distance: number[] = [],
    closest: number[] = [],
    segment: number[] = [],
    open: boolean[] = [],
    seed: boolean[] = [];
  const permitted: boolean[] = [];
  const p = drawn.points,
    last = p.length / 3 - 1;
  const startTangent = new Float64Array(3),
    endTangent = new Float64Array(3);
  curveTangent(drawn, 0, startTangent);
  curveTangent(drawn, total, endTangent);
  const ends = 1e-9 * (1 + total);
  const at = new Float64Array(3);
  // Measures a vertex once, from the curve segment of the vertex it was reached from.
  const measure = (v: number, hint: number) => {
    const known = slot(v);
    if (known !== unset) return known;
    const x = position[v * 3],
      y = position[v * 3 + 1],
      z = position[v * 3 + 2];
    let d: number;
    if (hint === unset) {
      const s = closestOnCurve(drawn, x, y, z, at);
      d = walker.measure(x, y, z, walker.segmentAt(s));
    } else d = walker.measure(x, y, z, hint);
    const s = walker.station;
    let inside = true;
    if (!drawn.closed) {
      const before =
        s <= ends &&
        (x - p[0]) * startTangent[0] + (y - p[1]) * startTangent[1] + (z - p[2]) * startTangent[2] <
          0;
      const after =
        s >= total - ends &&
        (x - p[last * 3]) * endTangent[0] +
          (y - p[last * 3 + 1]) * endTangent[1] +
          (z - p[last * 3 + 2]) * endTangent[2] >
          0;
      inside = !before && !after;
    }
    if (limit) {
      closestOnCurve(limit.curve, x, y, z, at);
      permitted.push(Math.hypot(x - at[0], y - at[1], z - at[2]) <= limit.width);
    }
    const k = welded.length;
    if (direct) direct[v] = k + 1;
    else slots.set(v, k);
    welded.push(v);
    station.push(s);
    distance.push(d);
    closest.push(walker.at[0], walker.at[1], walker.at[2]);
    segment.push(walker.segment);
    open.push(inside);
    seed.push(false);
    return k;
  };

  // Seeds: the clicked triangles' corners, and every vertex within one edge of the curve joined to them.
  const queue: number[] = [];
  for (const point of points)
    for (const corner of [0, 1, 2] as const) {
      const k = measure(weldedCorner(mesh, point.triangle, corner), unset);
      if (!seed[k] && (!limit || permitted[k])) {
        seed[k] = true;
        queue.push(k);
      }
    }
  // A vertex's own edge length, so that uneven density near the clicks cannot starve the seeds.
  const ownEdge = (v: number) => {
    let sum = 0;
    for (let j = neighbourStart[v]; j < neighbourStart[v + 1]; j++)
      sum += length3(position, v, neighbours[j]);
    return sum / Math.max(1, neighbourStart[v + 1] - neighbourStart[v]);
  };
  // Offset from the curve within the vertex's tangent plane: the curve runs over the surface, and
  // ripple or noise can lift the surface off a straight guide by more than an edge.
  const normal = new Float32Array(3);
  const lateral = (k: number) => {
    const v = welded[k];
    vertexNormal(mesh, topology, v, normal);
    const d = [0, 1, 2].map((a) => position[v * 3 + a] - closest[k * 3 + a]);
    const h = d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2];
    return Math.hypot(d[0] - h * normal[0], d[1] - h * normal[1], d[2] - h * normal[2]);
  };
  const seedEdges: number[] = [];
  for (let q = 0; q < queue.length; q++) {
    const v = welded[queue[q]];
    seedEdges.push(ownEdge(v));
    for (let j = neighbourStart[v]; j < neighbourStart[v + 1]; j++) {
      const k = measure(neighbours[j], segment[queue[q]]);
      if ((limit && !permitted[k]) || seed[k]) continue;
      const reach = ownEdge(neighbours[j]);
      if (distance[k] >= reach + 3 * noise || lateral(k) >= reach) continue;
      seed[k] = true;
      queue.push(k);
    }
  }
  const edge = median(seedEdges);
  const width = widthFor(edge);

  // Multi-source shortest paths over mesh edges. Ties go to the lower parent vertex, so the tree
  // is the same whichever way the guide was drawn.
  const g: number[] = [],
    parent: number[] = [];
  const gOf = (k: number) => g[k] ?? Infinity;
  const heap = new Heap();
  queue.sort((a, b) => welded[a] - welded[b]);
  for (const k of queue) {
    g[k] = distance[k];
    parent[k] = unset;
    heap.push(distance[k], k);
  }
  const popped: number[] = [];
  while (heap.size) {
    const k = heap.pop();
    const base = gOf(k);
    if (heap.top > base) continue;
    popped.push(k);
    const v = welded[k];
    for (let j = neighbourStart[v]; j < neighbourStart[v + 1]; j++) {
      const w = measure(neighbours[j], segment[k]);
      if (limit && !permitted[w]) continue;
      if (!seed[w] && (distance[w] > width || !open[w])) continue;
      const known = gOf(w);
      if (known < base) continue;
      const d = base + length3(position, v, welded[w]);
      if (d > width) continue;
      if (d < known || (d === known && parent[w] !== unset && v < welded[parent[w]])) {
        g[w] = d;
        parent[w] = k;
        heap.push(d, w);
      }
    }
  }
  const members: number[] = [];
  for (let k = 0; k < welded.length; k++) if (gOf(k) <= width) members.push(welded[k]);
  const vertices = new Uint32Array(members).sort();
  const count = members.length;
  const slotIndex = new Int32Array(welded.length).fill(unset);
  for (let i = 0; i < count; i++) slotIndex[slot(vertices[i])] = i;
  const band = {
    /** Median edge length at the seeds, and the width the band was gathered to. */
    edge,
    width,
    vertices,
    order: new Uint32Array(count),
    station: new Float64Array(count),
    distance: new Float64Array(count),
    closest: new Float64Array(count * 3),
    /** Distance from the drawn curve along the surface. */
    g: new Float64Array(count),
    /** Band index of the vertex each was reached from, or -1 for a seed. */
    parent: new Int32Array(count),
    /** 0 for a seed past an end of an open guide, which joins the band but is never edited. */
    open: new Uint8Array(count),
  };
  for (let i = 0; i < count; i++) {
    const k = slot(vertices[i]);
    band.station[i] = station[k];
    band.distance[i] = distance[k];
    band.g[i] = g[k];
    band.parent[i] = parent[k] === unset ? unset : slotIndex[parent[k]];
    band.open[i] = +open[k];
    for (let a = 0; a < 3; a++) band.closest[i * 3 + a] = closest[k * 3 + a];
  }
  // Heap removal already gives shortest-distance order. Keep each
  // member once (a tie may have replaced its parent) and recycle the
  // lookup table as a visited set. Equal-distance dependencies, possible
  // on collapsed edges, need the original ascending vertex tie-break.
  let written = 0,
    ties = false;
  for (const k of popped) {
    const i = slotIndex[k];
    if (i === unset) continue;
    slotIndex[k] = unset;
    band.order[written++] = i;
    const parent = band.parent[i];
    if (parent !== unset && band.g[parent] === band.g[i]) ties = true;
  }
  if (ties) band.order.sort((a, b) => band.g[a] - band.g[b] || a - b);
  return band;
}

type Band = ReturnType<typeof gather>;

/** The cross-section frame at each band vertex and where the vertex lies in it. */
interface Frame {
  /** Unit normal of the frame and unit offset direction across the guide, 3 per vertex. */
  normal: Float64Array;
  across: Float64Array;
  /** Offset across the guide and height along the frame normal, in space. */
  cross: Float64Array;
  height: Float64Array;
  /** Angle of the vertex normal from the frame normal, toward `across`. */
  turn: Float64Array;
  vertexNormals: Float32Array;
  /** Lower slice and weight of the upper one, laid out symmetrically about the guide's middle. */
  slice: Int32Array;
  blend: Float64Array;
  slices: number;
  /** Per slice centre: the curve point, and the frame's normal and offset direction, 3 each. */
  centre: Float64Array;
  centreNormal: Float64Array;
  centreAcross: Float64Array;
}

function frameOf(
  mesh: RefineMesh,
  topology: RefineTopology,
  band: Band,
  drawn: EdgeCurve,
  total: number,
  width: number,
  edge: number,
): Frame {
  const { vertices, station, g, closest } = band;
  const count = vertices.length;
  const { position } = mesh;
  const slices = Math.max(1, Math.round(total / (sliceSteps * edge)));
  const slice = new Int32Array(count),
    blend = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    // Slice centres sit symmetrically about the middle, so reversing the guide mirrors the weights.
    const f = Math.min(
      slices - 1,
      Math.max(0, ((station[i] - total / 2) / total) * slices + (slices - 1) / 2),
    );
    slice[i] = slices === 1 ? 0 : Math.min(slices - 2, Math.floor(f));
    blend[i] = slices === 1 ? 0 : f - slice[i];
  }
  const upper = (i: number) => Math.min(slices - 1, slice[i] + 1);
  const vertexNormals = new Float32Array(count * 3);
  const sliceNormal = new Float64Array(slices * 3);
  const n = new Float32Array(3);
  for (let i = 0; i < count; i++) {
    vertexNormal(mesh, topology, vertices[i], n);
    vertexNormals.set(n, i * 3);
    const weight = 1 - g[i] / (width + edge);
    for (let a = 0; a < 3; a++) {
      sliceNormal[slice[i] * 3 + a] += (1 - blend[i]) * weight * n[a];
      sliceNormal[upper(i) * 3 + a] += blend[i] * weight * n[a];
    }
  }
  const frame: Frame = {
    normal: new Float64Array(count * 3),
    across: new Float64Array(count * 3),
    cross: new Float64Array(count),
    height: new Float64Array(count),
    turn: new Float64Array(count),
    vertexNormals,
    slice,
    blend,
    slices,
    centre: new Float64Array(slices * 3),
    centreNormal: new Float64Array(slices * 3),
    centreAcross: new Float64Array(slices * 3),
  };
  const t = new Float64Array(3);
  const tangent = tangentSampler(drawn);
  // The frame at a station from the slice normals either side of it: normal and normal x tangent.
  const frameAt = (k0: number, w: number, station: number, m: number[], b: number[]) => {
    tangent(station, t);
    const k1 = Math.min(slices - 1, k0 + 1);
    for (let a = 0; a < 3; a++)
      m[a] = sliceNormal[k0 * 3 + a] * (1 - w) + sliceNormal[k1 * 3 + a] * w;
    const along = m[0] * t[0] + m[1] * t[1] + m[2] * t[2];
    for (let a = 0; a < 3; a++) m[a] -= along * t[a];
    const mLength = Math.hypot(m[0], m[1], m[2]) || 1;
    for (let a = 0; a < 3; a++) m[a] /= mLength;
    // normal x tangent points left of travel, seen from outside the surface.
    b[0] = m[1] * t[2] - m[2] * t[1];
    b[1] = m[2] * t[0] - m[0] * t[2];
    b[2] = m[0] * t[1] - m[1] * t[0];
    const bLength = Math.hypot(b[0], b[1], b[2]) || 1;
    for (let a = 0; a < 3; a++) b[a] /= bLength;
  };
  const walker = new CurveWalker(drawn);
  for (let k = 0; k < slices; k++) {
    const station = total / 2 + ((k - (slices - 1) / 2) * total) / slices;
    const m = [0, 0, 0],
      b = [0, 0, 0];
    frameAt(k, 0, station, m, b);
    frame.centreNormal.set(m, k * 3);
    frame.centreAcross.set(b, k * 3);
    frame.centre.set(walker.pointAt(station), k * 3);
  }
  const m = [0, 0, 0],
    b = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    frameAt(slice[i], blend[i], station[i], m, b);
    frame.normal.set(m, i * 3);
    frame.across.set(b, i * 3);
    let c = 0,
      h = 0,
      nb = 0,
      nm = 0;
    for (let a = 0; a < 3; a++) {
      const d = position[vertices[i] * 3 + a] - closest[i * 3 + a];
      c += d * b[a];
      h += d * m[a];
      nb += vertexNormals[i * 3 + a] * b[a];
      nm += vertexNormals[i * 3 + a] * m[a];
    }
    frame.cross[i] = c;
    frame.height[i] = h;
    frame.turn[i] = Math.atan2(nb, nm);
  }
  return frame;
}

/**
 * Signed offset across the guide along the surface. A seed, and a vertex reached straight from one,
 * takes the side its own offset is on; every other vertex the side of the vertex it was reached from.
 * A seed can lie on the curve itself, where its own side is arbitrary, and it reaches both sides.
 */
function signedOffsets(band: Band, frame: Frame) {
  const { g, parent } = band;
  const count = g.length;
  const { order } = band;
  let negative = 0;
  const side = new Int8Array(count);
  const u = new Float64Array(count);
  for (const i of order) {
    // A vertex straight past an end of the guide has no offset across it; its normal's turn breaks
    // the tie, and like the offset it changes sign when the guide is drawn the other way.
    const across = frame.cross[i] || frame.turn[i];
    const own = across > 0 ? 1 : -1;
    side[i] = parent[i] === unset || parent[parent[i]] === unset ? own : side[parent[i]];
    u[i] = side[i] * g[i];
    if (u[i] < 0) negative++;
  }
  // The distances are already sorted. Reverse the negative side and
  // append the positive side to order by signed offset in linear time.
  const byOffset = new Uint32Array(count);
  let positive = negative;
  for (const i of order) {
    if (u[i] < 0) byOffset[--negative] = i;
    else byOffset[positive++] = i;
  }
  return { u, byOffset };
}

/** A flank's fitted surface, read at band vertices and at points of a slice's cross-section. */
interface FlankFit {
  kind: BandFit;
  /** The fitted shape, when the flank is one. */
  shape?: Shape;
  /** Signed distance of a point in slice k from the fit. */
  distanceAt(p: ArrayLike<number>, k: number): number;
  /** Unit normal of the fit at a point in slice k. */
  normalAt(p: ArrayLike<number>, k: number): number[];
  /** Signed distance of a band vertex from the fit. */
  distance(i: number): number;
  /** Unit normal of the fit at a band vertex. */
  normal(i: number): number[];
  /** Robust scale of the seeds' distances from the fit, within [noise / 2, 2 * noise]. */
  local: number;
}

type Surface = Omit<FlankFit, 'local'>;

function shapeSurface(shape: Shape, position: Float64Array, vertices: Uint32Array): Surface {
  const distanceAt = (p: ArrayLike<number>) => shapeDistance(shape, p[0], p[1], p[2]);
  const planeNormal = shape.kind === 'plane' ? Array.from(shape.normal) : [];
  const unit = (v: number[]) => {
    const length = Math.hypot(v[0], v[1], v[2]) || 1;
    return v.map((x) => x / length);
  };
  // The gradient of the signed distance, in closed form where it has one.
  const normalAt = (p: ArrayLike<number>): number[] => {
    switch (shape.kind) {
      case 'plane':
        return planeNormal;
      case 'sphere': {
        const c = shape.center,
          sign = Math.sign(shape.radius);
        return unit([(p[0] - c[0]) * sign, (p[1] - c[1]) * sign, (p[2] - c[2]) * sign]);
      }
      case 'cylinder': {
        const { point: q, axis: a } = shape;
        const w = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
        const h = w[0] * a[0] + w[1] * a[1] + w[2] * a[2],
          sign = Math.sign(shape.radius);
        return unit(w.map((v, k) => (v - h * a[k]) * sign));
      }
      default: {
        const step = 1e-4;
        return unit(
          [0, 1, 2].map((a) => {
            const q = [p[0], p[1], p[2]];
            q[a] += step;
            const forward = distanceAt(q);
            q[a] -= 2 * step;
            return forward - distanceAt(q);
          }),
        );
      }
    }
  };
  const at = (i: number) => position.subarray(vertices[i] * 3, vertices[i] * 3 + 3);
  return {
    kind: shape.kind,
    shape,
    distanceAt,
    normalAt,
    distance: (i) => {
      const v = vertices[i] * 3;
      return shapeDistance(shape, position[v], position[v + 1], position[v + 2]);
    },
    normal: (i) => (shape.kind === 'plane' ? planeNormal : normalAt(at(i))),
  };
}

/**
 * A straight line per slice in that slice's cross-section (offset across the guide against height
 * along the frame normal, both in space), from at most two slices either side when a slice has too
 * few points. Points beyond 3 * noise are dropped and the lines refitted.
 */
function profileSurface(members: number[], frame: Frame, noise: number): Surface | null {
  const { slices, slice, blend, cross, height } = frame;
  const upper = (i: number) => Math.min(slices - 1, slice[i] + 1);
  // Per slice: offset, height and unit normal of its line, or NaN when it has none.
  const line = new Float64Array(slices * 4);
  const sliceDistance = (k: number, i: number) =>
    (cross[i] - line[k * 4]) * line[k * 4 + 2] + (height[i] - line[k * 4 + 1]) * line[k * 4 + 3];
  const mix = (i: number, a: number, b: number) => {
    if (Number.isNaN(a)) return b;
    if (Number.isNaN(b)) return a;
    return a * (1 - blend[i]) + b * blend[i];
  };
  const distance = (i: number) => {
    const d = mix(i, sliceDistance(slice[i], i), sliceDistance(upper(i), i));
    return Number.isNaN(d) ? Infinity : d;
  };
  let active = members;
  const stats = new Float64Array(slices * 6);
  const sum = new Float64Array(6);
  for (let round = 0; round < 4; round++) {
    stats.fill(0);
    for (const i of active)
      for (let side = 0; side < 2; side++) {
        const k = side ? upper(i) : slice[i],
          w = side ? blend[i] : 1 - blend[i];
        if (w <= 0) continue;
        const c = cross[i],
          h = height[i];
        stats[k * 6] += w;
        stats[k * 6 + 1] += w * c;
        stats[k * 6 + 2] += w * h;
        stats[k * 6 + 3] += w * c * c;
        stats[k * 6 + 4] += w * c * h;
        stats[k * 6 + 5] += w * h * h;
      }
    let any = false;
    for (let k = 0; k < slices; k++) {
      let fitted = false;
      for (let r = 0; r <= 2 && !fitted; r++) {
        sum.fill(0);
        for (let j = Math.max(0, k - r); j <= Math.min(slices - 1, k + r); j++)
          for (let a = 0; a < 6; a++) sum[a] += stats[j * 6 + a];
        const w = sum[0];
        if (w < 3) continue;
        const c = sum[1] / w,
          h = sum[2] / w;
        const cc = sum[3] / w - c * c,
          ch = sum[4] / w - c * h,
          hh = sum[5] / w - h * h;
        if (!(cc + hh > 0)) continue;
        // The line runs along the principal direction of the points; its normal faces +height.
        const angle = 0.5 * Math.atan2(2 * ch, cc - hh);
        let nx = -Math.sin(angle),
          ny = Math.cos(angle);
        if (ny < 0) {
          nx = -nx;
          ny = -ny;
        }
        line.set([c, h, nx, ny], k * 4);
        fitted = any = true;
      }
      if (!fitted) line.fill(NaN, k * 4, k * 4 + 4);
    }
    if (!any) return null;
    if (round < 3) active = members.filter((i) => Math.abs(distance(i)) <= 3 * noise);
  }
  // A slice without a line reads the nearest slice that has one.
  // Prefer the earlier slice on ties. Resolve each gap once in two sweeps.
  const nearest = new Int32Array(slices);
  let previous = -1;
  for (let k = 0; k < slices; k++) {
    if (!Number.isNaN(line[k * 4])) previous = k;
    nearest[k] = previous;
  }
  let next = slices;
  for (let k = slices - 1; k >= 0; k--) {
    if (nearest[k] === k) next = k;
    else if (next < slices && (nearest[k] < 0 || next - k < k - nearest[k])) nearest[k] = next;
  }
  const local = (p: ArrayLike<number>, k: number) => {
    const j = nearest[k];
    let c = 0,
      h = 0;
    for (let a = 0; a < 3; a++) {
      const d = p[a] - frame.centre[k * 3 + a];
      c += d * frame.centreAcross[k * 3 + a];
      h += d * frame.centreNormal[k * 3 + a];
    }
    return { j, c, h };
  };
  const inPlane = (
    nx: number,
    ny: number,
    across: Float64Array,
    normal: Float64Array,
    o: number,
  ) => {
    const x = nx * across[o] + ny * normal[o],
      y = nx * across[o + 1] + ny * normal[o + 1],
      z = nx * across[o + 2] + ny * normal[o + 2];
    const length = Math.hypot(x, y, z) || 1;
    return [x / length, y / length, z / length];
  };
  // These normals depend on the slice, independent of the query point.
  const normals = new Array<number[]>(slices);
  return {
    kind: 'profile',
    distanceAt: (p, k) => {
      const { j, c, h } = local(p, k);
      return (c - line[j * 4]) * line[j * 4 + 2] + (h - line[j * 4 + 1]) * line[j * 4 + 3];
    },
    normalAt: (_, k) => {
      const j = nearest[k];
      return (normals[k] ??= inPlane(
        line[j * 4 + 2],
        line[j * 4 + 3],
        frame.centreAcross,
        frame.centreNormal,
        k * 3,
      ));
    },
    distance,
    normal: (i) =>
      inPlane(
        mix(i, line[slice[i] * 4 + 2], line[upper(i) * 4 + 2]),
        mix(i, line[slice[i] * 4 + 3], line[upper(i) * 4 + 3]),
        frame.across,
        frame.normal,
        i * 3,
      ),
  };
}

/**
 * `fitAuto` over the members when it is within the noise, else the straight-profile fallback when
 * at least half of the members lie within 3 * noise of it. A `kind` refits that kind alone first.
 * The local scale is the robust scale of the members' distances, floored at half the noise and
 * capped at twice it.
 */
function flankFit(
  members: number[],
  position: Float64Array,
  band: Band,
  frame: Frame,
  noise: number,
  kind?: BandFit,
): FlankFit | null {
  if (members.length < minimumFlank) return null;
  // An even sample of a large flank fits it as well, in a bounded time.
  const stride = Math.max(1, members.length / fitPoints);
  const sample = Array.from(
    { length: Math.min(members.length, fitPoints) },
    (_, k) => members[Math.floor(k * stride)],
  );
  const p = new Float32Array(sample.length * 3),
    n = new Float32Array(sample.length * 3);
  sample.forEach((i, k) => {
    p.set(position.subarray(band.vertices[i] * 3, band.vertices[i] * 3 + 3), k * 3);
    n.set(frame.vertexNormals.subarray(i * 3, i * 3 + 3), k * 3);
  });
  let surface: Surface | null = null;
  if (kind && kind !== 'profile') {
    const shape = fitShape(p, n, kind, noise);
    if (shape?.within) surface = shapeSurface(shape.shape, position, band.vertices);
  }
  if (kind === 'profile') surface = profileSurface(members, frame, noise);
  if (!surface)
    try {
      const shape = fitAuto(p, n, noise);
      if (shape.within) surface = shapeSurface(shape.shape, position, band.vertices);
    } catch {
      // No single shape fits the members; the per-slice profile below may.
    }
  surface ??= profileSurface(members, frame, noise);
  if (!surface) return null;
  const residual = members.map((i) => Math.abs(surface.distance(i)));
  if (surface.kind === 'profile') {
    const near = residual.filter((d) => d <= 3 * noise).length;
    if (near < members.length / 2) return null;
  }
  const local = Math.min(2 * noise, Math.max(noise / 2, madScale * median(residual)));
  return { ...surface, local };
}

/**
 * Splits one side of one slice, its vertices ordered outward from the solved edge, into three runs:
 * soft, the side's flank and beyond. The split minimises the weight of vertices whose fit disagrees
 * with their run, plus `switchCost` per change. Without a flank run the side has no flank there.
 */
function runs(
  entries: Uint32Array,
  n: number,
  slice: Int32Array,
  k: number,
  blend: Float64Array,
  offset: Float64Array,
  fits: Uint8Array,
) {
  // A path can only go Soft -> Flank -> Beyond, skipping states.
  // Keep the two boundaries of the cheapest path in each state instead of
  // storing and walking a back-pointer for every vertex in every slice.
  let inSoft = 0,
    inFlank = 0,
    inBeyond = 0;
  let flankStart = 0,
    beyondStart = 0,
    beyondEnd = 0;
  for (let j = 0; j < n; j++) {
    const i = entries[j];
    const w = slice[i] === k ? 1 - blend[i] : blend[i],
      fit = fits[i] === 1;
    const change = j === 0 ? 0 : switchCost;
    const leaveSoft = inSoft + change,
      leaveFlank = inFlank + change;
    // Ties go to the earlier state.
    if (leaveSoft <= inBeyond && leaveSoft <= leaveFlank) {
      beyondStart = beyondEnd = j;
      inBeyond = leaveSoft;
    } else if (leaveFlank <= inBeyond) {
      beyondStart = flankStart;
      beyondEnd = j;
      inBeyond = leaveFlank;
    }
    if (leaveSoft <= inFlank) {
      flankStart = j;
      inFlank = leaveSoft;
    }
    inSoft += fit ? w : 0;
    inFlank += fit ? 0 : farCost * w;
    inBeyond += fit ? w : 0;
  }
  const at = (j: number) => Math.abs(offset[entries[j]]);
  const boundary = (j: number) => (j === 0 ? 0 : (at(j - 1) + at(j)) / 2);
  const soft = inSoft <= inFlank && inSoft <= inBeyond;
  const start = soft ? Infinity : boundary(inFlank <= inBeyond ? flankStart : beyondStart);
  const end = soft || inFlank <= inBeyond ? Infinity : boundary(beyondEnd);
  const flank = start < end;
  return {
    start: flank ? start : 0,
    end: flank ? end : 0,
    extent: n ? at(n - 1) : 0,
  };
}

/**
 * How much more the surface turns at the solved edge than within its flanks: the edge's angle in
 * degrees over the sum of each flank's own turn plus `flatNoise` degrees. A flank's own turn is the
 * difference between the median normal turn, in the cross-section, of its outer and inner halves
 * (split at the median offset of its vertices from `from` outward, among those `reads` admits).
 * An edge between flat flanks scores high; a smooth surface, whose flanks turn as the band does,
 * scores near 1. 0 when a flank has too few vertices to measure. The guide's direction does not
 * change it: reversing it swaps the flanks and negates the turn.
 */
function flankFlatness(
  offset: Float64Array,
  turn: Float64Array,
  zone: Uint8Array,
  reads: (i: number) => boolean,
  from: number,
  angle: number,
) {
  let own = flatNoise;
  for (const side of [BandZone.Left, BandZone.Right]) {
    const sign = side === BandZone.Left ? 1 : -1;
    const members: number[] = [];
    for (let i = 0; i < offset.length; i++)
      if (zone[i] === side && sign * offset[i] >= from && reads(i)) members.push(i);
    if (members.length < 2 * flatHalf) return 0;
    const split = median(members.map((i) => sign * offset[i]));
    const inner: number[] = [],
      outer: number[] = [];
    for (const i of members) (sign * offset[i] < split ? inner : outer).push(turn[i]);
    if (inner.length < flatHalf || outer.length < flatHalf) return 0;
    own += (Math.abs(median(outer) - median(inner)) * 180) / Math.PI;
  }
  return angle / own;
}

/**
 * Whether band vertex i stands off side s's surface away from the other flank by more than three
 * times the surface's tolerance. From each flank's surface the rounding between the two flanks lies
 * toward the other flank, or within the tolerance; a rivet beside a convex edge stands off it the
 * other way. Beside a concave edge a rivet and the rounding both lie toward the other flank, so this
 * does not tell them apart there. `fitting` is, per side, the vertices on that side's surface.
 */
function standsOff(pair: FlankFit[], fitting: Uint8Array[]) {
  const toward = [0, 1].map((s) => {
    const distances: number[] = [];
    const other = fitting[1 - s];
    for (let i = 0; i < other.length; i++) if (other[i]) distances.push(pair[s].distance(i));
    return distances.length ? Math.sign(median(distances)) : 0;
  });
  return (s: number, i: number) => toward[s] * pair[s].distance(i) < -3 * pair[s].local;
}

/**
 * The robust residual scale, mm, over `members` of the one cylinder or sphere that fits them best,
 * or Infinity when neither fits. It stops at the first that reaches `enough`. A plane is not tried:
 * on a narrow groove wall's band, where the plate holds most of the vertices, a plane through the
 * plate scores 0.87 to 0.90 of the flanks' tolerance (measured), and two flanks 10 degrees apart
 * are never one plane.
 */
function oneSurface(
  members: number[],
  position: Float64Array,
  vertices: Uint32Array,
  normals: Float32Array,
  noise: number,
  enough: number,
) {
  const stride = Math.max(1, members.length / fitPoints);
  const sample = Array.from(
    { length: Math.min(members.length, fitPoints) },
    (_, k) => members[Math.floor(k * stride)],
  );
  const p = new Float32Array(sample.length * 3),
    n = new Float32Array(sample.length * 3);
  sample.forEach((i, k) => {
    p.set(position.subarray(vertices[i] * 3, vertices[i] * 3 + 3), k * 3);
    n.set(normals.subarray(i * 3, i * 3 + 3), k * 3);
  });
  let best = Infinity;
  for (const kind of ['cylinder', 'sphere'] as const) {
    const fit = fitShape(p, n, kind, noise);
    if (!fit) continue;
    const residual = members.map((i) => {
      const v = vertices[i] * 3;
      return Math.abs(shapeDistance(fit.shape, position[v], position[v + 1], position[v + 2]));
    });
    best = Math.min(best, madScale * median(residual));
    if (best <= enough) break;
  }
  return best;
}

const dot3 = (p: ArrayLike<number>, q: ArrayLike<number>) =>
  p[0] * q[0] + p[1] * q[1] + p[2] * q[2];

/** A flank fit as a surface in world space; `locate` gives a point's two slices and the weight of the second. */
function bandFlank(fit: FlankFit, locate: (p: number[]) => [number, number, number]): BandFlank {
  const p = [NaN, NaN, NaN];
  const n = [0, 0, 0];
  // Signed distance and unit normal at p, left in `n`.
  const read = (x: number, y: number, z: number) => {
    p[0] = x;
    p[1] = y;
    p[2] = z;
    if (fit.shape) {
      const g = fit.normalAt(p, 0);
      for (let a = 0; a < 3; a++) n[a] = g[a];
      return shapeDistance(fit.shape, x, y, z);
    }
    const [k0, k1, w] = locate(p);
    const g0 = fit.normalAt(p, k0),
      g1 = fit.normalAt(p, k1);
    for (let a = 0; a < 3; a++) n[a] = g0[a] * (1 - w) + g1[a] * w;
    const length = Math.hypot(n[0], n[1], n[2]) || 1;
    for (let a = 0; a < 3; a++) n[a] /= length;
    return fit.distanceAt(p, k0) * (1 - w) + fit.distanceAt(p, k1) * w;
  };
  return {
    kind: fit.kind,
    local: fit.local,
    distance: (x, y, z) => Math.abs(read(x, y, z)),
    project: (x, y, z, out) => {
      const d = read(x, y, z);
      out[0] = x - d * n[0];
      out[1] = y - d * n[1];
      out[2] = z - d * n[2];
    },
    normal: (x, y, z, out) => {
      // Signed distances request the normal immediately after projection.
      if (!Object.is(p[0], x) || !Object.is(p[1], y) || !Object.is(p[2], z)) read(x, y, z);
      out[0] = n[0];
      out[1] = n[1];
      out[2] = n[2];
    },
  };
}

/**
 * The band classified from the guide as drawn, or null when no edge lies under it. `away`, from an
 * earlier classification of the same guide, is how far its solved edge strayed from the guide.
 */
function classifyOriented(
  mesh: RefineMesh,
  topology: RefineTopology,
  kind: GuideKind,
  points: GuidePoint[],
  width: number | null,
  noise: number,
  away = 0,
  widthEdge?: EdgeCurve,
) {
  const clicked = localEdge(mesh, topology, points);
  if (points.length < 2 || !(clicked > 0)) return null;
  const drawn = drawnCurve(
    kind,
    points.flatMap((p) => p.position),
    clicked,
  );
  const total = drawn.lengths[drawn.lengths.length - 1];
  if (!(total > 0)) return null;
  const reachOf = (edge: number) => Math.max(reachWidth, reachEdges * edge);
  const spanOf = (edge: number) => Math.max(seedEdges * edge, seedSpan);
  // The band is gathered out to the width past reach of the guide, or past `away`, and at least to
  // reach plus a seed. How far it is gathered changes the classification: each slice's frame
  // normal is weighted over every gathered vertex, a flank's run can read out to the gather's edge,
  // and the edge's solve is bounded by the gather's width. So a classification read for one width
  // can differ from one read for another. The width is measured from the solved edge, which lies
  // within reach of the guide in at least half of the slices, or `away` from it where an earlier
  // classification found it further.
  const band = gather(
    mesh,
    topology,
    drawn,
    total,
    points,
    (edge) =>
      Math.max(
        (width ?? 0) + Math.max(reachOf(edge), away),
        reachOf(edge) + seedStart * edge + spanOf(edge),
      ),
    noise,
    widthEdge && width !== null ? { curve: widthEdge, width } : undefined,
  );
  const { vertices, edge } = band;
  const count = vertices.length;
  if (!(band.width > 0) || !(edge > 0) || count < 2 * minimumFlank) return null;
  const frame = frameOf(mesh, topology, band, drawn, total, band.width, edge);
  const { u, byOffset } = signedOffsets(band, frame);
  const { position } = mesh;
  // A vertex whose normal lies mostly along the guide is on a surface that crosses the guide, such
  // as an end face; it is never on a flank and does not interrupt one.
  const crossing = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const at = i * 3,
      x = frame.vertexNormals[at],
      y = frame.vertexNormals[at + 1],
      z = frame.vertexNormals[at + 2];
    const { normal, across } = frame;
    const inPlane = Math.hypot(
      x * normal[at] + y * normal[at + 1] + z * normal[at + 2],
      x * across[at] + y * across[at + 1] + z * across[at + 2],
    );
    crossing[i] = +(inPlane < Math.SQRT1_2);
  }
  const { slices, slice, blend, vertexNormals } = frame;
  const reach = reachOf(edge),
    span = spanOf(edge),
    from = seedStart * edge;
  const analysis = reach + from + span;
  const upper = (i: number) => Math.min(slices - 1, slice[i] + 1);
  const nearestSlice = (i: number) => (blend[i] < 0.5 ? slice[i] : upper(i));
  const bySlice: number[][] = Array.from({ length: slices }, () => []);
  for (let i = 0; i < count; i++) bySlice[nearestSlice(i)].push(i);

  // First seeds: per side, in bins a sixth of a seed wide from the guide outward, the runs over which
  // the measured normals stop turning, until they turn again. A seed may start past the reach, so
  // that across a rounding wider than the reach the far flank is still tried; the solved edge must
  // still lie within the reach (`reaches`).
  // The nearest pair of runs whose normals differ by minBandAngle seeds the two flanks: a guide off
  // the crest sees the face it lies on from both sides, and a rounded rib turns all the way over.
  const limit = (flatTurn * Math.PI) / 180;
  const bin = span / seedEdges;
  const candidates = [1, -1].map((sign) => {
    // The window seeds are read from: a seed may start anywhere in it, the reach plus one seed span.
    // A seed span is never longer than the reach, so that is up to twice the reach from the guide.
    const bins = Math.ceil((reach + span) / bin);
    const turns = Array.from({ length: bins }, () => [] as number[]);
    const members = Array.from({ length: bins }, () => [] as number[]);
    for (let i = 0; i < count; i++) {
      const b = Math.floor((sign * u[i]) / bin);
      if (b < 0 || b >= bins || crossing[i]) continue;
      turns[b].push(frame.turn[i]);
      members[b].push(i);
    }
    const turn = turns.map((t) => (t.length ? median(t) : NaN));
    const stretches: { seed: number[]; turn: number; withinReach: boolean }[] = [];
    for (let b = 0; b < bins; b++) {
      let end = b;
      while (
        end + 1 < bins &&
        end + 1 - b < seedEdges &&
        Math.abs(turn[end + 1] - turn[b]) <= limit
      )
        end++;
      if (end - b < flatBins - 1) continue;
      const seedMembers = members.slice(b, end + 1).flat();
      stretches.push({
        seed: seedMembers,
        turn: median(turn.slice(b, end + 1)),
        // A seed starts within reach by its own vertices, not by where its first bin begins.
        withinReach: seedMembers.some((i) => sign * u[i] <= reach),
      });
      b = end;
    }
    return stretches;
  });
  const pairs: [number, number][] = [];
  candidates[0].forEach((left, i) =>
    candidates[1].forEach((right, j) => {
      if (Math.abs(left.turn - right.turn) >= (minBandAngle * Math.PI) / 180) pairs.push([i, j]);
    }),
  );
  // Pairs of seeds that both start within reach go first, in their own order, so that a guide whose
  // flanks start within reach keeps the pair it would have without the seeds past the reach. Those
  // seeds come after every seed within reach on their side, so they only add pairs to try after.
  const pastReach = ([i, j]: [number, number]) =>
    +!(candidates[0][i].withinReach && candidates[1][j].withinReach);
  pairs.sort(
    (p, q) =>
      pastReach(p) - pastReach(q) ||
      p[0] + p[1] - q[0] - q[1] ||
      Math.abs(p[0] - p[1]) - Math.abs(q[0] - q[1]),
  );

  // The edge per slice: the point of the slice's cross-section where both flank surfaces meet, and
  // its offset along the surface from the guide, read at the band vertex nearest it.
  const { centre, centreAcross, centreNormal } = frame;
  const solve = (pair: FlankFit[]) => {
    const point = new Float64Array(slices * 3),
      angle = new Float64Array(slices),
      offset = new Float64Array(slices),
      ok = new Uint8Array(slices);
    const b = centreAcross,
      m = centreNormal;
    const p = [0, 0, 0];
    // The solved point's coordinates in its slice's cross-section.
    const x = new Float64Array(slices),
      y = new Float64Array(slices);
    for (let k = 0; k < slices; k++) {
      let px = 0,
        py = 0,
        solved = false;
      for (let iteration = 0; iteration < 40; iteration++) {
        for (let a = 0; a < 3; a++)
          p[a] = centre[k * 3 + a] + px * b[k * 3 + a] + py * m[k * 3 + a];
        const n1 = pair[0].normalAt(p, k),
          n2 = pair[1].normalAt(p, k);
        const f1 = pair[0].distanceAt(p, k),
          f2 = pair[1].distanceAt(p, k);
        const a11 = dot3(n1, b.subarray(k * 3)),
          a12 = dot3(n1, m.subarray(k * 3)),
          a21 = dot3(n2, b.subarray(k * 3)),
          a22 = dot3(n2, m.subarray(k * 3));
        const det = a11 * a22 - a12 * a21;
        if (!(Math.abs(det) > 1e-6)) break;
        const dx = (f1 * a22 - f2 * a12) / det,
          dy = (a11 * f2 - a21 * f1) / det;
        px -= dx;
        py -= dy;
        if (!(Math.hypot(px, py) < 10 * band.width)) break;
        if (Math.hypot(dx, dy) < 1e-9) {
          solved = true;
          break;
        }
      }
      if (!solved || !bySlice[k].length) continue;
      for (let a = 0; a < 3; a++) p[a] = centre[k * 3 + a] + px * b[k * 3 + a] + py * m[k * 3 + a];
      ok[k] = 1;
      x[k] = px;
      y[k] = py;
      point.set(p, k * 3);
      angle[k] = Math.acos(
        Math.min(1, Math.max(-1, dot3(pair[0].normalAt(p, k), pair[1].normalAt(p, k)))),
      );
      let nearest = bySlice[k][0],
        best = Infinity;
      for (const i of bySlice[k]) {
        const v = vertices[i] * 3;
        const d = Math.hypot(position[v] - p[0], position[v + 1] - p[1], position[v + 2] - p[2]);
        if (d < best || (d === best && vertices[i] < vertices[nearest])) {
          best = d;
          nearest = i;
        }
      }
      let along = 0;
      for (let a = 0; a < 3; a++)
        along += (p[a] - position[vertices[nearest] * 3 + a]) * frame.across[nearest * 3 + a];
      offset[k] = u[nearest] + along;
    }
    const solvedSlices: number[] = [];
    for (let k = 0; k < slices; k++) if (ok[k]) solvedSlices.push(k);
    if (!solvedSlices.length) return null;
    // A slice without a solution takes its point and offset interpolated along the guide between
    // the solved slices either side of it, or those of the nearest past the last.
    let before = unset;
    for (let k = 0; k < slices; k++) {
      if (ok[k]) {
        before = k;
        continue;
      }
      let after = k + 1;
      while (after < slices && !ok[after]) after++;
      const lo = before === unset ? after : before,
        hi = after === slices ? lo : after;
      const w = hi === lo ? 0 : (k - lo) / (hi - lo);
      const lerp = (values: Float64Array) => values[lo] * (1 - w) + values[hi] * w;
      offset[k] = lerp(offset);
      const px = lerp(x),
        py = lerp(y);
      for (let a = 0; a < 3; a++)
        point[k * 3 + a] = centre[k * 3 + a] + px * b[k * 3 + a] + py * m[k * 3 + a];
    }
    return { point, angle, offset, ok, solvedSlices };
  };
  type Solved = NonNullable<ReturnType<typeof solve>>;
  // Median distance the edge moves between two solves, over the slices both solved.
  const moved = (a: Solved, b: Solved) => {
    const moves: number[] = [];
    for (let k = 0; k < slices; k++)
      if (a.ok[k] && b.ok[k])
        moves.push(
          Math.hypot(
            b.point[k * 3] - a.point[k * 3],
            b.point[k * 3 + 1] - a.point[k * 3 + 1],
            b.point[k * 3 + 2] - a.point[k * 3 + 2],
          ),
        );
    return moves.length ? median(moves) : Infinity;
  };

  const own = [BandZone.Left, BandZone.Right];
  const touching = (values: Float64Array, i: number, pick: (a: number, b: number) => number) => {
    if (blend[i] === 0) return values[slice[i]];
    if (blend[i] === 1) return values[upper(i)];
    return pick(values[slice[i]], values[upper(i)]);
  };
  // Which vertices contribute to each slice is fixed throughout every
  // refit. Keep them in signed offset order and reuse one work buffer.
  const outward = Array.from({ length: slices }, () => [] as number[]);
  for (const i of byOffset) {
    if (crossing[i]) continue;
    if (1 - blend[i] > 0) outward[slice[i]].push(i);
    if (blend[i] > 0) outward[upper(i)].push(i);
  }
  let longest = 0;
  for (const row of outward) longest = Math.max(longest, row.length);
  const entries = new Uint32Array(longest);
  // Zones outward from the solved edge, per side and slice: soft, then the first sustained run that
  // fits the side's surface, then beyond from the first sustained run that does not. With `fill`, a
  // slice without a flank of its own takes its boundaries from the slices with one either side of it,
  // so that one short slice does not leave a hole in the band along the edge.
  const split = (pair: FlankFit[], solved: Solved, fill = false) => {
    const o = new Float64Array(count);
    for (let i = 0; i < count; i++)
      o[i] = u[i] - (solved.offset[slice[i]] * (1 - blend[i]) + solved.offset[upper(i)] * blend[i]);
    // Per side: vertices that fit its surface wherever they lie, and those of them on its side.
    const onSurface = [new Uint8Array(count), new Uint8Array(count)];
    const fitting = [new Uint8Array(count), new Uint8Array(count)];
    for (let s = 0; s < 2; s++) {
      const fit = pair[s],
        flags = onSurface[s],
        side = fitting[s];
      for (let i = 0; i < count; i++) {
        if (!(Math.abs(fit.distance(i)) <= 3 * fit.local)) continue;
        const f = fit.normal(i);
        const n = i * 3;
        if (
          vertexNormals[n] * f[0] + vertexNormals[n + 1] * f[1] + vertexNormals[n + 2] * f[2] >
          0
        ) {
          flags[i] = 1;
          if (s === 0 ? o[i] > 0 : o[i] < 0) side[i] = 1;
        }
      }
    }
    const sides = [0, 1].map((s) => {
      const sign = s === 0 ? 1 : -1;
      const fields = {
        start: new Float64Array(slices),
        end: new Float64Array(slices),
        extent: new Float64Array(slices),
        filled: new Float64Array(slices),
        typical: NaN,
        canFill: false,
      };
      for (let k = 0; k < slices; k++) {
        const row = outward[k];
        // Offsets change a little as the edge moves. Insertion sort the
        // nearly ordered slice, breaking ties by vertex as before.
        let n = 0;
        for (let q = 0; q < row.length; q++) {
          const i = row[sign > 0 ? q : row.length - 1 - q];
          const key = sign * o[i];
          if (key <= 0) continue;
          let j = n++;
          while (j > 0) {
            const previous = entries[j - 1],
              before = sign * o[previous];
            if (before < key || (before === key && previous < i)) break;
            entries[j--] = previous;
          }
          entries[j] = i;
        }
        const run = runs(entries, n, slice, k, blend, o, fitting[s]);
        // A flank that starts farther from the edge than reach, or runs less than flankRun edges,
        // is no flank: soft would then reach across most of the band.
        const flank =
          run.start <= reach && Math.min(run.end, run.extent) - run.start >= flankRun * edge;
        fields.start[k] = flank ? run.start : 0;
        fields.end[k] = flank ? run.end : 0;
        fields.extent[k] = run.extent;
      }
      // Only where at least half of the side's slices have a flank of their own, and only between
      // two of them: before the first and past the last, a path's corner or the guide's end is where
      // the flank really stops. A vertex a filled slice reaches past the rounding is still tested
      // against the flank's surface (`standing` below).
      const has = Array.from({ length: slices }, (_, k) => fields.end[k] > fields.start[k]);
      if (has.some(Boolean)) fields.typical = median(fields.start.filter((_, k) => has[k]));
      const valid = has.filter(Boolean).length;
      fields.canFill = valid >= slices / 2 && has.lastIndexOf(true) - has.indexOf(true) + 1 > valid;
      if (fill && fields.canFill) {
        const start = fields.start.slice(),
          end = fields.end.slice();
        for (let k = 0; k < slices; k++) {
          if (has[k]) continue;
          let lo = k - 1,
            hi = k + 1;
          while (lo >= 0 && !has[lo]) lo--;
          while (hi < slices && !has[hi]) hi++;
          if (lo < 0 || hi >= slices) continue;
          const w = (k - lo) / (hi - lo);
          // A run to the end of its slice's vertices has no finite end to interpolate.
          const lerp = (v: Float64Array) =>
            Number.isFinite(v[lo]) && Number.isFinite(v[hi])
              ? v[lo] * (1 - w) + v[hi] * w
              : Math.min(v[lo], v[hi]);
          fields.filled[k] = 1;
          fields.start[k] = lerp(start);
          fields.end[k] = Math.min(lerp(end), Math.max(fields.extent[k], fields.start[k]));
        }
      }
      return fields;
    });
    // In a filled slice the rounding is what lies within the side's typical start, as the slices
    // with a flank of their own found it, and the shoulder past it. A vertex there further out and
    // off the side's surface is detail standing off it, such as a rivet: filling makes it neither
    // Soft nor flank, and the band leaves it in place. And in any slice, a vertex that stands off
    // its side's surface away from the other flank is not part of the rounding between them.
    const away = standsOff(pair, fitting);
    const rounding = sides.map((side) => side.typical + shoulderEdges * edge);
    const standing = (s: number, i: number) =>
      away(s, i) ||
      (touching(sides[s].filled, i, Math.max) > 0 &&
        Math.abs(o[i]) >= rounding[s] &&
        !(Math.abs(pair[s].distance(i)) <= 3 * pair[s].local));
    const zone = new Uint8Array(count).fill(BandZone.Beyond);
    for (let i = 0; i < count; i++) {
      const s = o[i] > 0 ? 0 : 1;
      const offset = Math.abs(o[i]);
      // Of the vertex's two slices, the later start and the earlier end, so a vertex is flank or
      // soft only where both slices make it so.
      const a = touching(sides[s].start, i, Math.max),
        b = touching(sides[s].end, i, Math.min);
      if (!band.open[i] || crossing[i] || !(a < b)) continue;
      // A vertex that fits both surfaces lies on its own side's flank, not between them.
      if (offset < a) {
        if (fitting[s][i] && onSurface[1 - s][i]) zone[i] = own[s];
        else if (!standing(s, i)) zone[i] = BandZone.Soft;
      } else if (offset < b) zone[i] = own[s];
    }
    return { o, sides, zone, standing };
  };

  const half = slices / 2;
  // True when the solved edge lies within reach of the guide in half of the solved slices.
  const reaches = (at: Solved) =>
    at.solvedSlices.filter((k) => Math.abs(at.offset[k]) <= reach).length >= half;
  // Median angle between the flank surfaces' normals along the solved edge, degrees.
  const apart = (at: Solved) => (median(at.solvedSlices.map((k) => at.angle[k])) * 180) / Math.PI;
  // The nearest pair whose surfaces both fit and meet within reach of the guide, apart there.
  let paired: FlankFit[] | null = null,
    met: Solved | null = null;
  // Each candidate is fitted once, when a pair first needs it.
  const fitted = candidates.map((side) => side.map((): FlankFit | null | undefined => undefined));
  const fitOf = (s: number, i: number) =>
    fitted[s][i] === undefined
      ? (fitted[s][i] = flankFit(
          [...candidates[s][i].seed].sort((x, y) => x - y),
          position,
          band,
          frame,
          noise,
        ))
      : fitted[s][i];
  for (const [i, j] of pairs) {
    const pair = [fitOf(0, i), fitOf(1, j)];
    if (!pair[0] || !pair[1]) continue;
    met = solve(pair as FlankFit[]);
    if (met && reaches(met) && apart(met) >= minBandAngle) {
      paired = pair as FlankFit[];
      break;
    }
  }
  if (!paired || !met) return null;
  let fits = paired,
    solved = met;
  let classified = split(fits, solved);
  // Reseed each flank from 2 to 8 edge lengths past the solved edge and solve again, until the edge
  // stays. A seed starts past the soft zone by an edge and by its own width, so that a wide fillet's
  // shoulder cannot pull the fit toward it, and stops at a second transition.
  for (let round = 0; round < rounds; round++) {
    const { o, sides } = classified;
    const next = [0, 1].map((s) => {
      const sign = s === 0 ? 1 : -1;
      const { start, end } = sides[s];
      const found: number[] = [];
      for (let k = 0; k < slices; k++) if (end[k] > start[k]) found.push(start[k]);
      // A fit that finds a flank in under half of the slices does not describe the side: refit the
      // plain window. Otherwise a slice without a flank seeds from the side's typical start, so a fit
      // too simple for the surface still sees the part it misses.
      const plain = found.length < slices / 2;
      const typical = found.length ? median(found) : 0;
      const startOf = Float64Array.from(start, (v, k) => (end[k] > v ? v : typical));
      const endOf = Float64Array.from(end, (v, k) => (v > start[k] ? v : Infinity));
      const members: number[] = [];
      for (let i = 0; i < count; i++) {
        if (crossing[i] || !band.open[i]) continue;
        const offset = sign * o[i];
        if (plain) {
          if (offset >= from && offset <= from + span) members.push(i);
          continue;
        }
        const first = touching(startOf, i, Math.max);
        const a = Math.max(from, first + edge, 2 * first);
        if (offset < a || offset > a + span || offset >= touching(endOf, i, Math.min)) continue;
        members.push(i);
      }
      return flankFit(members, position, band, frame, noise) ?? fits[s];
    });
    const again = solve(next);
    if (!again) break;
    const move = moved(solved, again);
    fits = next;
    solved = again;
    classified = split(fits, solved);
    if (move < edge / 2) break;
  }

  // The flank surfaces refitted on every flank vertex the classification reads, so that a face with
  // ripple is not judged by a surface through a narrow strip of it: refitted until the edge moves
  // less than half an edge, and kept only once it does.
  {
    let state = { fits, solved, classified };
    let settled = false;
    for (let round = 0; round < rounds && !settled; round++) {
      const whole = [0, 1].map((s) => {
        const members: number[] = [];
        for (let i = 0; i < count; i++)
          if (state.classified.zone[i] === own[s] && band.g[i] <= analysis) members.push(i);
        // After the first refit, the surfaces keep their kind: the members hardly change.
        const kind = round > 0 ? state.fits[s].kind : undefined;
        return flankFit(members, position, band, frame, noise, kind) ?? state.fits[s];
      });
      const again = solve(whole);
      if (!again) break;
      settled = moved(state.solved, again) < edge / 2;
      state = { fits: whole, solved: again, classified: split(whole, again) };
    }
    if (settled) ({ fits, solved, classified } = state);
  }
  const { sides, o } = classified;
  // Two sets of edge offsets per slice, and of offsets from the edge per vertex. `solved.offset`, and
  // `o` read from it, are where each slice solved the edge: the classification's geometry reads
  // them (the zones, `reaches`, the flanks' flatness and runs). `heldOffset`, and `heldO` read from
  // it, are what the band's coverage (`strayed`, `gathered`) and membership (which vertices `result`
  // keeps) read: a slice that did not find the edge on both sides carries its edge over from other
  // slices or reads it where the gather stops, so that it can move out as the gather grows, and its
  // offset is held within the furthest the slices that found the edge on both sides lie from the
  // guide. No offset membership reads then lies further out than coverage allows for.
  const supported = Array.from({ length: slices }, (_, k) =>
    sides.every((side) => side.end[k] > side.start[k]),
  );
  const heldOffset = solved.offset.slice();
  let heldO = o;
  if (supported.some(Boolean)) {
    let held = 0;
    for (let k = 0; k < slices; k++)
      if (supported[k]) held = Math.max(held, Math.abs(heldOffset[k]));
    let clamped = false;
    for (let k = 0; k < slices; k++)
      if (!supported[k] && Math.abs(heldOffset[k]) > held) {
        heldOffset[k] = Math.sign(heldOffset[k]) * held;
        clamped = true;
      }
    if (clamped)
      heldO = Float64Array.from(
        u,
        (x, i) => x - (heldOffset[slice[i]] * (1 - blend[i]) + heldOffset[upper(i)] * blend[i]),
      );
  }
  // The zones of a classification made final. A flank that ends at a second transition stops short
  // of it: positions within the tolerance reach into the next fillet before they leave the flank's
  // surface. A vertex in a flank's run but off its surface by more than the tolerance would be
  // moved by more than it: on the rounding's shoulder it is Soft, further out Beyond. `runZone`
  // keeps the runs as they were.
  const finish = (from: ReturnType<typeof split>) => {
    const { zone, sides, o, standing } = from;
    const stops = sides.map((side) =>
      Float64Array.from(side.end, (end, k) => {
        const run = Math.min(end, side.extent[k]) - side.start[k];
        return end - Math.min(flankRun * edge, Math.max(marginFloor * edge, run - keptRun * edge));
      }),
    );
    for (let i = 0; i < count; i++) {
      if (zone[i] !== BandZone.Left && zone[i] !== BandZone.Right) continue;
      if (Math.abs(o[i]) >= touching(stops[zone[i] - 1], i, Math.min)) zone[i] = BandZone.Beyond;
    }
    const runZone = zone.slice();
    for (let i = 0; i < count; i++) {
      if (zone[i] !== BandZone.Left && zone[i] !== BandZone.Right) continue;
      const s = zone[i] - 1;
      if (Math.abs(fits[s].distance(i)) <= 3 * fits[s].local) continue;
      const shoulder = touching(sides[s].start, i, Math.max) + shoulderEdges * edge;
      zone[i] = Math.abs(o[i]) < shoulder && !standing(s, i) ? BandZone.Soft : BandZone.Beyond;
    }
    return { zone, runZone };
  };
  // Every piece of evidence below, and `supported` above, reads the classification as each slice
  // made it, and so does the band's `foundZone`. The band's `zone` alone comes from the
  // classification with its slices filled, made only once the evidence shows an edge.
  const { zone: foundZone, runZone } = finish(classified);

  // Evidence of an edge that does not depend on the width: the solved edge within reach of the
  // guide, the flank surfaces apart there, and flanks that turn far less than the edge does.
  if (!reaches(solved)) return null;
  const angle = apart(solved);
  if (angle < minBandAngle) return null;
  const flatness = flankFlatness(
    o,
    frame.turn,
    runZone,
    (i) => band.g[i] <= analysis,
    flatFrom * edge,
    angle,
  );
  if (flatness < minFlankFlatness) return null;
  // Last of the checks that do not depend on the width, as it costs most, and before the slices
  // are filled: one cylinder or sphere that explains the soft zone and both flanks as well as the
  // flanks explain themselves shows one smooth surface, such as a narrow cylinder wall, whose two
  // flanks are only parts of it. It reads the zones the slices found.
  {
    const members: number[] = [];
    for (let i = 0; i < count; i++)
      if (runZone[i] !== BandZone.Beyond && band.g[i] <= analysis && !crossing[i] && band.open[i])
        members.push(i);
    const tolerance = Math.max(fits[0].local, fits[1].local);
    const limit = oneSurfaceRatio * tolerance;
    if (oneSurface(members, position, vertices, frame.vertexNormals, noise, limit) <= limit)
      return null;
  }
  const zone = sides.some((side) => side.canFill)
    ? finish(split(fits, solved, true)).zone
    : foundZone.slice();

  const larger: number[] = [];
  for (let k = 0; k < slices; k++)
    if (supported[k]) larger.push(Math.max(sides[0].start[k], sides[1].start[k]));
  const soft = larger.length ? median(larger) : 0;
  const at = new Float64Array(3);
  // The two flanks are sampled together at each world point.
  const last = [NaN, NaN, NaN];
  const location: [number, number, number] = [0, 0, 0];
  const closest = curveProjector(drawn);
  const locate = (p: number[]): [number, number, number] => {
    if (slices === 1 || (last[0] === p[0] && last[1] === p[1] && last[2] === p[2])) return location;
    for (let a = 0; a < 3; a++) last[a] = p[a];
    const s = closest(p[0], p[1], p[2], at);
    const f = Math.min(
      slices - 1,
      Math.max(0, ((s - total / 2) / total) * slices + (slices - 1) / 2),
    );
    const k = Math.min(slices - 2, Math.floor(f));
    location[0] = k;
    location[1] = k + 1;
    location[2] = f - k;
    return location;
  };
  const flanks: [BandFlank, BandFlank] = [bandFlank(fits[0], locate), bandFlank(fits[1], locate)];

  // The band holds every vertex within `gathered` of the solved edge, as membership reads it, in
  // every slice: the furthest that edge lies from the guide is `strayed`.
  const strayed = Math.max(...Array.from(heldOffset, Math.abs));
  const gathered = band.width - strayed;
  // The band capped to a width measured from the solved edge, so that a guide laid to one side of
  // the edge does not starve the far flank, or null when its flanks there show no edge: on each
  // side enough vertices, and in half of the slices a flank of the slice's own whose run, from its
  // start to the first of its end, its slice's last vertex and the width, is flankRun edges long. A
  // cap past `gathered` is held to it, since vertices within the cap of the solved edge may lie
  // outside the gather.
  const result = (cap: number): EdgeBand | null => {
    const width = Math.min(cap, widthEdge ? band.width : gathered);
    const keep: number[] = [];
    const counts = [0, 0];
    for (let i = 0; i < count; i++) {
      if (!widthEdge && Math.abs(heldO[i]) > width) continue;
      keep.push(i);
      if (runZone[i] === BandZone.Left || runZone[i] === BandZone.Right) counts[runZone[i] - 1]++;
    }
    if (counts[0] < minimumFlank || counts[1] < minimumFlank) return null;
    for (const { start, end, extent } of sides) {
      let long = 0;
      for (let k = 0; k < slices; k++)
        if (end[k] > start[k] && Math.min(end[k], extent[k], width) - start[k] >= flankRun * edge)
          long++;
      if (long < half) return null;
    }
    const kept = new Uint32Array(keep.length),
      station = new Float32Array(keep.length),
      cross = new Float32Array(keep.length);
    const zones = new Uint8Array(keep.length),
      found = new Uint8Array(keep.length);
    for (let k = 0; k < keep.length; k++) {
      const i = keep[k];
      kept[k] = vertices[i];
      station[k] = band.station[i];
      cross[k] = u[i];
      zones[k] = zone[i];
      found[k] = foundZone[i];
    }
    return {
      vertices: kept,
      station,
      cross,
      zone: zones,
      foundZone: found,
      drawn,
      soft,
      fits: [fits[0].kind, fits[1].kind],
      flanks,
      edge: solved.point.slice(),
      offset: heldOffset.slice(),
      angle,
      width,
    };
  };
  return { result, soft, edge, strayed, gathered };
}

/** True when the guide's last point comes before its first, in x, then y, then z, then triangle. */
function drawnBackward(points: GuidePoint[]) {
  const a = points[0],
    b = points[points.length - 1];
  for (let k = 0; k < 3; k++)
    if (a.position[k] !== b.position[k]) return b.position[k] < a.position[k];
  return b.triangle < a.triangle;
}

/** The band for the guide drawn the other way: Left and Right swapped, nothing else changed. */
function mirrored(band: EdgeBand): EdgeBand {
  const { drawn } = band;
  const n = drawn.points.length / 3,
    total = drawn.lengths[n - 1];
  const reversed = (values: Float64Array) => {
    const out = new Float64Array(values.length);
    const m = values.length / 3;
    for (let i = 0; i < m; i++) out.set(values.subarray((m - 1 - i) * 3, (m - i) * 3), i * 3);
    return out;
  };
  const swap = [BandZone.Soft, BandZone.Right, BandZone.Left, BandZone.Beyond];
  return {
    vertices: band.vertices,
    station: Float32Array.from(band.station, (s) => total - s),
    cross: Float32Array.from(band.cross, (c) => -c),
    zone: Uint8Array.from(band.zone, (z) => swap[z]),
    foundZone: Uint8Array.from(band.foundZone, (z) => swap[z]),
    drawn: {
      points: reversed(drawn.points),
      lengths: Float64Array.from({ length: n }, (_, i) => total - drawn.lengths[n - 1 - i]),
      corner: Uint8Array.from({ length: n }, (_, i) => drawn.corner[n - 1 - i]),
      closed: drawn.closed,
    },
    soft: band.soft,
    fits: [band.fits[1], band.fits[0]],
    flanks: [band.flanks[1], band.flanks[0]],
    edge: reversed(band.edge),
    offset: Float64Array.from(band.offset, (_, k) => -band.offset[band.offset.length - 1 - k]),
    angle: band.angle,
    width: band.width,
  };
}

/**
 * The classified band, read from the guide in one fixed direction whichever way it was drawn, so
 * that reversing it swaps Left and Right exactly and changes nothing else.
 */
function classify(
  mesh: RefineMesh,
  topology: RefineTopology,
  kind: GuideKind,
  points: GuidePoint[],
  width: number | null,
  noise: number,
  widthEdge?: EdgeCurve,
) {
  if (points.length < 2) return null;
  const backward = drawnBackward(points);
  const oriented = backward ? [...points].reverse() : points;
  let found = classifyOriented(mesh, topology, kind, oriented, width, noise, 0, widthEdge);
  // Where the solved edge strays past reach of the guide, a band reaching `width` from it there is
  // gathered once more, as far as the edge strayed. Should it stray further on that reading, the
  // band holds to what that gather covers. Should that reading show no edge, the first one stands,
  // and the band holds to what the first gather covers.
  if (!widthEdge && found && width !== null && width > found.gathered)
    found = classifyOriented(mesh, topology, kind, oriented, width, noise, found.strayed) ?? found;
  if (!found || !backward) return found;
  return {
    ...found,
    result: (cap: number) => {
      const band = found.result(cap);
      return band && mirrored(band);
    },
  };
}

/**
 * A guide's classification, which every width up to `gathered`, measured from the solved edge, caps
 * without classifying again.
 */
export type BandClassification = NonNullable<ReturnType<typeof classify>>;

/**
 * The band of vertices within `width` of the solved edge, or null when no edge lies under the guide:
 * two flank surfaces meeting within reach of it. The band's own width is `width` or what its gather
 * covers, whichever is smaller. `known`, a classification of the same guide on the same surface, is
 * capped instead when it reaches `width`, or when a classification read for `width` shows no edge.
 */
export function buildBand(
  mesh: RefineMesh,
  topology: RefineTopology,
  kind: GuideKind,
  points: GuidePoint[],
  width: number,
  noise: number,
  known?: BandClassification | null,
  widthEdge?: EdgeCurve,
): EdgeBand | null {
  if (widthEdge)
    return classify(mesh, topology, kind, points, width, noise, widthEdge)?.result(width) ?? null;
  const found =
    (known && width <= known.gathered
      ? known
      : classify(mesh, topology, kind, points, width, noise)) ?? known;
  return found?.result(width) ?? null;
}

/**
 * A width, measured from the solved edge, that leaves flank on both sides: soft + max(2 * soft, 6 *
 * the local edge length), from the same classification `buildBand` makes. It is held to 1 mm unless
 * the edge cannot be read within that, as on a coarse mesh with a wide rounding. 0 when it shows no
 * edge, or none at that width.
 */
export function estimateWidth(
  mesh: RefineMesh,
  topology: RefineTopology,
  kind: GuideKind,
  points: GuidePoint[],
  noise: number,
): number {
  return estimateBand(mesh, topology, kind, points, noise).width;
}

/** `estimateWidth` with a classification that covers the width, for `buildBand` to reuse. */
export function estimateBand(
  mesh: RefineMesh,
  topology: RefineTopology,
  kind: GuideKind,
  points: GuidePoint[],
  noise: number,
): { width: number; found: BandClassification | null } {
  const found = classify(mesh, topology, kind, points, null, noise);
  if (!found) return { width: 0, found };
  const wanted = found.soft + Math.max(2 * found.soft, 6 * found.edge);
  // Each width is judged on a classification read for it, held to what that classification covers,
  // so that `buildBand` reuses it at the width returned.
  const judged = (width: number) => {
    const covering =
      width <= found.gathered ? found : classify(mesh, topology, kind, points, width, noise);
    const band = covering?.result(width);
    return band ? { width: band.width, found: covering } : null;
  };
  const limited = Math.min(widestEstimate, wanted);
  const held = judged(limited);
  if (held) return held;
  const wide = wanted > limited ? judged(wanted) : null;
  if (wide) return wide;
  // Where a classification read for the width shows no edge, the one read without a width still
  // serves a band held to what it covers.
  const band = found.result(limited);
  return band ? { width: band.width, found } : { width: 0, found };
}
