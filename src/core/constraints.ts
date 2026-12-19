import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { partMatrix, quat, transformFromMatrix, vec } from './geometry';
import type { Joint, Part } from './types';
import { applyPinCorrection, hardPinsSatisfied, pinCorrection } from './pins';

/** Validate a whole stream in file order, including temporarily released links. */
export class JointForest {
  private roots = new Map<string, string>();

  add(parentId: string, childId: string) {
    if (parentId === childId) throw new Error('Choose two different parts.');
    if (this.roots.has(childId))
      throw new Error('This part already has a parent joint. Remove that joint first.');
    // Only a root can become a child. Linking it within its own tree creates
    // a cycle. Shorten the path while looking up the proposed parent's root.
    let root = parentId;
    while (this.roots.has(root)) {
      const parent = this.roots.get(root)!;
      const next = this.roots.get(parent) ?? parent;
      this.roots.set(root, next);
      root = next;
    }
    if (root === childId) throw new Error('This joint would create a circular assembly.');
    this.roots.set(childId, root);
  }
}

export function validateJoint(joints: Joint[], parentId: string, childId: string) {
  const forest = new JointForest();
  for (const joint of joints) forest.add(joint.parentId, joint.childId);
  forest.add(parentId, childId);
}

/** Snap guide ids are scoped to their own part, including in a duplicated assembly. */
export function validSnapReferences(joint: Joint, parent: Part, child: Part) {
  const { snap } = joint;
  if (!snap) return false;
  const tip = child.snaps?.find((g) => g.id === snap.pointId);
  return (
    tip?.kind === 'point' &&
    tip.point.every((v, i) => v === joint.childAnchor[i]) &&
    (snap.guideId === null || !!parent.snaps?.some((g) => g.id === snap.guideId))
  );
}

/** Missing flags in older in-memory documents retain the original anchored behavior. */
export const isJointConnected = (joint: Joint) => joint.keepConnected !== false;

function childrenByParent(joints: Joint[]) {
  const children = new Map<string, Joint[]>();
  for (const joint of joints) {
    if (!isJointConnected(joint)) continue;
    const list = children.get(joint.parentId);
    if (list) list.push(joint);
    else children.set(joint.parentId, [joint]);
  }
  return children;
}

/** A selected ancestor carries all its descendants, even across unselected parts. */
export function movingDescendants(joints: Joint[], moving: ReadonlySet<string>) {
  const carried = new Set<string>();
  if (!joints.length) return carried;
  const children = childrenByParent(joints);
  const addChildren = (id: string) => {
    for (const joint of children.get(id) ?? []) carried.add(joint.childId);
  };
  for (const id of moving) addChildren(id);
  // Set iterators also visit new entries, once each, in insertion order.
  for (const id of carried) addChildren(id);
  return carried;
}

export function connectedParts(joints: Joint[], initial: Iterable<string>) {
  const ids = new Set(initial);
  if (!joints.length) return ids;
  const neighbors = new Map<string, string[]>();
  const link = (a: string, b: string) => {
    const list = neighbors.get(a);
    if (list) list.push(b);
    else neighbors.set(a, [b]);
  };
  for (const joint of joints) {
    if (!isJointConnected(joint)) continue;
    link(joint.parentId, joint.childId);
    link(joint.childId, joint.parentId);
  }
  for (const id of ids) for (const neighbor of neighbors.get(id) ?? []) ids.add(neighbor);
  return ids;
}

export function connectedPartIds(joints: Joint[], id: string) {
  return connectedParts(joints, [id]);
}

/** All parts that cannot translate because a connected part is locked. */
export function pinnedTranslations(parts: Part[], joints: Joint[]) {
  const locked = new Set<string>();
  for (const part of parts) if (part.locked) locked.add(part.id);
  if (!locked.size || !joints.length) return locked;
  const pinned = connectedParts(joints, locked);
  if (!joints.some((joint) => joint.snap)) return pinned;

  // A snap can move along its target, even when that target is locked.
  // Removing just the moving part's incoming snap leaves its own subtree.
  // Find every subtree containing a lock by walking up from the locks.
  const parent = new Map<string, Joint>();
  for (const joint of joints) if (isJointConnected(joint)) parent.set(joint.childId, joint);
  const hasLock = new Set(locked);
  for (const id of hasLock) {
    const joint = parent.get(id);
    if (joint) hasLock.add(joint.parentId);
  }
  for (const [id, joint] of parent) if (joint.snap && !hasLock.has(id)) pinned.delete(id);
  return pinned;
}

export function selectionIsPinned(parts: Part[], joints: Joint[], moving: Part[]) {
  const pinned = pinnedTranslations(parts, joints);
  return moving.some((part) => pinned.has(part.id));
}

