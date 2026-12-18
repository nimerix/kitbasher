import { VertexNormals, vertexCurvature } from '../refine-curvature';
import { connectedKernel, diffuseKernel } from '../refine-kernel';
import type { RefineMesh, RefineTopology } from '../refine-mesh';
import type { Vec3 } from '../types';

/** Measurements use a single orthogonal frame. Connectivity and constraints use welded vertex IDs. */
export interface Scan {
  mesh: RefineMesh;
  topology: RefineTopology;
  /** Median edge length, also the sampling interval for estimating curvature. */
  step: number;
  index: Uint32Array;
  opposite: Int32Array;
  check: () => void;
}

export function withPositions(scan: Scan, position: Float64Array): Scan {
  return { ...scan, mesh: { ...scan.mesh, position } };
}

type Values = ArrayLike<number>;
export const dot = (a: Values, i: number, b: Values, j: number) =>
  a[i] * b[j] + a[i + 1] * b[j + 1] + a[i + 2] * b[j + 2];
/** Project a displacement onto a measured normal, tangent or cross direction.
 * Keep these reads on the Float32 fields that measure() produces. */
export const project = (x: number, y: number, z: number, field: Float32Array, i: number) =>
  x * field[i] + y * field[i + 1] + z * field[i + 2];
export const norm = (x: number, y: number, z: number) => Math.sqrt(x * x + y * y + z * z);
export const at = (p: Values, i: number): Vec3 => [p[i], p[i + 1], p[i + 2]];
export function unit(a: Vec3): Vec3 {
  const inv = 1 / (norm(...a) || 1);
  return [a[0] * inv, a[1] * inv, a[2] * inv];
}
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
/** Signed distance of a - b along the direction n. Offsets are into flat XYZ arrays. */
export const along = (a: Values, i: number, b: Values, j: number, n: Values, k: number) =>
  (a[i] - b[j]) * n[k] + (a[i + 1] - b[j + 1]) * n[k + 1] + (a[i + 2] - b[j + 2]) * n[k + 2];
export const dist2 = (a: Values, i: number, b: Values, j: number) =>
  (a[i] - b[j]) ** 2 + (a[i + 1] - b[j + 1]) ** 2 + (a[i + 2] - b[j + 2]) ** 2;
export const dist = (a: Values, i: number, b: Values, j: number) => Math.sqrt(dist2(a, i, b, j));
export const clamp = (x: number) => Math.max(0, Math.min(1, x));
export const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
export const next = (i: number) => (i % 3 === 2 ? i - 2 : i + 1);

/** For each oriented triangle edge, find the reverse edge in the adjacent triangle. */
export function scanOf(
  mesh: RefineMesh,
  topology: RefineTopology,
  step: number,
  check: () => void,
): Scan {
  const { triangleStart, trianglesOf } = topology;
  const index = new Uint32Array(mesh.triangleCount * 3);
  for (let i = 0; i < index.length; i++) index[i] = mesh.weldOf[mesh.corners[i]];
  const opposite = new Int32Array(index.length).fill(-1),
    incoming = new Int32Array(mesh.weldedCount).fill(-1);
  const outgoing = (v: number, i: number) => {
    const e = trianglesOf[i] * 3;
    return index[e] === v ? e : index[e + 1] === v ? e + 1 : e + 2;
  };
  for (let v = 0; v < mesh.weldedCount; v++) {
    for (let j = triangleStart[v]; j < triangleStart[v + 1]; j++) {
      const e = next(next(outgoing(v, j)));
      incoming[index[e]] = e;
    }
    for (let j = triangleStart[v]; j < triangleStart[v + 1]; j++) {
      const e = outgoing(v, j),
        back = incoming[index[next(e)]];
      if (back >= 0 && index[next(back)] === v) opposite[e] = back;
    }
  }
  return { mesh, topology, step, check, index, opposite };
}

/** Query a fixed surface. Stay on the same sheet, even when the back
 * of a thin part lies within the search ball. Reuse the result buffer
 * between queries and bound sampling on much denser islands. */
