import { SphereGeometry } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { cleanSurface, cleanDefaults } from '../../src/core/refine-clean';
import { VertexNormals, vertexCurvature } from '../../src/core/refine-curvature';
import { smoothTargets } from '../../src/core/refine-smooth';
import * as kernels from '../../src/core/refine-kernel';
import { curvatureKernel, smoothingKernel } from '../../src/core/refine-kernel';
import { modelOf } from '../helpers/refine';
import { rivetedPlate } from '../helpers/soft-edges';

describe('Refine curvature kernel', () => {
  it('matches the portable search byte for byte, including high-valence poles', () => {
    const { mesh, topology, step } = modelOf(new SphereGeometry(3, 96, 64));
    const normals = new VertexNormals(mesh, topology);
    expect(curvatureKernel(mesh, topology, normals)).toBeTypeOf('function');
    const visits: number[] = [];
    const actual = vertexCurvature(mesh, topology, 4 * step, undefined, normals, (done) =>
      visits.push(done),
    );
    expect(visits).toEqual([0, 1024, 2048, 3072, 4096, 5120]);
    vi.stubGlobal('WebAssembly', undefined);
    try {
      expect(curvatureKernel(mesh, topology, normals)).toBeNull();
      const expected = vertexCurvature(mesh, topology, 4 * step);
      for (const key of ['k1', 'k2', 'along'] as const)
        expect(Buffer.from(actual[key].buffer).equals(Buffer.from(expected[key].buffer))).toBe(
          true,
        );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('can fill the entire traversal queue and then visit its last layer', () => {
    // Two poles and a single equator. Every sample is within two hops.
    const { mesh, topology } = modelOf(new SphereGeometry(1, 4096, 2));
    const normals = new VertexNormals(mesh, topology);
    const ring = curvatureKernel(mesh, topology, normals);
    expect(ring).toBeTypeOf('function');
    for (const v of [0, 37, mesh.weldedCount - 1, 0]) {
      let xx = 0,
        yy = 0;
      for (let i = 0; i < mesh.weldedCount; i++) {
        xx += (mesh.position[i * 3] - mesh.position[3 * v]) ** 2;
        yy += (mesh.position[i * 3 + 1] - mesh.position[3 * v + 1]) ** 2;
      }
      const sums = ring!(v, 9, 1, 0, 0, 0, 1, 0);
      expect(sums[0]).toBeCloseTo(xx, 7);
      expect(sums[2]).toBeCloseTo(yy, 7);
    }
  });

  it('keeps repeated vertex queries independent on a large selection', () => {
    const { mesh, topology, step } = modelOf(new SphereGeometry(3, 96, 64));
    const all = vertexCurvature(mesh, topology, 3 * step);
    const selected = Uint32Array.from({ length: mesh.weldedCount }, (_, i) => i % 201);
    const local = vertexCurvature(mesh, topology, 3 * step, selected);
    for (const i of [1, 50, 90, 201, 356, 401, 5501]) {
      const v = selected[i];
      expect(local.k1[i]).toBe(all.k1[v]);
      expect(local.k2[i]).toBe(all.k2[v]);
      expect(local.along.slice(i * 3, i * 3 + 3)).toEqual(all.along.slice(v * 3, v * 3 + 3));
    }
  });
  it('keeps subsets lazy and checks cancellation before preparing the whole mesh', () => {
    const { mesh, topology, step } = modelOf(new SphereGeometry(3, 96, 64));
    const normals = new VertexNormals(mesh, topology);
    const read = vi.spyOn(normals, 'of');
    expect(() =>
      vertexCurvature(mesh, topology, step, undefined, normals, () => {
        throw new Error('cancelled');
      }),
    ).toThrow('cancelled');
    expect(read).not.toHaveBeenCalled();
    const result = vertexCurvature(mesh, topology, step, new Uint32Array([50, 90, 50]), normals);
    expect(read.mock.calls.length).toBeLessThan(mesh.weldedCount);
    expect(result.k1[0]).toBe(result.k1[2]);
    expect(result.along.slice(0, 3)).toEqual(result.along.slice(6));
  });
});

describe('Refine smoothing kernel', () => {
  it('matches the JavaScript walk across anchors, barriers and changes of edge length', () => {
    const { mesh, topology, step } = modelOf(new SphereGeometry(3, 96, 64));
    const vertices = Uint32Array.from(
      { length: mesh.weldedCount - 50 },
      (_, i) => mesh.weldedCount - 1 - i,
    );
    const free = Uint8Array.from(vertices, (v) => Number(v % 7 === 0));
    const barrier = Uint8Array.from(mesh.crease, (_, v) => Number(v % 103 === 0));
    for (const v of vertices) mesh.position[v * 3] += Math.sin(v) * 0.01;
    const radius = step * 7;
    expect(smoothingKernel(vertices.length, topology.neighbours.length, radius)).not.toBeNull();
    const solve = () => smoothTargets(mesh, topology, vertices, free, radius, 2, barrier);
    const actual = solve();
    vi.stubGlobal('WebAssembly', undefined);
    try {
      expect(Buffer.from(actual.buffer).equals(Buffer.from(solve().buffer))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('leaves small and oversized searches to the portable path', () => {
    expect(smoothingKernel(200, 1200, 1)).toBeNull();
    expect(smoothingKernel(4096, 12_000_000, 1)).toBeNull();
  });
});

describe('Clean sharpen kernel', () => {
  it('keeps vertices, diagonal flips and held faces identical for shallow steps and high-valence poles', () => {
    for (const geometry of [
      rivetedPlate({ step: 0.083 }).geometry,
      new SphereGeometry(2.5, 128, 64),
    ]) {
      const { mesh, topology, noise, step } = modelOf(geometry);
      expect(mesh.weldedCount).toBeGreaterThan(4096);
      const run = () =>
        cleanSurface(mesh, topology, noise, step, {
          ...cleanDefaults,
          triangles: null,
          sharpen: 1,
          size: 12 * step,
        });
      const prepare = vi.spyOn(kernels, 'sharpenKernel');
      try {
        const actual = run();
        expect(prepare).toHaveReturnedWith(expect.any(Function));
        vi.stubGlobal('WebAssembly', undefined);
        const expected = run();
        expect(prepare).toHaveLastReturnedWith(null);
        for (const key of ['moved', 'position', 'triangles', 'corners'] as const) {
          expect(Buffer.from(actual[key].buffer).equals(Buffer.from(expected[key].buffer))).toBe(
            true,
          );
        }
        expect(actual.held).toBe(expected.held);
      } finally {
        prepare.mockRestore();
        vi.unstubAllGlobals();
      }
    }
  });
});
