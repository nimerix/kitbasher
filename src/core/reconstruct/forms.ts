import { fitShape, shapeDistance, shapeNormal, type Shape } from '../refine-fit';
import { principalAxes } from '../refine-polyline';
import type { Profiles } from './profiles';
import { solveFit } from './quadratic';
import {
  along,
  at,
  clamp,
  dist2,
  dot,
  ease,
  neighbourhood,
  norm,
  rings,
  withPositions,
  type Field,
  type Scan,
} from './scan';

type Round = Extract<Shape, { kind: 'sphere' | 'cylinder' }>;
export interface Form {
  shape: Round;
  vertices: number[];
  /** Mean unit normal length. Small for patches that wrap around a solid. */
  alignment: number;
  /** Fractional support from both normal and position agreement. */
  support: number;
}

/** Fit from a bounded sample, then test membership against the full scan. */
function estimate(
  p: Float64Array,
  ns: Float32Array,
  vertices: number[],
  kind: Round['kind'],
  noise: number,
) {
  const count = Math.min(360, vertices.length);
  const points = new Float32Array(count * 3),
    normals = new Float32Array(count * 3);
  for (let j = 0; j < count; j++) {
    const i = 3 * vertices[Math.floor((j * vertices.length) / count)];
    for (let k = 0; k < 3; k++) {
      points[3 * j + k] = p[i + k];
      normals[3 * j + k] = ns[i + k];
    }
  }
  const shape = fitShape(points, normals, kind, noise)?.shape;
  return shape?.kind === kind ? shape : null;
}

/** A shallow doubly curved panel can be very close to a sphere or a
 * cylinder while bending differently along its two axes. Reject the
 * primitive if most of the mismatch follows a broad, systematic bend. */
function systematicBend(
  p: Float64Array,
  vertices: number[],
  shape: Round,
  h: number,
  interior = false,
) {
  const points: number[] = [];
  const n = Math.min(vertices.length, 420);
  for (let j = 0; j < n; j++)
    points.push(...at(p, 3 * vertices[Math.floor((j * vertices.length) / n)]));
  const {
    mean,
    vectors: [a, b],
  } = principalAxes(points);
  const rows = [],
    z = [];
  for (let j = 0; j < points.length; j += 3) {
    const x = along(points, j, mean, 0, a, 0) / (16 * h),
      y = along(points, j, mean, 0, b, 0) / (16 * h);
    const row = [1, x, y, x * x, x * y, y * y];
    // Two patches can even have the same curvature at their centre. Away
    // from the fillets, test the cubic and quartic terms of the residual.
    if (interior)
      row.push(
        x ** 3,
        x * x * y,
        x * y * y,
        y ** 3,
        x ** 4,
        x ** 3 * y,
        x * x * y * y,
        x * y ** 3,
        y ** 4,
      );
    rows.push(row);
    z.push(shapeDistance(shape, ...at(points, j)) / h);
  }
  const c = solveFit(
    rows,
    z,
    z.map(() => 1),
  );
  if (!c) return false;
  let trend = 0,
    error = 0;
  for (let i = 0; i < n; i++) {
    trend += rows[i].reduce((sum, x, j) => sum + x * c[j], 0) ** 2;
    error += z[i] * z[i];
  }
  // The more flexible fit must explain almost all the measured variation.
  return interior
    ? trend > n * 0.17 ** 2 && trend > 0.95 * error
    : trend > n * 0.23 ** 2 && trend > 0.68 * error;
}

/** Start well inside a smooth region. Grow through modest scan steps, refitting from
 * the interior at each expansion. Only connected samples can support a primitive. */
