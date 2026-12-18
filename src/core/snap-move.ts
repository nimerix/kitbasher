import { Quaternion, Vector3 } from 'three';
import {
  anchorError,
  carriedPartIds,
  isJointConnected,
  movesWithAncestor,
  translationIsPinned,
} from './constraints';
import { partMatrix, partSize, poseAtPivot, quat, uid, vec } from './geometry';
import { hiddenByIsolation } from './isolation';
import { nearestSnap, slideSnap } from './snapping';
import type { Joint, Part, SceneDocument, Vec3, ViewSettings } from './types';

interface Approach {
  from: Vec3;
  to: Vec3;
  interrupted: boolean;
}

/** Handle positions are absolute from pointer-down. After contact use only the new motion. */
export interface SnapDrag {
  eye?: Vector3;
  alt?: boolean;
  previous?: Vec3;
  detached?: Vector3;
  /** The unseated pointer segment, consumed by the next drag sample. */
  approach?: Approach;
}

interface SnapState {
  scene: SceneDocument;
  view: ViewSettings;
  isolated: string[] | null;
  nearbyParts: string[] | null;
}

interface Move {
  scene: SceneDocument;
  pose: Part;
  /** A new or sliding connection, installed only after the placement solver seats it. */
  seat?: Joint;
  retry?: { drag: SnapDrag; from: Vec3; to: Vec3 };
}

/** No existing part may follow the moving part and also become its parent. */
function excludedTargets(state: Omit<SnapState, 'view'>, id: string) {
  const { scene, isolated, nearbyParts } = state;
  const descendants = new Set([id]);
  for (const parent of descendants) {
    // A paused joint could be reconnected, so it also counts when checking for cycles.
    for (const joint of scene.joints) if (joint.parentId === parent) descendants.add(joint.childId);
    for (const plane of scene.constraints ?? [])
      if (plane.enabled && plane.targetId === parent) descendants.add(plane.sourceId);
  }
  if (isolated)
    for (const part of scene.parts)
      if (hiddenByIsolation(isolated, nearbyParts, part.id)) descendants.add(part.id);
  return descendants;
}

/** Point owners that can connect now or after releasing their current snap. */
export function snapSources(state: Omit<SnapState, 'view'>, targetId?: string) {
  const { scene, isolated, nearbyParts } = state;
  const free: Part[] = [];
  const attached: Part[] = [];
  for (const part of scene.parts) {
    if (
      !part.visible ||
      part.locked ||
      !part.snaps?.some((guide) => guide.kind === 'point') ||
      hiddenByIsolation(isolated, nearbyParts, part.id)
    )
      continue;
    const joint = scene.joints.find((j) => j.childId === part.id);
    if (joint && (!joint.snap || !isJointConnected(joint))) continue;
    if (translationIsPinned(scene.parts, scene.joints, part.id)) continue;
    if (targetId && excludedTargets(state, part.id).has(targetId)) continue;
    (joint ? attached : free).push(part);
  }
  return { free, attached };
}

/** A group translation preserves existing snap joints and moves the other parts freely. */
export function snapMoveNotice(scene: SceneDocument, moving: ReadonlySet<string>) {
  const { parts, joints } = scene;
  if (moving.size < 2 || !joints.some((j) => j.snap && moving.has(j.childId))) return null;
  const drivers = joints.filter(
    (j) =>
      isJointConnected(j) && moving.has(j.childId) && !movesWithAncestor(joints, j.childId, moving),
  );
  let held = drivers.filter((j) => j.snap);
  for (const joint of drivers) {
    if (!held.length) return null;
    const carried = carriedPartIds(parts, joints, joint);
    if (carried) held = held.filter((j) => !carried.has(j.childId));
  }
  if (!held.length) return null;
  const part = parts.find((p) => p.id === held[0].childId)!;
  if (held.length > 1)
    return `${part.name} and ${held.length - 1} more stay snapped. Include their parents or release their snaps.`;
  const parent = parts.find((p) => p.id === held[0].parentId)!;
  const remedy = parent.locked
    ? 'Unlock and include'
    : !parent.visible
      ? 'Show and include'
      : 'Include';
  return `${part.name} stays snapped to ${parent.name}. ${remedy} ${parent.name} in the move or release the snap.`;
}

function turn(part: Part, joint: Joint, delta: Vector3, eye = new Vector3(0, 0, 1)) {
  // Roll the part in the direction of the drag. A depth-axis drag twists about the view axis.
  const axis = new Vector3().crossVectors(eye, delta);
  if (axis.lengthSq() < 1e-12) axis.copy(delta);
  const angle = delta.length() / Math.max(0.01, partSize(part) / 2);
  const rotation = new Quaternion().setFromAxisAngle(axis.normalize(), angle);
  return poseAtPivot(
    part,
    { quaternion: rotation.multiply(quat(part.quaternion)).normalize().toArray() },
    joint.childAnchor,
  );
}

