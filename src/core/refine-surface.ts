import { VertexNormals } from './refine-curvature';
import { fitShape, shapeDistance, shapeNormal, type Shape, type ShapeKind } from './refine-fit';
import { patchesOf, triangleArea, type RefineMesh } from './refine-mesh';
import type { RefineModel } from './refine-model';
import type { RegionInput } from './refine-region';

export type SurfaceReach = 'standard' | 'wide' | 'aggressive';
export type SurfaceKind = ShapeKind | 'auto';

/** The observed noise is fixed. These are allowances for fitting, in world mm. */
export function fitAllowance(noise: number, step: number, reach: SurfaceReach = 'standard') {
  if (reach === 'standard') return noise;
  return reach === 'wide'
    ? Math.max(1.85 * noise, 0.15 * step)
    : Math.max(3.5 * noise, 0.35 * step);
}

interface Patch {
  triangles: number[];
  vertices: number[];
}

export interface SurfaceMatch {
  kind: ShapeKind;
  triangles: Uint32Array;
  area: number;
  score: number;
}

const cosine = (degrees: number) => Math.cos((degrees * Math.PI) / 180);
const minSupport = 18;
const samples = 768;
const autoKinds: ShapeKind[] = ['plane', 'cylinder', 'sphere'];
const onStroke = 2;
const besideStroke = 1;

/** The triangle closest to the centre of the selection, always on a member face. */
export function middleFace(mesh: RefineMesh, triangles: ArrayLike<number>) {
  const { corners, weldOf, position } = mesh;
  const point = new Float64Array(3);
  const at = (t: number) => {
    point.fill(0);
    for (let i = 3 * t; i < 3 * t + 3; i++) {
      const v = 3 * weldOf[corners[i]];
      for (let k = 0; k < 3; k++) point[k] += position[v + k];
    }
  };
  const mean = new Float64Array(3);
  for (let i = 0; i < triangles.length; i++) {
    at(triangles[i]);
    for (let k = 0; k < 3; k++) mean[k] += point[k] / triangles.length;
  }
  let best = -1,
    least = Infinity;
  for (let i = 0; i < triangles.length; i++) {
    at(triangles[i]);
    const d = (point[0] - mean[0]) ** 2 + (point[1] - mean[1]) ** 2 + (point[2] - mean[2]) ** 2;
    if (d < least) {
      best = triangles[i];
      least = d;
    }
  }
  return best;
}

/**
 * Fit on the working scan, never on a displaced preview. Revisit the connected component of the
 * picked face after each refit, so a bad early estimate cannot leave a trail across a lip.
 * Walk only shared edges. In particular, two skins touching at one vertex stay separate.
 */
export class SurfacePicker {
  private readonly seen: Int32Array;
  private readonly faces: Int32Array;
  private readonly fits: Int32Array;
  private readonly normal = new Float64Array(3);
  private stamp = 0;

  constructor(
    private readonly model: RefineModel,
    private readonly normals = new VertexNormals(model.mesh, model.topology),
    private readonly scope: Uint8Array | null = null,
  ) {
    this.seen = new Int32Array(model.mesh.weldedCount);
    this.faces = new Int32Array(model.mesh.triangleCount);
    this.fits = new Int32Array(model.mesh.weldedCount);
  }

  /** Try wider neighbourhoods when the scan doesn't resolve a small patch, then a tighter one at a rim. */
  pick(
    seed: number,
    kind: SurfaceKind,
    reach: SurfaceReach,
    brush?: { marked: Uint8Array; stroke: Uint32Array },
  ): SurfaceMatch | null {
    if (
      !Number.isInteger(seed) ||
      seed < 0 ||
      seed >= this.faces.length ||
      (this.scope && !this.scope[seed])
    )
      return null;
    const { step, noise } = this.model;
    const marked = brush?.marked;
    const allowance = Math.max(1e-6 / 3, fitAllowance(noise, step, reach));
    const radii = reach === 'standard' && !marked ? [6, 9, 13, 4] : [12, 18, 7, 5];
    const pending = new Set(kind === 'auto' ? autoKinds : [kind]);
    let best: SurfaceMatch | null = null;
    for (const radius of radii) {
      const patch = this.nearby(seed, radius * step);
      for (const shape of pending) {
        const initial = this.fit(
          patch,
          shape,
          Math.min(allowance, Math.max(noise, step * 0.25)),
          marked,
        );
        if (!initial) continue;
        const match = this.follow(seed, initial, allowance, reach, marked);
        if (!match) continue;
        pending.delete(shape);
        // A larger shape beyond the brush is poor evidence if it misses the seam itself.
        if (brush) {
          // Both the edge-connected stroke and the match are sorted by face index.
          let covered = 0,
            i = 0;
          for (const t of brush.stroke) {
            while (i < match.triangles.length && match.triangles[i] < t) i++;
            if (match.triangles[i] === t) covered++;
          }
          match.score *= covered / brush.stroke.length;
        }
        if (!best || match.score > best.score) best = match;
      }
      if (!pending.size) break;
    }
    return best;
  }

