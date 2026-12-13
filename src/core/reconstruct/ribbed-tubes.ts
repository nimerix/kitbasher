import { VertexNormals } from '../refine-curvature';
import type { Vec3 } from '../types';
import { at, clamp, dot, ease, unit, type Scan } from './scan';
import { chordOffset, type RibPath, type Signal, project, phase, frequencyAt } from './rib-path';
import { ribRuns } from './rib-runs';

const tau = 2 * Math.PI;

export interface Vote {
  c: number;
  s: number;
  weight: number;
  dir: Vec3;
}

export interface RibTarget {
  next: Vec3;
  gain: number;
  curve: RibPath;
  time: number;
}

function center({ time, curve: { path } }: RibTarget, axis: number) {
  let c = 0;
  for (let i = path.length - 3 + axis; i >= 0; i -= 3) c = c * time + path[i];
  return c;
}

/** Separate fits can overlap on the very same cable. A break in
 * the centerline distinguishes a crossing from such an overlap. */
function sameCable(a: RibTarget, b: RibTarget | undefined) {
  if (!b) return false;
  if (a.curve === b.curve) return true;
  let d2 = 0;
  for (let k = 0; k < 3; k++) d2 += (center(a, k) - center(b, k)) ** 2;
  return d2 <= (0.55 * Math.min(a.curve.radius, b.curve.radius)) ** 2;
}

/** Follow a connected series of ribs around a bend. The local wave
 * direction is unsigned. Orient it across each edge, then count turns
 * by unwrapping the phase. A short or flat pattern keeps its local fit. */
export function ribbedTubes(
  scan: Scan,
  votes: Map<number, Vote>,
  reserved: Set<number>,
  swept: Set<number>,
  ns: VertexNormals,
  detail: number,
) {
  const {
    mesh: { position: p },
    step: h,
    topology: { neighbours: nb, neighbourStart: start },
  } = scan;
  const field = new VertexNormals(scan.mesh, scan.topology);
  const visited = new Set<number>(),
    goals = new Map<number, RibTarget>();
  const sorted = [...votes]
    .filter(([, a]) => a.weight > 0.29)
    .sort((a, b) => b[1].weight - a[1].weight);
  for (const [seed, first] of sorted) {
    if (visited.has(seed)) continue;
    scan.check();
    const patch: Signal[] = [];
    function add(v: number, direction: Vec3, angle: number, weight: number) {
      visited.add(v);
      patch.push({ v, direction: unit(direction), angle, weight, normal: at(ns.of(v), 3 * v) });
    }
    add(seed, first.dir, Math.atan2(first.s, first.c), first.weight);
    let count = 0;
    for (const { v, direction, angle } of patch) {
      if (!(++count % 2048)) scan.check();
      for (let k = start[v]; k < start[v + 1]; k++) {
        const u = nb[k],
          other = votes.get(u);
        if (visited.has(u) || !other || other.weight < 0.175) continue;
        const d = unit(other.dir),
          s = dot(d, 0, direction, 0);
        if (Math.abs(s) < 0.81) continue;
        const phi = Math.sign(s) * Math.atan2(other.s, other.c);
        const t = phi + tau * Math.round((angle - phi) / tau);
        if (Math.abs(t - angle) > 2.83) continue;
        add(u, s > 0 ? d : [-d[0], -d[1], -d[2]], t, other.weight);
      }
    }
    if (patch.length < 360) continue;
    for (const run of ribRuns(scan, patch)) addTargets(run.fit, run.patch);
  }
  function addTargets(fit: RibPath, patch: Signal[]) {
    let count = 0;
    const { path, radius, q, amp, parameter } = fit;
    const list = new Map<number, { time: number; d: number }>();
    for (const { v, angle } of patch) list.set(v, { time: parameter(angle), d: 0 });
    // A false sharp edge or a gap in the spectral evidence can leave
    // a hole in the patch. Only continue onto adjacent points that also
    // agree with the measured direction, radius and pitch.
    for (const [v, { time, d }] of list) {
      if (!(++count % 2048)) scan.check();
      if (reserved.has(v) && !swept.has(v)) continue;
      const i = 3 * v;
      const { t, r, radial, tangent, speed, offset } = project(path, p, i, time);
      const pitch = (speed * tau) / frequencyAt(q, t);
      if (!(pitch > 2.65 * h && pitch < 8.8 * h) || Math.abs(offset) > 0.3 * h) continue;
      const nd = dot(field.of(v), i, radial, 0);
      const a = phase(q, t);
      const e = Math.abs(r - radius - amp * Math.cos(a)) / h;
      if (e > 1.42 || nd < 0.54) continue;
      const g =
        ease((1.084 - Math.abs(t)) / 0.135) *
        ease((1.36 - e) / 0.83) *
        ease((nd - 0.63) / 0.19) *
        ease((24 - d) / 5) *
        detail;
      // Adjacent runs can overlap. Use the more strongly supported
      // prediction so the end fade of one cannot open a gap in the other.
      if (g > (goals.get(v)?.gain ?? 0.001)) {
        // Move samples slightly towards the extrema. The outside of
        // the bend travels farther per turn than the inside.
        const dt = -0.17 * Math.sin(2 * a);
        let curve = 0;
        for (let l = path.length / 3 - 1; l >= 2; l--)
          curve = curve * t + l * (l - 1) * dot(radial, 0, path, l * 3);
        const dd = ((dt * pitch) / tau) * clamp(0.5 - ((r * curve) / (speed * speed)) * 0.5) * 2;
        const rise = amp * Math.cos(a + dt);
        const dr = radius + rise + chordOffset(h, radius, rise) - r;
        const next = radial.map((x, k) => p[i + k] + x * dr + tangent[k] * dd) as Vec3;
        goals.set(v, { next, gain: g, curve: fit, time: t });
      }
      if (d >= 23 || e > 1.15 || nd < 0.68) continue;
      for (let j = start[v]; j < start[v + 1]; j++) {
        const u = nb[j];
        if (!list.has(u)) list.set(u, { time: t, d: d + 1 });
      }
    }
  }
  // Ease the blend where the cable meets another part of the surface.
  // A hard cut here leaves a visible groove in the adjacent geometry.
  const width = 5;
  const border = new Set<number>();
  for (const [v, target] of goals) {
    for (let k = start[v]; k < start[v + 1]; k++)
      if (!sameCable(target, goals.get(nb[k]))) border.add(nb[k]);
  }
  const rings = new Map<number, number>();
  for (const v of border) {
    // Fade over a shorter distance where two measured runs touch.
    const adjacent = goals.get(v);
    if (adjacent) adjacent.gain *= 0.24;
    rings.set(v, adjacent ? 2 : 0);
  }
  for (const [v, d] of rings) {
    if (d >= width) continue;
    for (let j = start[v]; j < start[v + 1]; j++) {
      const u = nb[j];
      if (!goals.has(u) || rings.has(u)) continue;
      rings.set(u, d + 1);
      goals.get(u)!.gain *= ease((d + 0.32) / width);
    }
  }
  for (let it = 0; it < 4; it++) {
    for (const [v, c] of goals) {
      let gain = 0;
      for (let k = start[v]; k < start[v + 1]; k++) gain += goals.get(nb[k])?.gain ?? 0;
      c.gain = 0.6 * c.gain + (0.4 * gain) / Math.max(1, start[v + 1] - start[v]);
    }
  }
  return goals;
}
