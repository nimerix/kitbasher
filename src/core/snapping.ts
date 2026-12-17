import { CatmullRomCurve3, Line3, Vector3 } from 'three';
import { treeOf } from './clipping';
import { partMatrix, vec } from './geometry';
import { nearestSurface } from './nearest-surface';
import type { Part, SnapGuide } from './types';

type SnapPath = Extract<SnapGuide, { kind: 'line' | 'curve' }>;
const paths = new WeakMap<SnapPath, Vector3[]>();
const painted = new WeakMap<number[], ReadonlySet<number>>();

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
    let faces: ReadonlySet<number> | undefined;
    if (guide) {
      faces = painted.get(guide.faces);
      if (!faces) painted.set(guide.faces, (faces = new Set(guide.faces)));
    }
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
): SnapHit | null {
  const matrix = partMatrix(moving);
  let best: SnapHit | null = null,
    rank = Infinity,
    distance = Infinity;
  for (const source of moving.snaps ?? []) {
    if (source.kind !== 'point') continue;
    const position = vec(source.point).applyMatrix4(matrix);
    for (const part of parts) {
      if (!part.visible || part.id === moving.id || excluded?.has(part.id)) continue;
      const consider = (guide: SnapGuide | null, priority: number) => {
        if (priority > rank) return;
        const point = projectSnap(part, guide, position, range);
        if (!point) return;
        const squared = point.distanceToSquared(position);
        if (priority === rank && squared >= distance) return;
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