export function snapMove(state: SnapState, pose: Part, gesture?: SnapDrag): Move {
  const drag = gesture ?? {};
  let retry = drag.approach;
  if (retry) drag.approach = undefined;
  const { scene, view } = state;
  const original = scene.parts.find((part) => part.id === pose.id)!;
  if (
    !original.snaps?.some((guide) => guide.kind === 'point') ||
    !original.visible ||
    original.locked ||
    view.explode
  )
    return { scene, pose };
  const parentJoint = scene.joints.find((j) => j.childId === pose.id);
  if (parentJoint && (!parentJoint.snap || !isJointConnected(parentJoint))) return { scene, pose };
  const delta = vec(pose.position).sub(vec(drag.previous ?? original.position));
  drag.previous = pose.position;
  if (drag.alt || drag.detached || !view.modelSnap) {
    // Rebase when Alt is pressed mid-drag. Keep the remainder of this gesture free, including
    // the full-detail replay on release, even if the key comes up before the pointer.
    if (!drag.detached)
      drag.detached = parentJoint
        ? vec(original.position).add(delta).sub(vec(pose.position))
        : new Vector3();
    return {
      scene: parentJoint
        ? { ...scene, joints: scene.joints.filter((j) => j !== parentJoint) }
        : scene,
      pose: { ...pose, position: vec(pose.position).add(drag.detached).toArray() },
    };
  }
  if (parentJoint) {
    const parent = scene.parts.find((p) => p.id === parentJoint.parentId)!;
    const guide = parent.snaps?.find((g) => g.id === parentJoint.snap!.guideId) ?? null;
    if (delta.lengthSq() < 1e-18) return { scene, pose: original };
    if (guide?.kind === 'point')
      return { scene, pose: turn(original, parentJoint, delta, drag.eye) };
    const matrix = partMatrix(parent);
    const previous = vec(parentJoint.parentAnchor).applyMatrix4(matrix);
    const point = slideSnap(parent, guide, previous, delta);
    if (!point || point.distanceToSquared(previous) < 1e-18) return { scene, pose: original };
    return {
      scene: { ...scene, joints: scene.joints.filter((j) => j !== parentJoint) },
      pose: { ...original, position: vec(original.position).add(point).sub(previous).toArray() },
      seat: { ...parentJoint, parentAnchor: point.applyMatrix4(matrix.invert()).toArray() },
    };
  }
  // An interrupted collision preview is not a position the pointer requested.
  // Even if the next sample overshoots the contact, sweep from the real start.
  const changed = delta.lengthSq() > 0;
  if (changed && !retry?.interrupted) retry = undefined;
  const from = retry ? { ...original, position: retry.from } : original;
  const excluded = excludedTargets(state, pose.id);
  const search = (to: Part) => {
    const hit = nearestSnap(to, scene.parts, view.snapRange, view.snapToSurface, excluded, {
      from,
      continuous: !!gesture,
    });
    if (!hit) return null;
    const source = vec(hit.source.point).applyMatrix4(partMatrix(pose));
    return { hit, offset: hit.point.clone().sub(source) };
  };
  if (retry && changed) {
    // Retreat past the start or a switch to a perpendicular axis redirects the stroke.
    const start = vec(retry.from);
    if (vec(pose.position).sub(start).dot(vec(retry.to).sub(start)) <= 0) retry = undefined;
  }
  let candidate = search(retry ? { ...pose, position: retry.to } : pose);
  if (retry && changed && (!candidate || candidate.offset.lengthSq() > view.snapRange ** 2)) {
    retry = undefined;
    candidate = search(pose);
  }
  // Even a clear redirected stroke can stop midway through a collision preview.
  // Continue checking from the real start until it finishes or is blocked.
  const replay =
    gesture && view.clip.enabled && (candidate || from !== original)
      ? { drag, from: from.position, to: retry?.to ?? pose.position }
      : undefined;
  if (!candidate) return { scene, pose, retry: replay };
  const { hit, offset } = candidate;
  const seat: Joint = {
    id: uid(),
    name: `${pose.name} snap`,
    snap: { pointId: hit.source.id, guideId: hit.guide?.id ?? null },
    parentId: hit.part.id,
    childId: pose.id,
    parentAnchor: hit.point.applyMatrix4(partMatrix(hit.part).invert()).toArray(),
    childAnchor: hit.source.point,
    restRotation: quat(hit.part.quaternion)
      .invert()
      .multiply(quat(pose.quaternion))
      .normalize()
      .toArray(),
    rotationLocks: [false, false, false],
    keepConnected: true,
  };
  return {
    scene,
    pose: { ...pose, position: vec(pose.position).add(offset).toArray() },
    seat,
    retry: replay,
  };
}

/** Pins, locks, plane constraints or No clip can prevent contact. Never store a separated joint. */
export function finishSnapMove(
  original: SceneDocument,
  move: Move | undefined,
  parts: Part[],
  interrupted = false,
) {
  const scene = move?.scene ?? original;
  const seat = move?.seat;
  if (seat) {
    const sliding = scene !== original;
    if (anchorError(parts, seat) < 1e-6) {
      const joints = sliding
        ? original.joints.map((j) => (j.id === seat.id ? seat : j))
        : [...original.joints, seat];
      return { ...original, parts, joints };
    }
    if (sliding) return original;
  }
  if (move?.retry && (seat || interrupted)) {
    const { drag, from, to } = move.retry;
    drag.approach = { from, to, interrupted };
  }
  return parts === scene.parts ? scene : { ...scene, parts };
}
