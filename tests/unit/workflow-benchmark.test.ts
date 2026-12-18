import { expect, it } from 'vitest';
import { BoxGeometry, PlaneGeometry } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { transformAssembly } from '../../src/core/constraints';
import { arrangeForPrint, export3mf, exportStl, importModels } from '../../src/core/files';
import {
  binaryGeometry,
  combineParts,
  deserializeGeometry,
  sceneBounds,
  triangleCount,
} from '../../src/core/geometry';
import { assertClosed, mergedPart } from '../../src/core/merge';
import { partTree, selectionRange, treeOrder } from '../../src/core/part-tree';
import { readSceneFile, sceneFileBlob } from '../../src/core/scene-file';
import { useEditor } from '../../src/core/store';
import { facesUnderBrush } from '../../src/core/surfaces';
import type { Joint, Part, SceneDocument, SurfacePoint, Vec3 } from '../../src/core/types';

// One unreported warmup. Use the same file and run count in both revisions.
// Timings include CPU and Blob reads, excluding rendering, workers and disk writes.
const runs = Number(process.env.KITBASHER_WORKFLOW_RUNS ?? 0);
it.skipIf(!runs)(
  'profiles complete editor operations on scans and assemblies',
  async () => {
    const original = useEditor.getState();
    const times: Record<string, number[]> = {};
    const base: Part = {
      id: 'scan',
      name: 'Scan',
      source: 'benchmark',
      geometry: new BoxGeometry(),
      scale: [1, 1, 1],
      quaternion: [0, 0, 0, 1],
      position: [0, 0, 0],
      locked: false,
      visible: true,
      color: '#eeeeee',
    };
    const parts = Array.from({ length: 2000 }, (_, i): Part => ({
      ...base,
      id: String(i),
      name: 'Piece ' + i,
      groupId: 'g',
      position: [i, 0, 0],
    }));
    const joints = parts.slice(1).map(({ id }, i): Joint => ({
      id,
      name: id,
      childId: id,
      parentId: String(i),
      parentAnchor: [1, 0, 0],
      childAnchor: [0, 0, 0],
      restRotation: [0, 0, 0, 1],
      rotationLocks: [false, false, false],
      keepConnected: true,
    }));
    const chain: SceneDocument = {
      name: 'Chain',
      parts,
      joints,
      groups: [{ id: 'g', name: 'Group' }],
    };
    const linked = await sceneFileBlob(chain);
    const source = new BoxGeometry(100, 100, 100, 150, 150, 150);
    const file = new File([exportStl([{ ...base, geometry: source }])], 'scan.stl');
    const editor = useEditor.getState;
    try {
      for (let run = 0; run <= runs; run++) {
        const measure = async <T>(key: string, work: () => T | Promise<T>) => {
          const start = performance.now();
          const result = await work();
          if (run) (times[key] ??= []).push(performance.now() - start);
          return result;
        };
        const [scan] = await measure('importStl', () =>
          importModels([file], { units: 'mm', up: 'z', center: true }),
        );
        const scene: SceneDocument = { name: 'Scan', parts: [scan], joints: [] };
        expect(triangleCount(scan.geometry)).toBe(270000);
        const packed = await measure('save', () => sceneFileBlob(scene));
        expect((await measure('saveAgain', () => sceneFileBlob(scene))).size).toBe(packed.size);
        const reopened = await measure('reopen', async () => {
          const result = await readSceneFile(packed);
          sceneBounds(result.parts);
          return result;
        });
        expect(triangleCount(reopened.parts[0].geometry)).toBe(270000);
        const buffers = binaryGeometry(scan.geometry);
        const restored = await measure('restoreRaw', () => deserializeGeometry(buffers));
        restored.dispose();
        await measure('checkClosed', () => assertClosed(scan));
        const pair: Part[] = [
          scan,
          { ...scan, id: 'copy', position: [50, 0, 0], scale: [-1, 1, 1] },
        ];
        const combined = await measure('combine', () => {
          const part = mergedPart(combineParts(pair), 'Pair', 'benchmark');
          if (!part.geometry.boundingSphere) part.geometry.computeBoundingSphere();
          return part;
        });
        expect(triangleCount(combined.geometry)).toBe(540000);
        expect((await measure('exportStl', () => exportStl(pair))).byteLength).toBe(
          84 + 50 * 540000,
        );
        const copy = new BoxGeometry(20, 20, 20, 30, 30, 30);
        const copies = parts.slice(0, 8).map((part) => ({ ...part, geometry: copy }));
        expect((await measure('arrange', () => arrangeForPrint(copies))).parts).toHaveLength(8);
        expect((await measure('export3mf', () => export3mf(scene, copies))).length).toBeGreaterThan(
          0,
        );
        for (const g of [copy, scan.geometry, reopened.parts[0].geometry, combined.geometry])
          g.dispose();

        const plane = new PlaneGeometry(100, 100, 360, 360).toNonIndexed();
        plane.boundsTree = await measure(
          'index',
          () => new MeshBVH(plane, { indirect: true, targetLeafSize: 10 }),
        );
        const brush = { ...base, geometry: plane };
        const hit: SurfacePoint = { partId: base.id, point: [0, 0, 0], normal: [0, 0, 1] };
        const dab = () => facesUnderBrush(brush, hit, 2, 2 * (180 * 360 + 180));
        const faces = await measure('firstPaint', dab);
        expect(faces.length).toBeGreaterThan(100);
        await measure('paint30', () => {
          for (let i = 0; i < 30; i++) dab();
        });
        plane.dispose();

        const opened = await measure('openChain', () => readSceneFile(linked));
        expect(opened.joints.length).toBe(1999);
        const moved = await measure('moveChain', () =>
          transformAssembly(parts, joints, '0', { ...parts[0], position: [1, 0, 0] }),
        );
        expect(moved.at(-1)!.position[0]).toBe(2000);
        const order = await measure('groupRange', () => {
          const ids = treeOrder(partTree(chain));
          return selectionRange(ids, '0', ids);
        });
        expect(order.length).toBe(2000);
        editor().setScene({ name: 'Copies', parts: parts.slice(0, 500), joints: [] });
        editor().setView({ clip: { ...editor().view.clip, enabled: false } });
        const patches = editor().scene.parts.map(({ id }, i) => ({
          id,
          patch: { position: [i, 1, 0] as Vec3 },
        }));
        await measure('move500', () => editor().transformMany(patches));
        expect(editor().scene.parts.at(-1)!.position[1]).toBe(1);
        editor().undo();
        expect(editor().scene.parts.at(-1)!.position[1]).toBe(0);
      }
      const medians = Object.fromEntries(
        Object.entries(times).map(([key, values]) => [
          key,
          [...values].sort((a, b) => a - b)[Math.floor(runs / 2)],
        ]),
      );
      console.log(JSON.stringify({ node: process.version, runs, medians, times }));
    } finally {
      useEditor.setState(original);
    }
  },
  240_000,
);
