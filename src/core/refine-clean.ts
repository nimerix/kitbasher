import { remapTriangles } from './refine-cut';
import type { ReconstructionPreview } from './refine-worker-preview';
import { reconstruct } from './reconstruct';
import {
  type RefineMesh,
  type RefineTopology,
  rebuildTopology,
  cloneRefineMesh,
  moveVertex,
  sharedNormalAxes,
} from './refine-mesh';
import { normalPairs, filterPairs, filterTiles, faceNormals, faceCentres } from './refine-filter';
import { depthKernel, sharpenKernel } from './refine-kernel';
import { foldedFanTest, repairScanFolds } from './refine-folds';
import { exclusionWeights } from './refine-exclude';
import { squareCorners } from './refine-square';
import {
  autoCleanSize,
  maxCleanDepth,
  minCleanSize,
  maxCleanSize,
  type CleanSettings,
} from './refine-clean-settings';

export {
  autoCleanSize,
  cleanDefaults,
  hardSurfaceDefaults,
  maxCleanDepth,
  minCleanSize,
  maxCleanSize,
  type CleanSettings,
} from './refine-clean-settings';

export interface CleanInput extends CleanSettings {
  /** The painted triangles to clean, or null for the whole part. */
  triangles: Uint32Array | null;
  /** Exclude these faces from a whole-part reconstruction, including fold repair. */
  excluded?: Uint32Array;
}

export interface CleanResult {
  /** Non-adjacent triangle pairs untangled at small local folds. */
  repaired: number;
  /** Welded vertices that moved, ascending. */
  moved: Uint32Array;
  /** Their new positions, three values each. */
  position: Float64Array;
  /** Welded vertices along reconstructed edges that separate normal fans. */
  creases: Uint32Array;
  /** Preview only. One fitted surface class per triangle, zero for unclassified. */
  fits?: Uint8Array;
  /** Detached scan fragments. Only removed on an explicit request at Apply. */
  specks?: { count: number; triangles: Uint32Array };
  /** The resolved feature size, mm. */
  size: number;
  /** Vertices kept in place because moving them would fold or collapse a triangle. */
  held: number;
  /** Triangles whose corners changed to follow a sharpened edge, ascending. */
  triangles: Uint32Array;
  /** Their new geometry vertices, three each. */
  corners: Uint32Array;
  /** The topology of the mesh with those corners, or with `mesh`; null when no triangle changed. */
  topology: RefineTopology | null;
  /**
   * The whole cleaned mesh after a cut or subdivision, which then stands in for `moved`, `position`,
   * `triangles` and `corners`; null otherwise.
   */
  mesh: RefineMesh | null;
  /** With `mesh`: each triangle the cut added and the triangle it was cut from, two values each. */
  split: Uint32Array;
  /** Vertices on edges Square rebuilt sharp. */
  squared: number;
}

/** Edge lengths over which a painted area eases from untouched to fully cleaned. */
const featherRings = 4;
/** Bilateral normal filtering rounds at full Smooth. */
const smoothRounds = 10;
/** Filtering rounds that settle the surface around corners Square rebuilt. */
const squareRounds = 5;
/** Normal difference (chord length) that still averages: differences across an edge are larger. */
const range = 0.35;
/** After alignment, use a narrower normal range to keep the sides of a rim separate. */
const polishRange = 0.25;
const polishRounds = 8;
const polishFitRounds = 16;
// Bound the search on dense patches even when the rest of the part is much coarser.
const sharpenRings = 8;
/** Settle isolated peaks after sharpening, even with Smooth off. */
const settleRounds = 3;
/** Rounds fitting vertices to the filtered normals. */
const fitRounds = 10;
/** Relief within this many times the scan's noise is noise, and is not deepened. */
const reliefNoise = 1.5;
/** Passes averaging the relief field before it is deepened, so no single vertex is pushed alone. */
const reliefPasses = 2;
/** Taubin smoothing of the base Depth measures relief from: lambda, and the most rounds. */
const lambda = 0.5;
const maxBaseRounds = 300;
/** A moved triangle may keep no less than this fraction of its area. */
const collapse = 1e-3;
/** Times a vertex's move is halved for a triangle it would fold or collapse before it is dropped. */
const halvings = 6;
/** Rounds of edge flips that line triangles up with sharpened edges. */
const flipRounds = 4;
/** An edge flips when that leaves at most this share of the bending around it. */
const flipGain = 0.85;
/** Edges whose two triangles turn less than this (cosine of 8 degrees) are left alone. */
const flipBend = Math.cos((8 * Math.PI) / 180);
/** The least shape quality (1 for an equilateral triangle) a flip may make. */
const flipQuality = 0.15;

const cancelled = () => new DOMException('Refine cancelled', 'AbortError');

/** What the settings run, for a scan of median edge `step` mm. */
export function cleanPlan(settings: CleanSettings, step: number) {
  const smooth = clamp01(settings.smooth),
    sharpen = clamp01(settings.sharpen);
  const rounds = Math.round(smoothRounds * smooth);
  const size = Math.min(
    maxCleanSize,
    Math.max(minCleanSize, settings.size ?? autoCleanSize(step), step),
  );
  // The base keeps wavelengths longer than about four times the size, so relief up to the size
  // stands off it whole (measured on a rippled grid: a quarter of the cutoff passes at 0.09).
  const pass = 0.5 * ((Math.PI * step) / (4 * size)) ** 2;
  return {
    rounds,
    sharpen,
    polish: clamp01(settings.polish ?? 0),
    depth: Math.min(maxCleanDepth, Math.max(0, settings.depth)),
    square: clamp01(settings.square),
    size,
    pass,
    baseRounds: Math.min(maxBaseRounds, Math.ceil(2 / pass)),
  };
}

type Plan = ReturnType<typeof cleanPlan>;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value || 0));

/**
 * Removes noise, sharpens edges and deepens relief, as a sharpen filter does for a photo.
 *
 * Smooth filters the face normals bilaterally (Zheng et al. 2011): each face takes the area- and
 * distance-weighted mean of the normals around it that are near its own, so noise averages out
 * while the two sides of an edge stay apart. The vertices are then refitted to the filtered normals
 * (Sun et al. 2007). More Smooth runs more rounds.
 *
 * Sharpen reads the tangent planes on both sides of a bend. A single bounded move along the
 * vertex normal tightens a rounded edge. Split Smooth around it so it reads a denoised surface
 * and leaves smooth flanks. A shallow step has its own correction for the change of curvature.
 *
 * Depth is an unsharp mask along the surface normal. A Taubin-smoothed base, which keeps shapes
 * longer than about four times Size without shrinking them, stands in for the surface without its
 * relief; each vertex's height above or below it is averaged with its neighbours', faded to nothing
 * where it is within the noise, and added again `depth` times.
 *
 * Square rebuilds rounded edges between faces at about 90 degrees as sharp corners and cuts the mesh
 * along them (see `squareCorners`). It runs after Smooth, then the surface around the new edges is
 * settled with a few more filtering rounds, and Sharpen and Depth run with the new edges held.
 *
 * Polish refits the faces after the triangle edges have been aligned with the bends. This lets
 * the filter settle ripples on each side without averaging across triangles that straddle a rim.
 *
 * A painted area eases in over `featherRings` edges from its border; everything outside it, every
 * vertex on an open border or a refined edge, keeps its exact position. A vertex whose move would
 * fold or collapse a triangle moves less, or not at all.
 */
