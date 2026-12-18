import { BoxGeometry } from 'three';
import { expect, it } from 'vitest';
import { useEditor } from '../../src/core/store';
import { withGroups } from '../../src/core/part-tree';
import type { Part } from '../../src/core/types';

const runs = Number(process.env.KITBASHER_ASSEMBLY_RUNS ?? 0);
it.skipIf(!runs)(
  'times duplicating, deleting and restoring large groups',
  () => {
    const geometry = new BoxGeometry();
    const editor = useEditor.getState;
    const original = editor();
    const groups = Array.from({ length: 1000 }, (_, i) => ({ id: 'g' + i, name: 'Pair ' + i }));
    const parts = Array.from({ length: groups.length * 2 }, (_, i): Part => ({
      geometry,
      id: String(i),
      name: 'Bolt',
      groupId: groups[i >> 1].id,
      position: [i % 50, 0, Math.floor(i / 50)],
      quaternion: [0, 0, 0, 1],
      scale: [1, 1, 1],
      color: '#aaaabb',
      visible: true,
      locked: false,
      source: 'fixture',
    }));
    const times: Record<string, number[]> = {};
    try {
      for (let i = 0; i <= runs; i++) {
        const measure = (label: string, action: () => void) => {
          const start = performance.now();
          action();
          if (i) (times[label] ??= []).push(performance.now() - start);
        };
        editor().setScene({ name: 'Fasteners', parts, groups, joints: [] });
        let grouped: string[] = [];
        measure('expandGroups', () => {
          grouped = withGroups(
            editor().scene,
            parts.filter((_, index) => index % 2 === 0).map((p) => p.id),
          );
        });
        expect(grouped).toHaveLength(parts.length);
        editor().selectAll();
        measure('duplicateAll', editor().duplicateSelected);
        expect(editor().scene.parts.at(-1)?.name).toBe('Bolt copy 2000');
        expect(editor().scene.groups).toHaveLength(2000);
        const selected = editor().selected;
        measure('deleteHalf', editor().deleteSelected);
        expect(editor().scene.parts).toHaveLength(parts.length);
        measure('undoDelete', editor().undo);
        expect(editor().scene.parts).toHaveLength(parts.length * 2);
        editor().selectParts(selected);
        editor().isolate(['0', ...selected]);
        measure('redoDelete', editor().redo);
        expect(editor().scene.parts).toHaveLength(parts.length);
        expect(editor().selected).toHaveLength(0);
        measure('undoIsolated', editor().undo);
        expect(editor().scene.parts).toHaveLength(parts.length * 2);
        expect(new Set(editor().isolated).size).toBe(parts.length + 1);
      }
      console.log(JSON.stringify({ runs, times }));
    } finally {
      geometry.dispose();
      useEditor.setState(original);
    }
  },
  120_000,
);