/** Translating a regular joint's child can carry the entire unlocked assembly. */
export function carriedPartIds(
  parts: Part[],
  joints: Joint[],
  joint: Joint,
  stationaryIds?: string[],
) {
  if (joint.snap || !isJointConnected(joint)) return null;
  const connected = connectedPartIds(joints, joint.childId);
  if (
    parts.some((p) => p.locked && connected.has(p.id)) ||
    stationaryIds?.some((id) => connected.has(id))
  )
    return null;
  return connected;
}

export function sameTransform(a: Part, b: Part) {
  if (a === b) return true;
  const bMatrix = partMatrix(b);
  return partMatrix(a).elements.every((value, i) => Math.abs(value - bMatrix.elements[i]) < 1e-9);
}

export function constrainPart(part: Part, parent: Part, joint: Joint): Part {
  if (!isJointConnected(joint)) return part;
  const parentRotation = quat(parent.quaternion);
  const rest = quat(joint.restRotation);
  const relative = parentRotation.clone().invert().multiply(quat(part.quaternion));
  const delta = rest.clone().invert().multiply(relative);
  const angles = new Euler().setFromQuaternion(delta, 'XYZ');
  if (joint.rotationLocks[0]) angles.x = 0;
  if (joint.rotationLocks[1]) angles.y = 0;
  if (joint.rotationLocks[2]) angles.z = 0;
  const rotation = parentRotation
    .multiply(rest)
    .multiply(new Quaternion().setFromEuler(angles))
    .normalize();
  const anchor = vec(joint.parentAnchor).applyMatrix4(partMatrix(parent));
  const childOffset = vec(joint.childAnchor).multiply(vec(part.scale)).applyQuaternion(rotation);
  return { ...part, quaternion: rotation.toArray(), position: anchor.sub(childOffset).toArray() };
}

function anchorOffset(joint: Joint, parent: Part, requested: Part) {
  const delta = vec(joint.childAnchor)
    .applyMatrix4(partMatrix(requested))
    .sub(vec(joint.parentAnchor).applyMatrix4(partMatrix(parent)));
  return delta.lengthSq() > 1e-18 ? delta : null;
}

/** Index the moving branches of a selection without pins. Each trial starts
 * from the same scene and still applies the requested poses in order. */
export function prepareJointMoves(
  parts: Part[],
  joints: Joint[],
  indexes: ReadonlyMap<string, number>,
  moveConnected: boolean,
) {
  const children = childrenByParent(joints);
  const parent = new Map<string, Joint>();
  for (const joint of joints) {
    if (isJointConnected(joint) && indexes.has(joint.parentId) && indexes.has(joint.childId))
      parent.set(joint.childId, joint);
  }
  function scope(id: string, whole: boolean) {
    const ids = new Set([id]);
    const links: Joint[] = [];
    for (const key of ids) {
      const incoming = parent.get(key);
      if (incoming) {
        links.push(incoming);
        if (whole) ids.add(incoming.parentId);
      }
      for (const child of children.get(key) ?? [])
        if (indexes.has(child.childId)) ids.add(child.childId);
    }
    // A stationary parent supplies the anchor but never moves its siblings.
    if (!whole && parent.has(id)) ids.add(parent.get(id)!.parentId);
    const rows = Array.from(ids, (key) => indexes.get(key)!);
    const group = { rows, links, carry: whole && !rows.some((i) => parts[i].locked) };
    if (whole) for (const key of ids) assemblies.set(key, group);
    else branches.set(id, group);
    return group;
  }
  const assemblies = new Map<string, ReturnType<typeof scope>>();
  const branches = new Map<string, ReturnType<typeof scope>>();
  return (poses: Part[]) => {
    let result = parts;
    for (const pose of poses) {
      const { id } = pose;
      const incoming = parent.get(id);
      let group;
      if (moveConnected && incoming && !incoming.snap) {
        const current = result[indexes.get(incoming.parentId)!];
        // Another selected child may already have moved the entire assembly.
        if (anchorOffset(incoming, current, pose)) group = assemblies.get(id) ?? scope(id, true);
      }
      if (!group?.carry) group = branches.get(id) ?? scope(id, false);
      const local = group.rows.map((row) => result[row]);
      const moved = transformAssembly(local, group.links, id, pose, { moveConnected: group.carry });
      if (moved === local) continue;
      if (result === parts) result = parts.slice();
      for (let i = 0; i < moved.length; i++) result[group.rows[i]] = moved[i];
    }
    return result;
  };
}