  private nearby(t: number, radius: number) {
    const {
      mesh: { corners, weldOf, position: p },
      topology: { neighbourStart, neighbours },
    } = this.model;
    const a = weldOf[corners[3 * t]] * 3,
      b = weldOf[corners[3 * t + 1]] * 3,
      c = weldOf[corners[3 * t + 2]] * 3;
    const x = (p[a] + p[b] + p[c]) / 3,
      y = (p[a + 1] + p[b + 1] + p[c + 1]) / 3,
      z = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    const stamp = ++this.stamp;
    const queue = [a / 3];
    this.seen[a / 3] = stamp;
    for (let i = 0; i < queue.length; i++) {
      const v = queue[i];
      for (let j = neighbourStart[v]; j < neighbourStart[v + 1]; j++) {
        const w = neighbours[j];
        if (this.seen[w] === stamp) continue;
        this.seen[w] = stamp;
        if (
          (p[3 * w] - x) ** 2 + (p[3 * w + 1] - y) ** 2 + (p[3 * w + 2] - z) ** 2 <=
          radius * radius
        )
          queue.push(w);
      }
    }
    return queue;
  }

  private fit(
    vertices: number[],
    kind: ShapeKind,
    noise: number,
    marked?: Uint8Array,
  ): Shape | null {
    // Trust the flanks of a painted ridge. A wide brush can cover the whole seed patch.
    const outside = marked && vertices.filter((v) => marked[v] !== onStroke);
    const support =
      outside && outside.length >= Math.max(minSupport, vertices.length / 4) ? outside : vertices;
    const n = Math.min(samples, support.length);
    if (n < 6) return null;
    const points = new Float32Array(3 * n),
      directions = new Float32Array(3 * n);
    const p = this.model.mesh.position;
    for (let i = 0; i < n; i++) {
      const v = support[Math.floor((i * support.length) / n)];
      const ns = this.normals.of(v);
      for (let k = 0; k < 3; k++) {
        points[3 * i + k] = p[3 * v + k];
        directions[3 * i + k] = ns[3 * v + k];
      }
    }
    const fit = fitShape(points, directions, kind, noise);
    return fit?.within ? fit.shape : null;
  }

  private dot(shape: Shape, vertex: number) {
    const p = this.model.mesh.position,
      j = vertex * 3;
    const n = this.normals.of(vertex),
      g = this.normal;
    shapeNormal(shape, p[j], p[j + 1], p[j + 2], g);
    return n[j] * g[0] + n[j + 1] * g[1] + n[j + 2] * g[2];
  }

