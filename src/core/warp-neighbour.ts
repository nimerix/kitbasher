import { Box3, Matrix3, Matrix4, Triangle, Vector3 } from 'three';
import { nearestSurface, type IndexedSurface, type SurfaceHit } from './nearest-surface';
import { treeOf } from './clipping';
import { partMatrix } from './geometry';
import { readFace } from './surfaces';
import type { SceneDocument, Vec3 } from './types';
import { writtenLocalPositions, writtenNodePositions, type WarpOutput } from './warp-evaluate';
import type { WarpDetail } from './warp-handles';
import { isPaintedNode, type WarpModel } from './warp-model';
import { WarpRole, type WarpRegion } from './warp-region';
import type { WarpState } from './warp-solve';

export const warpNeighbourRange = 5;
/**
 * A surface faces a neighbour when its normal is within 60° of directly opposing the neighbour's
 * outward normal. Mating scan surfaces roughly oppose; a side wall leaning toward the neighbour
 * runs alongside it and is neither pulled into it nor reported as a gap.
 */
export const warpFacingCosine = 0.5;

export type WarpNeighbour = IndexedSurface;

export function warpNeighbours(
  scene: SceneDocument,
  partId: string,
  bounds: Box3,
): { neighbours: WarpNeighbour[]; indexing: string[] } {
  const near = bounds.clone().expandByScalar(warpNeighbourRange);
  const neighbours: WarpNeighbour[] = [];
  const indexing: string[] = [];
  for (const part of scene.parts) {
    if (part.id === partId || !part.visible) continue;
    const matrix = partMatrix(part);
    if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
    const box = part.geometry.boundingBox;
    if (!box || !box.clone().applyMatrix4(matrix).intersectsBox(near)) continue;
    const tree = treeOf(part.geometry);
    if (!tree) {
      indexing.push(part.name);
      continue;
    }
    neighbours.push({ part, tree, matrix, inverse: matrix.clone().invert() });
  }
  return { neighbours, indexing };
}

const local = new Vector3();
const triangle = new Triangle();
const normalMatrix = new Matrix3();
const separation = new Vector3();

const featureTolerance = 1e-5;
const featureToleranceSquared = featureTolerance ** 2;
const barycentric = new Vector3();
const cornerNormal = new Vector3();
const featureNormal = new Vector3();
const linear = new Matrix3();
const edgeA = new Vector3();
const edgeB = new Vector3();

const sameVertex = (a: Vector3, b: Vector3) => a.distanceToSquared(b) <= featureToleranceSquared;

/** The signed side of a shared edge or a closed vertex fan. Open boundaries have no inside. */
function featureSide(hit: SurfaceHit, difference: Vector3, faceSide: number) {
  const { owner } = hit;
  local.copy(hit.point).applyMatrix4(owner.inverse);
  readFace(owner.part.geometry, hit.face, triangle);
  const weights = triangle.getBarycoord(local, barycentric);
  if (!weights) return faceSide;
  const feature = [triangle.a, triangle.b, triangle.c].filter(
    (_, i) => weights.getComponent(i) > 1e-7,
  );
  if (feature.length === 3) return faceSide;
  const [first, second] = feature;
  if (!first) return 0;

  featureNormal.set(0, 0, 0);
  normalMatrix.getNormalMatrix(owner.matrix);
  linear.setFromMatrix4(owner.matrix);
  let faces = 0;
  let edgeDirection = 0;
  const vertexEdges: { point: Vector3; count: number; direction: number }[] = [];
  const addEdge = (point: Vector3, direction: number) => {
    let edge = vertexEdges.find((entry) => sameVertex(entry.point, point));
    if (!edge) vertexEdges.push((edge = { point: point.clone(), count: 0, direction: 0 }));
    edge.count++;
    edge.direction += direction;
  };
  owner.tree.shapecast({
    intersectsBounds: (box) => box.distanceToPoint(local) <= featureTolerance,
    intersectsTriangle: (tri) => {
      const corners = [tri.a, tri.b, tri.c];
      const i = corners.findIndex((p) => sameVertex(p, first));
      if (i < 0) return false;
      const next = corners[(i + 1) % 3],
        prev = corners[(i + 2) % 3];
      let weight = 1;
      if (second) {
        // The two incident faces must traverse the shared edge in opposite directions.
        if (sameVertex(next, second)) edgeDirection++;
        else if (sameVertex(prev, second)) edgeDirection--;
        else return false;
      } else {
        addEdge(next, 1);
        addEdge(prev, -1);
        edgeA.subVectors(next, corners[i]).applyMatrix3(linear);
        edgeB.subVectors(prev, corners[i]).applyMatrix3(linear);
        weight = edgeA.angleTo(edgeB);
      }
      faces++;
      tri.getNormal(cornerNormal).applyMatrix3(normalMatrix).normalize();
      featureNormal.addScaledVector(cornerNormal, weight);
      return false;
    },
  });
  const shared = second
    ? faces === 2 && edgeDirection === 0
    : faces >= 3 && vertexEdges.every(({ count, direction }) => count === 2 && direction === 0);
  return shared ? featureNormal.normalize().dot(difference) : 0;
}

