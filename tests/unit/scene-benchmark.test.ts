import { createHash } from 'node:crypto';
import { BufferAttribute, BufferGeometry, PlaneGeometry, SphereGeometry } from 'three';
import { expect, it } from 'vitest';
import { sceneBounds } from '../../src/core/geometry';
import { sceneFileBlob, readSceneFile } from '../../src/core/scene-file';
import type { Part } from '../../src/core/types';

const runs = Number(process.env.KITBASHER_SCENE_RUNS ?? 0);

function model(kind: string) {
  if (kind === 'indexed') return new SphereGeometry(50, 1024, 256);
  const geometry = new PlaneGeometry(100, 100, 512, 512).toNonIndexed();
  const { position } = geometry.attributes;
  for (let i = 0; i < position.count; i++) {
    const z =
      kind === 'unique'
        ? i / position.count
        : Math.sin(position.getX(i)) * Math.cos(position.getY(i));
    position.setZ(i, z);
  }
  geometry.computeVertexNormals();
  if (kind === 'colored') {
    const color = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) {
      color[i * 3] = (Math.floor(i / 3) % 31) / 31;
      color[i * 3 + 1] = 0.5;
      color[i * 3 + 2] = 0.25;
    }
    geometry.setAttribute('color', new BufferAttribute(color, 3));
  }
  return geometry;
}

it.skipIf(!runs)(
  'compares fresh and repeat scene saves and full opens for several mesh layouts',
  async () => {
    for (const kind of ['scan', 'colored', 'indexed', 'unique']) {
      const source = model(kind);
      const samples: Record<string, number[]> = {};
      let digest: string | undefined;
      let bytes = 0;
      for (let run = 0; run <= runs; run++) {
        // Every fresh save has new geometry identity but the same input bytes.
        const geometry = new BufferGeometry();
        for (const [key, attr] of Object.entries(source.attributes))
          geometry.setAttribute(key, attr);
        geometry.setIndex(source.index);
        const part: Part = {
          id: 'fixture',
          name: kind,
          source: kind,
          visible: true,
          locked: false,
          position: [0, 0, 0],
          quaternion: [0, 0, 0, 1],
          scale: [1, 1, 1],
          color: '#dddddd',
          geometry,
        };
        const scene = { name: kind, parts: [part], joints: [] };
        const measure = async <T>(key: string, job: () => Promise<T>) => {
          const start = performance.now();
          const value = await job();
          (samples[key] ??= []).push(performance.now() - start);
          return value;
        };
        const file = await measure('save', () => sceneFileBlob(scene));
        bytes = file.size;
        expect((await measure('repeat', () => sceneFileBlob(scene))).size).toBe(bytes);
        const { parts } = await measure('open', async () => {
          const opened = await readSceneFile(file);
          sceneBounds(opened.parts);
          return opened;
        });
        const restored = parts[0].geometry;
        const hash = createHash('sha256').update(new Uint8Array(await file.arrayBuffer()));
        for (const key of ['position', 'normal', 'color']) {
          const attr = restored.getAttribute(key);
          if (!attr) continue;
          hash.update(
            new Uint8Array(attr.array.buffer, attr.array.byteOffset, attr.array.byteLength),
          );
        }
        if (restored.index) hash.update(new Uint8Array(restored.index.array.buffer));
        const result = hash.digest('hex');
        if (digest) expect(result).toBe(digest);
        digest = result;
        geometry.dispose();
        restored.dispose();
      }
      const stats = Object.fromEntries(
        Object.entries(samples).map(([key, values]) => {
          const sorted = values.slice(1).sort((a, b) => a - b);
          return [
            key,
            {
              first: values[0],
              median: sorted[runs >> 1],
              p95: sorted[Math.ceil(runs * 0.95) - 1],
            },
          ];
        }),
      );
      console.log(JSON.stringify({ kind, bytes, digest, stats, samples }));
      source.dispose();
    }
  },
  180000,
);