export function cleanSurface(
  mesh: RefineMesh,
  topology: RefineTopology,
  noise: number,
  step: number,
  input: CleanInput,
  report: (fraction: number) => void = () => {},
  signal?: AbortSignal,
  preview?: ReconstructionPreview,
): CleanResult {
  const plan = cleanPlan(input, step);
  const check = () => {
    if (signal?.aborted) throw cancelled();
  };
  const progress = input.repairFolds ? (f: number) => report(0.8 * f) : report;
  let result: CleanResult;
  const excluded = input.reconstruction && input.triangles === null ? input.excluded : undefined;
  if (input.reconstruction) {
    check();
    const { free, region } = freeVertices(
      mesh,
      topology,
      input.triangles,
      false,
      input.repairFolds,
    );
    const blend = !!input.triangles?.length && input.reconstruction.outside > 0;
    const editable = blend
      ? freeVertices(mesh, topology, null, false, input.repairFolds).free
      : free;
    // At zero inside strength even a vertex shared with an unpainted
    // triangle belongs to the protected area.
    if (blend && !input.reconstruction.strength)
      for (let v = 0; v < editable.length; v++) if (region[v]) editable[v] = 0;
    const { position, held, creases, fits, specks, subdivision } = reconstruct(
      mesh,
      topology,
      step,
      editable,
      input.reconstruction,
      progress,
      check,
      {
        preview,
        repairFolds: input.repairFolds,
        paint: blend ? free : undefined,
        wholePart: input.triangles === null,
        weights: excluded?.length
          ? exclusionWeights(mesh, topology, excluded, input.reconstruction.feather, check)
          : undefined,
      },
    );
    result = { ...emptyResult(plan.size), held, creases, fits, specks, ...subdivision };
    if (!subdivision) collectMoves(mesh, { ...mesh, position }, result);
  } else {
    result = plan.square
      ? squaredClean(mesh, topology, noise, step, input, plan, progress, check)
      : cleanPass(mesh, topology, noise, step, input.triangles, plan, true, progress, check);
  }
  if (!input.repairFolds) return result;
  check();
  const work = result.mesh ?? cloneRefineMesh(mesh, false);
  if (!result.mesh) {
    if (result.triangles.length) work.corners = mesh.corners.slice();
    applyPass(work, result);
  }
  let painted = input.triangles;
  let protect = excluded;
  if (painted?.length && input.reconstruction && input.reconstruction.outside > 0) {
    // Fold repair is separate from fit strength, but a zero-strength
    // protected area must stay fixed through both operations.
    if (!input.reconstruction.strength) protect = painted;
    painted = null;
  }
  if (painted && result.split.length) {
    const mask = new Set(painted);
    for (let i = 0; i < result.split.length; i += 2)
      if (mask.has(result.split[i + 1])) mask.add(result.split[i]);
    painted = Uint32Array.from(mask);
  }
  result.repaired = repairScanFolds(
    work,
    result.topology ?? topology,
    painted,
    step,
    check,
    protect,
  );
  if (result.repaired && !result.mesh) collectMoves(mesh, work, result);
  report(1);
  return result;
}

const emptyResult = (size: number): CleanResult => ({
  moved: new Uint32Array(0),
  position: new Float64Array(0),
  creases: new Uint32Array(0),
  size,
  held: 0,
  triangles: new Uint32Array(0),
  corners: new Uint32Array(0),
  topology: null,
  mesh: null,
  split: new Uint32Array(0),
  squared: 0,
  repaired: 0,
});

/** Writes a pass's moves and turned triangles into `mesh`; returns the topology it now has, or null. */
function applyPass(mesh: RefineMesh, result: CleanResult) {
  const { moved, position, triangles, corners } = result;
  for (const v of result.creases) mesh.crease[v] = 1;
  for (let i = 0; i < moved.length; i++)
    moveVertex(mesh, moved[i], position[i * 3], position[i * 3 + 1], position[i * 3 + 2]);
  triangles.forEach((t, i) => mesh.corners.set(corners.subarray(i * 3, i * 3 + 3), t * 3));
  return result.topology;
}

/**
 * Smooth, then Square, then a few filtering rounds around the new edges, then Sharpen and Depth with
 * the new edges held as refined edges are. Each pass reads the surface the last one left.
 */
function squaredClean(
  mesh: RefineMesh,
  topology: RefineTopology,
  noise: number,
  step: number,
  input: CleanInput,
  plan: Plan,
  report: (fraction: number) => void,
  check: () => void,
): CleanResult {
  const work = cloneRefineMesh(mesh, true);
  let held = 0;
  const band = (from: number, to: number) => (f: number) => report(from + (to - from) * f);
  if (plan.rounds) {
    const smoothed = cleanPass(
      work,
      topology,
      noise,
      step,
      input.triangles,
      { ...plan, sharpen: 0, depth: 0 },
      false,
      band(0, 0.3),
      check,
    );
    applyPass(work, smoothed);
    held += smoothed.held;
  }
  check();
  const squared = squareCorners(
    work,
    topology,
    noise,
    step,
    {
      strength: plan.square,
      reach: plan.size,
      free: freeVertices(work, topology, input.triangles, plan.polish > 0).free,
    },
    band(0.3, 0.55),
    check,
  );
  held += squared.held;
  const cut = squared.mesh.triangleCount !== mesh.triangleCount;
  const result = squared.mesh;
  let shape = squared.topology;
  const painted = input.triangles && remapTriangles(input.triangles, squared.children);
  if (squared.moved) {
    const settled = cleanPass(
      result,
      shape,
      noise,
      step,
      painted,
      { ...plan, rounds: squareRounds, sharpen: 0, depth: 0 },
      false,
      band(0.55, 0.65),
      check,
    );
    applyPass(result, settled);
    held += settled.held;
    for (const v of squared.edge) result.crease[v] = 1;
  }
  const last = cleanPass(
    result,
    shape,
    noise,
    step,
    painted,
    { ...plan, rounds: 0 },
    true,
    band(0.65, 1),
    check,
  );
  shape = applyPass(result, last) ?? shape;
  held += last.held;
  report(1);
  const out: CleanResult = { ...emptyResult(plan.size), held, squared: squared.edge.length };
  if (cut || last.triangles.length || squared.edge.length) {
    const split: number[] = [];
    for (const [t, list] of squared.children)
      for (const child of list) if (child !== t) split.push(child, t);
    return { ...out, mesh: result, topology: shape, split: Uint32Array.from(split) };
  }
  collectMoves(mesh, result, out);
  return out;
}

function collectMoves(mesh: RefineMesh, result: RefineMesh, out: CleanResult) {
  const moved: number[] = [];
  for (let v = 0; v < mesh.weldedCount; v++)
    if (
      result.position[v * 3] !== mesh.position[v * 3] ||
      result.position[v * 3 + 1] !== mesh.position[v * 3 + 1] ||
      result.position[v * 3 + 2] !== mesh.position[v * 3 + 2]
    )
      moved.push(v);
  out.moved = Uint32Array.from(moved);
  out.position = new Float64Array(moved.length * 3);
  moved.forEach((v, i) => out.position.set(result.position.subarray(v * 3, v * 3 + 3), i * 3));
}

/**
 * A thin seam can double back within a single ring of triangles. Moving even one corner
 * of the fan can push its sides through each other without flipping any triangle. Hold
 * the whole fan when two of its faces turn more than 120 degrees apart.
 */
