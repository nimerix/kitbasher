import { createHash } from 'node:crypto';
import { Euler, Matrix4, PlaneGeometry, Quaternion, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { solveAlignment } from '../../src/core/alignment';
import { rigidAlignment } from '../../src/core/geometry';
import { fitPatchPlane } from '../../src/core/planes';
import { surfaceDistances } from '../../src/core/surface-distance';
import { useEditor } from '../../src/core/store';
import type { Part, SurfacePatch } from '../../src/core/types';

const runs = Number(process.env.KITBASHER_PLACEMENT_RUNS ?? 0);
function panel(id: string, side: number, shift: boolean) {
  const geometry = new PlaneGeometry(40, 40, side, side);
  const patches: SurfacePatch[] = Array.from({ length: 4 }, () => ({ partId: id, faces: [] }));
  for (let i = 0; i < side * side; i++) {
    const right = i % side >= side / 2;
    const top = i >= (side * side) / 2;
    if (shift && top && right && i % side < side * 0.6) continue;
    patches[Number(right) + 2 * Number(top)].faces.push(i * 2, i * 2 + 1);
  }
  const part: Part = {
    id,
    name: id,
    source: 'benchmark',
    visible: true,
    locked: false,
    color: '#ffffff',
    geometry,
    position: [0, 0, 0],
    scale: [1, 1, 1],
    quaternion: [0, 0, 0, 1],
  };
  return { part, patches };
}

it.skipIf(!runs)(
  'measures painted placement, plane fitting and point distances',
  async () => {
    const measure = async (name: string, work: () => unknown) => {
      const samples: number[] = [];
      let digest: string | undefined;
      for (let i = 0; i <= runs; i++) {
        const start = performance.now();
        const result = await work();
        samples.push(performance.now() - start);
        const next = createHash('sha256')
          .update(result instanceof Float32Array ? result : JSON.stringify(result))
          .digest('hex');
        if (digest) expect(next).toBe(digest);
        digest = next;
      }
      const ordered = samples.slice(1).sort((a, b) => a - b);
      console.log(
        JSON.stringify({
          name,
          digest,
          first: samples[0],
          median: ordered[runs >> 1],
          p95: ordered[Math.ceil(runs * 0.95) - 1],
          samples,
        }),
      );
    };
    for (const [name, side, shift] of [
      ['small', 8, false],
      ['uneven', 24, true],
      ['dense', 128, false],
    ] as const) {
      const a = panel('a', side, false);
      const b = panel('b', side, shift);
      a.part.position = [-20, 14, -8];
      a.part.quaternion = new Quaternion().setFromEuler(new Euler(0.5, -0.3, 0.8)).toArray();
      const scene = { name, parts: [a.part, b.part], joints: [] };
      const surfacePairs = a.patches.map((source, i) => ({
        id: String(i),
        source,
        target: b.patches[i],
      }));
      await measure(name, () => {
        const { parts, rms } = solveAlignment(scene, {
          ...useEditor.getState().operation,
          mode: 'surface',
          surfaceMethod: 'contact',
          sourceId: 'a',
          targetId: 'b',
          pairs: [],
          surfacePairs,
          flipNormal: false,
          offset: 0,
        });
        return { position: parts[0].position, quaternion: parts[0].quaternion, rms };
      });
    }
    const { part, patches } = panel('plane', 320, false);
    await measure('fitPlane', () => fitPatchPlane(part, patches[0]));
    const source = Array.from(
      { length: 10000 },
      (_, i) => new Vector3(i % 100, Math.floor(i / 100), Math.sin(i)),
    );
    const target = source.map((p) => p.clone().applyAxisAngle(new Vector3(0, 1, 0), 0.7));
    await measure('rigid', () => rigidAlignment(source, target));
    const points = Float32Array.from({ length: 3 * 50000 }, (_, i) =>
      i % 3 === 2 ? 0.5 + Math.sin(i) : ((i % 97) - 48) * 0.35,
    );
    await measure(
      'distance',
      async () =>
        (
          await surfaceDistances([{ geometry: part.geometry, matrix: new Matrix4() }], points, 1, {
            gpu: false,
          })
        ).distances,
    );
  },
  180000,
);
