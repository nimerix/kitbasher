import { shapeDistance, shapeNormal, type Shape } from '../refine-fit';
import { principalAxes } from '../refine-polyline';
import type { Vec3 } from '../types';
import type { Forms } from './forms';
import { along, at, dist, dot, rings, type Field, type Scan } from './scan';

export type PanelSurface = Extract<Shape, { kind: 'plane' | 'cylinder' }>;
export interface Panel {
  shape: PanelSurface;
  vertices: number[];
}

/** Test the interior, away from the roll at an edge. A long narrow strip of
 * a cylinder can be very close to its tangent plane. Reject it if the normals
 * change systematically along either principal direction, including a twist. */
function flatInterior(
  p: Float64Array,
  ns: Float32Array,
  depth: Uint8Array,
  h: number,
  samples: number[],
  { mean, vectors: [a, b, n] }: ReturnType<typeof principalAxes>,
) {
  let error = 0,
    dx = 0,
    dy = 0,
    tx = 0,
    ty = 0,
    count = 0,
    skew = 0;
  for (const v of samples) {
    if (depth[v] < 1) continue;
    const i = v * 3,
      x = along(p, i, mean, 0, a, 0),
      y = along(p, i, mean, 0, b, 0);
    dx += x * x;
    dy += y * y;
    count++;
    tx += x * dot(ns, i, a, 0);
    ty += y * dot(ns, i, b, 0);
    skew += y * dot(ns, i, a, 0);
    error += along(p, i, mean, 0, n, 0) ** 2;
  }
  if (count < 80 || dy < count * (1.66 * h) ** 2 || error > count * (0.205 * h) ** 2) return false;
  const bend = Math.max(
    Math.abs(tx) / Math.sqrt(dx * count),
    Math.abs(ty) / Math.sqrt(dy * count),
    Math.abs(skew) / Math.sqrt(dy * count),
  );
  return bend < 0.036;
}

/** Discover large flat patches, starting with points farthest from a sharp
 * bend. Grow only through neighbouring samples on the same side of the part.
 * Limit both total visits and seed count on noisy scans with few flat areas. */
export function findPanels(scan: Scan, { ns, k1 }: Field, forms: Forms, protectedArea: Uint8Array) {
  const {
    mesh: { position: p, weldedCount: n },
    topology: { neighbourStart: start, neighbours: nb },
    step: h,
  } = scan;
  const seen = new Uint32Array(n),
    done = new Uint8Array(n),
    claimed = new Uint8Array(n);
  const bends: number[] = [];
  for (let v = 0; v < n; v++)
    if (Math.abs(k1[v]) * h > 0.1 || forms.weight[v] > 0.4 || protectedArea[v]) bends.push(v);
  const depth = rings(scan, bends, 12),
    order: number[] = [];
  for (let v = 0; v < n; v++) if (depth[v] >= 3) order.push(v);
  order.sort((a, b) => depth[b] - depth[a]);
  let stamp = 0,
    visits = 0;
  const accepted: Panel[] = [];
  function grow(seed: number, centre: Vec3, normal: Vec3, tolerance: number) {
    seen[seed] = ++stamp;
    const queue = [seed],
      inliers: number[] = [];
    for (let j = 0; j < queue.length; j++) {
      const v = queue[j],
        i = 3 * v;
      if (
        protectedArea[v] ||
        forms.weight[v] > 0.42 ||
        dot(ns, i, normal, 0) < 0.96 ||
        Math.abs(along(p, i, centre, 0, normal, 0)) > tolerance * h
      )
        continue;
      inliers.push(v);
      for (let k = start[v]; k < start[v + 1]; k++) {
        const u = nb[k];
        if (seen[u] !== stamp) {
          seen[u] = stamp;
          queue.push(u);
        }
      }
    }
    visits += queue.length;
    return inliers;
  }
  function fit(vertices: number[], direction: Vec3) {
    const stride = Math.max(1, Math.floor(vertices.length / 700)),
      points: number[] = [];
    for (let j = 0; j < vertices.length; j += stride) points.push(...at(p, 3 * vertices[j]));
    const plane = principalAxes(points);
    const normal = plane.vectors[2];
    if (dot(normal, 0, direction, 0) < 0) for (let k = 0; k < 3; k++) normal[k] *= -1;
    return plane;
  }
  let trials = 0;
  for (const seed of order) {
    if (done[seed]) continue;
    if (visits > 11 * n || ++trials > Math.max(40, n / 190)) break;
    scan.check();
    const direction = at(ns, 3 * seed);
    let vertices = grow(seed, at(p, 3 * seed), direction, 0.93);
    done[seed] = 1;
    for (const u of vertices) if (dist(p, 3 * seed, p, 3 * u) < 7 * h) done[u] = 1;
    if (vertices.length < 85) continue;
    let plane = fit(vertices, direction);
    for (const tolerance of [0.69, 0.52]) {
      vertices = grow(seed, plane.mean, plane.vectors[2], tolerance);
      if (vertices.length < 120) break;
      plane = fit(vertices, direction);
    }
    if (vertices.length < 120 || !flatInterior(p, ns, depth, h, vertices, plane)) continue;
    if (vertices.reduce((sum, v) => sum + claimed[v], 0) > 0.25 * vertices.length) continue;
    for (const v of vertices) done[v] = claimed[v] = 1;
    accepted.push({
      shape: { kind: 'plane', point: plane.mean, normal: plane.vectors[2] },
      vertices,
    });
  }
  if (accepted.length)
    for (const { shape, vertices, alignment, support } of forms.forms) {
      if (
        shape.kind === 'cylinder' &&
        alignment < 0.94 &&
        support > 0.56 &&
        !vertices.some((v) => protectedArea[v])
      )
        accepted.push({ shape, vertices });
    }
  return accepted;
}

