import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, PlaneGeometry, Quaternion } from 'three';
import { stepSelection } from '../../src/core/commands';
import { anchorError } from '../../src/core/constraints';
import { partMatrix, quat, vec } from '../../src/core/geometry';
import { applyPatch, diffScenes, mergeScenes } from '../../src/core/sync';
import { committedScene, useEditor } from '../../src/core/store';
import { transformSelection } from '../../src/core/transform-selection';
import { projectSnap } from '../../src/core/snapping';
import { snapMoveNotice, snapSources, type SnapDrag } from '../../src/core/snap-move';
import { parseScene, readSceneFile, sceneFileBlob } from '../../src/core/scene-file';
import { serializeScene } from '../helpers/legacy-scene';
import { xrAdjust, xrFinishAdjustment, type XRAdjustmentGesture } from '../../src/xr/editor-tools';
import type { Part, PlaneConstraint, SceneDocument, SnapGuide, Vec3 } from '../../src/core/types';

const initial = useEditor.getState();
const state = useEditor.getState;
const scene = () => state().scene;
const child = () => scene().parts[0];
const parent = () => scene().parts[1];
const joint = () => scene().joints[0];
const tip = () => vec([1, 0, 0]).applyMatrix4(partMatrix(child()));
const socket: SnapGuide = { kind: 'point', id: 'socket', point: [-1, 0, 0] };
const rail: SnapGuide = {
  kind: 'line',
  id: 'rail',
  points: [
    [-1, -1, 0],
    [-1, 1, 0],
  ],
};
const bend: SnapGuide = {
  kind: 'curve',
  id: 'bend',
  points: [
    [-1, -1, 0.5],
    [-1, 0, 0],
    [-1, 1, 0.5],
  ],
};
function setup(target: SnapGuide | null = socket) {
  const part: Part = {
    id: 'child',
    name: 'Arm',
    position: [0, 0, 0],
    scale: [1, 1, 1],
    quaternion: [0, 0, 0, 1],
    geometry: new BoxGeometry(2, 2, 2),
    color: '#ffffff',
    visible: true,
    locked: false,
    source: 'test',
    snaps: [{ kind: 'point', id: 'tip', point: [1, 0, 0] }],
  };
  const other: Part = {
    ...part,
    id: 'parent',
    name: 'Body',
    position: [5, 0, 0],
    locked: true,
    snaps: target ? [target] : [],
  };
  state().setScene({ name: 'Fixture', parts: [part, other], joints: [] });
  state().setView({
    modelSnap: true,
    snapToSurface: !target,
    snapRange: 0.5,
    clip: { enabled: false, overlap: 0.1 },
  });
  state().select(part.id);
  state().setTool('translate');
}
const patch = (position: Vec3) => [{ id: 'child', patch: { position } }];
const move = (position: Vec3, drag?: SnapDrag, checkpoint = true, settle = false) =>
  state().transformMany(
    patch(position),
    checkpoint,
    true,
    settle,
    Infinity,
    undefined,
    false,
    drag,
  );
beforeEach(() => setup());
afterEach(() => useEditor.setState(initial, true));