function surfaceGap(point: Vector3, hit: SurfaceHit) {
  separation.subVectors(point, hit.point);
  const depth = separation.dot(hit.normal);
  const distanceSquared = separation.lengthSq();
  const side = distanceSquared - depth ** 2 <= 1e-12 ? depth : featureSide(hit, separation, depth);
  return (side < -1e-7 ? -1 : 1) * Math.sqrt(distanceSquared);
}

/** Closest neighbour surface point within range, pushed `overlap` inside along its outward normal. */
export function snapToNeighbour(
  point: Vector3,
  neighbours: WarpNeighbour[],
  overlap: number,
): Vector3 | null {
  const hit = nearestSurface(point, neighbours, warpNeighbourRange);
  return hit ? hit.point.addScaledVector(hit.normal, -overlap) : null;
}

/** Lowest geometry vertex of each welded vertex, -1 when no face uses it. */
function firstVertices(region: WarpRegion) {
  const first = new Int32Array(region.weldedCount).fill(-1);
  for (let g = 0; g < region.weldOf.length; g++) {
    const w = region.weldOf[g];
    if (w !== 0xffffffff && first[w] < 0) first[w] = g;
  }
  return first;
}

/**
 * World normal of each grid node's written surface for `state` and `detail`: the same
 * area-weighted normal of the deformed mesh, summed in the same order, that the seam readout
 * measures at that vertex.
 */
function writtenNodeNormals(model: WarpModel, state: WarpState, detail?: WarpDetail) {
  const { region, grid, matrix } = model;
  const { triangles } = region;
  const first = firstVertices(region);
  const near = new Uint8Array(region.weldedCount);
  for (let t = 0; t < triangles.length; t += 3)
    if (
      grid.nodeOf[triangles[t]] !== 0xffffffff ||
      grid.nodeOf[triangles[t + 1]] !== 0xffffffff ||
      grid.nodeOf[triangles[t + 2]] !== 0xffffffff
    )
      near[triangles[t]] = near[triangles[t + 1]] = near[triangles[t + 2]] = 1;
  const listed: number[] = [];
  const slot = new Int32Array(region.weldedCount).fill(-1);
  for (let v = 0; v < region.weldedCount; v++)
    if (near[v]) {
      slot[v] = listed.length;
      listed.push(v);
    }
  const positions = writtenLocalPositions(model, state, listed, first, detail);
  const sums = new Float32Array(grid.nodes.length * 3);
  for (let t = 0; t < triangles.length; t += 3) {
    if (!near[triangles[t]]) continue;
    const a = slot[triangles[t]] * 3,
      b = slot[triangles[t + 1]] * 3,
      c = slot[triangles[t + 2]] * 3;
    const ux = positions[b] - positions[a],
      uy = positions[b + 1] - positions[a + 1],
      uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a],
      vy = positions[c + 1] - positions[a + 1],
      vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    for (let k = 0; k < 3; k++) {
      const n = grid.nodeOf[triangles[t + k]];
      if (n === 0xffffffff) continue;
      sums[n * 3] += nx;
      sums[n * 3 + 1] += ny;
      sums[n * 3 + 2] += nz;
    }
  }
  const toWorld = new Matrix3().getNormalMatrix(new Matrix4().fromArray(matrix));
  const normal = new Vector3();
  const normals = new Float64Array(grid.nodes.length * 3);
  for (let n = 0; n < grid.nodes.length; n++) {
    normal
      .fromArray(sums, n * 3)
      .applyMatrix3(toWorld)
      .normalize()
      .toArray(normals, n * 3);
  }
  return normals;
}

/**
 * Targets for every free painted node that faces a neighbour in range, on the surface written for
 * `state` and `detail`. A node faces the neighbour by the same written normal the seam readout
 * uses.
 */
