import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { importModels, exportStl } from '../../src/core/files';
import { binaryGeometry, partMatrix, sceneBounds, triangleCount } from '../../src/core/geometry';
import { readSceneFile, sceneFileBlob } from '../../src/core/scene-file';
import { hasClosedEdges, weldedPositionIndex } from '../../src/core/mesh-topology';
import { buildRefineModel, refineModelInput } from '../../src/core/refine-model';
import { cleanSurface } from '../../src/core/refine-clean';
import {
  cleanDefaults,
  hardSurfaceDefaults,
  reconstructionDefaults,
} from '../../src/core/refine-clean-settings';
import { detectDefaults, detectFeatures } from '../../src/core/refine-detect';

function bytesOf(a: ArrayBufferView) {
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength);
}

const location = process.env.KITBASHER_SCAN_FILE;
const runs = Number(process.env.KITBASHER_SCAN_RUNS ?? 3);
const deep = Number(process.env.KITBASHER_SCAN_DEEP ?? 0);

// Optional end-to-end check using an existing local STL. Use a fixed name
// and ID so neither the original filename nor a UUID changes the digest.
it.skipIf(!location)(
  'replays a local scan through import, save, reopen, export and Refine',
  async () => {
    if (![runs, deep].every((n) => Number.isSafeInteger(n) && n >= 0)) {
      throw new Error('Scan repeat counts must be nonnegative integers.');
    }
    const file = new File([new Uint8Array(readFileSync(location!))], 'scan.stl');
    const samples: Record<string, number[]> = {};
    const digests: Record<string, string> = {};
    const measure = async <T>(key: string, fn: () => T | Promise<T>) => {
      const start = performance.now();
      const result = await fn();
      (samples[key] ??= []).push(performance.now() - start);
      return result;
    };
    const verify = (key: string, ...values: (ArrayBufferView | undefined | null | string)[]) => {
      const hash = createHash('sha256');
      for (const a of values) {
        if (a == null) {
          hash.update('-');
          continue;
        }
        if (typeof a === 'string') hash.update(a);
        else hash.update(bytesOf(a));
      }
      const digest = hash.digest('hex');
      if (digests[key]) expect(digest, key).toBe(digests[key]);
      digests[key] = digest;
    };
    const repeats = Math.max(runs, deep);
    let triangles = 0,
      closed = false,
      bytes = 0,
      proposals = 0;
    for (let i = 0; i <= repeats; i++) {
      const [scan] = await measure('import', () =>
        importModels([file], { units: 'mm', up: 'z', center: true }),
      );
      const part = { ...scan, id: 'scan' };
      const count = triangleCount(scan.geometry);
      expect(count).toBeGreaterThan(0);
      if (i) expect(count).toBe(triangles);
      triangles = count;
      const scene = { name: 'Scan', parts: [part], joints: [] };
      const packed = await measure('save', () => sceneFileBlob(scene));
      bytes = packed.size;
      const result = await measure('reopen', async () => {
        const result = await readSceneFile(packed);
        sceneBounds(result.parts);
        return result.parts[0];
      });
      const source = binaryGeometry(part.geometry),
        restored = binaryGeometry(result.geometry);
      expect(bytesOf(restored.positions).equals(bytesOf(source.positions))).toBe(true);
      verify(
        'scene',
        new Uint8Array(await packed.arrayBuffer()),
        restored.positions,
        restored.normals,
        restored.indices,
        restored.colors,
      );
      const stl = await measure('export', () => exportStl([result]));
      expect(stl.byteLength).toBe(84 + 50 * triangles);
      verify('export', new Uint8Array(stl));
      const index = await measure('topology', () => {
        const topology = weldedPositionIndex(result.geometry);
        closed = hasClosedEdges(topology.indices, topology.vertices);
        return topology;
      });
      verify('topology', index.indices, String(closed));
      const model = await measure('refine', () =>
        buildRefineModel(refineModelInput(result.geometry, partMatrix(result))),
      );
      const { mesh, topology, noise, step } = model;
      verify('refine', mesh.position, mesh.weldOf, mesh.corners, JSON.stringify([noise, step]));
      if (deep && i <= deep) {
        const found = await measure('detect', () =>
          detectFeatures(mesh, topology, noise, { ...detectDefaults, triangles: null }),
        );
        proposals = found.length;
        verify('detect', JSON.stringify(found));
        for (const [label, settings] of [
          ['clean', cleanDefaults],
          ['hard', hardSurfaceDefaults],
          ['reconstruct', { ...cleanDefaults, reconstruction: reconstructionDefaults }],
        ] as const) {
          const edit = await measure(label, () =>
            cleanSurface(mesh, topology, noise, step, { ...settings, triangles: null }),
          );
          verify(
            label,
            edit.moved,
            edit.position,
            edit.triangles,
            edit.corners,
            edit.split,
            edit.mesh?.position,
            edit.mesh?.corners,
            edit.creases,
            edit.fits,
            edit.specks?.triangles,
          );
        }
      }
      scan.geometry.dispose();
      result.geometry.dispose();
    }
    const milliseconds = Object.fromEntries(
      Object.entries(samples).map(([name, [first, ...warm]]) => {
        warm.sort((a, b) => a - b);
        const n = warm.length;
        const median = n ? (warm[(n - 1) >> 1] + warm[n >> 1]) / 2 : undefined;
        return [name, { first, median, p95: warm[Math.ceil(n * 0.95) - 1] }];
      }),
    );
    console.log(
      JSON.stringify({
        triangles,
        closed,
        bytes,
        proposals: deep ? proposals : undefined,
        repeats,
        deep,
        milliseconds,
        digests,
        samples,
      }),
    );
  },
  1800000,
);