export function surfaceNormal(
  shape: PanelSurface,
  p: Float64Array,
  i: number,
  scratch: Float64Array,
) {
  if (shape.kind === 'plane') return shape.normal;
  shapeNormal(shape, p[i], p[i + 1], p[i + 2], scratch);
  return scratch;
}

/** Extend each panel only a few rings to the middle of the rounding. Assign
 * whole triangles by angle and distance, so the boundary follows real edges. */
export function panelLabels(
  scan: Scan,
  ns: Float32Array,
  faces: Panel[],
  protectedArea: Uint8Array,
) {
  const {
    mesh: { position: p, weldedCount: n, triangleCount: nt },
    topology: { neighbourStart: start, neighbours: nb, triangleStart: ts, trianglesOf: ft },
    step: h,
    index,
    opposite,
  } = scan;
  const seen = new Uint32Array(n),
    tSeen = new Uint32Array(nt),
    depth = new Uint8Array(n),
    cost = new Float64Array(nt).fill(Infinity),
    label = new Int32Array(nt).fill(-1);
  const N = new Float64Array(3);
  let visits = 0;
  for (const [id, { shape, vertices }] of faces.entries()) {
    if (visits > n * 8) break;
    scan.check();
    const queue = vertices.slice(),
      stamp = id + 1;
    for (const v of vertices) {
      seen[v] = stamp;
      depth[v] = 0;
    }
    for (let j = 0; j < queue.length; j++) {
      const v = queue[j],
        i = 3 * v;
      visits++;
      if (protectedArea[v]) continue;
      if (depth[v]) {
        if (
          dot(ns, i, surfaceNormal(shape, p, i, N), 0) < 0.23 ||
          Math.abs(shapeDistance(shape, p[i], p[i + 1], p[i + 2])) > 2.4 * h
        )
          continue;
      }
      for (let k = ts[v]; k < ts[v + 1]; k++) {
        const t = ft[k];
        if (tSeen[t] === stamp) continue;
        tSeen[t] = stamp;
        let weight = 0;
        for (let e = t * 3; e < t * 3 + 3; e++) {
          const q = 3 * index[e];
          if (protectedArea[index[e]]) {
            weight = Infinity;
            break;
          }
          const d = shapeDistance(shape, p[q], p[q + 1], p[q + 2]) / h;
          weight += 1 - dot(ns, q, surfaceNormal(shape, p, q, N), 0) + 0.092 * d * d;
        }
        if (weight < 1.98 && weight < cost[t]) {
          cost[t] = weight;
          label[t] = id;
        }
      }
      if (depth[v] >= 7) continue;
      for (let k = start[v]; k < start[v + 1]; k++) {
        const w = nb[k];
        if (seen[w] === stamp) continue;
        seen[w] = stamp;
        depth[w] = depth[v] + 1;
        queue.push(w);
      }
    }
  }
  // A tooth with two edges on a guide would become a collapsed triangle.
  const near = (e: number) => (opposite[e] < 0 ? -1 : label[Math.floor(opposite[e] / 3)]);
  for (let it = 0; it < 4; it++)
    for (let t = 0; t < nt; t++) {
      const a = near(t * 3),
        b = near(t * 3 + 1),
        c = near(t * 3 + 2);
      if (a === b || a === c) label[t] = a;
      else if (b === c) label[t] = b;
    }
  return label;
}
