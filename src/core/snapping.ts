import { Box3, CatmullRomCurve3, Line3, Ray, Vector3 } from 'three';
import { ExtendedTriangle } from 'three-mesh-bvh';
import { treeOf } from './clipping';
import { partMatrix, vec } from './geometry';
import { nearestSurface, type IndexedSurface } from './nearest-surface';
import { paintedIsland } from './surfaces';
import type { Part, SnapGuide } from './types';

type SnapPath = Extract<SnapGuide, { kind: 'line' | 'curve' }>;
const paths = new WeakMap<SnapPath, Vector3[]>();
const painted = new WeakMap<number[], ReadonlySet<number>>();
const islands = new WeakMap<number[], { geometry: Part['geometry']; faces: ReadonlySet<number> }>();

function paintedFaces(ids: number[]) {
  let faces = painted.get(ids);
  if (!faces) painted.set(ids, (faces = new Set(ids)));
  return faces;
}

/** The same finite segments are drawn and picked. Include every control point exactly. */
export function snapPath(guide: SnapPath) {
  let path = paths.get(guide);
  if (!path) {
    path = guide.points.map(vec);
    if (guide.kind === 'curve') path = new CatmullRomCurve3(path).getPoints(32 * (path.length - 1));
    paths.set(guide, path);
  }
  return path;
}

function indexedMesh(
  part: Part,
  area: Extract<SnapGuide, { kind: 'area' }> | null,
  matrix = partMatrix(part),
): IndexedSurface | null {
  const tree = treeOf(part.geometry);
  if (!tree) return null;
  return {
    part,
    tree,
    matrix,
    inverse: matrix.clone().invert(),
    faces: area ? paintedFaces(area.faces) : undefined,
  };
}

/** A connected point stays on the same painted island. Moving into a thin wall must not pick
 * up the opposite face. In that case follow only the drag along the current surface. */
export function slideSnap(part: Part, guide: SnapGuide | null, previous: Vector3, delta: Vector3) {
  const requested = previous.clone().add(delta);
  if (guide && guide.kind !== 'area') return projectSnap(part, guide, requested);
  const mesh = indexedMesh(part, guide);
  if (!mesh) return null;
  const contact = nearestSurface(previous, [mesh], Infinity);
  if (!contact) return null;
  if (guide) {
    let island = islands.get(guide.faces);
    if (island?.geometry !== part.geometry || !island.faces.has(contact.face)) {
      island = {
        geometry: part.geometry,
        faces: paintedIsland(part.geometry, guide.faces, contact.face),
      };
      islands.set(guide.faces, island);
    }
    mesh.faces = island.faces;
  }
  const next = nearestSurface(requested, [mesh], Infinity);
  if (!next) return null;
  if (contact.normal.dot(next.normal) >= 0) return next.point;
  const tangent = delta.clone().projectOnPlane(contact.normal);
  return nearestSurface(previous.clone().add(tangent), [mesh], Infinity)?.point ?? null;
}

/** Closest point on a guide, or anywhere on the part for a whole-surface snap. */
export function projectSnap(part: Part, guide: SnapGuide | null, point: Vector3, range = Infinity) {
  const matrix = partMatrix(part);
  if (!guide || guide.kind === 'area') {
    if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
    if (part.geometry.boundingBox!.clone().applyMatrix4(matrix).distanceToPoint(point) > range)
      return null;
    const mesh = indexedMesh(part, guide, matrix);
    return mesh ? (nearestSurface(point, [mesh], range)?.point ?? null) : null;
  }
  if (guide.kind === 'point') {
    const candidate = vec(guide.point).applyMatrix4(matrix);
    return candidate.distanceToSquared(point) <= range ** 2 ? candidate : null;
  }
  // Project in world space. The nearest local segment can change under nonuniform scale.
  const path = snapPath(guide);
  const line = new Line3(),
    candidate = new Vector3();
  line.start.copy(path[0]).applyMatrix4(matrix);
  let best: Vector3 | null = null,
    distance = range ** 2;
  for (let i = 1; i < path.length; i++) {
    line.end.copy(path[i]).applyMatrix4(matrix);
    line.closestPointToPoint(point, true, candidate);
    const squared = candidate.distanceToSquared(point);
    if (squared <= distance) {
      (best ??= new Vector3()).copy(candidate);
      distance = squared;
    }
    line.start.copy(line.end);
  }
  return best;
}

