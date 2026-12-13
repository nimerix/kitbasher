import { principalAxes } from '../refine-polyline';
import type { Vec3 } from '../types';
import type { Forms } from './forms';
import { shortcuts, type Profiles } from './profiles';
import { along, at, cross, dist, dot, next, unit, type Field, type Scan } from './scan';

interface Ring {
  radius: number;
  chain: number[];
  inside: Set<number>;
}
interface Seat {
  centre: Vec3;
  axis: Vec3;
  height: number;
  radius: number;
  rings: Ring[];
}

const sectors = 36;
const quantile = (values: number[], fraction = 0.5) =>
  values.sort((a, b) => a - b)[Math.floor(values.length * fraction)];

/** Find a closed contour on existing mesh edges. Classify faces in a tilted
 * cross section through the rounding, then walk the boundary of that set.
 * Test containment again on the final chain after shortcutting tiny triangles. */
function contour(
  scan: Scan,
  vertices: number[],
  pole: number,
  depth: Int32Array,
  radial: Float64Array,
  axial: Float64Array,
  radius: number,
  seatRadius: number,
  height: number,
  inner: boolean,
): Ring | null {
  const {
    step: h,
    index,
    opposite,
    topology: { triangleStart, trianglesOf, neighbourStart: start, neighbours: nb },
  } = scan;
  const side = (v: number) => radial[v] - radius + (axial[v] - height) * (inner ? 0.82 : 0.62);
  const faces = new Set<number>();
  for (const v of vertices) {
    if (radial[v] > radius + h * 6 || axial[v] > height + h * 4) continue;
    for (let k = triangleStart[v]; k < triangleStart[v + 1]; k++) {
      const t = trianglesOf[k],
        i = 3 * t;
      if (depth[index[i]] < 0 || depth[index[i + 1]] < 0 || depth[index[i + 2]] < 0) continue;
      if (side(index[i]) + side(index[i + 1]) + side(index[i + 2]) < 0) faces.add(t);
    }
  }
  const links = new Map<number, number>();
  for (const t of faces) {
    for (let e = 3 * t; e < 3 * t + 3; e++) {
      if (opposite[e] < 0 || faces.has(Math.floor(opposite[e] / 3))) continue;
      const v = index[e];
      if (Math.hypot(radial[v] - radius, axial[v] - height) < h * 3.5) links.set(v, index[next(e)]);
    }
  }
  let boundary: number[] = [];
  for (const v of links.keys()) {
    const path: number[] = [];
    let j = v;
    while (links.has(j)) {
      path.push(j);
      const prev = j;
      j = links.get(j)!;
      links.delete(prev);
    }
    if (j === v && path.length > boundary.length) boundary = path;
  }
  const chain = shortcuts(scan, boundary, true);
  if (chain.length < 16) return null;
  // A disconnected mark on the rim or a path with a leak cannot enclose the pole.
  const inside = new Set(chain),
    queue = [pole];
  inside.add(pole);
  for (let j = 0; j < queue.length; j++) {
    const v = queue[j];
    for (let k = start[v]; k < start[v + 1]; k++) {
      const u = nb[k];
      if (inside.has(u)) continue;
      if (
        depth[u] < 0 ||
        radial[u] > radius + 2 * h ||
        axial[u] > height + 2 * h ||
        axial[u] < -seatRadius * 1.16
      )
        return null;
      inside.add(u);
      queue.push(u);
    }
  }
  return { chain, radius, inside };
}

/** Spherical sockets have a special ambiguity: the softened entrance is neither
 * part of the sphere nor a reliable crease. Infer the plane from votes around
 * the opening, intersect it with the measured sphere, and look for a second,
 * concentric edge enclosing a flat ledge. No part axes or nominal sizes are used. */
