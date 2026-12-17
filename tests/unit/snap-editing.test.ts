import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BoxGeometry, PlaneGeometry, Vector3 } from 'three';
import { useEditor } from '../../src/core/store';
import { executeEditorCommand, undoAvailable } from '../../src/core/commands';
import { activeBrush } from '../../src/core/editor-brush';
import { hasAssemblyLinks } from '../../src/core/cut';
import { readFace } from '../../src/core/surfaces';
import { parseScene } from '../../src/core/scene-file';
import { serializeScene } from '../helpers/legacy-scene';
import type { Part, SurfacePoint, Vec3 } from '../../src/core/types';

const initial = useEditor.getState();
const state = useEditor.getState;
const scene = () => state().scene;
const a = () => scene().parts[0];
const b = () => scene().parts[1];
const hit = (point: Vec3, partId = 'a'): SurfacePoint => ({ partId, point, normal: [0, 0, 1] });
function paint(face: number, begin = true, erase = false, part = a()) {
  const center = readFace(part.geometry, face).getMidpoint(new Vector3()).toArray();
  state().paintSnapArea(hit(center, part.id), face, erase, begin);
}

beforeEach(() => {
  const part: Part = {
    id: 'a',
    name: 'A',
    position: [0, 0, 0],
    quaternion: [0, 0, 0, 1],
    scale: [1, 1, 1],
    visible: true,
    color: '#ffffff',
    locked: false,
    geometry: new PlaneGeometry(10, 10, 5, 5),
    source: 'test',
  };
  state().setScene({
    name: 'Guides',
    parts: [part, { ...part, id: 'b', name: 'B', position: [10, 0, 0] }],
    joints: [],
  });
  state().setView({ clip: { enabled: false, overlap: 0.1 } });
  state().setTool('snaps');
});
afterEach(() => useEditor.setState(initial, true));