function freeVertices(
  mesh: RefineMesh,
  topology: RefineTopology,
  painted: Uint32Array | null,
  polishing: boolean,
  allowSliver = false,
) {
  const { triangleStart, trianglesOf, neighbourStart, neighbours } = topology;
  const inside = painted ? new Uint8Array(mesh.triangleCount) : null;
  if (inside && painted) for (const t of painted) if (t < mesh.triangleCount) inside[t] = 1;
  const free = new Uint8Array(mesh.weldedCount);
  const region = new Uint8Array(mesh.weldedCount);
  const aligned = painted ? null : sharedNormalAxes(mesh);
  const doublesBack = foldedFanTest(mesh, topology, allowSliver);
  for (let v = 0; v < mesh.weldedCount; v++) {
    const from = triangleStart[v],
      to = triangleStart[v + 1];
    let count = to - from;
    if (inside) {
      count = 0;
      for (let i = from; i < to; i++) count += inside[trianglesOf[i]];
    }
    if (!count) continue;
    region[v] = 1;
    if (
      count === to - from &&
      count === neighbourStart[v + 1] - neighbourStart[v] &&
      !mesh.crease[v]
    )
      free[v] = 1;
  }
  for (let v = 0; v < mesh.weldedCount; v++) {
    if (!region[v] || aligned?.[v] || !doublesBack(v)) continue;
    free[v] = 0;
    for (let i = neighbourStart[v]; i < neighbourStart[v + 1]; i++) {
      const u = neighbours[i];
      free[u] = 0;
      // Leave an extra ring between a thin seam and the second fit.
      if (polishing)
        for (let j = neighbourStart[u]; j < neighbourStart[u + 1]; j++) free[neighbours[j]] = 0;
    }
  }
  return { free, region };
}

/** Only the last pass aligns edges and polishes the faces. */
function cleanPass(
  mesh: RefineMesh,
  topology: RefineTopology,
  noise: number,
  step: number,
  painted: Uint32Array | null,
  plan: Plan,
  finish: boolean,
  onProgress: (fraction: number) => void,
  check: () => void,
): CleanResult {
  const empty = emptyResult(plan.size);
  const polishing = finish && plan.polish > 0;
  if (!plan.rounds && !plan.sharpen && !plan.depth && !polishing) return empty;
  const report = polishing ? (f: number) => onProgress(0.6 * f) : onProgress;
  const work = workingSet(mesh, topology, painted, plan, step);
  if (!work) return empty;
  check();
  report(0.05);
  const { count, weight } = work;
  const complete = count === mesh.weldedCount;
  const start = complete ? mesh.position.subarray(0, count * 3) : new Float64Array(count * 3);
  if (!complete)
    for (let i = 0; i < count; i++)
      for (let a = 0; a < 3; a++) start[i * 3 + a] = mesh.position[work.vertex[i] * 3 + a];
  let position = start.slice();
  const blend = (from: Float64Array, amount: number) => {
    for (let i = 0; i < count; i++)
      for (let a = 0; a < 3; a++) {
        const k = i * 3 + a;
        position[k] = from[k] + weight[i] * amount * (position[k] - from[k]);
      }
  };
  if (plan.rounds || plan.sharpen) {
    const before = plan.sharpen ? Math.round(plan.rounds * 0.4) : plan.rounds;
    const after = plan.sharpen ? Math.max(settleRounds, plan.rounds - before) : 0;
    const smooth = (rounds: number, from: number, to: number) => {
      if (!rounds) return;
      filterAndFit(work, position, rounds, fitRounds, (fraction) => {
        check();
        report(from + ((to - from) * fraction * rounds) / (rounds + 2));
      });
      check();
      report(to);
    };
    smooth(before, 0.05, plan.sharpen ? 0.2 : 0.6);
    if (plan.sharpen) {
      sharpenBends(work, position, plan.sharpen, plan.size / 2, step, (f) => {
        check();
        report(0.2 + 0.2 * f);
      });
      smooth(after, 0.4, 0.6);
    }
    blend(start, 1);
  }
  report(0.6);
  if (plan.depth) {
    const threshold = reliefNoise * Math.max(noise, 0.05 * step);
    position = deepen(work, position, plan, threshold, (f) => {
      check();
      report(0.6 + 0.35 * f);
    });
  }
  check();
  const reduced = new Uint8Array(count);
  const guardedNormals = holdFolds(work, start, position, reduced, polishing);
  report(0.97);
  if (!polishing) work.pairs = null;
  const flipped =
    finish && (plan.rounds || plan.sharpen)
      ? alignEdges(work, start, position, guardedNormals)
      : new Uint32Array(0);
  if (polishing) {
    check();
    if (flipped.length) {
      // The original row lists may belong to the source mesh.
      const rows = indexFaces(work.corners, count);
      work.faceStart = rows.faceStart;
      work.faces = rows.faces;
      work.pairs = normalPairs(work.faceStart, work.faces, work.corners, work.pairs?.kernel);
    }
    const aligned = position.slice();
    filterAndFit(
      work,
      position,
      polishRounds,
      polishFitRounds,
      (fraction) => {
        check();
        onProgress(0.6 + 0.35 * fraction);
      },
      polishRange,
      (normals) => evenSpacing(work, position, normals, step / 3),
    );
    check();
    blend(aligned, plan.polish);
    holdFolds(work, aligned, position, reduced, true);
  }
  let moved = 0,
    held = 0;
  for (let i = 0; i < count; i++) {
    if (changed(start, position, i)) moved++;
    held += reduced[i];
  }
  const result: CleanResult = {
    ...empty,
    moved: new Uint32Array(moved),
    position: new Float64Array(moved * 3),
    held,
  };
  if (flipped.length) {
    // Both lists are in ascending triangle order. Copy each changed
    // geometry corner once to the patch and once to the topology input.
    result.triangles = new Uint32Array(flipped.length);
    result.corners = new Uint32Array(flipped.length * 3);
    const corners = mesh.corners.slice(0, mesh.triangleCount * 3);
    for (let i = 0; i < flipped.length; i++) {
      const f = flipped[i],
        t = work.triangle[f];
      result.triangles[i] = t;
      for (let k = 0; k < 3; k++) {
        const v = work.geometry[f * 3 + k];
        result.corners[i * 3 + k] = v;
        corners[t * 3 + k] = v;
      }
    }
    result.topology = rebuildTopology({ ...mesh, corners }, mesh, topology);
  }
  onProgress(1);
  // The working set is in ascending welded order, so the moved list is too.
  for (let i = 0, j = 0; i < count; i++) {
    if (!changed(start, position, i)) continue;
    result.moved[j] = work.vertex[i];
    for (let a = 0; a < 3; a++) result.position[j * 3 + a] = position[i * 3 + a];
    j++;
  }
  return result;
}

const changed = (a: Float64Array, b: Float64Array, i: number) =>
  a[i * 3] !== b[i * 3] || a[i * 3 + 1] !== b[i * 3 + 1] || a[i * 3 + 2] !== b[i * 3 + 2];

/**
 * The vertices and triangles a run reads, indexed locally: what it may move with the margin its
 * filters read around it. `weight` is how far each vertex moves toward its cleaned position;
 * `fixed` marks the vertices the base smoothing must hold, those with a neighbour outside the set.
 */
interface WorkingSet {
  pairs?: ReturnType<typeof normalPairs>;
  count: number;
  /** Welded vertex of each local vertex, ascending. */
  vertex: Uint32Array;
  weight: Float32Array;
  fixed: Uint8Array;
  /** Local corners of each local triangle. */
  corners: Uint32Array;
  /** The geometry vertex of each of those corners. */
  geometry: Uint32Array;
  /** Global triangle of each local triangle, ascending. */
  triangle: Uint32Array;
  /** CSR: local triangles around each local vertex. */
  faceStart: Uint32Array;
  faces: Uint32Array;
  /** CSR: local neighbours of each local vertex. */
  neighbourStart: Uint32Array;
  neighbours: Uint32Array;
  /** The sign that turns each triangle's winding normal outward. */
  sign: number;
}

