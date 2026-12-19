import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { BoxGeometry, SphereGeometry, TorusGeometry } from 'three';
import { pointQuery } from '../../src/core/point-query';
import { MeshBVH } from 'three-mesh-bvh';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { placeClear } from '../../src/core/clipping';
import type { Part } from '../../src/core/types';

const clipRuns = Number(process.env.KITBASHER_CLIP_RUNS ?? 0);

// Run explicitly when profiling; keep wall-clock measurements out of correctness assertions.
it.skipIf(!process.env.KITBASHER_BENCH)(
  'benchmarks dense-scan movement',
  () => {
    const make = (id: string, geometry: Part['geometry'], x = 0): Part => ({
      id,
      name: id,
      geometry,
      position: [x, 0, 0],
      quaternion: [0, 0, 0, 1],
      scale: [1, 1, 1],
      color: '#fff',
      visible: true,
      locked: false,
      source: 'benchmark',
    });
    const result: Record<string, unknown> = {};
    for (const shape of ['box', 'torus'] as const) {
      const geometry =
        shape === 'box'
          ? new BoxGeometry(10, 10, 10, 220, 220, 220)
          : new TorusGeometry(10, 3, 256, 256);
      const tree = new MeshBVH(geometry, { indirect: true, targetLeafSize: 10 });
      geometry.boundsTree = tree;
      let queries = 0;
      const query = pointQuery(tree);
      const original = query.closest;
      query.closest = (...args) => {
        queries++;
        return original(...args);
      };
      const fixed = make('fixed', geometry);
      let parts = [fixed, make('moving', geometry, shape === 'box' ? 9.95 : 20)];
      const times: number[] = [];
      for (let frame = 0; frame < 100; frame++) {
        const start = performance.now();
        const target: Part = {
          ...parts[1],
          position: [parts[1].position[0], (frame + 1) * 0.002, 0],
        };
        parts = placeClear({
          parts,
          joints: [],
          ids: ['moving'],
          target: [target],
          place: ([pose]) => [fixed, pose],
          overlap: 0.1,
          mode: 'drag',
          budget: 5,
        }).parts;
        if (frame >= 10) times.push(performance.now() - start);
      }
      times.sort((a, b) => a - b);
      result[shape] = {
        medianMs: times[Math.floor(times.length / 2)],
        p95Ms: times[Math.floor(times.length * 0.95)],
        queries,
      };
      geometry.dispose();
    }
    const fixed = Array.from({ length: 12 }, () => new BoxGeometry(10, 10, 10, 100, 100, 100));
    const mover = make('moving', new BoxGeometry(1, 1, 1));
    const samples: number[] = [];
    for (let i = 0; i <= clipRuns; i++) {
      // Keep allocation outside the timer. Every move needs to measure all
      // 12 boxes, including when a previous move cached the placement.
      const far = fixed.map((mesh, j) => {
        mesh.boundingBox = null;
        return make(`far-${j}`, mesh, (j + 1) * 100);
      });
      const before = performance.now();
      const move = placeClear({
        parts: [mover, ...far],
        joints: [],
        ids: ['moving'],
        target: [{ ...mover, position: [1, 0, 0] }],
        place: ([pose]) => [pose, ...far],
        overlap: 0.1,
        mode: 'drag',
        budget: 5,
      });
      samples.push(performance.now() - before);
      expect(move.parts[0].position).toEqual([1, 0, 0]);
      expect(move.interrupted).toBeFalsy();
      expect(move.report).toBeNull();
      expect(fixed.some((g) => g.boundsTree)).toBe(false);
      expect(fixed.every((g) => g.boundingBox?.min.x === -5 && g.boundingBox.max.z === 5)).toBe(
        true,
      );
    }
    result.distant = {
      ms: samples[0],
      treesBuilt: fixed.filter((g) => g.boundsTree).length,
      samples: samples.slice(1),
    };
    for (const mesh of fixed) mesh.dispose();
    mover.geometry.dispose();
    const output = join(tmpdir(), 'kitbasher-performance');
    mkdirSync(output, { recursive: true });
    writeFileSync(
      join(output, `${process.env.KITBASHER_BENCH!.replace(/[^a-z0-9-]/gi, '_')}.json`),
      JSON.stringify(result, null, 2),
    );
    console.log(JSON.stringify(result));
  },
  60_000,
);

// No frame time limit. Every run must finish the same full-resolution move.
it.skipIf(!clipRuns)(
  'profiles completed contact moves without a gesture deadline',
  () => {
    for (const [fixture, geometry, from, to, mode] of [
      ['flat', new BoxGeometry(10, 10, 10), 10.2, 9.7, 'drag'],
      ['seat', new BoxGeometry(10, 10, 10), 15, 8.5, 'fit'],
      ['rounded', new SphereGeometry(5, 128, 80), 10.15, 9.4, 'adjust'],
      ['dense', new BoxGeometry(10, 10, 10, 140, 140, 140), 10.3, 9.9, 'drag'],
    ] as const) {
      const part: Part = {
        id: 'fixed',
        name: 'fixed',
        source: 'bench',
        visible: true,
        locked: false,
        geometry,
        color: '#ddd',
        position: [0, 0, 0],
        quaternion: [0, 0, 0, 1],
        scale: [1, 1, 1],
      };
      const samples: number[] = [];
      const hash = createHash('sha256');
      for (let i = 0; i <= clipRuns; i++) {
        const mover: Part = { ...part, id: 'moving', position: [from, i * 0.0125, 0] };
        const target: Part = { ...mover, position: [to, i * 0.0125 + 0.1, 0.0625] };
        const start = performance.now();
        const result = placeClear({
          parts: [part, mover],
          joints: [],
          ids: ['moving'],
          target: [target],
          place: ([pose]) => [part, pose],
          overlap: 0.1,
          mode,
          settle: true,
          rotate: mode === 'fit',
        });
        samples.push(performance.now() - start);
        const moved = result.parts[1];
        expect(result.interrupted).toBeFalsy();
        expect(moved.position.every(Number.isFinite)).toBe(true);
        hash.update(JSON.stringify([moved.position, moved.quaternion, result.report]));
      }
      const sorted = samples.slice(1).sort((a, b) => a - b);
      console.log(
        JSON.stringify({
          fixture,
          digest: hash.digest('hex'),
          first: samples[0],
          median: sorted[clipRuns >> 1],
          p95: sorted[Math.ceil(clipRuns * 0.95) - 1],
          samples,
        }),
      );
    }
  },
  120000,
);