describe('snapping a moving part', () => {
  it('suggests only visible, movable point owners that can connect to this target', () => {
    setup(rail);
    const target = parent();
    const arm = child();
    const parts = [
      arm,
      target,
      { ...arm, id: 'fixed', locked: true },
      { ...arm, id: 'hidden', visible: false },
      { ...arm, id: 'other' },
    ];
    state().setScene({ ...scene(), parts });
    const choices = () => snapSources(state(), target.id).free.map((p) => p.id);
    expect(choices()).toEqual(['child', 'other']);
    state().isolate(['child', 'parent']);
    expect(choices()).toEqual(['child']);
    move([2.8, 0, 0]);
    expect(choices()).toEqual([]);
    expect(snapSources(state(), target.id).attached).toEqual([child()]);
    state().isolate(null);
    expect(choices()).toEqual(['other']);
    const connection = joint();
    for (const ineligible of [
      { ...connection, snap: undefined },
      { ...connection, keepConnected: false },
    ]) {
      state().setScene({ ...scene(), joints: [ineligible] });
      expect(snapSources(state(), target.id).attached).toEqual([]);
    }
    state().setScene({
      ...scene(),
      parts: [arm, { ...target, locked: false }],
      joints: [{ ...connection, snap: undefined, parentId: arm.id, childId: target.id }],
    });
    expect(choices()).toEqual([]);
  });

  it('checks every path to a snap target including planes and paused joints', () => {
    const arm = child();
    const target = parent();
    const pivot = { ...arm, id: 'pivot' };
    const other = { ...arm, id: 'other' };
    const plane: PlaneConstraint = {
      id: 'plane',
      name: 'Plane',
      targetId: arm.id,
      sourceId: pivot.id,
      enabled: true,
      kind: 'parallel',
      angle: 0,
      offset: 0,
      opposed: false,
      sourcePlane: { point: [0, 0, 0], normal: [0, 0, 1] },
      targetPlane: { point: [0, 0, 0], normal: [0, 0, 1] },
    };
    const scene: SceneDocument = {
      name: 'Arm',
      parts: [arm, pivot, target, other],
      constraints: [plane],
      joints: [
        {
          id: 'held',
          name: 'Held',
          parentId: pivot.id,
          childId: target.id,
          keepConnected: false,
          parentAnchor: [0, 0, 0],
          childAnchor: [0, 0, 0],
          restRotation: [0, 0, 0, 1],
          rotationLocks: [false, false, false],
        },
      ],
    };
    const state = { scene, isolated: [arm.id, other.id], nearbyParts: [target.id] };
    expect(snapSources(state, target.id).free).toEqual([other]);
    plane.enabled = false;
    expect(snapSources(state, target.id).free).toEqual([arm, other]);
    expect(snapSources({ ...state, nearbyParts: null }, target.id).free).toEqual([]);
  });

  it('catches a marked point and turns the rest of the same drag into rotation around that point', () => {
    const start = scene();
    const drag: SnapDrag = {};
    move([2.4, 0, 0], drag);
    expect(scene().joints).toHaveLength(0);
    move([2.6, 0, 0], drag, false);
    expect(tip().toArray()).toEqual([4, 0, 0]);
    expect(joint().snap).toEqual({ pointId: 'tip', guideId: 'socket' });
    expect(child().quaternion).toEqual([0, 0, 0, 1]);
    expect(transformSelection(state(), 'translate').blocked).toBeNull();
    expect(transformSelection(state(), 'rotate').pivot.toArray()).toEqual([4, 0, 0]);
    move([2.6, 0.4, 0], drag, false);
    const turned = child();
    expect(quat(turned.quaternion).angleTo(new Quaternion())).toBeGreaterThan(0.01);
    expect(anchorError(scene().parts, joint())).toBeLessThan(1e-8);
    expect(parent()).toBe(start.parts[1]);
    expect(child().geometry).toBe(start.parts[0].geometry);
    move([2.6, 0.4, 0], drag, false, true);
    expect(child().quaternion).toEqual(turned.quaternion);
    expect(state().past).toEqual([start]);
    state().undo();
    expect(scene()).toBe(start);
    state().redo();
    expect(anchorError(scene().parts, joint())).toBeLessThan(1e-8);
  });

  it.each([socket, rail, bend, null, { kind: 'area', id: 'mask', faces: [2, 3] }] as const)(
    'catches a fast drag through %j between pointer samples, including on release',
    (guide) => {
      setup(guide as SnapGuide | null);
      const drag: SnapDrag = {};
      move([7, 0, 0], drag);
      expect(scene().joints).toHaveLength(1);
      expect(joint().snap?.guideId).toBe(guide?.id ?? null);
      expect(tip().distanceTo(vec([4, 0, 0]))).toBeLessThan(1e-7);
      move([7, 0, 0], drag, false, true);
      expect(tip().distanceTo(vec([4, 0, 0]))).toBeLessThan(1e-7);
    },
  );
  it('catches near misses within range, uses the first crossed point and ignores targets beyond the drag', () => {
    state().patchParts(['parent'], {
      snaps: [{ ...socket, id: 'farther', point: [1, 0, 0] }, socket],
    });
    move([1.9, 0, 0], {});
    expect(scene().joints).toHaveLength(0);
    move([7, 0.4, 0], {});
    expect(joint()?.snap?.guideId).toBe('socket');
    expect(tip().toArray()).toEqual([4, 0, 0]);
  });
  it('does not sweep a typed position or a bypass drag', () => {
    state().transform('child', { position: [7, 0, 0] });
    expect(scene().joints).toHaveLength(0);
    move([0, 0, 0], { alt: true });
    expect(scene().joints).toHaveLength(0);
    move([7, 2, 0], {});
    expect(scene().joints).toHaveLength(0);
  });
  it.each([true, false])(
    'keeps a point pivot still for typed positions and Move steps with No clip %s',
    (enabled) => {
      state().setView({ clip: { enabled, overlap: 0.1 } });
      state().transform('child', { position: [2.8, 0, 0] });
      const seated = scene();
      expect(joint().snap?.guideId).toBe('socket');
      const history = state().past;
      state().transform('child', { position: [1, 0, 0] });
      expect(scene()).toBe(seated);
      stepSelection(1, 1);
      expect(scene()).toBe(seated);
      expect(state().past).toBe(history);
      state().setTool('rotate');
      stepSelection(0, 1);
      expect(child().quaternion).not.toEqual(seated.parts[0].quaternion);
      expect(anchorError(scene().parts, joint())).toBeLessThan(1e-8);
      state().setView({ modelSnap: false });
      state().transform('child', { position: [1, 0, 0] });
      expect(scene().joints).toHaveLength(0);
      expect(child().position[0]).toBeCloseTo(1);
    },
  );
  it('still pivots when the headset stick moves a snapped part without a pointer', () => {
    state().transform('child', { position: [2.8, 0, 0] });
    const before = child().quaternion;
    expect(xrAdjust('x', 0.05, 'translate', false)).toBe(true);
    expect(child().quaternion).not.toEqual(before);
    expect(anchorError(scene().parts, joint())).toBeLessThan(1e-8);
  });

  it.each(['x', 'y'] as const)('does not turn a second time on release of the %s stick', (axis) => {
    state().setView({ clip: { enabled: true, overlap: 0.1 } });
    state().transform('child', { position: [3, 0, 0] });
    const seated = scene();
    const history = state().past.length;
    const gesture: XRAdjustmentGesture = { baseline: seated.parts, patches: null };
    expect(xrAdjust(axis, 0.001, 'translate', false, true, 'y', gesture)).toBe(true);
    expect(xrAdjust(axis, 0.001, 'translate', false, false, 'y', gesture)).toBe(true);
    const before = child();
    expect(quat(before.quaternion).angleTo(new Quaternion())).toBeCloseTo(0.02, 7);
    xrFinishAdjustment(gesture);
    expect(child().quaternion).toEqual(before.quaternion);
    expect(child().position).toEqual(before.position);
    expect(anchorError(scene().parts, joint())).toBeLessThan(1e-8);
    expect(state().past).toHaveLength(history + 1);
    state().undo();
    expect(child().quaternion).toEqual(seated.parts[0].quaternion);
  });

  it('keeps the last stick slide on its rail when No clip settles', () => {
    setup(rail);
    state().setView({ clip: { enabled: true, overlap: 0.1 } });
    state().transform('child', { position: [3, 0, 0] });
    const gesture: XRAdjustmentGesture = { baseline: scene().parts, patches: null };
    expect(xrAdjust('y', 0.025, 'translate', false, true, 'y', gesture)).toBe(true);
    expect(child().position[1]).toBeCloseTo(0.25);
    const seated = joint();
    xrFinishAdjustment(gesture);
    expect(joint()).toEqual(seated);
    expect(child().position[1]).toBeCloseTo(0.25);
    expect(anchorError(scene().parts, joint())).toBeLessThan(1e-8);
  });

  it('can approach a different target while leaving a released one', () => {
    state().patchParts(['parent'], {
      snaps: [socket, { ...socket, id: 'nearby', point: [-1, 0.45, 0] }],
    });
    move([2.9, 0, 0]);
    state().removeJoint(joint().id);
    move([3, 0.2, 0], {});
    expect(joint()?.snap?.guideId).toBe('nearby');
  });
  it('keeps the joint through further moves and carries the child when the target moves', () => {
    state().patchParts(['parent'], { locked: false });
    state().transform('child', { position: [2.9, 0, 0] });
    const still = parent();
    move([3, 0.2, 0]);
    expect(parent()).toBe(still);
    expect(child().quaternion).not.toEqual([0, 0, 0, 1]);
    const before = tip();
    state().transform('parent', { position: [5, 3, 0] });
    expect(tip().distanceTo(before.add(vec([0, 3, 0])))).toBeLessThan(1e-8);
    expect(anchorError(scene().parts, joint())).toBeLessThan(1e-8);
  });

  it('warns once when a mixed move leaves the snapped part behind, even with Alt', () => {
    move([2.8, 0, 0]);
    const loose = { ...child(), id: 'loose', name: 'Hat', position: [10, 0, 0] as Vec3 };
    state().setScene({ ...scene(), parts: [...scene().parts, loose] });
    const drag = { alt: true };
    const mixed = (x: number) => [
      ...patch([3 + x, 0, 0]),
      { id: loose.id, patch: { position: [10 + x, 0, 0] as Vec3 } },
    ];
    state().transformMany(mixed(1), true, true, false, Infinity, undefined, false, drag);
    const notice = state().toast;
    expect(notice?.message).toMatch(/Arm.*Body.*release/i);
    state().transformMany(mixed(2), false, true, false, Infinity, undefined, false, drag);
    expect(state().toast).toBe(notice);
    expect(scene().parts[2].position[0]).toBe(12);
    expect(child().position[0]).toBe(3);
    expect(anchorError(scene().parts, joint())).toBeLessThan(1e-8);
    expect(state().past).toHaveLength(1);
  });

  function selectHeldGroup() {
    state().patchParts(['parent'], { locked: false });
    move([2.8, 0, 0]);
    const forearm = { ...child(), id: 'forearm', position: [1, 0, 0] as Vec3 };
    const elbow = {
      ...joint(),
      id: 'elbow',
      childId: forearm.id,
      parentId: child().id,
      snap: undefined,
    };
    state().setScene({ ...scene(), parts: [...scene().parts, forearm], joints: [joint(), elbow] });
    state().setTool('translate');
    useEditor.setState({ selected: ['child', forearm.id], toast: null });
    expect(transformSelection(state(), 'translate').blocked).toBeNull();
    return forearm;
  }

  it('explains a held group once per stick gesture, even if the message expires', () => {
    selectHeldGroup();
    const before = state();
    const start = (): XRAdjustmentGesture => ({ baseline: scene().parts, patches: null });
    const adjust = (gesture: XRAdjustmentGesture) =>
      xrAdjust('x', 0.05, 'translate', false, true, 'y', gesture);
    const gesture = start();
    expect(adjust(gesture)).toBe(false);
    expect(state().toast?.message).toMatch(/Arm.*Body.*release/i);
    useEditor.setState({ toast: null });
    expect(adjust(gesture)).toBe(false);
    expect(state().toast).toBeNull();
    expect(adjust(start())).toBe(false);
    expect(state().toast?.message).toMatch(/Arm.*Body.*release/i);
    expect(scene()).toBe(before.scene);
    expect(state().past).toBe(before.past);
  });

  it('explains a held group once per move, without checkpointing a motionless drag', () => {
    const forearm = selectHeldGroup();
    const before = state();
    const group = (x: number) => [
      ...patch([3 + x, 0, 0]),
      { id: forearm.id, patch: { position: [1 + x, 0, 0] as Vec3 } },
    ];
    const gesture: SnapDrag = {};
    const drag = (x: number) =>
      state().transformMany(group(x), true, true, false, Infinity, undefined, false, gesture);
    drag(0);
    expect(state().toast).toBeNull();
    drag(1);
    const notice = state().toast;
    expect(notice?.message).toMatch(/Arm.*Body.*release/i);
    drag(2);
    expect(state().toast).toBe(notice);
    useEditor.setState({ toast: null }); // the message expires during a long drag
    drag(3);
    state().transformMany(group(3), true, true, true, Infinity, before.scene.parts, false, gesture);
    expect(state().toast).toBeNull();
    state().transformMany(group(4), false, true, false, Infinity, undefined, true, {});
    expect(state().toast).toBeNull();
    stepSelection(0, 1);
    expect(state().toast?.message).toBe(notice?.message);
    expect(scene()).toBe(before.scene);
    expect(state().past).toBe(before.past);
  });

  it('keeps the warning for a locked assembly when a separate assembly can move', () => {
    move([2.8, 0, 0]);
    const head = { ...parent(), id: 'head', name: 'Head', locked: false };
    const neck = { ...joint(), id: 'neck', childId: head.id, snap: undefined };
    const parts = [
      child(),
      parent(),
      head,
      { ...child(), id: 'otherArm', name: 'Other arm' },
      { ...parent(), id: 'otherBody', name: 'Other body', locked: false },
      { ...head, id: 'otherHead' },
    ];
    const joints = [
      joint(),
      neck,
      { ...joint(), id: 'otherShoulder', childId: 'otherArm', parentId: 'otherBody' },
      { ...neck, id: 'otherNeck', childId: 'otherHead', parentId: 'otherBody' },
    ];
    const moving = new Set(['child', 'head', 'otherArm', 'otherHead']);
    const notice = snapMoveNotice({ ...scene(), parts, joints }, moving);
    expect(notice).toMatch(/^Arm stays snapped to Body/);
    const unlocked = parts.map((part) => ({ ...part, locked: false }));
    expect(snapMoveNotice({ ...scene(), parts: unlocked, joints }, moving)).toBeNull();
  });

  it.each([true, false])(
    'only suppresses the warning when an ordinary joint carries the snapped part (connected %s)',
    (keepConnected) => {
      state().patchParts(['parent'], { locked: false });
      move([2.8, 0, 0]);
      const head = { ...parent(), id: 'head', name: 'Head', position: [7, 0, 0] as Vec3 };
      const neck = {
        ...joint(),
        id: 'neck',
        childId: head.id,
        snap: undefined,
        keepConnected,
        childAnchor: [-1, 0, 0] as Vec3,
        parentAnchor: [1, 0, 0] as Vec3,
      };
      state().setScene({ ...scene(), parts: [...scene().parts, head], joints: [joint(), neck] });
      useEditor.setState({ toast: null });
      const notice = snapMoveNotice(scene(), new Set(['child', head.id]));
      state().transformMany(
        [...patch([13, 0, 0]), { id: head.id, patch: { position: [17, 0, 0] } }],
        true,
        true,
      );
      expect(scene().parts.map((p) => p.position[0])).toEqual(
        keepConnected ? [13, 15, 17] : [3, 5, 17],
      );
      if (keepConnected) {
        expect(notice).toBeNull();
        expect(state().toast).toBeNull();
      } else {
        expect(notice).toMatch(/Arm.*Body.*release/i);
        expect(state().toast?.message).toBe(notice);
      }
    },
  );

  it('moves a complete assembly without a partial move warning, including through a grandparent', () => {
    state().patchParts(['parent'], { locked: false });
    move([2.8, 0, 0]);
    const base = { ...parent(), id: 'base', name: 'Base' };
    const mount = {
      ...joint(),
      id: 'mount',
      snap: undefined,
      childId: parent().id,
      parentId: base.id,
      childAnchor: [0, 0, 0] as Vec3,
      parentAnchor: [0, 0, 0] as Vec3,
    };
    state().setScene({ ...scene(), parts: [...scene().parts, base], joints: [joint(), mount] });
    useEditor.setState({ toast: null });
    state().transformMany(
      [...patch([13, 0, 0]), { id: 'base', patch: { position: [15, 0, 0] } }],
      true,
      true,
    );
    expect(scene().parts.map((p) => p.position[0])).toEqual([13, 15, 15]);
    expect(state().toast).toBeNull();
  });

  it('pulls free with Alt without jumping back to the original drag frame or snapping on release', () => {
    const drag: SnapDrag = {};
    move([2.75, 0, 0], drag);
    move([2.75, 0.2, 0], drag, false);
    const before = child();
    drag.alt = true;
    move([2.65, 0.2, 0], drag, false);
    expect(scene().joints).toHaveLength(0);
    expect(child().position[0]).toBeCloseTo(before.position[0] - 0.1);
    expect(child().quaternion).toEqual(before.quaternion);
    drag.alt = false;
    move([2.5, 0.2, 0], drag, false, true);
    expect(scene().joints).toHaveLength(0);
    expect(child().position[0]).toBeCloseTo(before.position[0] - 0.25);
    expect(state().past).toHaveLength(1);
  });

  it('allows a slow withdrawal after explicit release, then a new approach', () => {
    move([2.8, 0, 0]);
    state().removeJoint(joint().id);
    for (const x of [2.99, 2.95, 2.9, 2.8, 2.6, 2.4]) move([x, 0, 0]);
    expect(scene().joints).toHaveLength(0);
    move([2.8, 0, 0]);
    expect(scene().joints).toHaveLength(1);
    state().setView({ modelSnap: false });
    move([2.9, 0, 0]);
    expect(scene().joints).toHaveLength(0);
    expect(child().position[0]).toBeCloseTo(2.9);
  });

  it('keeps free previews local, cancels exactly and does not turn a second time on confirm', () => {
    const start = scene();
    for (const confirm of [false, true]) {
      expect(state().beginFreeTransform('translate')).toBe(true);
      state().previewFreeTransform(patch([2.8, 0, 0]));
      state().previewFreeTransform(patch([2.8, 0.4, 0]));
      expect(committedScene(state())).toBe(start);
      expect(state().past).toHaveLength(0);
      const rotation = child().quaternion;
      expect(joint().snap).toBeDefined();
      state().finishFreeTransform(confirm);
      if (!confirm) expect(scene()).toBe(start);
      else {
        expect(child().quaternion).toEqual(rotation);
        expect(anchorError(scene().parts, joint())).toBeLessThan(1e-8);
        expect(state().past).toEqual([start]);
      }
    }
  });

  it('does not connect while off, to hidden or isolated parts, on group moves, or during rotation', () => {
    state().setView({ modelSnap: false, snap: true });
    move([2.7, 0, 0]);
    state().setView({ modelSnap: true });
    state().patchParts(['parent'], { visible: false });
    move([2.8, 0, 0]);
    state().patchParts(['parent'], { visible: true });
    state().isolate(['child']);
    move([2.9, 0, 0]);
    state().isolate(null);
    state().transformMany(patch([2.95, 0, 0]), true, false);
    state().transformMany(
      [...patch([2.98, 0, 0]), { id: 'parent', patch: { position: [6, 0, 0] } }],
      true,
      true,
    );
    expect(scene().joints).toHaveLength(0);
  });

  it('keeps ordinary joints, including paused ones, and cannot create a cycle', () => {
    move([2.8, 0, 0]);
    const regular = { ...joint(), snap: undefined, keepConnected: false };
    state().setScene({ ...scene(), joints: [regular] });
    move([1, 0, 0]);
    move([2.9, 0, 0]);
    expect(scene().joints).toEqual([regular]);
    state().setScene({
      ...scene(),
      joints: [{ ...regular, childId: 'parent', parentId: 'child' }],
    });
    move([2, 0, 0]);
    move([2.95, 0, 0]);
    expect(scene().joints).toHaveLength(1);
    expect(scene().joints[0].childId).toBe('parent');
  });

  function competingPlates(...others: Part[]) {
    // The pin passes the left edge of the block before the raised plate.
    state().setScene({
      ...scene(),
      parts: [
        {
          ...child(),
          scale: [0.01, 0.01, 0.01],
          position: [-1.35, 0.46, 0],
          snaps: [{ id: 'tip', kind: 'point', point: [0, -1, 0] }],
        },
        { ...parent(), position: [0, -1.28, 0], snaps: [] },
        { ...parent(), id: 'plate', position: [0.2, -0.21, 0], scale: [1, 0.01, 1], snaps: [] },
        ...others,
      ],
    });
    state().setView({ snapToSurface: true, snapRange: 1, clip: { enabled: true, overlap: 0.1 } });
    state().select('child');
  }

  function interruptPreview(position: Vec3) {
    // Force a collision pass to run out of time after one step.
    let elapsed = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (elapsed += 100));
    try {
      state().previewFreeTransform(patch(position));
    } finally {
      clock.mockRestore();
    }
  }

  it.each([
    ['repeat', -0.65, [-0.65, 0.46, 0], 'parent'],
    ['settle', -0.999, null, 'parent'],
    ['continue briskly', -0.822, [-0.294, 0.46, 0], 'parent'],
    ['cross beyond range', -0.65, [-0.294, 0.46, 0], 'parent'],
    ['overshoot slightly off axis', -0.65, [-0.296, 0.482, 0], 'parent'],
    ['long shallow overshoot', -0.65, [4.03, 1.47, 0], 'parent'],
    ['steer away after the first leg', -0.65, [4.03, 3.6, 0], undefined],
    ['cross both guides', -0.65, [0.058, 0.46, 0], 'parent'],
    ['continue forward', -0.65, [-0.55, 0.46, 0], 'parent'],
    ['continue in small steps', -1.262, [-1.174, 0.46, 0], 'parent'],
    ['continue diagonally in range', -0.65, [-1.3, 0.46, 0.25], 'parent'],
    ['ease back after overshooting', -0.294, [-0.3, 0.46, 0], 'parent'],
    ['ease back', -0.999, [-1.021, 0.46, 0], 'parent'],
    ['retreat past start', -0.65, [-1.4, 0.46, 0], undefined],
    ['switch axis', -0.65, [-1.35, 0.46, 0.1], undefined],
    ['turn away from both faces', -0.65, [-0.55, 0.95, 0], undefined],
    ['continue toward both plates', -0.65, [0.15, 0.36, 0], 'parent'],
    ['turn toward the nearer plate', -0.65, [-0.7, -0.19, 1], 'plate'],
  ] as const)('handles an interrupted No clip approach (%s)', (_action, x, next, expected) => {
    competingPlates();
    const before = scene();
    expect(state().beginFreeTransform('translate')).toBe(true);
    interruptPreview([x, 0.46, 0]);
    expect(joint()).toBeUndefined();
    expect(child().position[0]).toBeGreaterThan(-1.35);
    expect(child().position[0]).toBeLessThan(-1);
    if (next) state().previewFreeTransform(patch([...next]));
    state().finishFreeTransform(true);
    expect(joint()?.parentId).toBe(expected);
    if (expected) {
      expect(child().position[0]).toBeCloseTo(expected === 'plate' ? -0.7 : -1);
      expect(anchorError(scene().parts, joint())).toBeLessThan(1e-8);
    } else {
      expect(child().position).toEqual(next);
    }
    expect(state().past).toEqual([before]);
    state().undo();
    expect(scene()).toBe(before);
  });

  function pinAndSocket(position: Vec3, plates: boolean) {
    const other: Part = {
      ...parent(),
      id: 'third',
      position,
      scale: [0.01, 0.01, 0.01],
      snaps: [{ id: 'socket', kind: 'point', point: [0, 1, 0] }],
    };
    competingPlates(other);
    if (plates) return;
    // Keep the pin near unmarked geometry so even a clear move needs several collision checks.
    state().setScene({
      ...scene(),
      parts: [child(), { ...parent(), position: [0, 0.1, 0], scale: [1, 0.01, 1] }, other],
    });
    state().setView({ snapToSurface: false });
    state().select('child');
  }

  it.each([
    ['extend diagonally', -0.65, [2.18, 0.46, 2.83], [0.765, 0.44, 1.415], 'parent'],
    ['turn after a short approach', -1.328, [-1.262, 0.46, 3.95], [-0.645, 0.44, 2], 'third'],
  ] as const)('chooses between a pending face and a socket (%s)', (_, x, next, socket, owner) => {
    pinAndSocket([...socket], true);
    const before = scene();
    expect(state().beginFreeTransform('translate')).toBe(true);
    interruptPreview([x, 0.46, 0]);
    expect(joint()).toBeUndefined();
    interruptPreview([...next]);
    state().finishFreeTransform(true);
    expect(joint()?.parentId).toBe(owner);
    expect(anchorError(scene().parts, joint())).toBeLessThan(1e-8);
    expect(state().past).toEqual([before]);
  });

  const approach: Vec3 = [-0.65, 0.46, 0];
  const turn: Vec3 = [-1.35, 4.46, 0];
  const end: Vec3 = [2.65, 4.46, 0];
  const sideways: Vec3 = [-0.64, 0.46, 4];
  it.each([
    ['inside the corner', [approach, turn, end], [0.65, 2.44, 0], false],
    ['on the final leg', [approach, turn, end], [0.65, 4.44, 0], true],
    ['outside the turn', [approach, turn, end], [0.65, 6.44, 0], false],
    ['inside a clear turn', [turn, end], [0.65, 2.44, 0], false],
    ['on a clear turn', [turn, end], [0.65, 4.44, 0], true],
    ['outside a clear turn', [turn, end], [0.65, 6.44, 0], false],
    ['off the diagonal', [approach, turn], [-2.32, 2.44, 0], false],
    ['along the diagonal', [approach, turn], [-0.303, 2.44, 0], true],
    ['nearly perpendicular', [approach, sideways], [-0.645, 0.44, 2], true],
  ] as const)(
    'follows the requested segments of a free drag (%s)',
    (_label, path, position, catches) => {
      pinAndSocket([...position], path[0] === approach);
      const before = scene();
      expect(state().beginFreeTransform('translate')).toBe(true);
      for (const request of path) {
        interruptPreview(request);
        if (request !== path.at(-1)) {
          expect(joint()).toBeUndefined();
          expect(child().position).not.toEqual(request);
        }
      }
      state().finishFreeTransform(true);
      expect(joint()?.parentId).toBe(catches ? 'third' : undefined);
      if (catches) expect(anchorError(scene().parts, joint())).toBeLessThan(1e-8);
      else expect(child().position).toEqual(path.at(-1));
      expect(state().past).toEqual([before]);
      state().undo();
      expect(scene()).toBe(before);
    },
  );

  it.each([
    [-2.32, true, false, true],
    [-0.303, false, false, true],
    [-0.303, false, true, true],
    [-2.32, true, false, false],
    [-0.303, false, false, false],
  ] as const)(
    'checks the new axis through release (socket X %f, catch %s, continue %s, plates %s)',
    (x, catchPoint, extend, plates) => {
      // Changing from X to Z reprojects the drag from x = -1.35. The two sockets are
      // 0.97 and 1.047 from this line. A sweep from the partial pose reverses the answers.
      pinAndSocket([x, 0.44, 1.3], plates);
      const before = scene();
      expect(state().beginFreeTransform('translate')).toBe(true);
      interruptPreview([-0.65, 0.46, 0]);
      expect(child().position[0]).toBeGreaterThan(-1.35);
      state().freeTransform!.snapDrag.reprojectFrom = before.parts[0].position;
      interruptPreview([-1.35, 0.46, 3]);
      expect(joint()).toBeUndefined();
      expect(child().position[2]).toBeLessThan(1.3);
      if (extend) state().previewFreeTransform(patch([-1.35, 0.46, 3.2]));
      state().finishFreeTransform(true);
      if (catchPoint) {
        expect(joint()?.parentId).toBe('third');
        expect(anchorError(scene().parts, joint())).toBeLessThan(1e-8);
      } else {
        expect(joint()).toBeUndefined();
        expect(child().position).toEqual([-1.35, 0.46, extend ? 3.2 : 3]);
      }
      expect(state().past).toEqual([before]);
      state().undo();
      expect(scene()).toBe(before);
    },
  );

  it('keeps a blocked snap unseated on retry and accepts a new approach', () => {
    const inside: SnapGuide = { ...socket, id: 'inside', point: [0, 0, 0] };
    const reachable: SnapGuide = { ...socket, id: 'clear', point: [-1, 0.8, 0] };
    state().setScene({ ...scene(), parts: [child(), { ...parent(), snaps: [inside, reachable] }] });
    state().setView({ clip: { enabled: true, overlap: 0.1 } });
    const drag: SnapDrag = {};
    move([3.8, 0, 0], drag);
    move([3.8, 0, 0], drag, false, true);
    expect(joint()).toBeUndefined();
    expect(child().position[0]).toBeLessThan(3.11);
    move([3, 0.8, 0], drag, false);
    expect(joint()?.snap?.guideId).toBe('clear');
    expect(anchorError(scene().parts, joint())).toBeLessThan(1e-8);
  });

  it('never records a snap that a hard pin refused to seat', () => {
    state().patchParts(['child'], {
      pins: [{ id: 'pin', kind: 'hard', point: [1, 0, 0], target: [1, 0, 0], priority: 1 }],
    });
    move([2.8, 0, 0]);
    expect(scene().joints).toHaveLength(0);
    expect(tip().x).toBeCloseTo(1);
  });

  it('seats a reachable snap with No clip enabled', () => {
    state().setView({ clip: { enabled: true, overlap: 0.1 } });
    move([2.8, 0, 0], {}, true, true);
    expect(joint().snap).toBeDefined();
    expect(anchorError(scene().parts, joint())).toBeLessThan(1e-8);
  });
});