/** Index three distinct corners per local face in triangle order. */
function indexFaces(corners: Uint32Array, count: number) {
  const faceStart = new Uint32Array(count + 1);
  const faces = new Uint32Array(corners.length);
  for (let i = 0; i < corners.length; i++) faceStart[corners[i]]++;
  for (let i = 1; i < faceStart.length; i++) faceStart[i] += faceStart[i - 1];
  for (let i = corners.length - 1; i >= 0; i--) faces[--faceStart[corners[i]]] = (i / 3) | 0;
  return { faceStart, faces };
}

/** The filters only read faces with three distinct vertices in the set. */
function localFaces(mesh: RefineMesh, topology: RefineTopology, local: Int32Array, count: number) {
  const { triangleCount, weldOf, corners: geometryCorners } = mesh;
  // An incidence per corner means no face was collapsed or omitted.
  // All IDs then match, so only the mutable corner arrays need copying.
  if (count === mesh.weldedCount && topology.trianglesOf.length === 3 * triangleCount) {
    const triangle = new Uint32Array(triangleCount);
    const geometry = geometryCorners.slice(0, triangleCount * 3);
    const corners = new Uint32Array(geometry.length);
    for (let t = 0; t < triangleCount; t++) triangle[t] = t;
    for (let i = 0; i < corners.length; i++) corners[i] = weldOf[geometry[i]];
    return {
      triangle,
      geometry,
      corners,
      faceStart: topology.triangleStart,
      faces: topology.trianglesOf,
    };
  }
  const corner = (t: number, k: number) => weldOf[geometryCorners[t * 3 + k]];
  let faceCount = 0;
  const keep = (t: number) => {
    const a = corner(t, 0),
      b = corner(t, 1),
      c = corner(t, 2);
    return local[a] >= 0 && local[b] >= 0 && local[c] >= 0 && a !== b && b !== c && a !== c;
  };
  for (let t = 0; t < triangleCount; t++) if (keep(t)) faceCount++;
  const triangle = new Uint32Array(faceCount);
  const corners = new Uint32Array(faceCount * 3);
  const geometry = new Uint32Array(faceCount * 3);
  for (let t = 0, f = 0; t < triangleCount; t++) {
    if (!keep(t)) continue;
    triangle[f] = t;
    for (let k = 0; k < 3; k++) {
      corners[f * 3 + k] = local[corner(t, k)];
      geometry[f * 3 + k] = geometryCorners[t * 3 + k];
    }
    f++;
  }
  return { triangle, geometry, corners, ...indexFaces(corners, count) };
}

function workingSet(
  mesh: RefineMesh,
  topology: RefineTopology,
  painted: Uint32Array | null,
  plan: Plan,
  step: number,
): WorkingSet | null {
  const { weldedCount } = mesh;
  const { triangleStart, neighbourStart, neighbours } = topology;
  const { free, region } = freeVertices(mesh, topology, painted, plan.polish > 0);
  // Ring distance to the nearest held vertex, including the border of the paint.
  const ring = new Int32Array(weldedCount).fill(-1);
  const queue = new Uint32Array(weldedCount);
  let head = 0,
    tail = 0;
  for (let v = 0; v < weldedCount; v++) {
    if (!region[v] || free[v]) continue;
    ring[v] = 0;
    queue[tail++] = v;
  }
  while (head < tail) {
    const v = queue[head++];
    if (ring[v] >= featherRings) continue;
    for (let i = neighbourStart[v]; i < neighbourStart[v + 1]; i++) {
      const w = neighbours[i];
      if (!region[w] || ring[w] >= 0) continue;
      ring[w] = ring[v] + 1;
      queue[tail++] = w;
    }
  }
  for (let v = 0; v < weldedCount; v++) if (region[v] && ring[v] < 0) ring[v] = featherRings;
  // The margin the filters read: a ring for each normal round, with room for the fit, and Depth's
  // base, which reaches about three sizes.
  const margin = Math.max(
    plan.rounds || plan.sharpen
      ? 2 * plan.rounds + (plan.sharpen ? sharpenRings + 2 * settleRounds : 0) + 2
      : 0,
    plan.depth ? Math.ceil((3 * plan.size) / Math.max(1e-9, step)) : 0,
    plan.polish ? 2 * polishRounds + 2 : 0,
  );
  const reach = new Int32Array(weldedCount).fill(-1);
  head = tail = 0;
  for (let v = 0; v < weldedCount; v++)
    if (ring[v] >= 0) {
      reach[v] = 0;
      queue[tail++] = v;
    }
  if (!tail) return null;
  const whole = !painted;
  if (!whole)
    while (head < tail) {
      const v = queue[head++];
      if (reach[v] >= margin) continue;
      for (let i = neighbourStart[v]; i < neighbourStart[v + 1]; i++) {
        const w = neighbours[i];
        if (reach[w] >= 0) continue;
        reach[w] = reach[v] + 1;
        queue[tail++] = w;
      }
    }
  // Turn the completed search into the two inverse maps in vertex order.
  const local = reach;
  let count = 0;
  for (let v = 0; v < weldedCount; v++) {
    if (local[v] < 0) continue;
    local[v] = count;
    queue[count++] = v;
  }
  const vertex = count === weldedCount ? queue : queue.slice(0, count);
  const { corners, geometry, triangle, faceStart, faces } = localFaces(
    mesh,
    topology,
    local,
    count,
  );
  // Vertex order is unchanged when the margin covers the entire mesh.
  const fixed = new Uint8Array(count);
  let localStart = neighbourStart;
  let localNeighbours = neighbours;
  if (count !== weldedCount) {
    localStart = new Uint32Array(count + 1);
    for (let i = 0; i < count; i++) {
      const v = vertex[i];
      for (let j = neighbourStart[v]; j < neighbourStart[v + 1]; j++)
        if (local[neighbours[j]] >= 0) localStart[i + 1]++;
        else fixed[i] = 1;
    }
    for (let i = 0; i < count; i++) localStart[i + 1] += localStart[i];
    localNeighbours = new Uint32Array(localStart[count]);
    for (let i = 0, o = 0; i < count; i++) {
      const v = vertex[i];
      for (let j = neighbourStart[v]; j < neighbourStart[v + 1]; j++)
        if (local[neighbours[j]] >= 0) localNeighbours[o++] = local[neighbours[j]];
    }
  }
  const weight = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const v = vertex[i];
    // Open borders, refined edges, non-manifold vertices and those whose triangles are not all in
    // the set stay where they are.
    const around = triangleStart[v + 1] - triangleStart[v];
    const closedFan = around > 0 && around === neighbourStart[v + 1] - neighbourStart[v];
    if (ring[v] < 0 || !closedFan || faceStart[i + 1] - faceStart[i] !== around) continue;
    const t = Math.min(1, ring[v] / featherRings);
    weight[i] = t * t * (3 - 2 * t);
  }
  return {
    count,
    vertex,
    weight,
    fixed,
    corners,
    geometry,
    triangle,
    faceStart,
    faces,
    neighbourStart: localStart,
    neighbours: localNeighbours,
    sign: mesh.flipped ? -1 : 1,
  };
}

/**
 * Bilateral filtering of the face normals over the triangles that share a vertex with each face,
 * weighted by area, by distance between centroids against their mean spacing, and by how near the
 * two normals are against `range`.
 */
