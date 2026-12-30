import { Box3, BufferAttribute, BufferGeometry, Line3, Matrix4, Triangle, Vector3 } from 'three';
import { Evaluator, INTERSECTION } from 'three-bvh-csg';
import { PreparedBrush as Brush } from './boolean-topology';
import { ExtendedTriangle, type HitPointInfo, type MeshBVH } from 'three-mesh-bvh';
import { computedNormals, positionBounds } from './mesh-arrays';
import { pointQuery } from './point-query';
import { buildSpatialIndex } from './spatial-index';
import { readFace } from './surfaces';
import { assertClosed } from './merge';
import type {
  InspectionMesh,
  InspectionProgress,
  InspectionRequest,
  InspectionResult,
} from './inspection-types';
import type { Part } from './types';

const identity = new Matrix4();
const maxBandTriangles = 250000;
const maxBandQueries = 2000000;

/** Inspection geometries have one root. Check the actual split, since
 * coincident centroids can leave even a large mesh in one leaf. */
function singleLeaf(tree: MeshBVH) {
  let leaf = false;
  tree.traverse((_, isLeaf) => {
    leaf = isLeaf;
    return true; // Skip the root's children.
  });
  return leaf;
}

/** For coplanar intersections the library returns a zero gap but uses
 * the origin as a placeholder for both points. The face IDs are in tree
 * order. Test edges in both directions to cover crossings and containment. */
function locateContact(treeA: MeshBVH, treeB: MeshBVH, one: HitPointInfo, two: HitPointInfo) {
  if (one.distance !== 0 || one.point.lengthSq() || two.point.lengthSq()) return;
  const a = new ExtendedTriangle();
  const b = new ExtendedTriangle();
  readFace(treeA.geometry, treeA.resolveTriangleIndex(one.faceIndex), a);
  readFace(treeB.geometry, treeB.resolveTriangleIndex(two.faceIndex), b);
  if (a.distanceToPoint(one.point) === 0 && b.distanceToPoint(two.point) === 0) return;

  const edge = new Line3();
  const onFace = new Vector3();
  const onEdge = new Vector3();
  let closest = Infinity;
  for (const [face, other] of [
    [a, b],
    [b, a],
  ]) {
    const vertices = [other.a, other.b, other.c];
    for (let i = 0; i < 3; i++) {
      edge.set(vertices[i], vertices[(i + 1) % 3]);
      const gap = face.closestPointToSegment(edge, onFace, onEdge);
      if (gap < closest) {
        closest = gap;
        one.point.copy(onFace).lerp(onEdge, 0.5);
        two.point.copy(one.point);
        if (gap === 0) return;
      }
    }
  }
}

export function inspectionGeometry(mesh: InspectionMesh, consume = false) {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    'position',
    new BufferAttribute(consume ? mesh.positions : mesh.positions.slice(), 3),
  );
  if (mesh.indices)
    geometry.setIndex(new BufferAttribute(consume ? mesh.indices : mesh.indices.slice(), 1));
  const matrix = new Matrix4().fromArray(mesh.matrix);
  geometry.applyMatrix4(matrix);
  if (matrix.determinant() < 0) {
    // Reflections reverse winding. Restore outward faces for the solid intersection.
    if (geometry.index) {
      const index = geometry.index;
      for (let i = 0; i < index.count; i += 3) {
        const b = index.getX(i + 1);
        index.setX(i + 1, index.getX(i + 2));
        index.setX(i + 2, b);
      }
    } else {
      const position = geometry.getAttribute('position');
      const vertex = new Vector3();
      for (let i = 0; i < position.count; i += 3) {
        vertex.fromBufferAttribute(position, i + 1);
        position.setXYZ(i + 1, position.getX(i + 2), position.getY(i + 2), position.getZ(i + 2));
        position.setXYZ(i + 2, vertex.x, vertex.y, vertex.z);
      }
    }
  }
  const positions = geometry.getAttribute('position').array as Float32Array;
  const normals = computedNormals(positions, geometry.index?.array);
  geometry.setAttribute('normal', new BufferAttribute(normals, 3));
  geometry.boundingBox = positionBounds(positions);
  return geometry;
}

