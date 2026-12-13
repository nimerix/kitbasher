import { shapeDistance } from '../refine-fit';
import type { Vec3 } from '../types';
import type { Forms } from './forms';
import { findPanels, panelLabels, surfaceNormal, type Panel, type PanelSurface } from './panels';
import type { Profiles } from './profiles';
import { along, at, dist, dot, ease, next, rings, unit, type Field, type Scan } from './scan';

function canJoin(a: PanelSurface, b: PanelSurface) {
  if (a.kind === 'cylinder')
    return b.kind === 'plane' && Math.abs(dot(a.axis, 0, b.normal, 0)) > 0.95;
  if (b.kind === 'cylinder') return Math.abs(dot(b.axis, 0, a.normal, 0)) > 0.95;
  return Math.abs(dot(a.normal, 0, b.normal, 0)) < 0.45;
}

/** A cylinder and its cap give a closed curve. For flat panels, successively
 * remove the components already constrained by the first one or two planes. */
function intersection(p: Vec3, faces: PanelSurface[]) {
  const point = [...p] as Vec3;
  const cylinder = faces.find((f) => f.kind === 'cylinder');
  if (cylinder) {
    const plane = faces.find((f) => f.kind === 'plane');
    if (!plane || faces.length !== 2) return null;
    const { axis, point: base, radius } = cylinder;
    const z = along(point, 0, base, 0, axis, 0);
    const radial = unit(point.map((x, k) => x - base[k] - axis[k] * z) as Vec3);
    for (let k = 0; k < 3; k++) point[k] = base[k] + radial[k] * Math.abs(radius);
    const shift = -shapeDistance(plane, ...point) / dot(plane.normal, 0, axis, 0);
    for (let k = 0; k < 3; k++) point[k] += shift * axis[k];
    return point;
  }
  const axes: Vec3[] = [];
  for (const face of faces) {
    if (face.kind !== 'plane') return null;
    const n = [...face.normal] as Vec3;
    for (const axis of axes) {
      const s = dot(n, 0, axis, 0);
      for (let k = 0; k < 3; k++) n[k] -= s * axis[k];
    }
    const c = dot(face.normal, 0, n, 0);
    if (c < 0.45) return null;
    const d = shapeDistance(face, ...point) / c;
    for (let k = 0; k < 3; k++) point[k] -= d * n[k];
    axes.push(unit(n));
  }
  return point;
}

/** Require a sustained shared edge and a nearby intersection along its entire
 * length. Labels alone can meet across a bevel or a missing patch of data. */
function sharedEdges(scan: Scan, faces: Panel[], label: Int32Array, protectedArea: Uint8Array) {
  const {
    mesh: { position: p },
    step: h,
    index,
    opposite,
  } = scan;
  const candidates = new Map<number, number[]>();
  const key = (a: number, b: number) => Math.min(a, b) * faces.length + Math.max(a, b);
  for (let i = 0; i < index.length; i++) {
    const j = opposite[i];
    if (j <= i || opposite[j] !== i) continue;
    const a = label[Math.floor(i / 3)],
      b = label[Math.floor(j / 3)];
    if (a === b || a < 0 || b < 0 || !canJoin(faces[a].shape, faces[b].shape)) continue;
    const k = key(a, b);
    if (!candidates.has(k)) candidates.set(k, []);
    candidates.get(k)!.push(i);
  }
  const good = new Set<number>(),
    active = new Set<number>(),
    edges = new Map<number, number[]>();
  function add(v: number, w: number) {
    if (!edges.has(v)) edges.set(v, []);
    edges.get(v)!.push(w);
  }
  for (const [k, chain] of candidates) {
    if (chain.length < 8) continue;
    const a = Math.floor(k / faces.length),
      b = k % faces.length;
    const side = [faces[a].shape, faces[b].shape];
    const points = new Set(chain.flatMap((i) => [index[i], index[next(i)]]));
    let far = 0;
    for (const v of points) {
      const q = intersection(at(p, 3 * v), side);
      if (!q || protectedArea[v] || dist(q, 0, p, 3 * v) > 3.7 * h) {
        far = Infinity;
        break;
      }
      if (dist(q, 0, p, 3 * v) > 2.6 * h) far++;
    }
    if (far > points.size * 0.04) continue;
    good.add(k);
    active.add(a);
    active.add(b);
    for (const i of chain) {
      const v = index[i],
        w = index[next(i)];
      add(v, w);
      add(w, v);
    }
  }
  const joined = (a: number, b: number) => a === b || good.has(key(a, b));
  return { joined, active, edges };
}