function findForms(scan: Scan, { ns, k1 }: Field, report: (f: number) => void) {
  const {
    mesh: { position: p, weldedCount: n },
    topology: { neighbourStart: start, neighbours: nb },
    step: h,
    check,
  } = scan;
  const sharp: number[] = [];
  for (let v = 0; v < n; v++) if (Math.abs(k1[v]) * h > 0.095) sharp.push(v);
  const depth = rings(scan, sharp);
  const order: number[] = [];
  for (let v = 0; v < n; v++) if (depth[v] >= 4) order.push(v);
  order.sort((a, b) => depth[b] - depth[a]);
  const query = neighbourhood(scan),
    seen = new Uint32Array(n),
    covered = new Uint8Array(n);
  const normal = new Float64Array(3);
  let stamp = 0;
  function grow(seed: number, shape: Round, reach: number, cosine: number) {
    const queue = [seed],
      patch: number[] = [];
    seen[seed] = ++stamp;
    for (let k = 0; k < queue.length; k++) {
      const u = queue[k],
        i = u * 3;
      if (Math.abs(shapeDistance(shape, p[i], p[i + 1], p[i + 2])) > 1.65 * h * reach) continue;
      shapeNormal(shape, p[i], p[i + 1], p[i + 2], normal);
      if (dot(normal, 0, ns, i) < cosine) continue;
      patch.push(u);
      for (let a = start[u]; a < start[u + 1]; a++) {
        const v = nb[a];
        if (seen[v] !== stamp) {
          seen[v] = stamp;
          queue.push(v);
        }
      }
    }
    return patch;
  }
  const candidates: (Form & { score: number })[] = [];
  // A large, almost flat panel can produce many unsuccessful fits. Spend a bounded
  // number of trials, in decreasing order of clearance from the nearest sharp bend.
  const budget = Math.max(64, Math.ceil(n / 1350));
  let trials = 0;
  for (let j = 0; j < order.length && trials < budget; j++) {
    const seed = order[j];
    if (covered[seed]) continue;
    check();
    const samples: number[] = [];
    let bend = 0;
    for (const v of query(seed, h * 11)) {
      const cosine = dot(ns, 3 * seed, ns, 3 * v);
      if (depth[v] >= 2 && cosine > 0.46) {
        samples.push(v);
        bend += 1 - cosine;
      }
      if (dist2(p, seed * 3, p, v * 3) < (9 * h) ** 2) covered[v] = 1;
    }
    if (samples.length < 65 || bend < 0.001 * samples.length) continue;
    if ((trials++ & 3) === 0) report(Math.max(j / order.length, trials / budget));
    for (const kind of ['sphere', 'cylinder'] as const) {
      let shape = estimate(p, ns, samples, kind, h * 0.14);
      if (!shape || Math.abs(shape.radius) > 150 * h || Math.abs(shape.radius) < 5 * h) continue;
      for (let k = 0; k < 4; k++) {
        const inliers = grow(seed, shape, k === 0 ? 0.77 : 1, 0.92);
        if (inliers.length < 90) break;
        // A tight sphere or cylinder can be as curved as the edges we exclude.
        // Discarding every peak there biases the fitted radius inwards. Keep
        // such samples if their normals agree with the current prediction.
        const tight = Math.abs(shape.radius) < 18 * h;
        const candidate = shape;
        const interior = inliers.filter((v) => {
          if (depth[v] >= 1) return true;
          if (!tight) return false;
          const i = v * 3;
          shapeNormal(candidate, p[i], p[i + 1], p[i + 2], normal);
          return dot(normal, 0, ns, i) > 0.985;
        });
        if (interior.length < 40) break;
        const refined = estimate(p, ns, interior, kind, h * 0.39);
        if (!refined) break;
        shape = refined;
      }
      if (Math.abs(shape.radius) > 115 * h || Math.abs(shape.radius) < 4 * h) continue;
      const vertices = grow(seed, shape, 1.25, 0.88);
      if (vertices.length < 180) continue;
      let x = 0,
        y = 0,
        z = 0,
        total = 0;
      const strong: number[] = [];
      for (const v of vertices) {
        const i = 3 * v;
        const d = shapeDistance(shape, p[i], p[i + 1], p[i + 2]);
        shapeNormal(shape, p[i], p[i + 1], p[i + 2], normal);
        const weight = clamp((dot(normal, 0, ns, i) - 0.9) / 0.09) / (1 + (d / (0.65 * h)) ** 2);
        x += normal[0] * weight;
        y += normal[1] * weight;
        z += normal[2] * weight;
        total += weight;
        if (weight > 0.7) strong.push(v);
      }
      const alignment = norm(x, y, z) / total,
        support = total / vertices.length;
      if (total < 120 || support < 0.46 || alignment > 0.98) continue;
      if (alignment > 0.79 && systematicBend(p, vertices, shape, h)) continue;
      for (const v of strong) covered[v] = 1;
      candidates.push({
        shape,
        vertices,
        alignment,
        support,
        score: total * support * (kind === 'sphere' ? 1.04 : 1),
      });
    }
  }
  // Resolve competing fits as patches. Voting independently at each vertex leaves
  // alternating assignments and a corrugated strip between the two surfaces.
  const assigned = new Int32Array(n).fill(-1),
    forms: Form[] = [];
  candidates.sort((a, b) => b.score - a.score);
  for (const form of candidates) {
    const free = form.vertices.filter((v) => assigned[v] < 0);
    if (free.length < form.vertices.length * 0.62) continue;
    for (const v of free) assigned[v] = forms.length;
    forms.push(form);
  }
  return { forms, assigned };
}