describe('editing snap guides', () => {
  it('places on either part and commits only completed paths, one undo step each', () => {
    state().pickSnap(hit([2, 0, 0]));
    state().pickSnap(hit([-2, 0, 0], 'b'));
    expect(a().snaps?.[0]).toMatchObject({ kind: 'point', point: [2, 0, 0] });
    expect(state().selected).toEqual(['b']);
    state().setSnapMode('line');
    state().pickSnap(hit([0, 0, 0]));
    state().pickSnap(hit([0, 0, 0]));
    state().pickSnap(hit([1, 0, 0], 'b'));
    expect(state().past).toHaveLength(2);
    state().pickSnap(hit([2, 1, 0]));
    expect(a().snaps?.[1]).toMatchObject({
      kind: 'line',
      points: [
        [0, 0, 0],
        [2, 1, 0],
      ],
    });
    state().setSnapMode('curve');
    state().pickSnap(hit([0, 0, 0]));
    state().pickSnap(hit([1, 1, 0]));
    state().finishSnapCurve();
    expect(a().snaps).toHaveLength(2);
    state().pickSnap(hit([2, 0, 0]));
    state().finishSnapCurve();
    expect(a().snaps?.[2]).toMatchObject({
      kind: 'curve',
      points: [
        [0, 0, 0],
        [1, 1, 0],
        [2, 0, 0],
      ],
    });
    expect(state().past).toHaveLength(4);
    state().undo();
    expect(state().tool).toBe('snaps');
    expect(a().snaps).toHaveLength(2);
    state().redo();
    expect(a().snaps).toHaveLength(3);
  });
  it('undo removes the last pending pick before touching scene history, and changing tools clears drafts', () => {
    state().setSnapMode('curve');
    state().pickSnap(hit([0, 0, 0]));
    state().pickSnap(hit([2, 0, 0]));
    expect(undoAvailable(state())).toBe(true);
    executeEditorCommand('undo');
    expect(state().snapDraft?.points).toEqual([[0, 0, 0]]);
    expect(state().past).toHaveLength(0);
    state().setTool('translate');
    expect(state().snapDraft).toBeNull();
  });
  it('clears pending picks and selected guides when switching parts in the parts list', () => {
    state().setSnapMode('line');
    state().pickSnap(hit([0, 0, 0]));
    state().select('b');
    expect(state().snapDraft).toBeNull();
    state().pickSnap(hit([0, 0, 0], 'b'));
    state().pickSnap(hit([1, 1, 0], 'b'));
    expect(state().activeSnap).toBe(b().snaps?.[0].id);
    state().select('a');
    expect(state().activeSnap).toBeNull();
  });
  it('protects locked, hidden, exploded and isolated-away parts', () => {
    for (const properties of [{ locked: true }, { locked: false, visible: false }]) {
      state().patchParts(['a'], properties);
      state().pickSnap(hit([1, 0, 0]));
    }
    state().patchParts(['a'], { visible: true });
    state().isolate(['b']);
    state().pickSnap(hit([2, 0, 0]));
    state().isolate(null);
    state().setView({ explode: 5 });
    state().pickSnap(hit([3, 0, 0]));
    expect(a().snaps).toBeUndefined();
  });
  it('paints and erases with a separate radius, one undo step per stroke and no spill to another part', () => {
    state().setSnapMode('area');
    const brush = activeBrush(state())!;
    brush.setRadius(state(), 0.05);
    expect(state().brushRadius).toBe(initial.brushRadius);
    paint(0);
    paint(1, false);
    paint(1, false, false, b());
    state().endPaintStroke();
    expect(a().snaps).toMatchObject([{ kind: 'area', faces: [0, 1] }]);
    expect(b().snaps).toBeUndefined();
    expect(state().past).toHaveLength(1);
    paint(0);
    state().endPaintStroke();
    expect(state().past).toHaveLength(1);
    paint(0, true, true);
    state().endPaintStroke();
    expect(a().snaps).toMatchObject([{ kind: 'area', faces: [1] }]);
    state().undo();
    expect(a().snaps).toMatchObject([{ kind: 'area', faces: [0, 1] }]);
    expect(activeBrush(state())).toBe(brush);
    state().redo();
    paint(1, true, true);
    state().endPaintStroke();
    expect(a().snaps?.length ?? 0).toBe(0);
  });
  it('releases exactly the affected joint on deletion and restores it on undo', () => {
    state().pickSnap(hit([0, 0, 0]));
    state().pickSnap(hit([0, 0, 0], 'b'));
    state().pickSnap(hit([-5, 0, 0], 'b'));
    state().transform('a', { position: [9.8, 0, 0] });
    expect(scene().joints).toHaveLength(1);
    const pose = a().position;
    state().removeSnap('b', b().snaps![1].id);
    expect(scene().joints).toHaveLength(1);
    state().removeSnap('b', b().snaps![0].id);
    expect(scene().joints).toHaveLength(0);
    expect(a().position).toBe(pose);
    state().undo();
    expect(scene().joints).toHaveLength(1);
    state().removeSnap('a', a().snaps![0].id);
    expect(scene().joints).toHaveLength(0);
  });
  it('drops connections when their painted support is erased, while keeping the rest of the area', () => {
    state().pickSnap(hit([0, 0, 0], 'b'));
    state().setSnapMode('area');
    activeBrush(state())!.setRadius(state(), 0.05);
    paint(0);
    paint(49, false);
    state().endPaintStroke();
    const c = readFace(a().geometry, 0).getMidpoint(new Vector3());
    state().transform('b', { position: [c.x, c.y, 0.1] });
    expect(scene().joints).toHaveLength(1);
    paint(0, true, true);
    state().endPaintStroke();
    expect(a().snaps).toMatchObject([{ kind: 'area', faces: [49] }]);
    expect(scene().joints).toHaveLength(0);
  });
  it('keeps guides on the original when cutting and never leaves invalid triangle ids after remeshing', () => {
    state().pickSnap(hit([0, 0, 0]));
    state().setSnapMode('area');
    paint(49);
    state().endPaintStroke();
    expect(hasAssemblyLinks(scene(), a())).toBe(true);
    expect(
      state().applyModelCut(a(), [new BoxGeometry(), new BoxGeometry()], true, state().sceneEpoch),
    ).toBe(true);
    expect(a().snaps).toHaveLength(2);
    expect(b().snaps).toBeUndefined();
    state().undo();
    state().select('a');
    expect(state().startSculpt()).toBe(true);
    expect(
      state().commitSculpt({
        ...a(),
        partId: 'a',
        source: a().geometry,
        epoch: state().sceneEpoch,
        geometry: new PlaneGeometry(),
        mask: null,
      }),
    ).toBe(true);
    expect(a().snaps?.map((g) => g.kind)).toEqual(['point']);
    expect(() => parseScene(serializeScene(scene()))).not.toThrow();
    state().undo();
    expect(a().snaps).toHaveLength(2);
  });
});
