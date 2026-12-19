import { it } from 'vitest';
import { BoxGeometry, CylinderGeometry, IcosahedronGeometry, SphereGeometry } from 'three';
import { createHash } from 'node:crypto';
import { sparseRemesh } from '../../src/core/sparse-remesh';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bakedPartGeometry, binaryGeometry, combineParts } from '../../src/core/geometry';
import { BooleanProcessor } from '../../src/core/boolean';
import { NumericHalfEdgeMap } from '../../src/core/boolean-topology';
import { assertClosed, mergedPart } from '../../src/core/merge';
import { MeshProcessor } from '../../src/core/mesh-processing';
import { MeshoptSimplifier } from '../../src/vendor/meshoptimizer/simplifier';
import type { Part } from '../../src/core/types';

// Diagnostic only: no wall-clock assertions in the normal correctness suite.
it.skipIf(!process.env.KITBASHER_MESH_BENCH)(
  'profiles dense mesh processing',
  async () => {
    const samples: Record<string, number>[] = [];
    const timed = <T>(run: () => T) => {
      const start = performance.now();
      const value = run();
      return { value, ms: performance.now() - start };
    };
    const elapsed = async (run: () => Promise<unknown>) => {
      const start = performance.now();
      await run();
      return performance.now() - start;
    };
    for (let trial = 0; trial < 3; trial++) {
      const geometry = new BoxGeometry(10, 10, 10, 220, 220, 220);
      const input: Part = {
        id: 'scan',
        name: 'Synthetic scan',
        geometry,
        position: [0, 0, 0],
        quaternion: [0, 0, 0, 1],
        scale: [1, 1, 1],
        color: '#ffffff',
        visible: true,
        locked: false,
        source: 'benchmark',
      };
      const validation = timed(() => assertClosed(input));
      const cachedValidation = timed(() => assertClosed(input));
      const combined = timed(() => combineParts([input, { ...input, position: [4, 3, 2] }]));
      const combinedBytes = Object.values(binaryGeometry(combined.value)).reduce(
        (sum, array) => sum + (array?.byteLength ?? 0),
        0,
      );
      const soup = geometry.toNonIndexed(),
        data = binaryGeometry(soup);
      const reduce = { mode: 'decimate' as const, ratio: 0.25, error: 0.001, lockBorder: true };
      const remesh = { mode: 'remesh' as const, resolution: 64 };
      const reduction = new MeshProcessor(data),
        remeshing = new MeshProcessor(data);
      samples.push({
        trial,
        trianglesPerInput: 580_800,
        validationMs: validation.ms,
        cachedValidationMs: cachedValidation.ms,
        combineMs: combined.ms,
        combinedBytes,
        reduceMs: await elapsed(() => reduction.process(reduce)),
        repeatReduceMs: await elapsed(() => reduction.process(reduce)),
        remeshMs: await elapsed(() => remeshing.process(remesh)),
        repeatRemeshMs: await elapsed(() => remeshing.process(remesh)),
      });
      combined.value.dispose();
      soup.dispose();
      geometry.dispose();
    }
    const directory = join(tmpdir(), 'kitbasher-performance');
    mkdirSync(directory, { recursive: true });
    const path = join(
      directory,
      `mesh-${process.env.KITBASHER_MESH_BENCH!.replace(/[^a-z0-9-]/gi, '_')}.json`,
    );
    writeFileSync(
      path,
      JSON.stringify(
        {
          scope:
            'Synthetic CPU-only algorithm timings; excludes browser scheduling, worker startup and messaging.',
          node: process.version,
          samples,
        },
        null,
        2,
      ),
    );
    console.log(`Mesh benchmark saved to ${path}`);
  },
  60_000,
);