function positionsOf(geometry: BufferGeometry) {
  const position = geometry.getAttribute('position');
  const count = geometry.index?.count ?? position.count;
  const result = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const vertex = geometry.index?.getX(i) ?? i;
    result[i * 3] = position.getX(vertex);
    result[i * 3 + 1] = position.getY(vertex);
    result[i * 3 + 2] = position.getZ(vertex);
  }
  return result;
}

/** Translation-independent signed tetrahedra, also for scans far from the origin. */
export function solidVolume(geometry: BufferGeometry) {
  const position = geometry.getAttribute('position');
  if (!position?.count) return 0;
  const origin = new Vector3().fromBufferAttribute(position, 0);
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3();
  let volume = 0;
  for (let i = 0, count = geometry.index?.count ?? position.count; i < count; i += 3) {
    a.fromBufferAttribute(position, geometry.index?.getX(i) ?? i).sub(origin);
    b.fromBufferAttribute(position, geometry.index?.getX(i + 1) ?? i + 1).sub(origin);
    c.fromBufferAttribute(position, geometry.index?.getX(i + 2) ?? i + 2).sub(origin);
    volume += a.dot(b.cross(c));
  }
  return Math.abs(volume / 6);
}

interface Sample {
  point: Vector3;
  distance: number;
  face: number;
}
interface BandBudget {
  queries: number;
  triangles: number;
  exhausted: boolean;
}