describe('sliding along a target', () => {
  it('slides on the segment up to its endpoint and rotates around the new contact', () => {
    setup(rail);
    const drag: SnapDrag = {};
    move([2.75, 0.2, 0.1], drag);
    expect(tip().y).toBeCloseTo(0.2);
    expect(tip().z).toBe(0);
    move([3.2, 2, 0.8], drag, false);
    expect(tip().toArray()).toEqual([4, 1, 0]);
    expect(child().quaternion).toEqual([0, 0, 0, 1]);
    state().transform('child', {
      quaternion: new Quaternion().setFromAxisAngle(vec([0, 0, 1]), 0.75).toArray(),
    });
    expect(tip().distanceTo(vec([4, 1, 0]))).toBeLessThan(1e-8);
  });

  it.each([bend, null, { kind: 'area', id: 'paint', faces: [2, 3] }] as const)(
    'keeps contact on a curve, whole mesh or marked area (%j)',
    (guide) => {
      setup(guide as SnapGuide | null);
      move([2.9, 0, 0]);
      move([2.9, 0.6, 0.1]);
      expect(tip().y).toBeGreaterThan(0.25);
      expect(
        projectSnap(parent(), guide as SnapGuide | null, tip())!.distanceTo(tip()),
      ).toBeLessThan(1e-7);
      expect(parent().position).toEqual([5, 0, 0]);
      expect(anchorError(scene().parts, joint())).toBeLessThan(1e-8);
    },
  );

  it('slides on the contacted side instead of jumping through a thin wall', () => {
    setup(null);
    state().setScene({ ...scene(), parts: [child(), { ...parent(), scale: [0.1, 1, 1] }] });
    move([3.7, 0, 0]);
    expect(tip().x).toBeCloseTo(4.9);
    move([4.1, 0.4, 0]);
    expect(tip().x).toBeCloseTo(4.9);
    expect(tip().y).toBeCloseTo(0.4);
    expect(anchorError(scene().parts, joint())).toBeLessThan(1e-7);
  });
  it('stops at a painted boundary even when the drag ends over another painted patch', () => {
    setup({ kind: 'area', id: 'patches', faces: [0, 1, 4, 5] });
    const geometry = new PlaneGeometry(2, 6, 1, 3).rotateY(-Math.PI / 2).translate(-1, 0, 0);
    state().setScene({ ...scene(), parts: [child(), { ...parent(), geometry }] });
    move([2.9, -2, 0]);
    expect(tip().y).toBeCloseTo(-2);
    move([3, 2, 0]);
    expect(tip().y).toBeCloseTo(-1);
    expect(anchorError(scene().parts, joint())).toBeLessThan(1e-7);
    state().removeJoint(joint().id);
    move([2, 2, 0]);
    move([2.9, 2, 0]);
    expect(tip().y).toBeCloseTo(2);
    expect(joint().snap?.guideId).toBe('patches');
  });
  it('restores a sliding connection from a file and rejects a missing guide', async () => {
    setup(rail);
    move([2.9, 0.15, 0]);
    state().setScene(await readSceneFile(await sceneFileBlob(scene())));
    move([3, 0.5, 0]);
    expect(joint().snap?.guideId).toBe('rail');
    expect(tip().y).toBeCloseTo(0.5);
    const bad = serializeScene(scene());
    bad.parts[1].snaps = [];
    expect(() => parseScene(bad)).toThrow(/snap/i);
  });
});

