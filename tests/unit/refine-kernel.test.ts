import { SphereGeometry } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { VertexNormals, vertexCurvature } from '../../src/core/refine-curvature';
import { curvatureKernel } from '../../src/core/refine-kernel';
import { modelOf } from '../helpers/refine';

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
