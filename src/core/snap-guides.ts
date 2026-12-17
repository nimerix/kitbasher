import type { BufferGeometry } from 'three';
import { partMatrix, triangleCount, uid, vec } from './geometry';
import { projectSnap } from './snapping';
import { facesUnderBrush, maxPaintTriangles } from './surfaces';
import type { Part, SceneDocument, SnapGuide, SurfacePoint } from './types';

/** Removing a guide also releases its connections. Erasing part of a mask only releases points
 * where the supporting triangle is gone. Nothing moves until the next transform. */
export function replaceGuides(scene: SceneDocument, part: Part, snaps: SnapGuide[]) {
  const joints = scene.joints.filter((joint) => {
    if (!joint.snap) return true;
    const { pointId, guideId } = joint.snap;
    if (joint.childId === part.id) return snaps.some((g) => g.id === pointId);
    if (joint.parentId !== part.id || guideId === null) return true;
    const guide = snaps.find((g) => g.id === guideId);
    if (!guide) return false;
    if (guide.kind !== 'area' || part.snaps?.includes(guide)) return true;
    const anchor = vec(joint.parentAnchor).applyMatrix4(partMatrix(part));
    return !!projectSnap(part, guide, anchor, 1e-5);
  });
  return {
    ...scene,
    joints: joints.length === scene.joints.length ? scene.joints : joints,
    parts: scene.parts.map((p) => (p.id === part.id ? { ...part, snaps } : p)),
  };
}

/** Original triangle numbers survive edits that change positions alone. */
function sameFaces(a: BufferGeometry, b: BufferGeometry) {
  if (triangleCount(a) !== triangleCount(b)) return false;
  if (a.index === b.index) return true;
  if (!a.index || !b.index) return false;
  const from = a.index.array,
    to = b.index.array;
  for (let i = 0; i < from.length; i++) if (from[i] !== to[i]) return false;
  return true;
}

export function replaceEditedPart(
  scene: SceneDocument,
  part: Part,
  next: Part,
  sameTopology?: boolean,
) {
  if (
    part.snaps?.some((g) => g.kind === 'area') &&
    !(sameTopology ?? sameFaces(part.geometry, next.geometry))
  )
    return replaceGuides(
      scene,
      next,
      part.snaps.filter((g) => g.kind !== 'area'),
    );
  return { ...scene, parts: scene.parts.map((p) => (p.id === part.id ? next : p)) };
}

/** One face mask per part can include multiple strokes and disconnected regions. */
export function paintSnapMask(
  part: Part,
  hit: SurfacePoint,
  face: number,
  radius: number,
  erase: boolean,
) {
  if (triangleCount(part.geometry) > maxPaintTriangles)
    throw new Error('Snap area painting supports up to 10 million triangles.');
  const area = part.snaps?.find((g) => g.kind === 'area');
  const previous = area?.faces ?? [];
  const touched = facesUnderBrush(part, hit, radius, face);
  const faces = new Set(previous);
  for (const id of touched) {
    if (erase) faces.delete(id);
    else faces.add(id);
  }
  if (faces.size === previous.length) return null;
  const mask: SnapGuide = {
    id: area?.id ?? uid(),
    kind: 'area',
    faces: [...faces].sort((a, b) => a - b),
  };
  const snaps = (part.snaps ?? []).filter((g) => g !== area);
  if (faces.size) snaps.push(mask);
  return { snaps, activeSnap: faces.size ? mask.id : null };
}
