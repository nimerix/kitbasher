import { fitCircle, principalAxes, type Circle } from '../refine-polyline';
import type { Vec3 } from '../types';
import { normal } from './guard';
import { attachEdges, relaxPatch, surfaceLabels, type Constraint } from './patches';
import type { Profiles } from './profiles';
import { frame } from './radial';
import { along, at, cross, dist, dot, ease, type Field, type Scan } from './scan';

/** A round lip alone is ambiguous. Look for a flat, solid centre on the
 * same sheet, then measure the wall at two depths behind the lip. A hole,
 * a raised design or a taper must not get a new flat face. */
function measureEnd(
  { step: h, mesh: { position: p }, topology: { neighbourStart: start, neighbours: nb } }: Scan,
  { ns }: Field,
  { centre, radius: r, u, v }: Circle,
  path: number[],
) {
  const axis = cross(u, v);
  if (path.reduce((s, i) => s + dot(ns, 3 * i, axis, 0), 0) < 0)
    for (let k = 0; k < 3; k++) axis[k] *= -1;
  const seed = frame({ axis, centre, height: 0 });
  const near = new Set([path[0]]);
  const core: number[] = [];
  let closest = r;
  for (const i of near) {
    if (near.size > 8000) return;
    const d = seed.polar(p, 3 * i).r;
    closest = Math.min(d, closest);
    if (d < 0.66 * r) core.push(i);
    for (let j = start[i]; j < start[i + 1]; j++) {
      const w = nb[j];
      if (near.has(w)) continue;
      const q = seed.polar(p, 3 * w);
      if (q.r <= r + 3.4 * h && q.z >= -11 * h && q.z <= 4 * h) near.add(w);
    }
  }
  if (closest > 2 * h || core.length < 0.38 * (r / h) ** 2) return;
  const {
    mean,
    vectors: [, , n],
  } = principalAxes(core.flatMap((i) => at(p, 3 * i)));
  if (dot(n, 0, axis, 0) < 0) for (let k = 0; k < 3; k++) n[k] *= -1;
  if (dot(n, 0, axis, 0) < 0.98) return;
  let sum = 0;
  for (const i of core) {
    const d = along(p, 3 * i, mean, 0, n, 0) / h;
    if (Math.abs(d) > 1.55 || dot(ns, 3 * i, n, 0) < 0.78) return;
    sum += d * d;
  }
  if (sum > 0.56 ** 2 * core.length) return;
  const plane = frame({ axis: n, centre, height: along(mean, 0, centre, 0, n, 0) });
  const wall: number[] = [];
  const coverage = [new Set<number>(), new Set<number>()];
  for (const i of near) {
    const { x, y, z, r: d } = plane.polar(p, 3 * i);
    if (z < -7.6 * h || z > -3.3 * h || Math.abs(d - r) > 2.65 * h) continue;
    const radial = dot(ns, 3 * i, plane.a, 0) * x + dot(ns, 3 * i, plane.b, 0) * y;
    if (radial < 0.7 || Math.abs(dot(ns, 3 * i, n, 0)) > 0.44) continue;
    for (let k = 0; k < 3; k++) wall.push(p[i * 3 + k] - z * n[k]);
    coverage[Number(-z > 5.4 * h)].add(Math.floor((Math.atan2(y, x) * 8) / Math.PI) & 15);
  }
  if (coverage.some((s) => s.size < 15)) return;
  const circle = fitCircle(wall);
  if (
    !circle ||
    circle.rms > 0.65 * h ||
    Math.abs(circle.radius - r) > 1.4 * h ||
    dist(plane.origin, 0, circle.centre, 0) > 1.55 * h
  )
    return;
  return { near, radius: circle.radius, ...frame({ axis: n, centre: circle.centre, height: 0 }) };
}