/** Adaptive surface-distance clipping; exact triangle queries keep coarse faces in the search. */
function surfaceBand(
  geometry: BufferGeometry,
  other: MeshBVH,
  threshold: number,
  resolution: number,
  budget: BandBudget,
  onProgress?: (fraction: number) => void,
) {
  let positions = new Float32Array(0);
  let length = 0;
  const source = geometry.getAttribute('position');
  const targetBox = other.geometry.boundingBox!.clone().expandByScalar(threshold);
  const box = new Box3();
  const triangle = new ExtendedTriangle();
  const hit = { point: new Vector3(), distance: 0, faceIndex: 0 };
  const query = pointQuery(other);
  // A shared vertex or edge midpoint has exactly the same target. Limit
  // storage to a single local table, even when a scan has millions of faces.
  const cache: (Sample | undefined)[] = new Array(8192);
  const frequency = 4 / resolution;
  const sample = (point: Vector3): Sample => {
    budget.queries++;
    const key =
      (Math.imul(Math.round(point.x * frequency), 73856093) ^
        Math.imul(Math.round(point.y * frequency), 19349663) ^
        Math.imul(Math.round(point.z * frequency), 83492791)) &
      8191;
    const known = cache[key];
    if (
      known &&
      Object.is(known.point.x, point.x) &&
      Object.is(known.point.y, point.y) &&
      Object.is(known.point.z, point.z)
    )
      return known;
    query.closest(point, hit);
    return (cache[key] = { point, distance: hit.distance, face: hit.faceIndex });
  };
  const area = new Triangle();
  const limit = threshold + 1e-7;
  const emit = (a: Vector3, b: Vector3, c: Vector3) => {
    if (budget.triangles >= maxBandTriangles) {
      budget.exhausted = true;
      return;
    }
    if (area.set(a, b, c).getArea() < 1e-12) return;
    if (length === positions.length) {
      const next = new Float32Array(Math.min(9 * maxBandTriangles, Math.max(576, length * 2)));
      next.set(positions);
      positions = next;
    }
    positions[length++] = a.x;
    positions[length++] = a.y;
    positions[length++] = a.z;
    positions[length++] = b.x;
    positions[length++] = b.y;
    positions[length++] = b.z;
    positions[length++] = c.x;
    positions[length++] = c.y;
    positions[length++] = c.z;
    budget.triangles++;
  };
  const overlapsBand = (a: Sample, b: Sample, c: Sample) => {
    triangle.set(a.point, b.point, c.point);
    triangle.needsUpdate = true;
    box
      .makeEmpty()
      .expandByPoint(a.point)
      .expandByPoint(b.point)
      .expandByPoint(c.point)
      .expandByScalar(limit);
    return other.shapecast({
      intersectsBounds: (bounds) => bounds.intersectsBox(box),
      intersectsTriangle: (otherTriangle) => {
        budget.queries++;
        const { a, b, c } = otherTriangle;
        if (
          Math.min(a.x, b.x, c.x) > box.max.x ||
          Math.max(a.x, b.x, c.x) < box.min.x ||
          Math.min(a.y, b.y, c.y) > box.max.y ||
          Math.max(a.y, b.y, c.y) < box.min.y ||
          Math.min(a.z, b.z, c.z) > box.max.z ||
          Math.max(a.z, b.z, c.z) < box.min.z
        )
          return false;
        return otherTriangle.distanceToTriangle(triangle) <= limit;
      },
    });
  };
  const visit = (a: Sample, b: Sample, c: Sample, depth: number) => {
    if (budget.exhausted) return;
    if (budget.queries > maxBandQueries) {
      budget.exhausted = true;
      return;
    }
    const insideA = a.distance <= limit;
    const insideB = b.distance <= limit;
    const insideC = c.distance <= limit;
    const allInside = insideA && insideB && insideC;
    const ab = a.point.distanceTo(b.point);
    const bc = b.point.distanceTo(c.point);
    const ca = c.point.distanceTo(a.point);
    const longest = Math.max(ab, bc, ca);
    // Distance to a single triangle is convex, so this whole source face is in range.
    if (
      allInside &&
      ((a.face === b.face && b.face === c.face) ||
        Math.max(a.distance, b.distance, c.distance) + longest <= threshold)
    ) {
      emit(a.point, b.point, c.point);
      return;
    }
    const split = longest > resolution && depth < 20;
    // A close vertex already proves contact. With three outside vertices
    // only a subdividable triangle could still emit any clipped surface.
    if (!insideA && !insideB && !insideC) {
      if (!split || Math.max(a.distance, b.distance, c.distance) > limit + longest) return;
      // If an interior point is within the band, the barycentric average
      // of squared vertex distances to its hit is at most r² + longest²/3.
      const nearest = Math.min(a.distance, b.distance, c.distance);
      if (nearest * nearest > (limit * limit + (longest * longest) / 3) * (1 + 1e-12)) return;
      if (!overlapsBand(a, b, c)) return;
    }
    if (split) {
      if (ab === longest) {
        const mid = sample(a.point.clone().add(b.point).multiplyScalar(0.5));
        visit(a, mid, c, depth + 1);
        visit(mid, b, c, depth + 1);
      } else if (bc === longest) {
        const mid = sample(b.point.clone().add(c.point).multiplyScalar(0.5));
        visit(a, b, mid, depth + 1);
        visit(a, mid, c, depth + 1);
      } else {
        const mid = sample(c.point.clone().add(a.point).multiplyScalar(0.5));
        visit(a, b, mid, depth + 1);
        visit(mid, b, c, depth + 1);
      }
      return;
    }
    if (allInside) {
      emit(a.point, b.point, c.point);
      return;
    }
    const polygon: Vector3[] = [];
    for (const [from, to] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const insideFrom = from.distance <= limit;
      const insideTo = to.distance <= limit;
      if (insideFrom) polygon.push(from.point);
      if (insideFrom !== insideTo)
        polygon.push(
          from.point
            .clone()
            .lerp(to.point, (threshold - from.distance) / (to.distance - from.distance)),
        );
    }
    for (let i = 1; i + 1 < polygon.length; i++) emit(polygon[0], polygon[i], polygon[i + 1]);
  };
  for (
    let i = 0, count = geometry.index?.count ?? source.count;
    i < count && !budget.exhausted;
    i += 3
  ) {
    if (i % 1536 === 0) onProgress?.(i / count);
    const a = new Vector3().fromBufferAttribute(source, geometry.index?.getX(i) ?? i);
    const b = new Vector3().fromBufferAttribute(source, geometry.index?.getX(i + 1) ?? i + 1);
    const c = new Vector3().fromBufferAttribute(source, geometry.index?.getX(i + 2) ?? i + 2);
    if (
      !box.makeEmpty().expandByPoint(a).expandByPoint(b).expandByPoint(c).intersectsBox(targetBox)
    )
      continue;
    visit(sample(a), sample(b), sample(c), 0);
  }
  if (!budget.exhausted) onProgress?.(1);
  return length === positions.length ? positions : positions.slice(0, length);
}

