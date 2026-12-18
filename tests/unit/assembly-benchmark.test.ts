import { BoxGeometry } from 'three';
import { expect, it } from 'vitest';
import { useEditor } from '../../src/core/store';
import { withGroups } from '../../src/core/part-tree';
import { nearbySpec } from '../../src/core/isolation';
import { editorCommands } from '../../src/core/commands';
import { solvePlaneConstraints } from '../../src/core/plane-constraints';
import { snapMoveNotice, snapSources } from '../../src/core/snap-move';
import { transformSelection } from '../../src/core/transform-selection';
import { xrToolButtons } from '../../src/xr/editor-tools';
import type { Joint, Part, PlaneConstraint } from '../../src/core/types';

const runs = Number(process.env.KITBASHER_ASSEMBLY_RUNS ?? 0);
it.skipIf(!runs)(
  'times selecting, positioning, duplicating and restoring large groups',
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
    const row = parts.slice(0, 500).map((part, i): Part => ({
      ...part,
      position: [i, 0, 0],
      snaps: [{ kind: 'point', id: 'point', point: [0, 0, 0] }],
    }));
    const joints = row.slice(1).map(({ id }, i): Joint => ({
      id,
      name: id,
      childId: id,
      parentId: row[i].id,
      parentAnchor: [1, 0, 0],
      childAnchor: [0, 0, 0],
      restRotation: [0, 0, 0, 1],
      rotationLocks: [false, false, false],
      keepConnected: true,
    }));
    const constraints = joints.map((joint): PlaneConstraint => ({
      id: joint.id,
      name: joint.name,
      sourceId: joint.childId,
      targetId: joint.parentId,
      sourcePlane: { point: [0, 0, 0], normal: [0, 1, 0] },
      targetPlane: { point: [0, 0, 0], normal: [0, 1, 0] },
      kind: 'mate',
      angle: 0,
      offset: 1,
      opposed: false,
      enabled: true,
    }));
    const chain = { name: 'Chain', parts: row, joints };
    const planes = { ...chain, joints: [], constraints };
    const snaps = { ...chain, joints: joints.filter((_, i) => i % 2 === 0) };
    const mixed = {
      ...snaps,
      joints: snaps.joints.map((joint, i) =>
        i % 2 ? { ...joint, snap: { pointId: 'point', guideId: null } } : joint,
      ),
    };
    const tips = new Set(mixed.joints.map((j) => j.childId));
    const siblings = {
      ...chain,
      joints: joints.map((joint, i): Joint => ({
        ...joint,
        parentId: '0',
        parentAnchor: [i + 1, 0, 0],
      })),
    };
    const times: Record<string, number[]> = {};
    try {
      for (let i = 0; i <= runs; i++) {
        const measure = <T>(label: string, action: () => T) => {
          const start = performance.now();
          const value = action();
          if (i) (times[label] ??= []).push(performance.now() - start);
          return value;
        };
        editor().setScene({ name: 'Fasteners', parts, groups, joints: [] });
        const grouped = measure('expandGroups', () =>
          withGroups(
            editor().scene,
            parts.filter((_, index) => index % 2 === 0).map((p) => p.id),
          ),
        );
        expect(grouped).toHaveLength(parts.length);
        editor().selectAll();
        const commands = measure('commands', () => editorCommands());
        expect(commands.hideOthers.enabled).toBe(false);
        const buttons = measure('xrButtons', () => xrToolButtons());
        expect(buttons.find(({ action }) => action === 'duplicate')?.enabled).toBe(true);
        const spec = measure('nearby', () => nearbySpec(parts, editor().selected, 2));
        expect(spec?.sources).toHaveLength(parts.length);
        const selection = row.map((part) => part.id);
        const state = { ...editor(), scene: chain, selected: selection, isolated: selection };
        const blocked = measure('translate', () => transformSelection(state, 'translate').blocked);
        expect(blocked).toBeNull();
        const sources = measure('snapSources', () =>
          snapSources({ scene: snaps, isolated: selection, nearbyParts: null }, '499'),
        );
        expect(sources.free).toHaveLength(249);
        const notice = measure('snapNotice', () => snapMoveNotice(mixed, tips));
        expect(notice).toContain('124 more');
        const placed = measure('mate', () => solvePlaneConstraints(planes, row));
        expect(placed.at(-1)?.position).toEqual([499, 499, 0]);
        const seated = measure('checkMates', () =>
          solvePlaneConstraints({ ...planes, parts: placed }, placed),
        );
        expect(seated).toBe(placed);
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
        editor().setScene(snaps);
        editor().setView({ clip: { ...editor().view.clip, enabled: false } });
        const patches = row.map((p) => ({
          id: p.id,
          patch: { position: [p.position[0], 4, 0] as Part['position'] },
        }));
        measure('movePairs', () => editor().transformMany(patches, true, true));
        expect(editor().scene.parts.every((p) => p.position[1] === 4)).toBe(true);
        const children = row
          .filter((_, i) => i % 2)
          .map((p) => ({
            id: p.id,
            patch: { position: p.position },
          }));
        measure('carryPairs', () => editor().transformMany(children, true, true));
        expect(editor().scene.parts.every((p) => p.position[1] === 0)).toBe(true);
        editor().setScene(siblings);
        const branches = patches.slice(1);
        measure('moveSiblings', () => editor().transformMany(branches, true, true));
        expect(editor().scene.parts.every((p) => p.position[1] === 4)).toBe(true);
      }
      console.log(JSON.stringify({ runs, times }));
    } finally {
      geometry.dispose();
      useEditor.setState(original);
    }
  },
  120_000,
);