  private grow(
    seed: number,
    shape: Shape,
    tolerance: number,
    cosineLimit: number,
    marked?: Uint8Array,
    keep?: Set<number>,
  ): Patch {
    const {
      mesh: { position: p, corners, weldOf, crease },
      topology: { trianglesOf, triangleStart },
      step,
      noise,
    } = this.model;
    const stamp = ++this.stamp;
    // Give the brush a narrow transition on aggressive fits. Only actual paint
    // relaxes the facing test or exempts a vertex from fitting the base.
    const seamLimit = Math.max(tolerance + 6 * noise, 2 * step);
    const fits = (v: number) => {
      if (Math.abs(this.fits[v]) !== stamp) {
        const j = v * 3,
          mark = marked?.[v];
        const limit =
          mark === onStroke ? seamLimit : mark === besideStroke ? tolerance + 3 * noise : tolerance;
        const d = Math.abs(shapeDistance(shape, p[j], p[j + 1], p[j + 2]));
        this.fits[v] =
          (!keep || keep.has(v)) &&
          d <= limit &&
          this.dot(shape, v) >= (mark === onStroke ? cosine(62) : cosineLimit)
            ? stamp
            : -stamp;
      }
      return this.fits[v] === stamp;
    };
    const triangles: number[] = [],
      vertices: number[] = [];
    const visit = (t: number) => {
      if (this.faces[t] === stamp || (this.scope && !this.scope[t])) return;
      this.faces[t] = stamp;
      for (let i = 3 * t; i < 3 * t + 3; i++) if (!fits(weldOf[corners[i]])) return;
      triangles.push(t);
      for (let i = 3 * t; i < 3 * t + 3; i++) {
        const v = weldOf[corners[i]];
        if (this.seen[v] !== stamp) {
          this.seen[v] = stamp;
          vertices.push(v);
        }
      }
    };
    visit(seed);
    for (let i = 0; i < triangles.length; i++) {
      const start = 3 * triangles[i];
      for (let k = 0; k < 3; k++) {
        const a = weldOf[corners[start + k]],
          b = weldOf[corners[start + ((k + 1) % 3)]];
        if (crease[a] && crease[b]) continue;
        for (let j = triangleStart[a]; j < triangleStart[a + 1]; j++) {
          const t = trianglesOf[j];
          if (this.faces[t] === stamp) continue;
          if (
            weldOf[corners[3 * t]] === b ||
            weldOf[corners[3 * t + 1]] === b ||
            weldOf[corners[3 * t + 2]] === b
          )
            visit(t);
        }
      }
    }
    return { triangles, vertices };
  }

  private follow(
    seed: number,
    initial: Shape,
    allowance: number,
    reach: SurfaceReach,
    marked?: Uint8Array,
  ): SurfaceMatch | null {
    const { mesh, topology } = this.model;
    const limit = cosine(reach === 'standard' ? 22 : reach === 'wide' ? 26 : 30);
    let shape = initial,
      previous = 0;
    for (let i = 0; i < 7; i++) {
      const { vertices } = this.grow(seed, shape, 3 * allowance, limit, marked);
      if (vertices.length < minSupport) return null;
      const refit = this.fit(vertices, shape.kind, allowance, marked);
      if (!refit) return null;
      shape = refit;
      if (vertices.length === previous) break;
      previous = vertices.length;
    }
    let patch = this.grow(seed, shape, 3 * allowance, limit, marked);
    if (patch.vertices.length < minSupport) return null;
    // Peel a single ring of tilted boundary points. Keep the clicked component, and only
    // trim when most of the surface survives (a very narrow strip can be all boundary).
    const dots = patch.vertices.map((v) => this.dot(shape, v));
    const median = dots.slice().sort((a, b) => a - b)[dots.length >> 1];
    const minDot = 1 - Math.max(1 - cosine(12), 5 * (1 - median));
    const keep = new Set(patch.vertices);
    const { neighbourStart, neighbours } = topology;
    for (const [i, v] of patch.vertices.entries()) {
      if (dots[i] >= minDot || marked?.[v] === onStroke) continue;
      for (let j = neighbourStart[v]; j < neighbourStart[v + 1]; j++)
        if (this.seen[neighbours[j]] !== this.stamp) {
          keep.delete(v);
          break;
        }
    }
    if (keep.size < patch.vertices.length) {
      const clean = this.grow(seed, shape, 3 * allowance, limit, marked, keep);
      if (clean.vertices.length > patch.vertices.length * 0.65) patch = clean;
    }
    let area = 0,
      agreement = 0;
    for (const t of patch.triangles) area += triangleArea(mesh, t);
    // Score against the scan's actual noise even when growth has a wider tolerance. Otherwise
    // a sphere wrapping over both fillets of a short cylinder can beat its much closer wall.
    const scale = 3 * Math.max(this.model.noise, 0.05 * this.model.step, 1e-6);
    const p = mesh.position;
    for (const v of patch.vertices) {
      const j = 3 * v;
      const d = shapeDistance(shape, p[j], p[j + 1], p[j + 2]) / scale;
      agreement += Math.max(0, this.dot(shape, v)) ** 12 / (1 + d * d);
    }
    return {
      kind: shape.kind,
      triangles: Uint32Array.from(patch.triangles).sort(),
      area,
      score: (area * agreement) / patch.vertices.length,
    };
  }
}

export function surfaceRegion(
  match: SurfaceMatch,
  reach: SurfaceReach,
  seams?: Uint32Array,
): RegionInput {
  const { triangles, kind } = match;
  return {
    triangles,
    treatment: kind === 'plane' ? 'flatten' : 'shape',
    shape: kind === 'plane' ? 'auto' : kind,
    strength: 1,
    keepDetail: true,
    detail: null,
    blend: null,
    reach,
    ...(seams?.length ? { seams, nearSeams: true } : {}),
  };
}

