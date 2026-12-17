import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BoxGeometry } from 'three';
import { editorCommands, executeEditorCommand } from '../../src/core/commands';
import { readSceneFile, sceneFileBlob } from '../../src/core/scene-file';
import { useEditor } from '../../src/core/store';
import type { Part } from '../../src/core/types';

const initial = useEditor.getState();
const part = (): Part => ({
  id: 'body',
  name: 'Body',
  geometry: new BoxGeometry(12, 16, 10),
  position: [16, 10, 3],
  scale: [-1, 1, 2],
  quaternion: [0, 0, 1, 0],
  color: '#123456',
  displayColor: '#ffeecc',
  visible: true,
  locked: false,
  source: 'mini.stl',
  pivot: [2, 4, 0],
});
const sides = () =>
  [
    new BoxGeometry(12, 8, 10).translate(0, -4, 0),
    new BoxGeometry(12, 8, 10).translate(0, 4, 0),
  ] as const;
beforeEach(() => {
  useEditor
    .getState()
    .setScene({ name: 'Kit', parts: [part(), { ...part(), id: 'other' }], joints: [] });
  useEditor.getState().select('body');
});
afterEach(() => useEditor.setState(initial));

describe('applying a model cut', () => {
  it('leaves the clipboard alone and commits two independent parts as one undoable change', async () => {
    const state = useEditor.getState();
    const source = state.scene.parts[0];
    state.toggleIsolation();
    executeEditorCommand('cutModel');
    expect(useEditor.getState().modal).toBe('cutModel');
    expect(useEditor.getState().revision).toBe(state.revision);
    const [a, b] = sides();
    expect(state.applyModelCut(source, [a, b], false, state.sceneEpoch)).toBe(true);
    const applied = useEditor.getState();
    expect(applied.modal).toBeNull();
    expect(applied.clipboard).toBeNull();
    expect(applied.scene.parts.map((p) => p.name)).toEqual(['Body · A', 'Body · B', 'Body']);
    expect(applied.scene.parts[0].geometry).toBe(a);
    expect(applied.scene.parts[1].geometry).toBe(b);
    expect(applied.scene.parts[2]).toBe(state.scene.parts[1]);
    expect(new Set(applied.selected)).toEqual(
      new Set(applied.scene.parts.slice(0, 2).map((p) => p.id)),
    );
    expect(applied.isolated).toEqual(applied.selected);
    const loaded = await readSceneFile(await sceneFileBlob(applied.scene));
    for (const piece of loaded.parts.slice(0, 2)) {
      expect(piece.position).toEqual(source.position);
      expect(piece.quaternion).toEqual(source.quaternion);
      expect(piece.scale).toEqual(source.scale);
      expect(piece.color).toBe(source.color);
      expect(piece.displayColor).toBe(source.displayColor);
      expect(piece.pivot).toBeUndefined();
      expect(piece.id).not.toBe(source.id);
    }
    state.undo();
    expect(useEditor.getState().scene.parts[0].geometry).toBe(source.geometry);
    expect(useEditor.getState().scene.parts).toHaveLength(2);
    state.redo();
    expect(useEditor.getState().scene.parts[1].geometry).toBe(b);
  });
  it('preserves the linked original as a hidden part and strips attachments from new pieces', () => {
    const state = useEditor.getState();
    state.patchParts(['body'], {
      pins: [{ id: 'p', point: [0, 0, 0], target: [16, 10, 3], priority: 100, kind: 'hard' }],
      groupId: 'assembly',
    });
    const current = useEditor.getState();
    const source = current.scene.parts[0];
    expect(state.applyModelCut(source, sides(), false, current.sceneEpoch)).toBe(false);
    expect(state.applyModelCut(source, sides(), true, current.sceneEpoch)).toBe(true);
    const [original, a, b] = useEditor.getState().scene.parts;
    expect(original).toEqual({ ...source, visible: false });
    for (const p of [a, b]) {
      expect(p.pins).toBeUndefined();
      expect(p.groupId).toBeUndefined();
      expect(p.visible).toBe(true);
    }
    state.undo();
    expect(useEditor.getState().scene.parts[0]).toEqual(source);
  });
  it('refuses a stale source, a locked or hidden part, and a different scene', () => {
    const state = useEditor.getState();
    const source = state.scene.parts[0];
    state.patchParts(['body'], { position: [0, 20, 0] });
    expect(state.applyModelCut(source, sides(), false, state.sceneEpoch)).toBe(false);
    for (const patch of [{ visible: false }, { visible: true, locked: true }]) {
      state.patchParts(['body'], patch);
      expect(editorCommands().cutModel.enabled).toBe(false);
      expect(
        state.applyModelCut(useEditor.getState().scene.parts[0], sides(), true, state.sceneEpoch),
      ).toBe(false);
    }
    state.setScene(state.scene);
    expect(state.applyModelCut(source, sides(), true, state.sceneEpoch)).toBe(false);
    expect(useEditor.getState().scene).toBe(state.scene);
    expect(useEditor.getState().past).toHaveLength(0);
    for (const selection of [[], ['body', 'other']]) {
      state.selectParts(selection);
      expect(editorCommands().cutModel.enabled).toBe(false);
    }
  });
});
