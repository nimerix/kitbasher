import { createHash } from 'node:crypto';
import { Matrix4, SphereGeometry } from 'three';
import { expect, it } from 'vitest';
import { applyEdge, solveEdge } from '../../src/core/refine-edge';
import {
  cloneRefineMesh,
  trimRefineMesh,
  writeRefinedGeometry,
  type RefineMesh,
} from '../../src/core/refine-mesh';
import { buildRefineModel, modelFromMesh, refineModelInput } from '../../src/core/refine-model';
import { bindRegion } from '../../src/core/warp-bind';
import { buildWarpGrid } from '../../src/core/warp-grid';
import { buildWarpRegion } from '../../src/core/warp-region';
import { cutSphere } from '../helpers/cut-sphere';
import { pointOn } from '../helpers/refine';

const runs = Number(process.env.KITBASHER_EDIT_RUNS ?? 0);

// Time only the operation. Hash each result afterwards so every run can
// be checked both within a revision and against the other build.
function measure(kind: string, work: () => () => unknown[]) {
  const samples: number[] = [];
  let digest: string | undefined;
  for (let i = 0; i <= runs; i++) {
    const start = performance.now();
    const buffers = work();
    samples.push(performance.now() - start);
    const hash = createHash('sha256');
    for (const value of buffers())
      if (ArrayBuffer.isView(value))
        hash.update(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    const current = hash.digest('hex');
    digest ??= current;
    expect(current).toBe(digest);
  }
  const repeat = samples.slice(1).sort((a, b) => a - b);
  const middle = Math.floor(runs / 2);
  const median = (repeat[middle] + repeat[runs - 1 - middle]) / 2;
  const p95 = repeat[Math.ceil(0.95 * runs) - 1];
  console.log(JSON.stringify({ kind, first: samples[0], median, p95, digest, samples }));
}

it.skipIf(!runs)(
  'binds a dense grid on a 689,760-triangle sphere',
  async () => {
    const sphere = new SphereGeometry(30, 720, 480);
    const region = buildWarpRegion(sphere, null);
    const grid = await buildWarpGrid(region, 6);
    expect(grid.nodes).toHaveLength(4_002);
    measure('dense binding', () => {
      const binding = bindRegion(region, grid, region.rest);
      return () => [
        grid.nodes,
        grid.triangles,
        grid.edges,
        binding.node,
        binding.weight,
        binding.base,
        binding.half,
      ];
    });
  },
  300_000,
);

const meshBytes = (mesh: RefineMesh) =>
  Object.values(mesh).reduce<number>(
    (n, value) => n + (ArrayBuffer.isView(value) ? value.byteLength : 0),
    0,
  );

it.skipIf(!runs)(
  'applies a solved edge including the undo copy and preview on a 3M-triangle scan',
  () => {
    const geometry = cutSphere();
    const matrix = new Matrix4();
    const model = buildRefineModel(refineModelInput(geometry, matrix));
    const { mesh, topology, noise } = model;
    const solve = solveEdge(
      mesh,
      topology,
      {
        segments: [
          { kind: 'line', points: [pointOn(mesh, [20, 20, -20]), pointOn(mesh, [20, 20, 20])] },
        ],
        joints: [],
        closed: false,
        width: null,
        strength: 1,
      },
      noise,
    );
    expect(solve).not.toBeNull();
    let workingBytes = 0,
      savedBytes = 0;
    measure('solved edge', () => {
      const working = cloneRefineMesh(mesh, true);
      applyEdge(working, topology, solve!, 1, true);
      const saved = trimRefineMesh(working);
      const next = modelFromMesh(saved, model);
      const out = writeRefinedGeometry(geometry, matrix, saved, next.topology);
      return () => {
        workingBytes = meshBytes(working);
        savedBytes = meshBytes(saved);
        return [
          ...Object.values(saved),
          ...Object.values(next.topology),
          out.attributes.position.array,
          out.attributes.normal.array,
        ];
      };
    });
    console.log(JSON.stringify({ workingBytes, savedBytes }));
  },
  300_000,
);
