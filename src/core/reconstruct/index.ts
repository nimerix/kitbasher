import { fitTint, type ReconstructionSettings } from '../refine-clean-settings';
import type { RefineMesh, RefineTopology } from '../refine-mesh';
import { fitCollars } from './collars';
import { fitDomes } from './domes';
import { fair, keepDetail, retainRecesses, settleNormals, settlePatchBorders } from './fair';
import { fitFlares, finishFlares } from './flares';
import { fitForms, restoreForms, yieldToEdges } from './forms';
import { fittingFrame } from './frame';
import { freeform } from './freeform';
import { safePositions } from './guard';
import { settleJoins } from './joins';
import { fitJunctions } from './junctions';
import { fitPosts } from './posts';
import type { ReconstructionPreview } from '../refine-worker-preview';
import { fitProfiles, releaseFragments } from './profiles';
import { fitRelief, finishRelief } from './relief';
import { fitRibbing } from './ribbing';
import { ridges } from './ridges';
import { fitRims, finishRims } from './rims';
import { fitRoundEnds, finishRoundEnds } from './round-ends';
import { sampleRibs, spaceRibs } from './sample-ribs';
import { clamp, dist2, ease, measure, rings, scanOf, withPositions, type Scan } from './scan';
import { bridgeSteps } from './seams';
import { fitSeats, finishSeats } from './seats';
import { fitSlots, finishSlots } from './slots';
import { replaceStroke } from './stroke';
import { fitSweeps } from './sweeps';

/** A small island doesn't carry enough samples for a fit. For a whole-part
 * preview also identify detached fragments spanning at most two samples.
 * Include folded or degenerate faces even if no vertex is free to move.
 * Leave every face in the preview so paint and picks retain their IDs. */
function holdIslands(
  free: Uint8Array,
  { neighbourStart: start, neighbours: nb, triangleStart, trianglesOf }: RefineTopology,
  mesh: RefineMesh,
  step: number,
  weights?: Float32Array,
) {
  const seen = new Uint8Array(free.length),
    queue = new Uint32Array(free.length);
  const size = Math.min(2 * step, 0.15);
  const triangles: number[] = [];
  let count = 0,
    hasSurface = false;
  for (let i = 0; i < free.length; i++) {
    if (seen[i] || (!free[i] && !size)) continue;
    seen[i] = 1;
    queue[0] = i;
    let end = 1;
    for (let j = 0; j < end; j++) {
      const v = queue[j];
      for (let k = start[v]; k < start[v + 1]; k++) {
        const u = nb[k];
        if (!seen[u]) {
          seen[u] = 1;
          queue[end++] = u;
        }
      }
    }
    if (end >= 24) {
      hasSurface = true;
      continue;
    }
    for (let j = 0; j < end; j++) free[queue[j]] = 0;
    if (!size) continue;
    const faces = new Set<number>();
    let small = true;
    for (let j = 0; j < end && small; j++) {
      const v = queue[j];
      if (weights && !weights[v]) {
        small = false;
        break;
      }
      for (let k = 0; k < j; k++) {
        if (dist2(mesh.position, 3 * v, mesh.position, 3 * queue[k]) > size * size) {
          small = false;
          break;
        }
      }
      for (let k = triangleStart[v]; k < triangleStart[v + 1] && faces.size <= 32; k++)
        faces.add(trianglesOf[k]);
    }
    if (!small || !faces.size || faces.size > 32) continue;
    triangles.push(...faces);
    count++;
  }
  if (hasSurface && count) return { count, triangles: Uint32Array.from(triangles).sort() };
}

/** An unpainted vertex blends in from the outside strength. The default
 * zero outside is handled by the same fixed border as every other clean. */
function strengths(scan: Scan, inside: number, outside: number, paint?: Uint8Array) {
  if (!paint || inside === outside) return inside;
  if (!inside) return outside;
  const border: number[] = [];
  for (let v = 0; v < paint.length; v++) if (!paint[v]) border.push(v);
  const depth = rings(scan, border, 5);
  return Float32Array.from(depth, (d) => outside + (inside - outside) * ease(d / 5));
}

/** Mark actual fitted patches, omitting triangles outside the area that
 * moved. The overlay uses the original triangle numbers, never mesh colors. */
function fittedFaces(scan: Scan, position: Float64Array, label: Uint8Array) {
  const { mesh, index } = scan;
  const faces = new Uint8Array(mesh.triangleCount);
  let any = false;
  for (let v = 0; v < label.length; v++) {
    const i = 3 * v,
      p = mesh.position;
    if (p[i] === position[i] && p[i + 1] === position[i + 1] && p[i + 2] === position[i + 2])
      label[v] = 0;
  }
  for (let t = 0; t < faces.length; t++) {
    const a = label[index[3 * t]],
      b = label[index[3 * t + 1]],
      c = label[index[3 * t + 2]];
    if (!a || !b || !c) continue;
    // A boundary ring belongs to the inner surface. Use the outer label
    // for the entire strip beside it. Voting by corner would alternate the
    // two colours on the diagonals all the way around a circular edge.
    faces[t] = Math.max(a, b, c);
    any = true;
  }
  return any ? faces : undefined;
}