export interface SurfaceRequest {
  /** One clicked triangle, or the seam brush's mask. */
  pick: number | Uint32Array;
  kind: SurfaceKind;
  reach: SurfaceReach;
}

/** A single click, or one fit per connected stroke. A later stroke on the same surface
 * shares the first fit. Unmatched paint stays available for a correction or retry. */
export function pickSurfaces(
  model: RefineModel,
  { pick, kind, reach }: SurfaceRequest,
  report: (fraction: number) => void = () => {},
) {
  const picker = new SurfacePicker(model);
  const result: RegionInput[] = [];
  if (typeof pick === 'number') {
    const match = picker.pick(pick, kind, reach);
    if (match) result.push(surfaceRegion(match, reach));
  } else {
    const { mesh, topology } = model;
    const marked = new Uint8Array(mesh.weldedCount);
    const painted = new Set(pick);
    const queue: number[] = [];
    for (const t of pick)
      for (let i = 3 * t; i < 3 * t + 3; i++) {
        const v = mesh.weldOf[mesh.corners[i]];
        if (!marked[v] && reach === 'aggressive') queue.push(v);
        marked[v] = onStroke;
      }
    // Allow two rings to carry the transition off a ridge. Otherwise a row of
    // long, narrow triangles can put the fixed border right through the stroke.
    for (let start = 0, ring = 0; ring < 2 && start < queue.length; ring++) {
      const end = queue.length;
      while (start < end) {
        const v = queue[start++];
        for (let j = topology.neighbourStart[v]; j < topology.neighbourStart[v + 1]; j++) {
          const w = topology.neighbours[j];
          if (marked[w]) continue;
          marked[w] = besideStroke;
          queue.push(w);
        }
      }
    }
    const patches = patchesOf(mesh, topology, pick);
    const used = new Uint8Array(mesh.triangleCount);
    for (const [i, patch] of patches.entries()) {
      report(i / patches.length);
      const t = middleFace(mesh, patch);
      if (used[t]) continue;
      const match = picker.pick(t, kind, reach, { marked, stroke: patch });
      if (!match || match.triangles.some((t) => used[t])) continue;
      const seams = match.triangles.filter((t) => painted.has(t));
      if (!seams.length) continue;
      for (const t of match.triangles) used[t] = 1;
      result.push(surfaceRegion(match, reach, seams));
    }
  }
  report(1);
  return result;
}

/** Let a detected patch try to explain its neighbours with a single surface. A scan
 * of a cylinder can produce several flat strips, so reconsider the kind as well.
 * Prefer the strongest fit first and never give a face to two proposals. */
export function expandSurfaces(
  model: RefineModel,
  normals: VertexNormals,
  scope: Uint8Array | null,
  regions: RegionInput[],
  reach: SurfaceReach,
  minArea: number,
  report: (fraction: number) => void,
) {
  const { mesh } = model;
  const picker = new SurfacePicker(model, normals, scope);
  const candidates: SurfaceMatch[] = [];
  for (const [i, r] of regions.entries()) {
    report(i / regions.length);
    const seed = middleFace(mesh, r.triangles);
    const match = picker.pick(seed, r.shape === 'cone' ? 'cone' : 'auto', reach);
    if (!match || match.area <= minArea) continue;
    const members = new Set(match.triangles);
    let original = 0,
      overlap = 0;
    for (const t of r.triangles) {
      const a = triangleArea(mesh, t);
      original += a;
      if (members.has(t)) overlap += a;
    }
    if (overlap >= original * 0.65 && match.area >= original * 0.95) candidates.push(match);
  }
  const used = new Uint8Array(mesh.triangleCount);
  const result: RegionInput[] = [];
  for (const match of candidates.sort((a, b) => b.score - a.score)) {
    if (match.triangles.some((t) => used[t])) continue;
    for (const t of match.triangles) used[t] = 1;
    result.push(surfaceRegion(match, reach));
  }
  for (const r of regions) {
    const triangles = r.triangles.filter((t) => !used[t]);
    if (triangles.reduce((s, t) => s + triangleArea(mesh, t), 0) > minArea)
      result.push({ ...r, triangles });
  }
  report(1);
  return result;
}