describe('snap connections across edits', () => {
  it('duplicates both parts and lets the copy release independently', () => {
    move([2.9, 0, 0]);
    const original = joint();
    state().selectParts(['child', 'parent']);
    state().duplicateSelected();
    const [copy, other] = scene().parts.slice(2);
    const connection = scene().joints[1];
    expect(connection).toMatchObject({ parentId: other.id, childId: copy.id, snap: original.snap });
    expect(anchorError(scene().parts, connection)).toBeLessThan(1e-7);
    state().setTool('snaps');
    state().removeSnap(copy.id, connection.snap!.pointId);
    expect(scene().joints).toEqual([original]);
    expect(child().snaps).toHaveLength(1);
    expect(() => parseScene(serializeScene(scene()))).not.toThrow();
  });
  it.each(['parent', 'child'])(
    'drops a connection when another editor removes the %s guide',
    (id) => {
      const start = scene();
      move([2.9, 0, 0]);
      const removed = {
        ...start,
        parts: start.parts.map((p) => (p.id === id ? { ...p, snaps: [] } : p)),
      };
      const merged = mergeScenes(start, scene(), removed);
      expect(merged.joints).toEqual([]);
      expect(merged.parts[0].position).toEqual(child().position);
      expect(applyPatch(removed, diffScenes(start, scene()), 'redo').scene.joints).toEqual([]);
      expect(() => parseScene(serializeScene(merged))).not.toThrow();
    },
  );
  it('does not merge face numbers onto a replacement mesh missing those triangles', () => {
    setup({ kind: 'area', id: 'mask', faces: [2, 3] });
    const start = { ...scene(), parts: [child(), { ...parent(), snaps: [] }] };
    move([2.9, 0, 0]);
    const replaced = {
      ...start,
      parts: [child(), { ...start.parts[1], geometry: new PlaneGeometry(1, 1) }],
    };
    const merged = mergeScenes(start, scene(), replaced);
    expect(merged.parts[1].snaps).toEqual([]);
    expect(merged.joints).toEqual([]);
    expect(() => parseScene(serializeScene(merged))).not.toThrow();
  });
});