export function inspectMeshes(
  request: InspectionRequest,
  onProgress?: (progress: InspectionProgress) => void,
  options?: { consumeTransferred?: boolean },
): InspectionResult {
  if (!Number.isFinite(request.distance) || request.distance < 0)
    throw new Error('Enter a non-negative inspection distance in mm.');
  const report = (stage: InspectionProgress['stage'], detail: string, fraction: number | null) =>
    onProgress?.({ stage, detail, fraction });
  const geometries: BufferGeometry[] = [];
  const brushes: Brush[] = [];
  const result: InspectionResult = {
    overlaps: [],
    surfaces: [],
    pairs: [],
    solidParts: [],
    checkedPairs: 0,
    solidPairs: 0,
    resolution: 0,
    warnings: [],
  };
  try {
    // A worker can rebase transferred buffers in place on their last use.
    // Other callers, including the live host, retain ownership of all inputs.
    const last = new Map<ArrayBufferLike, number>();
    if (options?.consumeTransferred)
      request.meshes.forEach((mesh, i) => {
        last.set(mesh.positions.buffer, i);
        if (mesh.indices) last.set(mesh.indices.buffer, i);
      });
    request.meshes.forEach((mesh, i) => {
      report(
        'preparing',
        `Preparing part ${i + 1} of ${request.meshes.length}: ${mesh.name}`,
        null,
      );
      const consume =
        last.get(mesh.positions.buffer) === i &&
        (!mesh.indices || last.get(mesh.indices.buffer) === i);
      geometries.push(inspectionGeometry(mesh, consume));
    });
    const maxSize = geometries.reduce(
      (size, geometry) => Math.max(size, ...geometry.boundingBox!.getSize(new Vector3()).toArray()),
      1,
    );
    result.resolution = Math.max(request.distance / 4, maxSize / 2048, 0.0001);
    const bvh = geometries.map((geometry, i) => {
      const detail = `Indexing part ${i + 1} of ${geometries.length}: ${request.meshes[i].name}`;
      report('indexing', detail, 0);
      return buildSpatialIndex(geometry, {
        targetLeafSize: 8,
        onProgress: (fraction) => report('indexing', detail, fraction),
      });
    });
    geometries.forEach((geometry, i) => {
      geometry.boundsTree = bvh[i];
    });
    const closed = geometries.map((geometry, i) => {
      report(
        'validating',
        `Checking solid geometry ${i + 1} of ${geometries.length}: ${request.meshes[i].name}`,
        null,
      );
      try {
        assertClosed({ name: request.meshes[i].name, geometry } as Part);
        result.solidParts.push(request.meshes[i].id);
        return true;
      } catch {
        result.warnings.push({
          partIds: [request.meshes[i].id],
          message: `${request.meshes[i].name}: solid overlap unavailable for open or non-manifold geometry. Nearby surfaces are still checked.`,
        });
        return false;
      }
    });
    const volumes: number[] = [];
    const evaluator = new Evaluator();
    evaluator.attributes = ['position', 'normal'];
    evaluator.useGroups = false;
    const budget: BandBudget = { queries: 0, triangles: 0, exhausted: false };
    const totalPairs = (geometries.length * (geometries.length - 1)) / 2;
    for (let a = 0; a < geometries.length; a++) {
      const reach = geometries[a].boundingBox!.clone().expandByScalar(request.distance);
      for (let b = a + 1; b < geometries.length; b++) {
        const meshA = request.meshes[a],
          meshB = request.meshes[b];
        const pairLabel = `pair ${result.checkedPairs + 1} of ${totalPairs}: ${meshA.name} / ${meshB.name}`;
        report('pairs', `Checking ${pairLabel}`, result.checkedPairs / totalPairs);
        result.checkedPairs++;
        if (closed[a] && closed[b]) result.solidPairs++;
        const geometryA = geometries[a],
          geometryB = geometries[b];
        if (!reach.intersectsBox(geometryB.boundingBox!)) continue;
        const one = { point: new Vector3(), distance: 0, faceIndex: 0 };
        const two = { point: new Vector3(), distance: 0, faceIndex: 0 };
        // three-mesh-bvh 0.9.18 seeds its inner bounds test while descending
        // the outer tree. A leaf root skips that step and can prune the other
        // tree with bounds from an earlier pair. Put the split tree first,
        // keeping each target with its own part. Two leaves need no pruning.
        // PreparedBrush can replace either tree while intersecting an earlier
        // pair. The nested search reads boundsTree, so use those same trees.
        const treeA = geometryA.boundsTree as MeshBVH;
        const treeB = geometryB.boundsTree as MeshBVH;
        if (singleLeaf(treeA) && !singleLeaf(treeB))
          treeB.closestPointToGeometry(geometryA, identity, two, one);
        else treeA.closestPointToGeometry(geometryB, identity, one, two);
        locateContact(treeA, treeB, one, two);
        let volume: number | null = closed[a] && closed[b] ? 0 : null;
        if (volume !== null && geometryA.boundingBox!.intersectsBox(geometryB.boundingBox!)) {
          let intersection: Brush | null = null;
          try {
            // The solid evaluator is synchronous and has no progress callback.
            report('overlap', `Calculating solid overlap for ${pairLabel}`, null);
            const brushA = (brushes[a] ??= new Brush(geometryA));
            const brushB = (brushes[b] ??= new Brush(geometryB));
            brushA.updateMatrixWorld(true);
            brushB.updateMatrixWorld(true);
            intersection = evaluator.evaluate(brushA, brushB, INTERSECTION);
            volume = solidVolume(intersection.geometry);
            const epsilon = Math.max(
              1e-10,
              Math.min(
                (volumes[a] ??= solidVolume(geometryA)),
                (volumes[b] ??= solidVolume(geometryB)),
              ) * 1e-9,
            );
            if (volume > epsilon)
              result.overlaps.push({
                a: meshA.id,
                b: meshB.id,
                positions: positionsOf(intersection.geometry),
              });
            else volume = 0;
          } catch {
            volume = null;
            result.solidPairs--;
            result.warnings.push({
              partIds: [meshA.id, meshB.id],
              message: `${meshA.name} / ${meshB.name}: solid intersection failed. Nearby surfaces are still checked.`,
            });
          } finally {
            intersection?.geometry.dispose();
          }
        }
        if (one.distance <= request.distance + 1e-7 || volume === null || volume > 0) {
          result.pairs.push({
            a: meshA.id,
            b: meshB.id,
            nameA: meshA.name,
            nameB: meshB.name,
            volume,
            distance: one.distance,
            points: [one.point.toArray(), two.point.toArray()],
          });
        }
        if (request.surfaces !== false && one.distance <= request.distance + 1e-7) {
          const detail = `Checking nearby surfaces for ${pairLabel}`;
          report('surfaces', detail, 0);
          const bandA = surfaceBand(
            geometryA,
            bvh[b],
            request.distance,
            result.resolution,
            budget,
            (fraction) => report('surfaces', detail, fraction / 2),
          );
          const bandB = surfaceBand(
            geometryB,
            bvh[a],
            request.distance,
            result.resolution,
            budget,
            (fraction) => report('surfaces', detail, 0.5 + fraction / 2),
          );
          // Keep the contributing pair so a cached all-parts analysis can be scoped safely.
          if (bandA.length)
            result.surfaces.push({
              id: meshA.id,
              otherId: meshB.id,
              positions: bandA,
            });
          if (bandB.length)
            result.surfaces.push({
              id: meshB.id,
              otherId: meshA.id,
              positions: bandB,
            });
        }
      }
    }
    report('finishing', `Preparing results for ${result.checkedPairs} checked pairs`, null);
    if (budget.exhausted)
      result.warnings.push({
        partIds: [],
        message:
          'Surface band is incomplete: the scan exceeded the inspection detail budget. Solid overlap results are separate.',
      });
    return result;
  } finally {
    brushes.forEach((brush) => brush?.disposeCacheData());
    geometries.forEach((geometry) => geometry.dispose());
  }
}
