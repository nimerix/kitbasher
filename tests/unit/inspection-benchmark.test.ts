import { createHash } from 'node:crypto';
import { BoxGeometry, Matrix4, PlaneGeometry, SphereGeometry, type BufferGeometry } from 'three';
import { expect, it } from 'vitest';
import { inspectMeshes } from '../../src/core/inspection';
import type { InspectionMesh } from '../../src/core/inspection-types';

const runs = Number(process.env.KITBASHER_INSPECT_RUNS ?? 0);
function mesh(geometry: BufferGeometry, id: string, x = 0, z = 0): InspectionMesh {
  return {
    id,
    name: id,
    positions: new Float32Array(geometry.getAttribute('position').array),
    indices: new Uint32Array(geometry.index!.array),
    matrix: new Matrix4().makeTranslation(x, 0, z).toArray(),
  };
}

it.skipIf(!runs)(
  'times interference from preparation to solid and surface overlays',
  () => {
    for (const [fixture, geometry, x, z, distance] of [
      ['overlap', new BoxGeometry(10, 10, 10), 8, 0, 0.5],
      ['sheet', new PlaneGeometry(20, 20, 50, 50), 0, 0.3, 0.5],
      ['gap', new SphereGeometry(10, 128, 64), 20.1, 0.025, 0.4],
      ['crossing', new SphereGeometry(10, 128, 64), 18.5, 0.025, 0.4],
    ] as const) {
      const meshes = [mesh(geometry, 'a'), mesh(geometry, 'b', x, z)];
      const samples: number[] = [];
      const stages: Record<string, number[]> = {};
      let digest: string | undefined;
      let triangles = 0;
      for (let i = 0; i <= runs; i++) {
        let stage = 'start';
        const start = performance.now();
        let current = start;
        const result = inspectMeshes({ meshes, distance }, (p) => {
          if (stage === p.stage) return;
          const now = performance.now();
          if (i) (stages[stage] ??= []).push(now - current);
          stage = p.stage;
          current = now;
        });
        samples.push(performance.now() - start);
        const { surfaces, overlaps, ...pairs } = result;
        expect(result.checkedPairs).toBe(1);
        expect(result.pairs.length).toBe(1);
        expect(surfaces.length).toBe(2);
        const hash = createHash('sha256').update(JSON.stringify(pairs));
        triangles = 0;
        for (const overlay of [...surfaces, ...overlaps]) {
          hash.update(overlay.positions);
          triangles += overlay.positions.length / 9;
        }
        const next = hash.digest('hex');
        if (digest) expect(next).toBe(digest);
        digest = next;
      }
      const ordered = samples.slice(1).sort((a, b) => a - b);
      console.log(
        JSON.stringify({
          fixture,
          triangles,
          digest,
          first: samples[0],
          median: ordered[runs >> 1],
          p95: ordered[Math.ceil(0.95 * runs) - 1],
          samples,
          stages,
        }),
      );
      geometry.dispose();
    }
  },
  300000,
);