export function closeGapTargets(
  model: WarpModel,
  state: WarpState,
  neighbours: WarpNeighbour[],
  overlap: number,
  detail?: WarpDetail,
  positions = writtenNodePositions(model, state, new Float64Array(state.positions.length), detail),
): { node: number; target: Vec3 }[] {
  const { grid } = model;
  const normals = writtenNodeNormals(model, state, detail);
  const point = new Vector3();
  const result: { node: number; target: Vec3 }[] = [];
  for (let n = 0; n < grid.nodes.length; n++) {
    // A feather band carries the bend to the outer border, so only painted nodes are pulled.
    if (grid.fixed[n] || !isPaintedNode(model, n)) continue;
    point.fromArray(positions, n * 3);
    const hit = nearestSurface(point, neighbours, warpNeighbourRange);
    if (!hit) continue;
    const facing =
      normals[n * 3] * hit.normal.x +
      normals[n * 3 + 1] * hit.normal.y +
      normals[n * 3 + 2] * hit.normal.z;
    if (facing >= -warpFacingCosine || surfaceGap(point, hit) <= -overlap) continue;
    result.push({ node: n, target: hit.point.addScaledVector(hit.normal, -overlap).toArray() });
  }
  return result;
}

export interface SeamReport {
  largestGap: number;
  vertices: Uint32Array;
  gaps: Float32Array;
}

/**
 * Area-weighted normal of each welded region vertex on the deformed surface, in mesh-local space.
 * Welded, so duplicates along split normals or in unindexed scans share one.
 */
function* deformedNormals(region: WarpRegion, positions: Float32Array, first: Int32Array) {
  const normals = new Float32Array(region.weldedCount * 3);
  const { triangles } = region;
  for (let t = 0; t < triangles.length; t += 3) {
    if (t % 3072 === 0) yield;
    const a = first[triangles[t]] * 3,
      b = first[triangles[t + 1]] * 3,
      c = first[triangles[t + 2]] * 3;
    const ux = positions[b] - positions[a],
      uy = positions[b + 1] - positions[a + 1],
      uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a],
      vy = positions[c + 1] - positions[a + 1],
      vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    for (let k = 0; k < 3; k++) {
      const o = triangles[t + k] * 3;
      normals[o] += nx;
      normals[o + 1] += ny;
      normals[o + 2] += nz;
    }
  }
  return normals;
}

/**
 * Gaps of the region's painted vertices that face a neighbour in range, as `closeGapTargets`
 * counts them. A feather band is not measured, since Close gap does not pull it.
 */
export function* seamMeasurement(
  model: WarpModel,
  out: WarpOutput,
  neighbours: WarpNeighbour[],
): Generator<void, SeamReport | null> {
  const { region, matrix, blend } = model;
  const m = new Matrix4().fromArray(matrix);
  const first = new Int32Array(region.weldedCount).fill(-1);
  for (let g = 0; g < region.weldOf.length; g++) {
    if ((g & 4095) === 0) yield;
    const w = region.weldOf[g];
    if (w !== 0xffffffff && first[w] < 0) first[w] = g;
  }
  const normals = yield* deformedNormals(region, out.positions, first);
  // Local normals go to world by the normal matrix, which also turns them out on mirrored parts.
  const toWorld = new Matrix3().getNormalMatrix(m);
  const vertices: number[] = [];
  const gaps: number[] = [];
  const point = new Vector3(),
    normal = new Vector3();
  let largest = -Infinity;
  for (let v = 0; v < region.weldedCount; v++) {
    if (region.role[v] === WarpRole.Outside || first[v] < 0 || (blend && blend[v] !== 1)) continue;
    yield;
    point.fromArray(out.positions, first[v] * 3).applyMatrix4(m);
    const hit = nearestSurface(point, neighbours, warpNeighbourRange);
    if (!hit) continue;
    // Surface beside the seam, such as a side face running up to the wall, is not part of it.
    normal
      .fromArray(normals, v * 3)
      .applyMatrix3(toWorld)
      .normalize();
    if (normal.dot(hit.normal) >= -warpFacingCosine) continue;
    const d = surfaceGap(point, hit);
    vertices.push(v);
    gaps.push(d);
    if (d > largest) largest = d;
  }
  if (!vertices.length) return null;
  return {
    largestGap: largest,
    vertices: Uint32Array.from(vertices),
    gaps: Float32Array.from(gaps),
  };
}

export function measureSeam(model: WarpModel, out: WarpOutput, neighbours: WarpNeighbour[]) {
  const measurement = seamMeasurement(model, out, neighbours);
  let result = measurement.next();
  while (!result.done) result = measurement.next();
  return result.value;
}
