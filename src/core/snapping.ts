import { Box3, CatmullRomCurve3, Line3, Ray, Vector3 } from 'three';
import { ExtendedTriangle } from 'three-mesh-bvh';
import { treeOf } from './clipping';
import { partMatrix, vec } from './geometry';
import { nearestSurface } from './nearest-surface';
import type { Part, SnapGuide } from './types';

type SnapPath = Extract<SnapGuide, { kind: 'line' | 'curve' }>;
const paths = new WeakMap<SnapPath, Vector3[]>();
const painted = new WeakMap<number[], ReadonlySet<number>>();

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

/** Closest point on a guide, or anywhere on the part for a whole-surface snap. */
export function projectSnap(part: Part, guide: SnapGuide | null, point: Vector3, range = Infinity) {
  const matrix = partMatrix(part);
  if (!guide || guide.kind === 'area') {
    if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
    if (part.geometry.boundingBox!.clone().applyMatrix4(matrix).distanceToPoint(point) > range)
      return null;
    const tree = treeOf(part.geometry);
    if (!tree) return null;
    const faces = guide ? paintedFaces(guide.faces) : undefined;
    return (
      nearestSurface(
        point,
        [{ part, tree, matrix, inverse: matrix.clone().invert(), faces }],
        range,
      )?.point ?? null
    );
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

/** Catch targets crossed between pointer events. Use world coordinates for both the stroke
 * and target, including when the target is stretched or mirrored. */
function crossedGuide(
  part: Part,
  guide: SnapGuide | null,
  motion: Line3,
  range: number,
): Crossing | null {
  const matrix = partMatrix(part);
  const ray = new Ray(motion.start, motion.delta(new Vector3()).normalize());
  const onGuide = new Vector3(),
    onDrag = new Vector3();
  let first: Crossing | null = null;
  const consider = () => {
    const travel = motion.start.distanceToSquared(onDrag);
    if (travel <= 1e-16 || travel >= motion.distanceSq()) return;
    const gap = onDrag.distanceToSquared(onGuide);
    // Resolve a whole path or patch as one target. Prefer the closest pass, breaking ties
    // by distance along the drag so a thin mesh catches the entry face, not the exit.
    if (
      gap > range * range ||
      (first &&
        (gap > first.gap + 1e-16 || (Math.abs(gap - first.gap) <= 1e-16 && travel >= first.travel)))
    )
      return;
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
    const reaches = (box: Box3) => {
      bounds.copy(box).applyMatrix4(matrix).expandByScalar(range);
      if (bounds.containsPoint(motion.start)) return true;
      return (
        !!ray.intersectBox(bounds, entry) &&
        entry.distanceToSquared(motion.start) <=
          (first && first.gap <= 1e-16 ? first.travel : motion.distanceSq())
      );
    };
    if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
    if (!reaches(part.geometry.boundingBox!)) return null;
    const faces = guide && paintedFaces(guide.faces);
    const triangle = new ExtendedTriangle();
    treeOf(part.geometry)?.shapecast({
      intersectsBounds: reaches,
      intersectsTriangle: (tri, face) => {
        if (faces && !faces.has(face)) return false;
        triangle.a.copy(tri.a).applyMatrix4(matrix);
        triangle.b.copy(tri.b).applyMatrix4(matrix);
        triangle.c.copy(tri.c).applyMatrix4(matrix);
        triangle.needsUpdate = true;
        triangle.closestPointToSegment(motion, onGuide, onDrag);
        consider();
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
    const motion =
      start && move?.continuous && start.distanceToSquared(position) > range ** 2
        ? new Line3(start, position)
        : null;
    for (const part of parts) {
      if (!part.visible || part.id === moving.id || excluded?.has(part.id)) continue;
      const consider = (guide: SnapGuide | null, priority: number) => {
        if (priority > rank) return;
        const end = projectSnap(part, guide, position, range);
        const pass = motion && crossedGuide(part, guide, motion, range);
        const crossed =
          pass && (!end || pass.gap <= end.distanceToSquared(position) + 1e-16) ? pass : null;
        const point = crossed?.point ?? end;
        if (!point) return;
        const squared = crossed?.gap ?? point.distanceToSquared(position);
        if (start) {
          // Ignore a released guide while pulling away, without masking a nearby new target.
          const last = projectSnap(part, guide, start, range);
          if (last && last.distanceToSquared(start) <= squared + 1e-16) return;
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