export function fitSeats(scan: Scan, field: Field, fit: Forms, profiles: Profiles) {
  const {
    mesh: { position: p, weldedCount: n },
    step: h,
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const { ns, k1, k2, tangent } = field;
  const result: Seat[] = [];
  const depth = new Int32Array(n),
    radial = new Float64Array(n),
    axial = radial.slice();
  const bin = new Uint8Array(n),
    alignment = new Float32Array(n);
  for (const { shape, alignment: wrap, vertices: patch, support } of fit.forms) {
    if (
      shape.kind !== 'sphere' ||
      shape.radius >= 0 ||
      wrap < 0.32 ||
      wrap > 0.86 ||
      support < 0.51
    )
      continue;
    scan.check();
    const radius = -shape.radius,
      centre = shape.center;
    let axis: Vec3 = [0, 0, 0];
    for (const v of patch) for (let j = 0; j < 3; j++) axis[j] += centre[j] - p[3 * v + j];
    axis = unit(axis);
    depth.fill(-1);
    const vertices = patch.slice();
    for (const v of patch) depth[v] = 0;
    for (let ptr = 0; ptr < vertices.length; ptr++) {
      const v = vertices[ptr];
      if (depth[v] > Math.min(88, Math.max(36, (radius * 2.4) / h))) break;
      for (let k = start[v]; k < start[v + 1]; k++) {
        const u = nb[k];
        if (depth[u] !== -1) continue;
        depth[u] = depth[v] + 1;
        vertices.push(u);
      }
    }
    const sample = () => {
      const u = unit(cross(axis, Math.abs(axis[1]) < 0.95 ? [0, 1, 0] : [1, 0, 0]));
      const w = cross(axis, u);
      for (const v of vertices) {
        const i = 3 * v,
          x = along(p, i, centre, 0, u, 0),
          y = along(p, i, centre, 0, w, 0);
        axial[v] = along(p, i, centre, 0, axis, 0);
        radial[v] = Math.sqrt(x * x + y * y);
        bin[v] = Math.floor((Math.atan2(x, y) / (2 * Math.PI) + 1) * sectors) % sectors;
        alignment[v] = dot(ns, i, axis, 0);
      }
    };
    let height = 0,
      ri = 0,
      coverage = 0;
    // One vote per sector prevents a dense or partly occluded side from tilting the fit.
    for (let round = 0; round < 4; round++) {
      sample();
      const approx =
        round === 0
          ? quantile(
              patch.map((v) => axial[v]),
              0.95,
            ) + h
          : height;
      const rad = Math.sqrt(Math.max(0, radius * radius - approx * approx));
      const picks = new Int32Array(sectors).fill(-1),
        best = new Float64Array(sectors);
      for (const v of vertices) {
        if (Math.abs(axial[v] - approx) > h * 4 || radial[v] < rad - h || radial[v] > rad + 7 * h)
          continue;
        const score =
          alignment[v] -
          0.018 * ((radial[v] - rad) / h - 2.5) ** 2 -
          0.016 * ((axial[v] - approx) / h) ** 2;
        if (score > best[bin[v]]) {
          best[bin[v]] = score;
          picks[bin[v]] = v;
        }
      }
      const votes = Array.from(picks).filter((v, i) => v >= 0 && best[i] > 0.69);
      coverage = votes.length / sectors;
      if (coverage < 0.69) break;
      const { vectors } = principalAxes(votes.flatMap((v) => at(p, 3 * v)));
      const candidate = vectors[2] as Vec3,
        cosine = dot(axis, 0, candidate, 0);
      if (Math.abs(cosine) < 0.942) {
        coverage = 0;
        break;
      }
      axis = cosine > 0 ? candidate : [-candidate[0], -candidate[1], -candidate[2]];
      height = quantile(votes.map((v) => along(p, 3 * v, centre, 0, axis, 0)));
      if (Math.abs(height) > radius * 0.8) {
        coverage = 0;
        break;
      }
      ri = Math.sqrt(radius * radius - height * height);
    }
    if (coverage < 0.69) continue;
    sample();
    const pole = patch.reduce((a, b) => (axial[a] < axial[b] ? a : b));
    const opening = contour(scan, vertices, pole, depth, radial, axial, ri, radius, height, true);
    if (!opening || opening.inside.size - opening.chain.length < patch.length * 0.8) continue;
    const rings = [opening];
    const rim = new Int32Array(sectors).fill(-1),
      best = new Float64Array(sectors);
    for (const v of vertices) {
      const i = v * 3,
        r = radial[v],
        d = axial[v] - height;
      if (r < ri + h * 1.5 || r > ri + h * 9 || d < -h * 2 || d > h * 3.6) continue;
      const normalR = (along(p, i, centre, 0, ns, i) - alignment[v] * axial[v]) / r;
      if (normalR > -0.05) continue;
      const x = along(p, i, centre, 0, tangent, i) / r;
      const score =
        ((-k1[v] + 0.15 * k2[v]) *
          h *
          (1 - Math.abs(dot(tangent, i, axis, 0))) *
          Math.max(0, 1 - Math.abs(x))) /
        Math.max(1, Math.abs(d) / h);
      if (score > best[bin[v]]) {
        best[bin[v]] = score;
        rim[bin[v]] = v;
      }
    }
    const votes = Array.from(rim).filter((v, i) => v >= 0 && best[i] > 0.062);
    if (votes.length > sectors * 0.32) {
      const ro = quantile(votes.map((v) => radial[v]));
      const deviation = quantile(
        votes.map((v) => Math.abs(radial[v] - ro)),
        0.8,
      );
      if (deviation < h * 1.7 && ro > ri + 2 * h) {
        const outer = contour(
          scan,
          vertices,
          pole,
          depth,
          radial,
          axial,
          ro,
          radius,
          height,
          false,
        );
        if (
          outer &&
          outer.chain.every((v) => !opening.inside.has(v)) &&
          opening.chain.every((v) => outer.inside.has(v))
        )
          rings.push(outer);
      }
    }
    const seat = { radius, centre, axis, height, rings };
    constrain(scan, field, profiles, seat, vertices, radial, axial);
    result.push(seat);
  }
  return result;
}
/** Replace incidental creases across the lip with closed, ordered constraints.
 * Relax the angular spacing while keeping every sample on the same circle. */
function constrain(
  { mesh: { position: p }, step: h }: Scan,
  { tangent, k1 }: Field,
  { pin, goal, angle }: Profiles,
  { radius, centre, axis, height, rings }: Seat,
  vertices: number[],
  radial: Float64Array,
  axial: Float64Array,
) {
  const outer = rings[rings.length - 1].radius;
  for (const v of vertices) {
    if (!pin[v]) continue;
    const r = radial[v],
      z = axial[v] - height,
      i = 3 * v;
    if (
      ((r < outer + 1.8 * h && z < 2 * h) || (r < outer + 6 * h && z < 10 * h && pin[v] < 0.8)) &&
      axial[v] > -radius * 1.18
    )
      pin[v] = 0;
    // A weak groove running across the surrounding wall is usually a scan seam.
    if (r > outer + 1.15 * radius || z > 1.5 * radius || z < -3 * h || angle[v] >= 1.04) continue;
    if (k1[v] < 0) {
      pin[v] = 0;
      continue;
    }
    const direction = cross(axis, [p[i] - centre[0], p[i + 1] - centre[1], p[i + 2] - centre[2]]);
    if (Math.abs(dot(direction, 0, tangent, i)) < 0.52 * r && angle[v] > 0.12) pin[v] = 0;
  }
  for (const ring of rings) {
    const { chain } = ring;
    let dirs = chain.map(
      (v) => axis.map((a, k) => (p[v * 3 + k] - centre[k] - a * axial[v]) / radial[v]) as Vec3,
    );
    for (let it = 0; it < 5; it++)
      dirs = dirs.map((d, i) => {
        const before = dirs[(i + dirs.length - 1) % dirs.length],
          after = dirs[(i + 1) % dirs.length];
        return unit(d.map((s, k) => 0.5 * s + 0.25 * (before[k] + after[k])) as Vec3);
      });
    for (let j = 0; j < chain.length; j++) {
      const v = chain[j];
      for (let k = 0; k < 3; k++)
        goal[v * 3 + k] = centre[k] + axis[k] * height + dirs[j][k] * ring.radius;
      pin[v] = 1;
    }
  }
}

/** Settle the triangulation between the two rings with the boundary held fixed. */
export function finishSeats(
  { mesh: { position: p }, topology: { neighbourStart: start, neighbours: nb } }: Scan,
  seats: Seat[],
  { goal }: Profiles,
) {
  for (const { radius, centre, axis, height, rings } of seats) {
    const ends = new Set(rings.flatMap((r) => r.chain));
    for (const v of ends) p.set(goal.subarray(3 * v, 3 * v + 3), 3 * v);
    for (let it = 0; it < 7; it++)
      for (const v of rings[rings.length - 1].inside) {
        if (ends.has(v)) continue;
        const i = v * 3,
          d = start[v + 1] - start[v];
        if (d > 0)
          for (let a = 0; a < 3; a++) {
            let sum = 0;
            for (let k = start[v]; k < start[v + 1]; k++) sum += p[nb[k] * 3 + a];
            p[i + a] += 0.5 * (sum / d - p[i + a]);
          }
        if (rings[0].inside.has(v)) {
          const scale = radius / (dist(p, i, centre, 0) || 1);
          for (let k = 0; k < 3; k++) p[i + k] = centre[k] + (p[i + k] - centre[k]) * scale;
        } else {
          const z = along(p, i, centre, 0, axis, 0);
          for (let k = 0; k < 3; k++) p[i + k] += (height - z) * axis[k];
        }
      }
  }
}