/** Move active descendants with their parent; placement can carry a connected assembly. */
export function transformAssembly(
  parts: Part[],
  joints: Joint[],
  id: string,
  requested: Part,
  options: { moveConnected?: boolean; stationaryIds?: string[]; softPins?: boolean } = {},
): Part[] {
  const original = parts.find((p) => p.id === id);
  if (!original || original.locked) return parts;
  const active = joints.filter(isJointConnected);
  const parentJoint = active.find((j) => j.childId === id);
  let baseline = parts;
  if (parentJoint && options.moveConnected) {
    const connected = carriedPartIds(parts, active, parentJoint, options.stationaryIds);
    const parent = parts.find((p) => p.id === parentJoint.parentId);
    if (connected && parent) {
      const offset = anchorOffset(parentJoint, parent, requested);
      if (offset) {
        baseline = parts.map((p) =>
          connected.has(p.id) ? { ...p, position: vec(p.position).add(offset).toArray() } : p,
        );
      }
    }
  }
  const originals = new Map(baseline.map((p) => [p.id, p]));
  const results = new Map(originals);
  let next = requested;
  if (parentJoint) {
    const parent = results.get(parentJoint.parentId);
    if (parent) next = constrainPart(next, parent, parentJoint);
  }
  results.set(id, next);
  const children = childrenByParent(active);
  const visited = new Set([id]);
  for (const parentId of visited) {
    const links = children.get(parentId);
    if (!links) continue;
    const oldParent = originals.get(parentId)!,
      newParent = results.get(parentId)!;
    const delta = new Matrix4().multiplyMatrices(
      partMatrix(newParent),
      partMatrix(oldParent).invert(),
    );
    for (const joint of links) {
      const child = results.get(joint.childId);
      if (!child) continue;
      const moved = transformFromMatrix(child, delta.clone().multiply(partMatrix(child)));
      results.set(child.id, constrainPart(moved, newParent, joint));
      visited.add(child.id);
    }
  }
  if (
    parts.some((p) =>
      p.pins?.some(
        (pin) => pin.kind === 'hard' || (options.softPins !== false && pin.priority > 0),
      ),
    )
  ) {
    const affected = new Set(
      parts
        .filter((p) => visited.has(p.id) || !sameTransform(p, results.get(p.id)!))
        .map((p) => p.id),
    );
    const moving = [...affected].map((key) => results.get(key)!);
    if (
      moving.some((p) =>
        p.pins?.some(
          (pin) => pin.kind === 'hard' || (options.softPins !== false && pin.priority > 0),
        ),
      )
    ) {
      // A joint to a stationary parent is another exact point constraint. Move the
      // affected assembly with one rigid correction so its internal joints stay seated.
      const boundaries = active
        .filter((j) => affected.has(j.childId) && !affected.has(j.parentId))
        .flatMap((j) => {
          const parent = results.get(j.parentId)!;
          const source = vec(j.childAnchor).applyMatrix4(partMatrix(results.get(j.childId)!));
          const target = vec(j.parentAnchor).applyMatrix4(partMatrix(parent));
          const pairs = [{ source, target }];
          const locks = j.rotationLocks.filter(Boolean).length;
          // A hinge permits twist about its one free axis. Two extra directions
          // make a fully locked joint's orientation exact as well as its position.
          const axes = locks === 3 ? [0, 1] : locks === 2 ? [j.rotationLocks.indexOf(false)] : [];
          const frame = quat(parent.quaternion).multiply(quat(j.restRotation));
          for (const axis of axes) {
            const direction = new Vector3().setComponent(axis, 1).applyQuaternion(frame);
            pairs.push({
              source: source.clone().add(direction),
              target: target.clone().add(direction),
            });
          }
          return pairs;
        });
      const delta = pinCorrection(results.get(id)!, moving, boundaries, options.softPins !== false);
      for (const p of moving) results.set(p.id, applyPinCorrection(p, delta));
      if (moving.some((p) => !hardPinsSatisfied(results.get(p.id)!)))
        throw new Error(
          'A hard pin prevents this movement. Release the pin to move its attachment.',
        );
      if (
        active.some((joint) => {
          const child = results.get(joint.childId)!,
            parent = results.get(joint.parentId)!;
          return !sameTransform(child, constrainPart(child, parent, joint));
        })
      )
        return parts;
    }
  }
  // A fixed object or an alignment target must never be dragged by another part.
  if (
    parts.some(
      (p) =>
        (p.locked || options.stationaryIds?.includes(p.id)) &&
        !sameTransform(p, results.get(p.id)!),
    )
  )
    return parts;
  if (parts.every((p) => sameTransform(p, results.get(p.id)!))) return parts;
  return parts.map((p) => results.get(p.id)!);
}

export function anchorError(parts: Part[], joint: Joint) {
  const parent = parts.find((p) => p.id === joint.parentId),
    child = parts.find((p) => p.id === joint.childId);
  if (!parent || !child) return Infinity;
  return new Vector3(...joint.parentAnchor)
    .applyMatrix4(partMatrix(parent))
    .distanceTo(new Vector3(...joint.childAnchor).applyMatrix4(partMatrix(child)));
}