interface Crossing {
  point: Vector3;
  travel: number;
  gap: number;
}

// Allow for rounding when subtracting world positions far from the origin.
// For squared gaps the same positional error scales with the gap itself.
function meshRoundoff(position: Vector3, distance: number) {
  return 16 * Number.EPSILON * (position.length() + distance);
}

function faceGapTolerance(position: Vector3, gapSquared: number) {
  const gap = Math.sqrt(gapSquared);
  return Math.max(1e-16, meshRoundoff(position, gap) * gap);
}

/** Catch targets crossed between pointer events. Use world coordinates for both the stroke
 * and target, including when the target is stretched or mirrored. */
function crossedGuide(
  part: Part,
  guide: SnapGuide | null,
  motion: Line3,
  maxGapSquared: number,
): Crossing | null {
  const matrix = partMatrix(part);
  const ray = new Ray(motion.start, motion.delta(new Vector3()).normalize());
  const lengthSquared = motion.distanceSq();
  const onGuide = new Vector3(),
    onDrag = new Vector3();
  let firstParallel = false;
  let first: Crossing | null = null;
  const consider = (parallel = false) => {
    const travel = motion.start.distanceToSquared(onDrag);
    if (travel <= 1e-16 || travel >= lengthSquared) return;
    const gap = onDrag.distanceToSquared(onGuide);
    if (gap > maxGapSquared) return;
    // Resolve a whole path or patch as one target. Prefer the closest pass, breaking ties
    // by distance along the drag so a thin mesh catches the entry face, not the exit.
    if (first) {
      const tolerance =
        parallel || firstParallel ? faceGapTolerance(motion.end, Math.min(gap, first.gap)) : 1e-16;
      if (
        gap > first.gap + tolerance ||
        (Math.abs(gap - first.gap) <= tolerance && travel >= first.travel)
      )
        return;
    }
    firstParallel = parallel;
    first = { point: onGuide.clone(), travel, gap };
  };
  if (guide?.kind === 'point') {
    onGuide.copy(vec(guide.point)).applyMatrix4(matrix);
    motion.closestPointToPoint(onGuide, true, onDrag);
    consider();
  } else if (guide && guide.kind !== 'area') {
    const path = snapPath(guide),
      a = path[0].clone().applyMatrix4(matrix),
      b = new Vector3();
    for (let i = 1; i < path.length; i++) {
      b.copy(path[i]).applyMatrix4(matrix);
      ray.distanceSqToSegment(a, b, onDrag, onGuide);
      consider();
      a.copy(b);
    }
  } else {
    const bounds = new Box3(),
      entry = new Vector3();
    // An interior closest approach is perpendicular to the drag. Its distance to the
    // midpoint is bounded by the gap and half the length, even on a diagonal stroke.
    const middle = motion.getCenter(new Vector3());
    const radius = Math.sqrt(maxGapSquared + lengthSquared / 4);
    const range = Math.sqrt(maxGapSquared);
    const reaches = (box: Box3) => {
      bounds.copy(box).applyMatrix4(matrix);
      if (bounds.distanceToPoint(middle) > radius + 1e-10) return false;
      // Rounding a box edge inward can hide a face parallel to the drag.
      bounds.expandByScalar(range + 1e-10);
      if (bounds.containsPoint(motion.start)) return true;
      return (
        !!ray.intersectBox(bounds, entry) &&
        entry.distanceToSquared(motion.start) <=
          (first && first.gap <= 1e-16 ? first.travel : lengthSquared)
      );
    };
    if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
    if (!reaches(part.geometry.boundingBox!)) return null;
    const faces = guide && paintedFaces(guide.faces);
    const triangle = new ExtendedTriangle();
    const normal = new Vector3();
    // Subtracting two large world positions can tilt a short parallel stroke.
    const length = Math.sqrt(lengthSquared);
    const parallelTolerance = meshRoundoff(motion.end, length) / length;
    const edge = (a: Vector3, b: Vector3) => {
      ray.distanceSqToSegment(a, b, onDrag, onGuide);
      consider(true);
    };
    treeOf(part.geometry)?.shapecast({
      intersectsBounds: reaches,
      intersectsTriangle: (tri, face) => {
        if (faces && !faces.has(face)) return false;
        triangle.a.copy(tri.a).applyMatrix4(matrix);
        triangle.b.copy(tri.b).applyMatrix4(matrix);
        triangle.c.copy(tri.c).applyMatrix4(matrix);
        // A parallel drag can be equally close along a whole interval. The triangle
        // query may return its far end, so test the edges for the first contact.
        if (Math.abs(triangle.getNormal(normal).dot(ray.direction)) <= parallelTolerance) {
          edge(triangle.a, triangle.b);
          edge(triangle.b, triangle.c);
          edge(triangle.c, triangle.a);
        } else {
          triangle.needsUpdate = true;
          triangle.closestPointToSegment(motion, onGuide, onDrag);
          consider();
        }
        return false;
      },
    });
  }
  return first;
}

