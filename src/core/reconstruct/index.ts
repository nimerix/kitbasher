import type { ReconstructionSettings } from '../refine-clean-settings';
import type { RefineMesh, RefineTopology } from '../refine-mesh';
import { fitDomes } from './domes';
import { fair, keepDetail, settleNormals } from './fair';
import { fitFlares, finishFlares } from './flares';
import { fitForms, restoreForms } from './forms';
import { freeform } from './freeform';
import { safePositions } from './guard';
import { fitJunctions } from './junctions';
import { fitPosts } from './posts';
import { fitProfiles } from './profiles';
import { fitRelief, finishRelief } from './relief';
import { fitRibbing } from './ribbing';
import { ridges } from './ridges';
import { fitRims, finishRims } from './rims';
import { clamp, measure, scanOf } from './scan';
import { bridgeSteps } from './seams';
import { fitSeats, finishSeats } from './seats';
import { fitSlots, finishSlots } from './slots';

/** A small detached speck doesn't carry enough samples for a surface fit. */
function holdIslands(free: Uint8Array, { neighbourStart: start, neighbours: nb }: RefineTopology) {
  const seen = new Uint8Array(free.length),
    queue = new Uint32Array(free.length);
  for (let i = 0; i < free.length; i++) {
    if (seen[i] || !free[i]) continue;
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
    if (end < 24) for (let j = 0; j < end; j++) free[queue[j]] = 0;
  }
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
  repairFolds = false,
) {
  const report = (fraction: number) => {
    progress(fraction);
    check();
  };
  report(0);
  holdIslands(free, topology);
  const strength = clamp(settings.strength);
  if (!strength || !free.includes(1) || !(step > 0 && Number.isFinite(step))) {
    report(1);
    return { position: mesh.position, held: 0, creases: new Uint32Array() };
  }
  const scan = scanOf(mesh, topology, step, check);
  const original = measure(scan);
  report(0.06);
  const forms = fitForms(scan, original, (f) => report(0.06 + 0.31 * f));
  report(0.37);
  const fitted = forms.scan;
  const field = forms.forms.length ? measure(fitted) : original;
  const paths = ridges(fitted, field);
  report(0.52);
  const profiles = fitProfiles(fitted, field, paths, settings.bridge);
  report(0.61);
  const rims = settings.bridge ? fitRims(fitted, field, profiles) : [];
  const seats = fitSeats(scan, original, forms, profiles);
  const sockets = seats.map((s) => s.rings[s.rings.length - 1].inside);
  report(0.63);
  const reserved = new Set([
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
  const finishPanels = fitJunctions(fitted, field, forms, profiles, [...reserved]);
  const restoreBends = freeform(scan, original, profiles, forms, reserved);
  const finishSteps = settings.bridge
    ? bridgeSteps(scan, original, paths, profiles, forms.weight, reserved)
    : undefined;
  report(0.68);
  const result = fair(fitted, profiles, (f) => report(0.68 + 0.09 * f));
  restoreForms(result, forms);
  const detail = clamp(settings.detail);
  restoreBends?.(result, detail);
  report(0.78);
  const finishRibbing = fitRibbing(scan, result, profiles.pin, reserved, detail);
  keepDetail(scan, result, field, profiles, forms, sockets, detail);
  finishSteps?.(result);
  report(0.8);
  settleNormals(result, profiles.pin, reserved, forms.weight);
  finishPanels?.(result);
  finishRibbing?.(result.mesh.position);
  finishPosts(result);
  finishRelief(result, relief);
  finishSlots(result, profiles, slots);
  finishRims(result, profiles, rims, reserved);
  finishDomes?.(result);
  finishFlares(result, flares, profiles);
  finishSeats(result, seats, profiles);
  report(0.82);
  const guarded = safePositions(
    scan,
    result.mesh.position,
    profiles.pin,
    free,
    strength,
    (f) => report(0.82 + 0.18 * f),
    repairFolds,
  );
  report(1);
  return guarded;
}