/** Fit from the complete part so a brush stroke can use evidence from both
 * sides of a defect. Only publish motion inside the editable mask. The
 * original mesh and its vertex, colour and triangle identities stay intact. */
export function reconstruct(
  mesh: RefineMesh,
  topology: RefineTopology,
  step: number,
  free: Uint8Array,
  settings: ReconstructionSettings,
  progress: (fraction: number) => void,
  check: () => void,
  {
    preview,
    repairFolds,
    paint,
    wholePart,
    weights,
  }: {
    preview?: ReconstructionPreview;
    repairFolds?: boolean;
    paint?: Uint8Array;
    wholePart: boolean;
    weights?: Float32Array;
  },
) {
  const report = (fraction: number) => {
    progress(fraction);
    check();
  };
  report(0);
  const specks = holdIslands(free, topology, mesh, wholePart ? step : 0, weights);
  const strength = clamp(settings.strength),
    outside = paint ? clamp(settings.outside) : 0;
  const unchanged = () => {
    report(1);
    return {
      position: mesh.position,
      held: 0,
      creases: new Uint32Array(),
      fits: undefined,
      specks: undefined,
      subdivision: undefined,
    };
  };
  if (
    (!strength && !outside) ||
    !free.includes(1) ||
    (weights && !weights.some((w) => w > 0)) ||
    !(step > 0 && Number.isFinite(step))
  )
    return unchanged();
  const world = scanOf(mesh, topology, step, check);
  function finish(
    position: Float64Array,
    pin: Float32Array,
    label: Uint8Array,
    ribs?: Parameters<typeof sampleRibs>[2],
  ) {
    // Exclusion has its own physical falloff. Leave the hard boundary
    // guard for actual open borders, existing creases and folded faces.
    const amount = weights
      ? weights.map((w) => w * strength)
      : strengths(world, strength, outside, paint);
    const guarded = safePositions(
      world,
      position,
      pin,
      free,
      amount,
      (f) => report(0.82 + (ribs?.size ? 0.09 : 0.18) * f),
      repairFolds,
    );
    const fits = fittedFaces(world, guarded.position, label);
    const subdivision = ribs?.size
      ? sampleRibs(
          world,
          guarded,
          ribs,
          free,
          strength,
          fits,
          (f) => report(0.91 + 0.09 * f),
          weights,
        )
      : undefined;
    report(1);
    return { ...guarded, fits, specks, subdivision };
  }
  if (preview?.fit) {
    const { position, pin, label } = preview.fit;
    report(0.82);
    return finish(position, pin, label.slice());
  }
  const frame = fittingFrame(world);
  const source = frame?.scan ?? world;
  const rebuild = settings.heal && !wholePart && strength > 0;
  const stroke = rebuild
    ? replaceStroke(source, paint ?? free, (f) => report(f * (outside ? 0.05 : 0.78)))
    : undefined;
  // A local replacement needs no whole-part detection. Only move samples
  // supported by the surrounding surface, including at the ends of a stroke.
  if (rebuild && !outside) {
    if (!stroke) return unchanged();
    const editable = new Uint8Array(mesh.weldedCount);
    const label = new Uint8Array(mesh.weldedCount);
    for (const v of stroke.region) {
      editable[v] = free[v];
      label[v] = fitTint.seam;
    }
    frame?.toWorld(stroke.position);
    const guarded = safePositions(
      world,
      stroke.position,
      new Float32Array(mesh.weldedCount),
      editable,
      strength,
      (f) => report(0.78 + 0.22 * f),
      repairFolds,
      'fitted',
    );
    const fits = fittedFaces(world, guarded.position, label);
    report(1);
    return { ...guarded, fits, specks: undefined, subdivision: undefined };
  }
  // With an outside strength, detect the full curves on the repaired
  // sheet. Blend and check the result against the actual input only once.
  const scan = stroke ? withPositions(source, stroke.position) : source;
  const original = measure(scan);
  report(0.06);
  const forms = fitForms(scan, original, (f) => report(0.06 + 0.31 * f));
  report(0.37);
  const sweeps = fitSweeps(scan, original, forms);
  const fitted = forms.scan;
  const field = forms.forms.length ? measure(fitted) : original;
  const paths = ridges(fitted, field);
  report(0.52);
  const profiles = fitProfiles(fitted, field, paths, settings.bridge);
  for (const v of sweeps.vertices) profiles.pin[v] = 0;
  report(0.61);
  const rims = settings.bridge ? fitRims(fitted, field, profiles) : [];
  const seats = fitSeats(scan, original, forms, profiles);
  const sockets = seats.map((s) => s.rings[s.rings.length - 1].inside);
  report(0.63);
  const reserved = new Set([
    ...sweeps.vertices,
    ...rims.flatMap((rim) => [...rim.boundary, ...rim.face.keys()]),
    ...sockets.flatMap((inside) => [...inside]),
  ]);
  const slots = fitSlots(fitted, field, profiles, reserved);
  report(0.645);
  const relief = fitRelief(scan, original, profiles, reserved);
  const flares = settings.bridge ? fitFlares(scan, original, seats, profiles, reserved) : [];
  const finishDomes = settings.bridge
    ? fitDomes(scan, original, forms, profiles, reserved)
    : undefined;
  const finishPosts = fitPosts(scan, original, profiles, reserved);
  report(0.65);
  const collars = fitCollars(scan, original, profiles, reserved);
  const ends = fitRoundEnds(scan, original, profiles, reserved);
  releaseFragments(scan, profiles, reserved);
  const restoreBends = freeform(scan, original, profiles, forms, reserved);
  const finishPanels = fitJunctions(fitted, field, forms, profiles, [...reserved]);
  const finishSteps = settings.bridge
    ? bridgeSteps(scan, original, paths, profiles, forms.weight, reserved)
    : undefined;
  report(0.68);
  yieldToEdges(forms, profiles, [
    ...seats.flatMap((seat) => seat.rings.map((ring) => ring.chain)),
    ...flares.map((flare) => flare.path),
  ]);
  const result = fair(fitted, profiles, (f) => report(0.68 + 0.09 * f));
  restoreForms(result, forms);
  const detail = clamp(settings.detail);
  restoreBends?.(result, detail);
  report(0.78);
  const ribbing = fitRibbing(scan, result, profiles.pin, reserved, detail, sweeps.vertices);
  const ribs = settings.subdivide && wholePart ? ribbing?.tubes : undefined;
  if (ribs?.size) spaceRibs(scan, ribs, detail);
  keepDetail(scan, result, field, profiles, forms, sockets, detail);
  const steps = finishSteps?.(result);
  report(0.8);
  settleNormals(result, profiles.pin, reserved, forms.weight);
  sweeps.finish(result, detail);
  finishPanels?.(result);
  ribbing?.finish(result.mesh.position);
  const transition = finishPosts(result);
  collars.finish(result);
  finishRoundEnds(result, ends, transition);
  finishRelief(result, relief);
  finishSlots(result, profiles, slots);
  finishRims(result, profiles, rims, reserved);
  finishDomes?.(result);
  finishFlares(result, flares, profiles);
  finishSeats(result, seats, profiles);
  report(0.82);
  const mobility = Float32Array.from(forms.weight, (w) => ease((0.63 - w) / 0.43));
  for (const v of reserved) mobility[v] = transition.get(v) ?? 0;
  for (const [v, { gain }] of ribbing?.tubes ?? []) mobility[v] *= ease((0.33 - gain) / 0.33);
  settlePatchBorders(result, profiles.pin, mobility, transition);
  settleJoins(scan, result.mesh.position, profiles.pin, mobility);
  retainRecesses(scan, result, original, detail, reserved);
  frame?.toWorld(result.mesh.position);
  const label = new Uint8Array(mesh.weldedCount);
  for (let v = 0; v < label.length; v++) {
    if (forms.weight[v] < 0.5) continue;
    const shape = forms.forms[forms.assigned[v]].shape;
    label[v] =
      shape.kind === 'cylinder'
        ? fitTint.cylinder
        : shape.radius > 0
          ? fitTint.ball
          : fitTint.socket;
  }
  for (const v of reserved) label[v] = fitTint.relief;
  for (const v of sweeps.vertices) label[v] = fitTint.cylinder;
  for (const v of ribbing?.vertices ?? []) label[v] = fitTint.cylinder;
  for (const v of collars.vertices) label[v] = fitTint.cylinder;
  for (const end of ends) for (const v of end.constraints.keys()) label[v] = fitTint.cylinder;
  for (const { outer } of slots) for (const v of outer.inside) label[v] = fitTint.slot;
  for (const rim of rims) {
    for (const v of rim.face.keys()) label[v] = fitTint.rim;
    for (const v of rim.boundary) label[v] = fitTint.rim;
  }
  for (const layer of flares) {
    for (const v of layer.inside) label[v] = fitTint.bevel;
    for (const v of layer.path) label[v] = fitTint.bevel;
  }
  for (const inside of sockets) for (const v of inside) label[v] = fitTint.socket;
  if (steps) for (const v of steps) label[v] = fitTint.seam;
  if (stroke) for (const v of stroke.region) label[v] = fitTint.seam;
  const position = result.mesh.position,
    pin = profiles.pin;
  if (preview) preview.fit = { position, pin, label: label.slice() };
  return finish(position, pin, label, ribs);
}
