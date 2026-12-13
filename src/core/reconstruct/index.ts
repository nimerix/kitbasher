import type { ReconstructionSettings } from '../refine-clean-settings';
import type { RefineMesh, RefineTopology } from '../refine-mesh';
import { fair, keepDetail } from './fair';
import { fitForms, restoreForms } from './forms';
import { safePositions } from './guard';
import { fitProfiles } from './profiles';
import { ridges } from './ridges';
import { fitRims, finishRims } from './rims';
import { clamp, measure, scanOf } from './scan';
import { fitSeats, finishSeats } from './seats';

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
  report(0.64);
  const result = fair(fitted, profiles, (f) => report(0.64 + 0.14 * f));
  restoreForms(result, forms);
  keepDetail(
    scan,
    result,
    field,
    profiles,
    forms,
    seats.map((s) => s.rings[s.rings.length - 1].inside),
    clamp(settings.detail),
  );
  finishRims(result, profiles, rims);
  finishSeats(result, seats, profiles);
  report(0.82);
  const guarded = safePositions(scan, result.mesh.position, profiles.pin, free, strength, (f) =>
    report(0.82 + 0.18 * f),
  );
  report(1);
  return guarded;
}
