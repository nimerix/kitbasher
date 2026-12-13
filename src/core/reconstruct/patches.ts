import type { Vec3 } from '../types';
import type { Profiles } from './profiles';
import { at, ease, type Scan } from './scan';

export interface Constraint {
  /** Each bit represents one incident surface. */
  bits: number;
  gain: number;
  next: Vec3;
}

/** Label the triangles of a local patch, then intersect all the surfaces
 * meeting at each vertex. A two-way join defines an edge, three a corner. */
export function surfaceLabels(
  {
    mesh: { position: p },
    index,
    opposite,
    topology: { triangleStart: ts, trianglesOf: tt },
  }: Scan,
  points: Set<number> | Map<number, unknown>,
  classify: (mid: Vec3, triangle: number) => number,
  include?: (v: number) => boolean,
  weight?: (v: number) => number,
) {
  const label = new Map<number, number>();
  for (const v of points.keys()) {
    if (include && !include(v)) continue;
    for (let i = ts[v]; i < ts[v + 1]; i++) {
      const t = tt[i];
      if (label.has(t)) continue;
      const a = index[3 * t],
        b = index[3 * t + 1],
        c = index[3 * t + 2];
      if (!points.has(a) || !points.has(b) || !points.has(c)) continue;
      const x = weight?.(a) ?? 1,
        y = weight?.(b) ?? 1,
        z = weight?.(c) ?? 1;
      const mid = [0, 1, 2].map(
        (k) => (p[3 * a + k] * x + p[3 * b + k] * y + p[3 * c + k] * z) / (x + y + z),
      ) as Vec3;
      label.set(t, classify(mid, t));
    }
  }
  // Remove one-face teeth before snapping. Otherwise a whole triangle
  // can land on a single edge.
  const near = (e: number) => label.get(Math.floor(opposite[e] / 3));
  for (let pass = 0; pass < 6; pass++)
    for (const t of label.keys()) {
      const a = near(3 * t),
        b = near(3 * t + 1),
        c = near(3 * t + 2);
      if (a && (a === b || a === c)) label.set(t, a);
      else if (b && b === c) label.set(t, b);
    }
  return (v: number) => {
    let bits = 0;
    for (let j = ts[v]; j < ts[v + 1]; j++) bits |= label.get(tt[j]) ?? 0;
    return bits;
  };
}

/** Replace tentative ridge targets inside a confirmed patch. */
export function attachEdges(
  constraints: Map<number, Constraint>,
  { pin, goal }: Profiles,
  reserved: Set<number>,
) {
  for (const [v, { bits, gain, next }] of constraints) {
    if (gain < 0.05) continue;
    const edge = (bits & (bits - 1)) !== 0;
    if (edge) for (let k = 0; k < 3; k++) goal[3 * v + k] += gain * (next[k] - goal[3 * v + k]);
    pin[v] += gain * (Number(edge) - pin[v]);
    reserved.add(v);
  }
}

/** Taper by distance on the mesh so the far end meets its surroundings
 * even when the supporting surface cuts across the patch at an angle. */
export function fadeBoundary(
  { topology: { neighbourStart: start, neighbours: nb } }: Scan,
  constraints: Map<number, Constraint>,
  width: number,
  surface?: number,
) {
  const distance = new Map<number, number>();
  for (const [v, { bits }] of constraints)
    if (!surface || bits === surface)
      for (let k = start[v]; k < start[v + 1]; k++) if (!constraints.has(nb[k])) distance.set(v, 1);
  for (const [v, d] of distance) {
    if (d >= width) break;
    for (let k = start[v]; k < start[v + 1]; k++) {
      const u = nb[k],
        next = constraints.get(u);
      if (next && (!surface || next.bits === surface) && !distance.has(u)) distance.set(u, d + 1);
    }
  }
  for (const [v, d] of distance) constraints.get(v)!.gain *= ease(d / width);
}

/** Redistribute triangles tangentially while repeatedly placing each
 * sample on its measured surface or intersection. Blend the result back
 * towards the unconstrained mesh at the boundary of the patch. */
export function relaxPatch(
  result: Scan,
  constraints: Map<number, Constraint>,
  project: (p: Float64Array, i: number, bits: number) => Vec3,
  soften = false,
) {
  const {
    topology: { neighbourStart: start, neighbours: nb },
  } = result;
  const p = result.mesh.position;
  const old = new Map<number, Vec3>();
  for (const [v, { gain }] of constraints) if (gain < 1) old.set(v, at(p, v * 3));
  for (let round = 0; round < 28; round++) {
    if (!(round % 8)) result.check();
    for (const [v, { bits, gain }] of constraints) {
      for (let k = 0; k < 3; k++) {
        let sum = 0;
        for (let j = start[v]; j < start[v + 1]; j++) sum += p[nb[j] * 3 + k];
        p[v * 3 + k] +=
          0.53 * (0.4 + 0.6 * gain) * (sum / (start[v + 1] - start[v]) - p[v * 3 + k]);
      }
      const next = project(p, v * 3, bits);
      for (let k = 0; k < 3; k++) p[v * 3 + k] += (soften ? gain : 1) * (next[k] - p[v * 3 + k]);
    }
  }
  for (const [v, q] of old) {
    const gain = constraints.get(v)!.gain;
    for (let k = 0; k < 3; k++) p[v * 3 + k] = q[k] + gain * (p[v * 3 + k] - q[k]);
  }
}
