import { divide } from '../refine-cut';
import {
  addGeometryVertex,
  addTriangle,
  addWeldedVertex,
  buildTopology,
  cloneRefineMesh,
  setTriangle,
  trimRefineMesh,
  type RefineMesh,
} from '../refine-mesh';
import type { Vec3 } from '../types';
import { fittingFrame } from './frame';
import { safePositions } from './guard';
import { chordOffset, phase, project } from './rib-path';
import type { RibTarget } from './ribbed-tubes';
import { at, dist, dist2, ease, next, scanOf, withPositions, type Scan } from './scan';

/** Even out pinched triangles before dividing them. Slide the samples
 * along the tube and reproject to its measured pitch on each pass.
 * Leave the junction with the rest of the scan alone. */
export function spaceRibs(scan: Scan, tubes: Map<number, RibTarget>, detail: number) {
  const {
    step: h,
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const initial = new Map([...tubes].map(([v, target]) => [v, target.next.slice()]));
  for (let it = 0; it < 2; it++) {
    scan.check();
    for (const [v, target] of tubes) {
      const { next: p, curve, gain } = target;
      const weight = ease((gain / detail - 0.42) / 0.48);
      if (!weight) continue;
      const origin = initial.get(v)!;
      const mean = [0, 0, 0];
      let count = 0;
      for (let k = start[v]; k < start[v + 1]; k++) {
        const adjacent = tubes.get(nb[k]);
        if (adjacent?.curve !== curve) {
          count = 0;
          break;
        }
        for (let a = 0; a < 3; a++) mean[a] += adjacent.next[a];
        count++;
      }
      if (!count) continue;
      const q = p.map((x, k) => x + 0.36 * weight * (mean[k] / count - x));
      const d = dist(q, 0, origin, 0);
      if (d > 0.68 * h)
        for (let k = 0; k < 3; k++) q[k] = origin[k] + ((q[k] - origin[k]) * 0.68 * h) / d;
      const { t, radial, r } = project(curve.path, q, 0, target.time);
      const rise = curve.amp * Math.cos(phase(curve.q, t));
      const goal = curve.radius + rise + chordOffset(h, curve.radius, rise);
      for (let k = 0; k < 3; k++) p[k] = q[k] + radial[k] * (goal - r);
      target.time = t;
    }
  }
}

interface Sample {
  gain: number;
  time: number;
  angle: number;
  update: Vec3;
  error: Vec3;
  curve: RibTarget['curve'];
}

/** A triangle with vertices on a rib can still flatten the crest. Measure
 * the curve at the midpoint and subtract the linearly interpolated errors
 * of the two ends. This adds only the missing bend, even at a partial fit
 * or where the tube fades into a larger surface. */
function corrections(
  scan: Scan,
  tubes: Map<number, RibTarget>,
  free: Uint8Array,
  strength: number,
  weights?: Float32Array,
) {
  const {
    mesh: { position: p },
    step: h,
    index,
    opposite,
  } = scan;
  const samples = new Map<number, Sample>();
  for (const [v, target] of tubes) {
    const weight = weights?.[v] ?? 1;
    if (!free[v] || !weight || target.gain < 0.24) continue;
    const { curve } = target,
      { path, q, radius, amp } = curve;
    const { t, r, radial, offset } = project(path, p, 3 * v, target.time);
    const angle = phase(q, t);
    const rise = amp * Math.cos(angle);
    const error = radius + rise - r;
    if (Math.abs(offset) > 0.2 * h || Math.abs(error) > 0.48 * h) continue;
    const gain = strength * weight * target.gain * ease((target.gain - 0.24) / 0.51);
    // Half-length chords need a quarter of the compensation for
    // interpolation error in the original rib fit.
    const shift = -0.75 * chordOffset(h, radius, rise);
    samples.set(v, {
      gain,
      time: t,
      angle,
      curve,
      update: radial.map((d) => d * shift * gain) as Vec3,
      error: radial.map((d) => d * error) as Vec3,
    });
  }
  const edges = new Map<number, Vec3>();
  for (const [v, a] of samples) {
    const { trianglesOf, triangleStart } = scan.topology;
    for (let j = triangleStart[v]; j < triangleStart[v + 1]; j++) {
      const i = trianglesOf[j] * 3;
      const e = index[i] === v ? i : index[i + 1] === v ? i + 1 : i + 2;
      const back = opposite[e];
      if (back <= e || opposite[back] !== e) continue;
      const u = index[next(e)],
        b = samples.get(u);
      if (!b || b.curve !== a.curve || Math.abs(a.angle - b.angle) > 2.9) continue;
      const weight = Math.min(a.gain, b.gain);
      if (weight < 0.045) continue;
      const d2 = dist2(p, 3 * v, p, 3 * u);
      if (d2 < Math.max(0.15 * h, 4 * scan.mesh.clearance) ** 2 || d2 > (2.25 * h) ** 2) continue;
      const { path, q, radius, amp } = a.curve;
      const mid = at(p, 3 * v).map((x, k) => (x + p[3 * u + k]) / 2);
      const { t, r, radial } = project(path, mid, 0, (a.time + b.time) / 2);
      const lift = radius + amp * Math.cos(phase(q, t)) - r;
      const move = radial.map(
        (x, k) =>
          weight * (lift * x - (a.error[k] + b.error[k]) / 2) + (a.update[k] + b.update[k]) / 2,
      ) as Vec3;
      if (dist2(move, 0, [0, 0, 0], 0) < 0.25 * d2) edges.set(e, move);
    }
  }
  return { samples, edges };
}

/** A welded midpoint can have two different colours at a colour seam.
 * Share the geometry vertex only when the original edge shares both ends. */
function midpoint(mesh: RefineMesh, e: number, welded: number) {
  const a = mesh.corners[e],
    b = mesh.corners[next(e)],
    n = mesh.colorSize;
  const color =
    mesh.color &&
    Array.from({ length: n }, (_, k) => (mesh.color![a * n + k] + mesh.color![b * n + k]) / 2);
  return addGeometryVertex(mesh, welded, color ?? undefined);
}

export function sampleRibs(
  world: Scan,
  guarded: ReturnType<typeof safePositions>,
  tubes: Map<number, RibTarget>,
  free: Uint8Array,
  strength: number,
  fits: Uint8Array | undefined,
  report: (fraction: number) => void,
  weights?: Float32Array,
) {
  if (!tubes.size || strength < 0.2 || guarded.position === world.mesh.position) return;
  const part = withPositions(world, guarded.position),
    frame = fittingFrame(part);
  const { samples, edges } = corrections(frame?.scan ?? part, tubes, free, strength, weights);
  if (!edges.size) return;
  const mesh = cloneRefineMesh(part.mesh, true);
  for (let i = 0; i < mesh.weldedCount; i++)
    if (dist2(guarded.position, 3 * i, world.mesh.position, 3 * i) > 0) mesh.touched[i] = 1;
  for (const v of guarded.creases) mesh.crease[v] = 1;
  const { opposite, index } = world;
  const updates = new Map<number, Vec3>(),
    cuts = new Map<number, number>(),
    affected = new Set<number>();
  for (const [e, move] of edges) {
    const a = index[e],
      b = index[next(e)],
      back = opposite[e],
      p = mesh.position;
    const welded = addWeldedVertex(
      mesh,
      (p[3 * a] + p[3 * b]) / 2,
      (p[3 * a + 1] + p[3 * b + 1]) / 2,
      (p[3 * a + 2] + p[3 * b + 2]) / 2,
    );
    const share =
      mesh.corners[e] === mesh.corners[next(back)] && mesh.corners[next(e)] === mesh.corners[back];
    const g = midpoint(mesh, e, welded);
    cuts.set(e, g);
    cuts.set(back, share ? g : midpoint(mesh, back, welded));
    affected.add(Math.floor(e / 3));
    affected.add(Math.floor(back / 3));
    updates.set(a, samples.get(a)!.update);
    updates.set(b, samples.get(b)!.update);
    updates.set(welded, move);
  }
  const split: number[] = [];
  for (const t of affected) {
    const row = [0, 1, 2].map((k) => mesh.corners[3 * t + k]);
    const cut: number[] = [];
    for (let k = 0; k < 3; k++) {
      const v = cuts.get(3 * t + k);
      if (v !== undefined) {
        row[3 + k] = v;
        cut.push(k);
      }
    }
    const distance = (a: number, b: number) =>
      dist2(mesh.position, 3 * mesh.weldOf[row[a]], mesh.position, 3 * mesh.weldOf[row[b]]);
    const children = divide(cut, distance);
    for (let j = 0; j < children.length; j++) {
      const [a, b, c] = children[j].map((k) => row[k]);
      if (!j) setTriangle(mesh, t, a, b, c);
      else split.push(addTriangle(mesh, a, b, c), t);
    }
  }
  report(0.13);
  const refined = trimRefineMesh(mesh),
    topology = buildTopology(refined);
  const scan = scanOf(refined, topology, world.step, world.check);
  const editable = new Uint8Array(refined.weldedCount),
    proposal = refined.position.slice();
  for (const [v, d] of updates) {
    const shift = frame?.worldOffset(d) ?? d;
    for (let k = 0; k < 3; k++) proposal[3 * v + k] += shift[k];
    editable[v] = 1;
  }
  report(0.35);
  // Every source midpoint is on its old edge. Check the proposed shape
  // against this conforming subdivision before publishing a single cut.
  const safe = safePositions(
    scan,
    proposal,
    new Float32Array(editable.length),
    editable,
    1,
    (f) => report(0.35 + 0.65 * f),
    false,
    'fitted',
  );
  if (safe.position === refined.position) return;
  refined.position = safe.position;
  for (const v of updates.keys()) refined.touched[v] = 1;
  const labels = fits && new Uint8Array(refined.triangleCount);
  if (labels && fits) {
    labels.set(fits);
    for (let j = 0; j < split.length; j += 2) labels[split[j]] = fits[split[j + 1]];
  }
  return {
    mesh: refined,
    topology,
    split: Uint32Array.from(split),
    fits: labels,
    held: guarded.held + safe.held,
  };
}
