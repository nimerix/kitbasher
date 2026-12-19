import { Line3, Quaternion, Vector3 } from 'three';
import {
  anchorError,
  connectedParts,
  isJointConnected,
  movingDescendants,
  pinnedTranslations,
} from './constraints';
import { partMatrix, partSize, poseAtPivot, quat, uid, vec } from './geometry';
import { hiddenByIsolation } from './isolation';
import { nearestSnap, slideSnap } from './snapping';
import type { Joint, Part, SceneDocument, Vec3, ViewSettings } from './types';

interface Approach {
  from: Vec3;
  to: Vec3;
  status: 'pending' | 'clear' | 'blocked';
}

/** Handle positions are absolute from pointer-down. After contact use only the new motion. */
export interface SnapDrag {
  eye?: Vector3;
  alt?: boolean;
  previous?: Vec3;
  /** An axis key reprojects the entire free move from the selection's original position. */
  reprojectFrom?: Vec3;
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

/** Follow all dependencies from a moving part, or walk backwards from a candidate target. */
function dependencies(scene: SceneDocument, id: string, reverse: boolean) {
  const edges = new Map<string, string[]>();
  const link = (parent: string, child: string) => {
    const from = reverse ? child : parent;
    const to = reverse ? parent : child;
    const list = edges.get(from);
    if (list) list.push(to);
    else edges.set(from, [to]);
  };
  // A paused joint can be reconnected, so it counts when checking for cycles.
  for (const joint of scene.joints) link(joint.parentId, joint.childId);
  for (const plane of scene.constraints ?? [])
    if (plane.enabled) link(plane.targetId, plane.sourceId);
  const reached = new Set([id]);
  for (const current of reached) for (const next of edges.get(current) ?? []) reached.add(next);
  return reached;
}

/** No existing part may follow the moving part and also become its parent. */
function excludedTargets(state: Omit<SnapState, 'view'>, id: string) {
  const { scene, isolated, nearbyParts } = state;
  const descendants = dependencies(scene, id, false);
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
  if (
    targetId &&
    hiddenByIsolation(isolated, nearbyParts, targetId) &&
    scene.parts.some((part) => part.id === targetId)
  )
    return { free, attached };
  const excluded = targetId ? dependencies(scene, targetId, true) : null;
  const parents = new Map(scene.joints.map((joint) => [joint.childId, joint]));
  const pinned = pinnedTranslations(scene.parts, scene.joints);
  for (const part of scene.parts) {
    if (
      !part.visible ||
      part.locked ||
      !part.snaps?.some((guide) => guide.kind === 'point') ||
      hiddenByIsolation(isolated, nearbyParts, part.id)
    )
      continue;
    if (pinned.has(part.id) || excluded?.has(part.id)) continue;
    const joint = parents.get(part.id);
    if (joint && (!joint.snap || !isJointConnected(joint))) continue;
    (joint ? attached : free).push(part);
  }
  return { free, attached };
}

/** A group translation preserves existing snap joints and moves the other parts freely. */
export function snapMoveNotice(scene: SceneDocument, moving: ReadonlySet<string>) {
  const { parts, joints } = scene;
  if (moving.size < 2 || !joints.some((j) => j.snap && moving.has(j.childId))) return null;
  const carriedByAncestor = movingDescendants(joints, moving);
  const drivers = joints.filter(
    (j) => isJointConnected(j) && moving.has(j.childId) && !carriedByAncestor.has(j.childId),
  );
  // Any regular driver carries its entire assembly unless a lock holds it.
  let held = drivers.filter((j) => j.snap);
  if (!held.length) return null;
  if (held.length !== drivers.length) {
    const carried = connectedParts(
      joints,
      drivers.filter((j) => !j.snap).map((j) => j.childId),
    );
    const locked = parts.filter((p) => p.locked).map((p) => p.id);
    const pinned = locked.length ? connectedParts(joints, locked) : null;
    held = held.filter((j) => !carried.has(j.childId) || pinned?.has(j.childId));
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

/** Check only the contact already reached on the first leg, never new targets inside a turn. */
function continuesApproach(approach: Approach, position: Vec3, offset: Vector3, range: number) {
  const stroke = new Line3(vec(approach.from), vec(position));
  const initial = vec(approach.to).sub(stroke.start);
  const travel = stroke.delta(new Vector3());
  const forward = travel.dot(initial);
  if (forward <= 0) return false;
  if (offset.lengthSq() <= range ** 2) return true;

  // Compare sideways drift through the original approach and the contact
  // it reached. A short first sample can end before the contact itself.
  const seat = stroke.end.clone().add(offset);
  const contact = seat.clone().sub(stroke.start).dot(initial);
  const shared = Math.min(forward, Math.max(initial.lengthSq(), contact));
  travel.multiplyScalar(shared / forward);
  initial.multiplyScalar(shared / initial.lengthSq());
  if (initial.distanceToSquared(travel) > range ** 2) return false;

  // Only the previously reached contact may survive a forward overshoot.
  const t = stroke.closestPointToPointParameter(seat, true);
  return t > 0 && stroke.at(t, new Vector3()).distanceToSquared(seat) <= range ** 2;
}

export function snapMove(state: SnapState, pose: Part, gesture?: SnapDrag): Move {
  const drag = gesture ?? {};
  const { approach, reprojectFrom } = drag;
  drag.approach = undefined;
  drag.reprojectFrom = undefined;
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
  const previous = drag.previous ?? original.position;
  const delta = vec(pose.position).sub(vec(previous));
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
  const excluded = excludedTargets(state, pose.id);
  const search = (from: Vec3, to: Vec3) => {
    const hit = nearestSnap(
      { ...pose, position: to },
      scene.parts,
      view.snapRange,
      view.snapToSurface,
      excluded,
      {
        from: { ...original, position: from },
        continuous: !!gesture,
      },
    );
    if (!hit) return null;
    const source = vec(hit.source.point).applyMatrix4(partMatrix(pose));
    return { hit, offset: hit.point.clone().sub(source) };
  };
  // A collision preview can stop between pointer samples. Replay the same
  // request on release, but start a new leg at the last requested endpoint.
  let from = reprojectFrom ?? original.position;
  let to = pose.position;
  let candidate = null;
  if (approach && !reprojectFrom) {
    if (delta.lengthSq() === 0) {
      ({ from, to } = approach);
    } else if (approach.status !== 'blocked') {
      from = previous;
      if (approach.status === 'pending') {
        const pending = search(approach.from, approach.to);
        if (pending && continuesApproach(approach, to, pending.offset, view.snapRange)) {
          ({ from, to } = approach);
          candidate = pending;
        }
      }
    }
  }
  candidate ??= search(from, to);
  const replay = gesture && view.clip.enabled ? { drag, from, to } : undefined;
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
    drag.approach = { from, to, status: !seat ? 'clear' : interrupted ? 'pending' : 'blocked' };
  }
  return parts === scene.parts ? scene : { ...scene, parts };
}