export function neighbourhood({ mesh, topology }: Scan) {
  const { weldedCount, position: p } = mesh;
  const { neighbours, neighbourStart } = topology;
  // Copying the graph is worthwhile only for repeated, overlapping
  // searches. Keep a handful of local fits on the original mesh.
  let budget = weldedCount >= 4096 ? 2 * weldedCount : Infinity;
  let compiled: ReturnType<typeof connectedKernel> = null;
  const queue = new Uint32Array(Math.min(2048, weldedCount)),
    seen = new Uint32Array(weldedCount);
  let stamp = 0;
  return (v: number, radius: number) => {
    if (compiled) return compiled(v, radius);
    const r2 = radius * radius;
    const x = p[v * 3],
      y = p[v * 3 + 1],
      z = p[v * 3 + 2];
    let count = 1;
    seen[v] = ++stamp;
    queue[0] = v;
    for (let i = 0; i < count && count < queue.length; i++) {
      const u = queue[i];
      for (let k = neighbourStart[u]; k < neighbourStart[u + 1] && count < queue.length; k++) {
        const w = neighbours[k];
        if (seen[w] === stamp) continue;
        seen[w] = stamp;
        const j = w * 3;
        if ((x - p[j]) ** 2 + (y - p[j + 1]) ** 2 + (z - p[j + 2]) ** 2 <= r2) queue[count++] = w;
      }
    }
    budget -= count;
    if (budget <= 0) {
      compiled = connectedKernel(mesh, topology, queue.length);
      budget = Infinity;
    }
    return queue.subarray(0, count);
  };
}

/** Unweighted distance along the mesh, in edges. */
export function rings(
  { mesh, topology: { neighbourStart: start, neighbours: nb } }: Scan,
  seeds: number[],
  limit = 255,
) {
  const depth = new Uint8Array(mesh.weldedCount).fill(limit);
  for (const v of seeds) depth[v] = 0;
  const queue = seeds.slice();
  for (let j = 0; j < queue.length; j++) {
    const a = queue[j],
      d = depth[a] + 1;
    if (d >= limit) break;
    for (let k = start[a]; k < start[a + 1]; k++) {
      const b = nb[k];
      if (depth[b] > d) {
        depth[b] = d;
        queue.push(b);
      }
    }
  }
  return depth;
}

export type Field = ReturnType<typeof measure>;
/** Denoise the normals used to measure bends, leaving the measured positions intact. */
export function measure({ mesh, topology, step, check }: Scan) {
  const normals = new VertexNormals(mesh, topology);
  for (let v = 0; v < mesh.weldedCount; v++) normals.of(v);
  const ns = normals.normals,
    averaged = new Float32Array(ns.length);
  const { neighbourStart: start, neighbours: nb } = topology;
  for (let v = 0; v < mesh.weldedCount; v++) {
    let x = 0,
      y = 0,
      z = 0,
      w = 0;
    const i = v * 3;
    for (let k = start[v]; k < start[v + 1]; k++) {
      const u = nb[k] * 3,
        weight = Math.max(0, project(ns[i], ns[i + 1], ns[i + 2], ns, u));
      x += ns[u] * weight;
      y += ns[u + 1] * weight;
      z += ns[u + 2] * weight;
      w += weight;
    }
    x += 0.75 * w * ns[i];
    y += 0.75 * w * ns[i + 1];
    z += 0.75 * w * ns[i + 2];
    const scale = 1 / (norm(x, y, z) || 1);
    averaged[i] = x * scale;
    averaged[i + 1] = y * scale;
    averaged[i + 2] = z * scale;
  }
  ns.set(averaged);
  const {
    k1,
    k2,
    along: tangent,
  } = vertexCurvature(mesh, topology, 2.4 * step, undefined, normals, check);
  const across = averaged;
  for (let j = 0; j < ns.length; j += 3) {
    across[j] = tangent[j + 1] * ns[j + 2] - tangent[j + 2] * ns[j + 1];
    across[j + 1] = tangent[j + 2] * ns[j] - tangent[j] * ns[j + 2];
    across[j + 2] = tangent[j] * ns[j + 1] - tangent[j + 1] * ns[j];
  }
  return { ns, k1, k2, tangent, across };
}

/** Diffuse each scalar field in place on the same graph. Reuse both
 * scratch space and the neighbour order across successive fields. */
export function fieldBlur(topology: RefineTopology, keep: 0.2 | 0.3, check?: () => void) {
  const spread = 1 - keep;
  const diffuse = diffuseKernel(topology, keep, spread, check);
  if (diffuse) return diffuse;
  const { neighbourStart: start, neighbours: nb } = topology;
  const scratch = new Float32Array(start.length - 1);
  return (values: Float32Array, steps: number) => {
    let a = values,
      b: Float32Array = scratch;
    for (let t = 0; t < steps; t++) {
      if ((t & 7) === 0) check?.();
      for (let v = 0; v < a.length; v++) {
        const from = start[v],
          to = start[v + 1];
        let sum = 0;
        for (let j = from; j < to; j++) sum += a[nb[j]];
        b[v] = keep * a[v] + (spread * sum) / Math.max(1, to - from);
      }
      [a, b] = [b, a];
    }
    if (a !== values) values.set(a);
    return values;
  };
}