/** A vertex belongs to a panel interior, to a fully supported intersection,
 * or to neither. Ease back to the unconstrained result at all other borders,
 * including around small relief on a large flat panel. */
export function fitJunctions(
  scan: Scan,
  field: Field,
  forms: Forms,
  { pin, goal }: Profiles,
  protectedVertices: number[],
) {
  const {
    mesh: { position: p, weldedCount: n },
    topology: { triangleStart: start, trianglesOf: triangles },
    step: h,
  } = scan;
  const protectedArea = rings(scan, protectedVertices, 6);
  for (let v = 0; v < n; v++) protectedArea[v] = protectedArea[v] < 6 ? 1 : 0;
  const faces = findPanels(scan, field, forms, protectedArea);
  if (faces.length < 2) return;
  const { ns } = field;
  const label = panelLabels(scan, ns, faces, protectedArea);
  const { joined, active, edges } = sharedEdges(scan, faces, label, protectedArea);
  if (!active.size) return;
  const sideOf = new Int32Array(n).fill(-1),
    miss: number[] = [],
    guides = new Map<number, PanelSurface[]>();
  for (let v = 0; v < n; v++) {
    const first = label[triangles[start[v]]];
    if (!active.has(first) || protectedArea[v] || start[v] === start[v + 1]) {
      miss.push(v);
      continue;
    }
    const list = [first];
    for (let j = start[v] + 1; j < start[v + 1]; j++) {
      const other = label[triangles[j]];
      if (!list.includes(other)) list.push(other);
      if (list.length > 3) break;
    }
    if (list.length === 1) sideOf[v] = first;
    else if (list.length <= 3 && list.every((id) => id >= 0 && list.every((k) => joined(id, k)))) {
      guides.set(
        v,
        list.map((k) => faces[k].shape),
      );
    } else miss.push(v);
  }
  const distance = rings(scan, [...guides.keys()], 9);
  const scratch = new Float64Array(3);
  for (let v = 0; v < n; v++) {
    const id = sideOf[v];
    if (id < 0 || distance[v] < 4) continue;
    const { shape } = faces[id],
      i = v * 3;
    if (
      dot(ns, i, surfaceNormal(shape, p, i, scratch), 0) < 0.935 ||
      Math.abs(shapeDistance(shape, p[i], p[i + 1], p[i + 2])) > 0.44 * h
    ) {
      sideOf[v] = -1;
      miss.push(v);
    }
  }
  const fade = rings(scan, miss, 5);
  for (let v = 0; v < n; v++) if (sideOf[v] >= 0 && distance[v] <= 4 && fade[v] > 1) pin[v] = 0;
  for (const [v, shapes] of guides) {
    const i = v * 3,
      pt = at(p, i);
    const adj = edges.get(v);
    if (!adj) continue;
    if (adj.length === 2)
      for (let k = 0; k < 3; k++)
        pt[k] = pt[k] * 0.34 + 0.33 * (p[adj[0] * 3 + k] + p[adj[1] * 3 + k]);
    const point = intersection(pt, shapes);
    if (!point || dist(p, i, point, 0) > 3.85 * h) continue;
    const w = ease(fade[v] / 4);
    for (let k = 0; k < 3; k++) goal[i + k] = goal[i + k] * (1 - w) + point[k] * w;
    pin[v] = Math.max(pin[v], w);
  }
  // Restore the measured faces after fairing has redistributed the triangles.
  return ({ mesh: { position: q } }: Scan) => {
    for (let v = 0; v < n; v++) {
      if (sideOf[v] < 0) continue;
      const shape = faces[sideOf[v]].shape,
        i = v * 3;
      const t = shape.kind === 'cylinder' ? ease((8 - distance[v]) / 4) : 1;
      const weight = ease(fade[v] / 5) * (1 - pin[v]) * t;
      const normal = surfaceNormal(shape, q, i, scratch);
      const d = weight * shapeDistance(shape, q[i], q[i + 1], q[i + 2]);
      for (let k = 0; k < 3; k++) q[i + k] -= d * normal[k];
    }
    for (const v of guides.keys())
      if (fade[v] >= 4 && pin[v] > 0.99) q.set(goal.subarray(v * 3, v * 3 + 3), v * 3);
  };
}