function filterAndFit(
  work: WorkingSet,
  position: Float64Array,
  rounds: number,
  steps: number,
  progress: (fraction: number) => void,
  normalRange = range,
  beforeFit?: (normals: Float64Array) => void,
) {
  const { corners, faceStart, faces } = work;
  if (work.pairs === undefined && rounds >= 2) work.pairs = normalPairs(faceStart, faces, corners);
  const n = work.triangle.length;
  const buffers = work.pairs?.kernel?.geometry;
  // The full pass will use all centroids. For regions, sample them directly
  // from the positions and avoid a separate 72 MB buffer on a 3M-face scan.
  const centres = work.pairs ? (buffers?.centre ?? new Float64Array(3 * n)) : null;
  if (centres) faceCentres(work, position, centres);
  const centreAt = (f: number, axis: number) => {
    if (centres) return centres[3 * f + axis];
    const a = 3 * corners[3 * f],
      b = 3 * corners[3 * f + 1],
      c = 3 * corners[3 * f + 2];
    return (position[a + axis] + position[b + axis] + position[c + axis]) / 3;
  };
  const stamp = new Int32Array(n).fill(-1);
  let total = 0,
    samples = 0;
  const stride = Math.max(1, Math.floor(n / 20000));
  for (let f = 0; f < n; f += stride) {
    const x = centreAt(f, 0),
      y = centreAt(f, 1),
      z = centreAt(f, 2);
    stamp[f] = f;
    for (let k = 0; k < 3; k++) {
      const v = corners[f * 3 + k];
      for (let i = faceStart[v]; i < faceStart[v + 1]; i++) {
        const g = faces[i];
        if (stamp[g] === f) continue;
        stamp[g] = f;
        total += Math.hypot(centreAt(g, 0) - x, centreAt(g, 1) - y, centreAt(g, 2) - z);
        samples++;
      }
    }
  }
  const spacing = samples ? total / samples : 1;
  const spatial = 1 / (2 * spacing * spacing);
  const similar = 1 / (2 * normalRange * normalRange);
  // A region can include all fit rounds unless Polish first has to move
  // vertices using the filtered normals from the entire surface.
  let reported = 0;
  const tiled =
    !work.pairs &&
    filterTiles(
      work,
      position,
      stamp,
      spatial,
      similar,
      rounds,
      beforeFit ? 0 : steps,
      (fraction) => {
        reported = fraction;
        progress(fraction);
      },
    );
  if (tiled && tiled.position) {
    position.set(tiled.position);
    return;
  }
  let normals: Float64Array | undefined = tiled ? tiled.normals : undefined;
  if (!normals) {
    const centre = centres ?? new Float64Array(3 * n);
    if (!centres) faceCentres(work, position, centre);
    const normal = buffers?.normal ?? new Float64Array(3 * n);
    const area = buffers?.area ?? new Float64Array(n);
    faceNormals(work, position, normal, area);
    // If a later region exceeded the budget, keep reported progress monotonic.
    let round = 0;
    const advance = () => progress(Math.max(reported, ++round / rounds));
    normals = work.pairs
      ? filterPairs(work.pairs, normal, centre, area, spatial, similar, rounds, advance)
      : filterByFace(work, normal, centre, area, stamp, spatial, similar, rounds, advance);
  }
  beforeFit?.(normals);
  fitToNormals(work, position, normals, steps);
}

