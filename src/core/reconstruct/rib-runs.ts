import { dot, type Scan } from './scan';
import { fitRibPath, phase, project, type RibPath, type Signal } from './rib-path';

const tau = 2 * Math.PI;

/** Nearby cables can share the same direction and pitch for a few
 * turns. Start a run only where several overlapping windows agree,
 * then assign the weaker votes by distance along the mesh. */
function splitRuns(scan: Scan, patch: Signal[]) {
  const { neighbourStart: start, neighbours: nb } = scan.topology;
  const seeds = new Map(patch.filter((x) => x.weight >= 2.25).map((x) => [x.v, x]));
  const groups: Signal[][] = [];
  for (const a of seeds.values()) {
    scan.check();
    seeds.delete(a.v);
    const group = [a];
    for (const { v, angle, direction } of group) {
      for (let k = start[v]; k < start[v + 1]; k++) {
        const u = seeds.get(nb[k]);
        if (!u || Math.abs(u.angle - angle) > 2.83 || dot(direction, 0, u.direction, 0) < 0.87)
          continue;
        seeds.delete(u.v);
        group.push(u);
      }
    }
    if (group.length >= 110) groups.push(group);
  }
  groups.sort((a, b) => b.length - a.length);
  if (groups.length < 2) return;
  const members = new Set(patch.map((x) => x.v));
  const labels = new Map<number, number>();
  groups.forEach((group, i) => {
    for (const x of group) labels.set(x.v, i);
    group.length = 0;
  });
  for (const [v, i] of labels) {
    for (let k = start[v]; k < start[v + 1]; k++) {
      const u = nb[k];
      if (members.has(u) && !labels.has(u)) labels.set(u, i);
    }
  }
  for (const x of patch) groups[labels.get(x.v)!].push(x);
  return groups;
}

/** A weak interval may also split a single cable. Check the predicted
 * section and travel direction across the break. An intervening branch
 * can have advanced the count of turns by a whole number of cycles. */
function continuation(scan: Scan, fit: RibPath, run: Signal[]) {
  const {
    mesh: { position: p },
    step: h,
  } = scan;
  const shifts = [];
  for (const { v, angle, direction, normal } of run) {
    const { t, radial, tangent, r, offset } = project(fit.path, p, 3 * v, fit.parameter(angle));
    if (
      Math.abs(r - fit.radius) < 1.4 * h &&
      Math.abs(offset) < 2 * h &&
      dot(normal, 0, radial, 0) > 0.7 &&
      dot(tangent, 0, direction, 0) > 0.78
    )
      shifts.push((phase(fit.q, t) - angle) / tau);
  }
  if (shifts.length < run.length * 0.35) return;
  shifts.sort((a, b) => a - b);
  return tau * Math.round(shifts[Math.floor(shifts.length / 2)]);
}

interface Run {
  fit: RibPath;
  patch: Signal[];
}

/** Only consider a second explanation for an ambiguous fit. A short
 * side run needs both stronger internal evidence and a similar section. */
export function ribRuns(scan: Scan, patch: Signal[]): Run[] {
  const fit = fitRibPath(scan, patch);
  const original = fit ? [{ fit, patch }] : [];
  if (fit && fit.support >= 0.78) return original;
  const groups = splitRuns(scan, patch);
  if (!groups) return original;
  const [main, ...others] = groups;
  const seed = fitRibPath(scan, main);
  if (!seed || seed.support < 0.72) return original;
  const separate = [];
  const joined = main.slice();
  for (const group of others) {
    scan.check();
    const shift = continuation(scan, seed, group);
    if (shift === undefined) separate.push(group);
    else for (const x of group) joined.push({ ...x, angle: x.angle + shift });
  }
  const primary = joined.length === main.length ? seed : fitRibPath(scan, joined);
  if (!primary || primary.support < 0.72) return original;
  const runs = [{ fit: primary, patch: joined }];
  for (const group of separate) {
    if (group.length < 360) continue;
    const side = fitRibPath(scan, group, true);
    if (
      side &&
      side.support > 0.78 &&
      Math.abs(side.radius / primary.radius - 1) < 0.22 &&
      Math.abs(side.amp / primary.amp - 1) < 0.45
    )
      runs.push({ fit: side, patch: group });
  }
  const supported = runs.reduce((sum, run) => sum + run.patch.length * run.fit.support, 0);
  // The solver samples long runs at a stride. When the counts agree
  // within one sample, prefer the fit with fewer unrelated observations.
  return supported + (fit?.stride ?? 0) >= (fit?.support ?? 0.55) * patch.length ? runs : original;
}