function constrain(
  scan: Scan,
  end: NonNullable<ReturnType<typeof measureEnd>>,
  reserved: Set<number>,
) {
  const {
    mesh: { position: p },
    step: h,
    index,
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const { near, radius, polar, origin, axis, a, b } = end;
  const patch = new Set<number>();
  let slope = 0,
    sum = 0;
  for (const i of near) {
    const { r, z } = polar(p, i * 3);
    if (r > radius + 2.35 * h || z < -9.2 * h || z > 3 * h) continue;
    if (r < radius - 3.25 * h && z < -2.6 * h) return;
    if (z < -3.3 * h && z > -7.6 * h) {
      const t = z + 5.45 * h;
      slope += (r - radius) * t;
      sum += t * t;
    }
    patch.add(i);
  }
  if (Math.abs(slope) > 0.15 * sum) return;

  function project(p: Float64Array, i: number, bits: number) {
    const q = polar(p, i);
    const z = bits & 1 ? 0 : q.z;
    const r = bits & 2 ? radius : q.r;
    return [0, 1, 2].map((k) => origin[k] + axis[k] * z + (q.x * a[k] + q.y * b[k]) * r) as Vec3;
  }
  // On a mould seam a wall triangle can be closer to the plane than
  // the cylinder. Let its orientation break the tie before projection.
  const face = new Float64Array(3);
  const labels = surfaceLabels(scan, patch, (mid, t) => {
    const { r, z, x, y } = polar(mid, 0);
    normal(p, index, 3 * t, face, 0);
    const wall = dot(face, 0, a, 0) * x + dot(face, 0, b, 0) * y;
    return z + radius - r + 1.9 * h * (dot(face, 0, axis, 0) - wall) > 0 ? 1 : 2;
  });
  const constraints = new Map<number, Constraint>();
  const edge = new Set<number>();
  for (const i of patch) {
    const bits = labels(i);
    if (!bits) continue;
    const next = project(p, i * 3, bits);
    const gain = ease((polar(p, 3 * i).z / h + 9.2) / 4.7);
    if (!gain || reserved.has(i) || dist(p, 3 * i, next, 0) > 3.3 * h) return;
    if (bits === 3) edge.add(i);
    constraints.set(i, { bits, gain, next });
  }
  // Require a closed rim. Do not manufacture a cut edge across another
  // surface, an open border or a break in the data.
  const first = edge.values().next().value;
  if (first === undefined || edge.size < (3.8 * radius) / h) return;
  const connected = new Set([first]);
  for (const i of connected) {
    let degree = 0;
    for (let j = start[i]; j < start[i + 1]; j++)
      if (edge.has(nb[j])) {
        degree++;
        connected.add(nb[j]);
      }
    if (degree !== 2) return;
  }
  if (connected.size !== edge.size) return;
  for (const [i, { bits }] of constraints) {
    if (!(bits & 1)) continue;
    if (
      start[i + 1] - start[i] !==
      scan.topology.triangleStart[i + 1] - scan.topology.triangleStart[i]
    )
      return;
    for (let j = start[i]; j < start[i + 1]; j++) if (!constraints.has(nb[j])) return;
  }
  return { constraints, project };
}

export function fitRoundEnds(scan: Scan, field: Field, profiles: Profiles, reserved: Set<number>) {
  const { step: h } = scan;
  const ends = [];
  for (const { fit, path } of profiles.arcs) {
    const r = fit.radius / h;
    if (
      r < 7 ||
      r > 30 ||
      fit.rms > Math.min(2 * h, fit.radius / 8) ||
      path.length < r * 3.8 ||
      path.some((i) => reserved.has(i))
    )
      continue;
    if (
      path.reduce((s, i) => s + field.k1[i] * h, 0) < 0.23 * path.length ||
      path.reduce((s, i) => s + profiles.angle[i], 0) < 1.02 * path.length
    )
      continue;
    scan.check();
    const end = measureEnd(scan, field, fit, path);
    if (!end) continue;
    const patch = constrain(scan, end, reserved);
    if (!patch) continue;
    attachEdges(patch.constraints, profiles, reserved);
    ends.push(patch);
  }
  return ends;
}

export function finishRoundEnds(
  scan: Scan,
  ends: ReturnType<typeof fitRoundEnds>,
  transition: Map<number, number>,
) {
  for (const { constraints, project } of ends) {
    relaxPatch(scan, constraints, project, true);
    for (const [v, { gain }] of constraints)
      if (gain < 1) transition.set(v, ease((1 - gain) / 0.64));
  }
}
