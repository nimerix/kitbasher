import { createHash } from 'node:crypto';
import { PlaneGeometry } from 'three';
import { expect, it } from 'vitest';
import { treeOf } from '../../src/core/clipping';
import { useEditor } from '../../src/core/store';
import type { Part } from '../../src/core/types';

const runs = Number(process.env.KITBASHER_PAINT_RUNS ?? 0);

it.skipIf(!runs)(
  'times a moving brush through connected selection, merging and erasure',
  () => {
    const original = useEditor.getState();
    const side = 320;
    const source = new PlaneGeometry(100, 100, side, side).toNonIndexed();
    try {
      for (const radius of [2, 20]) {
        let digest: string | undefined;
        const times: Record<string, number[]> = { begin: [], stroke: [], erase: [] };
        for (let run = 0; run <= runs; run++) {
          const geometry = source.clone();
          const part: Part = {
            id: 'plate',
            name: 'Plate',
            source: 'benchmark',
            geometry,
            color: '#eeeeee',
            visible: true,
            locked: false,
            position: [0, 0, 0],
            scale: [1, 1, 1],
            quaternion: [0, 0, 0, 1],
          };
          const editor = useEditor.getState();
          editor.setScene({ name: 'Brush', parts: [part], joints: [] });
          useEditor.setState({ selected: [part.id] });
          editor.setTool('warp');
          editor.setWarpBrushRadius(radius);
          expect(treeOf(geometry)).toBeTruthy();
          const dab = (step: number, erase = false) => {
            const column = side / 2 + (step - 15) * 2;
            const x = (100 * column) / side - 50;
            return editor.paintWarpRegion(
              { partId: part.id, point: [x, 0, 0], normal: [0, 0, 1] },
              2 * ((side / 2) * side + column),
              erase,
              !step || erase,
            );
          };
          const start = performance.now();
          const first = dab(0);
          const t = performance.now();
          let painted = 0;
          for (let i = 1; i <= 30; i++) if (dab(i)) painted++;
          const end = performance.now();
          editor.endPaintStroke();
          expect(first).toBe(true);
          expect(painted).toBe(30);
          const before = useEditor.getState().warp!.faces;
          editor.setWarpBrushRadius(radius / 2);
          const erasing = performance.now();
          const erased = dab(15, true);
          const done = performance.now();
          editor.endPaintStroke();
          const after = useEditor.getState().warp!.faces;
          expect(erased).toBe(true);
          expect(after.length).toBeLessThan(before.length);
          expect(after.length).toBeGreaterThan(0);
          const hash = createHash('sha256')
            .update(JSON.stringify([before, after]))
            .digest('hex');
          if (digest) expect(hash).toBe(digest);
          digest = hash;
          if (run) {
            times.begin.push(t - start);
            times.stroke.push(end - t);
            times.erase.push(done - erasing);
          }
          editor.cancelWarp();
          geometry.dispose();
        }
        console.log(JSON.stringify({ radius, digest, times }));
      }
    } finally {
      useEditor.setState(original);
      source.dispose();
    }
  },
  300000,
);