export type Forms = ReturnType<typeof fitForms>;
/** Fade the fit near its boundary so that the next stage can measure the actual edges. */
export function fitForms(scan: Scan, field: Field, report: (f: number) => void) {
  const {
    mesh: { position: p, weldedCount: n },
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const { forms, assigned } = findForms(scan, field, report);
  const weight = new Float32Array(n),
    fitted = p.slice(),
    boundary: number[] = [];
  const normal = new Float64Array(3);
  for (let v = 0; v < n; v++) {
    if (assigned[v] < 0) continue;
    // On a wrapped shaft the axis is well constrained. End the wall
    // where normals tip along that axis, even if a taper remains within
    // the distance tolerance for many more rings. A short curved strip
    // has an ambiguous axis and needs its full patch for rim detection.
    const { shape, alignment } = forms[assigned[v]];
    if (
      shape.kind === 'cylinder' &&
      alignment < 0.6 &&
      Math.abs(dot(field.ns, 3 * v, shape.axis, 0)) > 0.14
    ) {
      boundary.push(v);
      continue;
    }
    for (let k = start[v]; k < start[v + 1]; k++) {
      if (assigned[nb[k]] !== assigned[v]) {
        boundary.push(v);
        break;
      }
    }
  }
  const depth = rings(scan, boundary, 6);
  // Judge a partial fit on the interior it actually won. Normals on a
  // small cap must agree more closely than those on a surface that wraps
  // around the axis. A weak hypothesis can still help locate a cap or a
  // socket, where the ledge supplies independent evidence for the fit.
  const project = forms.map(({ vertices, shape, alignment }, id) => {
    if (alignment < 0.78) return true;
    const interior = vertices.filter((v) => assigned[v] === id && depth[v] >= 2);
    const threshold = 0.99 + 0.006 * ease((alignment - 0.78) / 0.15);
    let agree = 0,
      outside = 0;
    for (const v of interior) {
      const i = v * 3;
      shapeNormal(shape, p[i], p[i + 1], p[i + 2], normal);
      if (dot(normal, 0, field.ns, i) > threshold) agree++;
      if (Math.abs(shapeDistance(shape, p[i], p[i + 1], p[i + 2])) > 0.74 * scan.step) outside++;
    }
    return (
      agree > 0.57 * interior.length &&
      // A shallow fit can grow around a raised rib and then swallow
      // its other flank. Require both distance and normal agreement.
      (alignment < 0.94 || outside < 0.13 * interior.length) &&
      (interior.length <= 120 || !systematicBend(p, interior, shape, scan.step, true))
    );
  });
  for (let v = 0; v < n; v++) {
    if (assigned[v] < 0 || !project[assigned[v]]) continue;
    const { shape, support, alignment } = forms[assigned[v]],
      i = v * 3;
    const distance = shapeDistance(shape, p[i], p[i + 1], p[i + 2]);
    shapeNormal(shape, p[i], p[i + 1], p[i + 2], normal);
    let gain = ease((depth[v] + 0.5) / 5) * ease((support - 0.42) / 0.19);
    if (shape.kind === 'cylinder' && alignment < 0.6 && !depth[v]) gain = 0;
    if (shape.kind === 'cylinder' && alignment > 0.96) gain *= 0.4;
    if (shape.kind === 'sphere' && alignment < 0.9 && support > 0.66)
      gain = ease((depth[v] + 1) / 3.4);
    weight[v] = gain;
    for (let k = 0; k < 3; k++) fitted[i + k] -= normal[k] * distance * gain;
  }
  return { forms, assigned, weight, scan: withPositions(scan, fitted) };
}

/** A larger fitted form can cross the ledge of a smaller recess. Let the
 * measured boundary win where the two surfaces disagree. Fade on the
 * connected mesh so the wall meets the ledge without a second ridge. */
export function yieldToEdges(
  { scan, weight, assigned, forms }: Forms,
  { goal, pin }: Profiles,
  edges: number[][],
) {
  const conflicts: number[] = [];
  for (const edge of edges)
    for (const v of edge) {
      if (!weight[v] || pin[v] < 0.48) continue;
      const distance = shapeDistance(forms[assigned[v]].shape, ...at(goal, 3 * v));
      if (Math.abs(distance) > 0.16 * scan.step) conflicts.push(v);
    }
  if (!conflicts.length) return;
  const depth = rings(scan, conflicts, 10);
  for (let v = 0; v < depth.length; v++) if (depth[v] < 10) weight[v] *= ease((depth[v] - 1.5) / 8);
}

/** Fairing can pull a round seat off its fitted sphere. Put its interior back on
 * the measured surface and carry the correction a few rings into its neighbours. */
export function restoreForms(
  {
    mesh: { position: p, weldedCount: n },
    topology: { neighbourStart: start, neighbours: nb },
  }: Scan,
  { forms, assigned, weight }: Forms,
) {
  const normal = new Float64Array(3);
  let delta = new Float64Array(n * 3),
    next = delta.slice();
  for (let v = 0; v < n; v++) {
    if (!weight[v]) continue;
    const { shape } = forms[assigned[v]],
      i = v * 3;
    const d = shapeDistance(shape, p[i], p[i + 1], p[i + 2]);
    shapeNormal(shape, p[i], p[i + 1], p[i + 2], normal);
    for (let k = 0; k < 3; k++) delta[i + k] = -normal[k] * d * weight[v];
  }
  for (let t = 0; t < 9; t++) {
    for (let v = 0; v < n; v++) {
      const count = start[v + 1] - start[v];
      if (!count) continue;
      let x = 0,
        y = 0,
        z = 0;
      for (let j = start[v]; j < start[v + 1]; j++) {
        const i = 3 * nb[j];
        x += delta[i];
        y += delta[i + 1];
        z += delta[i + 2];
      }
      const blend = (1 - weight[v]) * 0.6,
        i = 3 * v;
      next[i] = delta[i] * (1 - blend) + (x / count) * blend;
      next[i + 1] = delta[i + 1] * (1 - blend) + (y / count) * blend;
      next[i + 2] = delta[i + 2] * (1 - blend) + (z / count) * blend;
    }
    [delta, next] = [next, delta];
  }
  for (let i = 0; i < delta.length; i++) p[i] += delta[i];
}