function filterByFace(
  { corners, faceStart, faces }: WorkingSet,
  normal: Float64Array,
  centre: Float64Array,
  area: Float64Array,
  stamp: Int32Array,
  spatial: number,
  similar: number,
  rounds: number,
  progress: () => void,
) {
  const n = area.length;
  stamp.fill(-1);
  let current = normal;
  let next: Float64Array = new Float64Array(n * 3);
  for (let round = 0; round < rounds; round++) {
    for (let f = 0; f < n; f++) {
      const cx = centre[f * 3],
        cy = centre[f * 3 + 1],
        cz = centre[f * 3 + 2];
      const nx = current[f * 3],
        ny = current[f * 3 + 1],
        nz = current[f * 3 + 2];
      let sx = area[f] * nx,
        sy = area[f] * ny,
        sz = area[f] * nz;
      stamp[f] = f + round * n;
      for (let k = 0; k < 3; k++) {
        const v = corners[f * 3 + k];
        for (let i = faceStart[v]; i < faceStart[v + 1]; i++) {
          const g = faces[i];
          if (stamp[g] === f + round * n) continue;
          stamp[g] = f + round * n;
          const dx = centre[g * 3] - cx,
            dy = centre[g * 3 + 1] - cy,
            dz = centre[g * 3 + 2] - cz;
          const mx = current[g * 3] - nx,
            my = current[g * 3 + 1] - ny,
            mz = current[g * 3 + 2] - nz;
          const w =
            area[g] *
            Math.exp(
              -(dx * dx + dy * dy + dz * dz) * spatial - (mx * mx + my * my + mz * mz) * similar,
            );
          sx += w * current[g * 3];
          sy += w * current[g * 3 + 1];
          sz += w * current[g * 3 + 2];
        }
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

/**
 * Estimate the missing height at a rounded edge from nearby tangent planes. For a convex
 * bend, each sample lies below the centre's plane and its own plane passes above the centre.
 * Use the smaller of those distances. The signs reverse in a recess. Weight the correction
 * by how well the turns balance around the centre, so it fades out on either flank instead
 * of raising a lip there. A step with nearly parallel sides has little net turn but a change
 * of curvature, measured by the difference of the two plane distances.
 */
function sharpenBends(
  work: WorkingSet,
  p: Float64Array,
  strength: number,
  radius: number,
  step: number,
  progress: (fraction: number) => void,
) {
  const { count, weight, neighbourStart, neighbours } = work;
  const normal = vertexNormals(work, p);
  const radius2 = radius * radius;
  const limit = Math.min(step, radius / 4);
  const offset = new Float64Array(count);
  const sharpen = sharpenKernel(
    p,
    normal,
    neighbourStart,
    neighbours,
    radius2,
    sharpenRings,
    strength,
    limit,
    work.pairs?.kernel,
  );
  const stamp = new Int32Array(sharpen ? 0 : count).fill(-1);
  const queue = new Uint32Array(sharpen ? 0 : count);
  for (let i = 0; i < count; i++) {
    if ((i & 8191) === 0) progress(i / count);
    if (!weight[i]) continue;
    if (sharpen) {
      offset[i] = sharpen(i);
      continue;
    }
    const k = i * 3;
    const nx = normal[k],
      ny = normal[k + 1],
      nz = normal[k + 2];
    const x = p[k],
      y = p[k + 1],
      z = p[k + 2];
    let nearestDot = 1,
      bend = 0,
      stepHeight = 0,
      cornerHeight = 0,
      total = 0;
    let sx = 0,
      sy = 0,
      sz = 0,
      spread = 0;
    // Walk the connected surface. Stop at a steep wall instead of sampling its other side.
    queue[0] = i;
    stamp[i] = i;
    let head = 0,
      tail = 1;
    for (let ring = 0; ring < sharpenRings && head < tail; ring++) {
      const end = tail;
      while (head < end) {
        const u = queue[head++];
        for (let r = neighbourStart[u]; r < neighbourStart[u + 1]; r++) {
          const v = neighbours[r];
          if (stamp[v] === i) continue;
          stamp[v] = i;
          const j = v * 3;
          const dx = p[j] - x,
            dy = p[j + 1] - y,
            dz = p[j + 2] - z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 >= radius2) continue;
          const mx = normal[j],
            my = normal[j + 1],
            mz = normal[j + 2];
          const dot = Math.min(1, nx * mx + ny * my + nz * mz);
          if (!ring) nearestDot = Math.min(nearestDot, dot);
          const w = 1 - d2 / radius2;
          total += w;
          if (dot <= 0.15) continue;
          queue[tail++] = v;
          const here = -(nx * dx + ny * dy + nz * dz);
          const there = mx * dx + my * dy + mz * dz;
          bend += w * (1 - dot);
          // The distances cancel for constant curvature, including cylinders and spheres.
          stepHeight += (w * clamp01((dot - 0.65) / 0.35) * (here - there)) / 2;
          // Read corners only across turns of about 15 to 80 degrees.
          if (dot >= 0.965 || here * there <= 0) continue;
          const turn = w * Math.min(1, (0.965 - dot) / 0.1, (dot - 0.15) / 0.25);
          cornerHeight += turn * Math.sign(here) * Math.min(Math.abs(here), Math.abs(there) / dot);
          // Tangential components point in opposite directions on either side of a crest.
          sx += turn * (mx - dot * nx);
          sy += turn * (my - dot * ny);
          sz += turn * (mz - dot * nz);
          spread += turn * Math.sqrt(1 - dot * dot);
        }
      }
    }
    if (!total || !bend) continue;
    const balance = spread ? clamp01(1 - (sx * sx + sy * sy + sz * sz) / (spread * spread)) : 0;
    // Fade out the step correction on both very flat faces and stronger bends. An abrupt
    // turn in just one edge is already sharp, or too poorly sampled to sharpen reliably.
    const variation = bend / total;
    const shallow = Math.min(1, variation / 0.01, 0.045 / variation);
    const height = (2.6 * balance * cornerHeight + 3.5 * shallow * stepHeight) / total;
    offset[i] =
      strength * clamp01((nearestDot - 0.55) / 0.35) * Math.max(-limit, Math.min(limit, height));
  }
  // Apply together so a later vertex never samples the sharpened position of an earlier one.
  for (let i = 0; i < count; i++) {
    const k = i * 3;
    p[k] += normal[k] * offset[i];
    p[k + 1] += normal[k + 1] * offset[i];
    p[k + 2] += normal[k + 2] * offset[i];
  }
}

/**
 * Skinny triangles left by diagonal flips give a rim a scalloped highlight. Slide each
 * sample toward the centre of its fan, in the tangent plane only. Freeze the centroids
 * first so the result is independent of vertex order. The normal fit follows this step.
 */
function evenSpacing(
  work: WorkingSet,
  position: Float64Array,
  normals: Float64Array,
  limit: number,
) {
  const { count, weight, faceStart, faces } = work;
  const centre = new Float64Array(normals.length);
  faceCentres(work, position, centre);
  for (let v = 0; v < count; v++) {
    if (!weight[v]) continue;
    const from = faceStart[v],
      to = faceStart[v + 1],
      k = 3 * v;
    let dx = 0,
      dy = 0,
      dz = 0,
      x = 0,
      y = 0,
      z = 0;
    for (let j = from; j < to; j++) {
      const f = 3 * faces[j];
      dx += centre[f] - position[k];
      dy += centre[f + 1] - position[k + 1];
      dz += centre[f + 2] - position[k + 2];
      x += normals[f];
      y += normals[f + 1];
      z += normals[f + 2];
    }
    const lengthSq = x * x + y * y + z * z;
    if (!lengthSq) continue;
    const along = (dx * x + dy * y + dz * z) / lengthSq;
    dx -= along * x;
    dy -= along * y;
    dz -= along * z;
    const distance = Math.hypot(dx, dy, dz);
    if (!distance) continue;
    const scale = Math.min(1 / (to - from), limit / distance);
    position[k] += scale * dx;
    position[k + 1] += scale * dy;
    position[k + 2] += scale * dz;
  }
}

/** Moves each weighted vertex toward the planes of its triangles under their filtered normals. */
function fitToNormals(
  work: WorkingSet,
  position: Float64Array,
  normals: Float64Array,
  rounds: number,
) {
  const { count, weight, faceStart, faces } = work;
  if (work.pairs?.kernel?.fit(position, normals, weight, work.corners, faceStart, faces, rounds))
    return;
  const centre = new Float64Array(normals.length);
  for (let round = 0; round < rounds; round++) {
    faceCentres(work, position, centre);
    for (let i = 0; i < count; i++) {
      if (!weight[i]) continue;
      const from = faceStart[i],
        to = faceStart[i + 1];
      const px = position[i * 3],
        py = position[i * 3 + 1],
        pz = position[i * 3 + 2];
      let dx = 0,
        dy = 0,
        dz = 0;
      for (let j = from; j < to; j++) {
        const f = faces[j] * 3;
        const nx = normals[f],
          ny = normals[f + 1],
          nz = normals[f + 2];
        const d = nx * (centre[f] - px) + ny * (centre[f + 1] - py) + nz * (centre[f + 2] - pz);
        dx += nx * d;
        dy += ny * d;
        dz += nz * d;
      }
      const scale = 1 / (to - from);
      position[i * 3] = px + dx * scale;
      position[i * 3 + 1] = py + dy * scale;
      position[i * 3 + 2] = pz + dz * scale;
    }
  }
}

/** One uniform Laplacian step over the set, holding fixed vertices: out = p + factor * (mean - p). */
function laplacian(work: WorkingSet, p: Float64Array, out: Float64Array, factor: number) {
  const { count, fixed, neighbourStart, neighbours } = work;
  for (let i = 0; i < count; i++) {
    const from = neighbourStart[i],
      to = neighbourStart[i + 1];
    const k = i * 3;
    if (fixed[i] || to === from) {
      out[k] = p[k];
      out[k + 1] = p[k + 1];
      out[k + 2] = p[k + 2];
      continue;
    }
    let x = 0,
      y = 0,
      z = 0;
    for (let j = from; j < to; j++) {
      const u = neighbours[j] * 3;
      x += p[u];
      y += p[u + 1];
      z += p[u + 2];
    }
    const inverse = 1 / (to - from);
    out[k] = p[k] + factor * (x * inverse - p[k]);
    out[k + 1] = p[k + 1] + factor * (y * inverse - p[k + 1]);
    out[k + 2] = p[k + 2] + factor * (z * inverse - p[k + 2]);
  }
}

/** Area-weighted vertex normals of the set at `p`, outward. */
function vertexNormals(work: WorkingSet, p: Float64Array) {
  const { count, faceStart, faces } = work;
  const normal = new Float64Array(work.triangle.length * 3);
  const area = new Float64Array(work.triangle.length);
  faceNormals(work, p, normal, area);
  const out = new Float64Array(count * 3);
  for (let i = 0; i < count; i++) {
    let x = 0,
      y = 0,
      z = 0;
    for (let j = faceStart[i]; j < faceStart[i + 1]; j++) {
      const f = faces[j];
      x += area[f] * normal[f * 3];
      y += area[f] * normal[f * 3 + 1];
      z += area[f] * normal[f * 3 + 2];
    }
    const length = Math.sqrt(x * x + y * y + z * z);
    const scale = length > 0 ? 1 / length : 0;
    out[i * 3] = x * scale;
    out[i * 3 + 1] = y * scale;
    out[i * 3 + 2] = z * scale;
  }
  return out;
}

/** The unsharp mask: relief above a Taubin base, averaged, thresholded and added `depth` times. */
function deepen(
  work: WorkingSet,
  position: Float64Array,
  plan: Plan,
  threshold: number,
  progress: (fraction: number) => void,
) {
  const { count, weight, neighbourStart, neighbours } = work;
  const mu = 1 / (plan.pass - 1 / lambda);
  const kernel = depthKernel(work, position, work.fixed, work.pairs?.kernel);
  const base = kernel?.positions ?? position.slice(),
    spare = new Float64Array(kernel ? 0 : position.length);
  for (let round = 0; round < plan.baseRounds; round++) {
    if (kernel) kernel.step(lambda, mu);
    else {
      laplacian(work, base, spare, lambda);
      laplacian(work, spare, base, mu);
    }
    if (round % 16 === 15) progress((0.9 * (round + 1)) / plan.baseRounds);
  }
  const normal = vertexNormals(work, base);
  let relief = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const k = i * 3;
    relief[i] =
      (position[k] - base[k]) * normal[k] +
      (position[k + 1] - base[k + 1]) * normal[k + 1] +
      (position[k + 2] - base[k + 2]) * normal[k + 2];
  }
  let averaged = new Float64Array(count);
  for (let pass = 0; pass < reliefPasses; pass++) {
    for (let i = 0; i < count; i++) {
      let sum = relief[i],
        n = 1;
      for (let j = neighbourStart[i]; j < neighbourStart[i + 1]; j++) {
        sum += relief[neighbours[j]];
        n++;
      }
      averaged[i] = sum / n;
    }
    [relief, averaged] = [averaged, relief];
  }
  const out = position.slice();
  const t2 = threshold * threshold;
  for (let i = 0; i < count; i++) {
    if (!weight[i]) continue;
    const h = relief[i];
    const lift = weight[i] * plan.depth * h * ((h * h) / (h * h + t2));
    const k = i * 3;
    out[k] += lift * normal[k];
    out[k + 1] += lift * normal[k + 1];
    out[k + 2] += lift * normal[k + 2];
  }
  progress(1);
  return out;
}

/**
 * Halves the moves of the corners of each triangle that would turn over or collapse, up to
 * `halvings` times, then returns those still at fault to where they started. Both fits
 * mark the same vertices in `reduced` so they count only once.
 */
function holdFolds(
  work: WorkingSet,
  start: Float64Array,
  position: Float64Array,
  reduced: Uint8Array,
  guardSeams: boolean,
) {
  const { corners, faces, faceStart } = work;
  const n = work.triangle.length;
  // The current filtering pass has already consumed these buffers.
  const scratch = work.pairs?.kernel?.geometry;
  const before = scratch?.normal ?? new Float64Array(n * 3);
  const area = scratch?.area ?? new Float64Array(n);
  faceNormals(work, start, before, area);
  const startArea = area.slice();
  const after = scratch?.centre ?? new Float64Array(n * 3);
  const flagged = new Uint8Array(work.count);
  // After a correction, only incident faces and their fans can change.
  // Bound the retry list and return to a full sweep for widespread folds.
  const limit = Math.min(65536, Math.ceil(n / 4));
  const affected: number[] = [];
  const marked = new Uint8Array(n);
  const fans = new Uint8Array(work.count);
  for (let round = 0; round <= halvings; round++) {
    const subset = round && affected.length < limit ? affected : undefined;
    faceNormals(work, position, after, area, subset);
    flagged.fill(0);
    let any =
      guardSeams && flagNewFolds(work, before, after, flagged, subset ? fans : undefined, round);
    const total = subset?.length ?? n;
    for (let j = 0; j < total; j++) {
      const f = subset ? subset[j] : j;
      const a = corners[f * 3],
        b = corners[f * 3 + 1],
        c = corners[f * 3 + 2];
      if (
        !changed(start, position, a) &&
        !changed(start, position, b) &&
        !changed(start, position, c)
      )
        continue;
      const turned =
        before[f * 3] * after[f * 3] +
          before[f * 3 + 1] * after[f * 3 + 1] +
          before[f * 3 + 2] * after[f * 3 + 2] <=
        0;
      if (!turned && area[f] >= collapse * startArea[f]) continue;
      flagged[a] = flagged[b] = flagged[c] = 1;
      any = true;
    }
    if (!any) return after;
    affected.length = 0;
    for (let i = 0; i < work.count; i++) {
      if (!flagged[i] || !changed(start, position, i)) continue;
      reduced[i] = 1;
      if (round < halvings && affected.length < limit) {
        for (let j = faceStart[i]; j < faceStart[i + 1]; j++) {
          const f = faces[j];
          if (marked[f] === round + 1) continue;
          marked[f] = round + 1;
          affected.push(f);
          if (guardSeams) for (let k = 3 * f; k < 3 * f + 3; k++) fans[corners[k]] = round + 1;
          if (affected.length === limit) break;
        }
      }
      const last = round === halvings;
      for (let a = 0; a < 3; a++) {
        const k = i * 3 + a;
        position[k] = last ? start[k] : start[k] + 0.5 * (position[k] - start[k]);
      }
    }
  }
}

/** Two successive fits can close a narrow groove without turning a single face over.
 * Limit both sides together if their normals would newly turn more than 120 degrees. */
function flagNewFolds(
  work: WorkingSet,
  before: Float64Array,
  after: Float64Array,
  flagged: Uint8Array,
  fans: Uint8Array | undefined,
  round: number,
) {
  const { count, weight, faceStart, faces, corners } = work;
  const opposed = (n: Float64Array, a: number, b: number) =>
    n[a] * n[b] + n[a + 1] * n[b + 1] + n[a + 2] * n[b + 2] < -0.5;
  let any = false;
  for (let v = 0; v < count; v++) {
    if ((fans && fans[v] !== round) || !weight[v]) continue;
    for (let j = faceStart[v]; j < faceStart[v + 1]; j++) {
      const a = faces[j] * 3;
      for (let k = faceStart[v]; k < j; k++) {
        const b = faces[k] * 3;
        if (!opposed(after, a, b) || opposed(before, a, b)) continue;
        for (let c = 0; c < 3; c++) flagged[corners[a + c]] = flagged[corners[b + c]] = 1;
        any = true;
      }
    }
  }
  return any;
}

/**
 * Flips edges between moved vertices where the other diagonal of their two triangles bends the
 * surface less, so an edge that sharpening made crisp runs along triangle edges instead of
 * zigzagging across them. The bending of the five edges a flip changes is each edge's length times
 * the angle between the normals of its two triangles; minimising its sum recovers sharp edges from a
 * triangulation (Dyn, Hormann, Kim and Levin 2001). A flip must keep both triangles facing the way
 * the pair did, keep them well shaped, and not join two vertices already joined. Vertices do not
 * move. Returns changed local triangle IDs in ascending order; `work.corners` and `work.geometry` are
 * updated in place.
 */
function alignEdges(
  work: WorkingSet,
  start: Float64Array,
  p: Float64Array,
  latest?: Float64Array,
): Uint32Array {
  const { corners: tri, geometry, faceStart, faces, weight, neighbourStart } = work;
  const slots = tri.length;
  const next = (s: number) => (s % 3 === 2 ? s - 2 : s + 1);
  const prev = (s: number) => (s % 3 === 0 ? s + 2 : s - 1);
  // For a-b, look up b-a. Walk each fan backwards so the first
  // matching face in its original order wins. Working triangles always
  // have three distinct vertices. Reuse the lookup for flip degrees.
  const lookup = new Int32Array(work.count).fill(-1);
  const opposite = new Int32Array(slots);
  for (let b = 0; b < work.count; b++) {
    const from = faceStart[b],
      to = faceStart[b + 1];
    for (let i = to - 1; i >= from; i--) {
      const t = 3 * faces[i],
        slot = tri[t] === b ? t : tri[t + 1] === b ? t + 1 : t + 2;
      lookup[tri[next(slot)]] = slot;
    }
    for (let i = from; i < to; i++) {
      const t = 3 * faces[i],
        slot = tri[t] === b ? t : tri[t + 1] === b ? t + 1 : t + 2;
      const edge = prev(slot),
        back = lookup[tri[edge]];
      opposite[edge] = back >= 0 && tri[back] === b ? back : -1;
    }
  }
  const degree = lookup;
  for (let i = 0; i < work.count; i++) degree[i] = neighbourStart[i + 1] - neighbourStart[i];
  // A non-manifold edge can have a third slot pointing at a moved face.
  // If any link is one-way, repeat the full scan on every pass.
  let reciprocal = true;
  for (let s = 0; s < slots; s++) {
    const back = opposite[s];
    if (back >= 0 && opposite[back] !== s) {
      reciprocal = false;
      break;
    }
  }
  const moved = (i: number) => weight[i] > 0 && changed(start, p, i);
  const faceCount = slots / 3;
  // The fold check can supply the final normals unless its last round
  // restored positions without a following check.
  const normal = latest ?? new Float64Array(slots);
  if (!latest) faceNormals(work, p, normal, new Float64Array(faceCount));
  const unit = (a: number, b: number, c: number, out: Float64Array) => {
    const ux = p[b * 3] - p[a * 3],
      uy = p[b * 3 + 1] - p[a * 3 + 1],
      uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3],
      vy = p[c * 3 + 1] - p[a * 3 + 1],
      vz = p[c * 3 + 2] - p[a * 3 + 2];
    const x = uy * vz - uz * vy,
      y = uz * vx - ux * vz,
      z = ux * vy - uy * vx;
    const length = Math.sqrt(x * x + y * y + z * z);
    const scale = length > 0 ? work.sign / length : 0;
    out[0] = x * scale;
    out[1] = y * scale;
    out[2] = z * scale;
    return length / 2;
  };
  const length = (a: number, b: number) =>
    Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
  const angle = (x: ArrayLike<number>, i: number, y: ArrayLike<number>, j: number) =>
    Math.acos(Math.max(-1, Math.min(1, x[i] * y[j] + x[i + 1] * y[j + 1] + x[i + 2] * y[j + 2])));
  const quality = (area: number, a: number, b: number, c: number) =>
    (4 * Math.sqrt(3) * area) / (a * a + b * b + c * c);
  /** Whether `c` and `d` are joined, turning around `c` from its slot `from` both ways. */
  const joined = (from: number, d: number) => {
    let s = from;
    do {
      if (tri[next(s)] === d) return true;
      const o = opposite[prev(s)];
      if (o < 0) break;
      s = o;
    } while (s !== from);
    for (s = from; ;) {
      const o = opposite[s];
      if (o < 0) return false;
      s = next(o);
      if (s === from) return false;
      if (tri[next(s)] === d) return true;
    }
  };
  const m1 = new Float64Array(3),
    m2 = new Float64Array(3);
  const flipped = new Uint8Array(faceCount);
  // Flat edges are inactive until relinked. For a sharp edge the cost,
  // degree and connectivity depend on its two faces and their four fans.
  // A flip marks all four through the next round, including slots that
  // were examined earlier in this one. Retain the original visit order.
  const revisit = new Uint8Array(work.count);
  const active = new Uint8Array(slots);
  for (let round = 0; round < flipRounds; round++) {
    let flips = 0;
    const pass = reciprocal ? round : 0;
    for (let s1 = 0; s1 < slots; s1++) {
      if (pass && !active[s1]) continue;
      const s2 = opposite[s1];
      if (s2 < s1) continue;
      const t1 = (s1 / 3) | 0,
        t2 = (s2 / 3) | 0;
      const n1 = t1 * 3,
        n2 = t2 * 3;
      const bend =
        normal[n1] * normal[n2] + normal[n1 + 1] * normal[n2 + 1] + normal[n1 + 2] * normal[n2 + 2];
      if (bend > flipBend) {
        active[s1] = 0;
        continue;
      }
      active[s1] = 1;
      const a = tri[s1],
        b = tri[next(s1)],
        c = tri[prev(s1)],
        d = tri[prev(s2)];
      if (revisit[a] < pass && revisit[b] < pass && revisit[c] < pass && revisit[d] < pass)
        continue;
      if (c === d || degree[a] <= 3 || degree[b] <= 3) continue;
      if (!moved(a) || !moved(b) || !moved(c) || !moved(d)) continue;
      const bc = next(s1),
        ca = prev(s1),
        ad = next(s2),
        db = prev(s2);
      const obc = opposite[bc],
        oca = opposite[ca],
        oad = opposite[ad],
        odb = opposite[db];
      if (obc < 0 || oca < 0 || oad < 0 || odb < 0) continue;
      const area1 = unit(c, a, d, m1),
        area2 = unit(d, b, c, m2);
      // Both new triangles face the way the pair does.
      const sx = normal[n1] + normal[n2],
        sy = normal[n1 + 1] + normal[n2 + 1],
        sz = normal[n1 + 2] + normal[n2 + 2];
      if (m1[0] * sx + m1[1] * sy + m1[2] * sz <= 0 || m2[0] * sx + m2[1] * sy + m2[2] * sz <= 0)
        continue;
      const lab = length(a, b),
        lcd = length(c, d),
        lbc = length(b, c),
        lca = length(c, a),
        lad = length(a, d),
        ldb = length(d, b);
      if (
        quality(area1, lca, lad, lcd) < flipQuality ||
        quality(area2, ldb, lbc, lcd) < flipQuality
      )
        continue;
      const face = (slot: number) => ((slot / 3) | 0) * 3;
      const before =
        lab * angle(normal, n1, normal, n2) +
        lbc * angle(normal, n1, normal, face(obc)) +
        lca * angle(normal, n1, normal, face(oca)) +
        lad * angle(normal, n2, normal, face(oad)) +
        ldb * angle(normal, n2, normal, face(odb));
      const after =
        lcd * angle(m1, 0, m2, 0) +
        lbc * angle(m2, 0, normal, face(obc)) +
        lca * angle(m1, 0, normal, face(oca)) +
        lad * angle(m1, 0, normal, face(oad)) +
        ldb * angle(m2, 0, normal, face(odb));
      if (after >= flipGain * before || joined(prev(s1), d)) continue;
      // t1 becomes (c, a, d) and t2 (d, b, c), each corner keeping a geometry vertex it had.
      const gc = geometry[prev(s1)],
        ga = geometry[s1],
        gb = geometry[s2],
        gd = geometry[prev(s2)];
      tri.set([c, a, d], n1);
      tri.set([d, b, c], n2);
      geometry.set([gc, ga, gd], n1);
      geometry.set([gd, gb, gc], n2);
      const link = (x: number, y: number) => {
        active[x] = active[y] = 1;
        opposite[x] = y;
        opposite[y] = x;
      };
      link(n1, oca);
      link(n1 + 1, oad);
      link(n2, odb);
      link(n2 + 1, obc);
      link(n1 + 2, n2 + 2);
      normal.set(m1, n1);
      normal.set(m2, n2);
      revisit[a] = revisit[b] = revisit[c] = revisit[d] = round + 1;
      degree[a]--;
      degree[b]--;
      degree[c]++;
      degree[d]++;
      flipped[t1] = flipped[t2] = 1;
      flips++;
    }
    if (!flips) break;
  }
  let total = 0;
  for (let f = 0; f < faceCount; f++) total += flipped[f];
  const out = new Uint32Array(total);
  for (let f = 0, i = 0; f < faceCount; f++) if (flipped[f]) out[i++] = f;
  return out;
}