it.skipIf(!process.env.KITBASHER_MESH_BENCH)(
  'profiles half-edge matching and complete Boolean operations',
  () => {
    const samples: Record<string, number>[] = [];
    for (let trial = 0; trial < 6; trial++) {
      const geometry = new SphereGeometry(10, 256, 200);
      const halfEdges = new NumericHalfEdgeMap();
      const start = performance.now();
      halfEdges.updateFrom(geometry);
      const matchMs = performance.now() - start;
      const parts: Part[] = [
        [0, 0, 0],
        [7.1, 4.3, 2.1],
      ].map((position, i) => ({
        id: String(i),
        name: 'Solid',
        source: 'benchmark',
        geometry: i ? geometry.clone() : geometry,
        position: position as Part['position'],
        quaternion: [0, 0, 0, 1],
        scale: [1, 1, 1],
        color: '#555555',
        visible: true,
        locked: false,
      }));
      const processor = new BooleanProcessor();
      const run = () => {
        const started = performance.now();
        for (const part of parts) assertClosed(part);
        const result = processor.evaluate(
          parts.map((p) => ({ key: p.id, create: () => bakedPartGeometry(p, true) })),
          'union',
        );
        const combined = mergedPart(result, 'Fused', 'benchmark');
        if (!combined.geometry.boundingSphere) combined.geometry.computeBoundingSphere();
        const elapsed = performance.now() - started;
        combined.geometry.dispose();
        return elapsed;
      };
      const unionMs = run(),
        repeatUnionMs = run();
      if (trial) samples.push({ matchMs, unionMs, repeatUnionMs });
      processor.dispose();
      for (const part of parts) part.geometry.dispose();
    }
    console.log(JSON.stringify({ boolean: samples }));
  },
  180_000,
);

it.skipIf(!process.env.KITBASHER_DENSE_BENCH)(
  'profiles dense remeshing across input and grid sizes',
  async () => {
    await MeshoptSimplifier.ready;
    for (const [name, geometry, resolution] of [
      ['sphere', new SphereGeometry(10, 256, 128), 256],
      ['box', new BoxGeometry(10, 10, 10), 200],
      ['rod', new CylinderGeometry(1, 1, 100, 80).rotateX(0.2), 256],
      ['dense', new BoxGeometry(10, 10, 10, 220, 220, 220), 64],
    ] as const) {
      const indices = new Uint32Array(geometry.index!.array);
      const positions = geometry.attributes.position.array as Float32Array;
      const samples = [];
      for (let i = 0; i <= 9; i++) {
        const start = performance.now();
        const mesh = MeshoptSimplifier.remesh(indices, positions, 3, resolution);
        const elapsed = performance.now() - start;
        if (i) samples.push(elapsed);
        else
          console.log(
            JSON.stringify({
              name,
              resolution,
              first: elapsed,
              triangles: mesh.length / 9,
              digest: createHash('sha256').update(mesh).digest('hex'),
            }),
          );
      }
      console.log(JSON.stringify({ name, samples }));
      geometry.dispose();
    }
  },
  60_000,
);

it.skipIf(!process.env.KITBASHER_SPARSE_BENCH)(
  'profiles sparse remeshing on wide and narrow grids',
  () => {
    for (const [name, geometry, resolution] of [
      ['sphere', new IcosahedronGeometry(16, 40), 1024],
      ['rod', new CylinderGeometry(0.4, 0.4, 30, 72, 1).rotateX(Math.PI / 2), 1024],
      ['box', new BoxGeometry(16, 16, 16), 512],
    ] as const) {
      const { indices, positions } = binaryGeometry(geometry);
      const corners = indices
        ? Uint32Array.from(indices)
        : Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);
      const samples = [];
      for (let i = 0; i <= 5; i++) {
        const start = performance.now();
        const mesh = sparseRemesh(corners, positions, resolution, {
          solve: true,
          maxTriangles: 10_000_000,
          maxVoxels: 6_000_000,
        });
        const elapsed = performance.now() - start;
        if (i) samples.push(elapsed);
        else
          console.log(
            JSON.stringify({
              name,
              resolution,
              first: elapsed,
              voxels: mesh.voxels,
              triangles: mesh.indices.length / 3,
              digest: createHash('sha256')
                .update(mesh.positions)
                .update(mesh.indices)
                .digest('hex'),
            }),
          );
      }
      console.log(JSON.stringify({ name, samples }));
      geometry.dispose();
    }
  },
  240_000,
);