export interface SnapHit {
  source: Extract<SnapGuide, { kind: 'point' }>;
  part: Part;
  guide: SnapGuide | null;
  point: Vector3;
}

/** Marked points win over paths and paint. Whole surfaces fill in where no guide is in reach. */
export function nearestSnap(
  moving: Part,
  parts: Part[],
  range: number,
  surface: boolean,
  excluded?: ReadonlySet<string>,
  move?: { from: Part; continuous: boolean },
): SnapHit | null {
  const matrix = partMatrix(moving),
    before = move && partMatrix(move.from);
  let best: SnapHit | null = null,
    rank = Infinity,
    travel = Infinity,
    distance = Infinity;
  for (const source of moving.snaps ?? []) {
    if (source.kind !== 'point') continue;
    const position = vec(source.point).applyMatrix4(matrix);
    const start = before && vec(source.point).applyMatrix4(before);
    const travelSquared = start && move?.continuous ? start.distanceToSquared(position) : 0;
    const motion = start && travelSquared > 1e-16 ? new Line3(start, position) : null;
    // For short moves the ordinary endpoint lookup can also rule out a crossing.
    // The longest possible distance from the end to a passing target is the hypotenuse.
    const short = motion && travelSquared <= range ** 2;
    const reach = short ? Math.sqrt(range ** 2 + travelSquared) : range;
    for (const part of parts) {
      if (!part.visible || part.id === moving.id || excluded?.has(part.id)) continue;
      const consider = (guide: SnapGuide | null, priority: number) => {
        if (priority > rank) return;
        const nearby = projectSnap(part, guide, position, reach);
        if (short && !nearby) return;
        const endGap = nearby?.distanceToSquared(position) ?? Infinity;
        const end = endGap <= range ** 2 ? nearby : null;
        const mesh = !guide || guide.kind === 'area';
        const tolerance = motion && mesh && end ? faceGapTolerance(position, endGap) : 1e-16;
        const endLimit = endGap + tolerance;
        // A crossing must improve on the start and at least tie the end. A wide capture
        // range should not make a short withdrawal scan the entire surrounding mesh.
        let last: Vector3 | null | undefined;
        // Keep the squared distance for exact ties. Squaring a rounded root can drop
        // the earlier contact on an edge in favor of the drag endpoint.
        let limitSquared = range ** 2;
        if (short && mesh) {
          last = projectSnap(part, guide, motion.start, range);
          if (last) limitSquared = Math.min(limitSquared, last.distanceToSquared(motion.start));
          if (end) limitSquared = Math.min(limitSquared, endLimit);
        }
        const pass = motion && crossedGuide(part, guide, motion, limitSquared);
        const crossed = pass && (!end || pass.gap <= endLimit) ? pass : null;
        const point = crossed?.point ?? end;
        if (!point) return;
        const squared = crossed?.gap ?? point.distanceToSquared(position);
        if (start) {
          // Ignore a released guide while pulling away, without masking a nearby new target.
          if (last === undefined) last = projectSnap(part, guide, start, range);
          if (last) {
            const allowance = mesh ? faceGapTolerance(start, squared) : 1e-16;
            if (last.distanceToSquared(start) <= squared + allowance) return;
          }
        }
        const along = crossed?.travel ?? Infinity;
        if (priority === rank && (along > travel || (along === travel && squared >= distance)))
          return;
        travel = along;
        best = { source, part, guide, point };
        rank = priority;
        distance = squared;
      };
      for (const guide of part.snaps ?? []) consider(guide, guide.kind === 'point' ? 0 : 1);
      if (surface) consider(null, 2);
    }
  }
  return best;
}
