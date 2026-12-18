import { SphereGeometry } from 'three';
import { expect, it, vi } from 'vitest';
import { cleanSurface, cleanDefaults, hardSurfaceDefaults } from '../../src/core/refine-clean';
import * as filter from '../../src/core/refine-filter';
import { modelOf } from '../helpers/refine';
import { rivetedPlate } from '../helpers/soft-edges';

it('reuses the shared weights without changing summation order, including after diagonal flips', () => {
  const { mesh, topology, noise, step } = modelOf(rivetedPlate({ step: 0.09 }).geometry);
  const painted = Uint32Array.from({ length: mesh.triangleCount >> 1 }, (_, i) => i);
  const run = () => [
    cleanSurface(mesh, topology, noise, step, { ...cleanDefaults, triangles: painted }),
    cleanSurface(mesh, topology, noise, step, { ...hardSurfaceDefaults, triangles: null }),
  ];
  const build = vi.spyOn(filter, 'normalPairs');
  try {
    const actual = run();
    expect(actual[1].triangles.length).toBeGreaterThan(0);
    // Once per scan, then once more to polish after flipping diagonals.
    expect(build).toHaveBeenCalledTimes(3);
    build.mockReturnValue(null);
    const expected = run();
    for (const [i, result] of actual.entries()) {
      for (const key of ['moved', 'position', 'triangles', 'corners'] as const)
        expect(Buffer.from(result[key].buffer).equals(Buffer.from(expected[i][key].buffer))).toBe(
          true,
        );
      expect(result.held).toBe(expected[i].held);
    }
  } finally {
    build.mockRestore();
  }
});

it('falls back for a high-degree fan without allocating a quadratic table', () => {
  const n = 4096;
  const start = Uint32Array.of(0, n);
  expect(filter.normalPairs(start, new Uint32Array(n), new Uint32Array(n * 3))).toBeNull();
});

it('bounds the table when many triangles share one vertex or edge', () => {
  const { mesh, topology, step, noise } = modelOf(new SphereGeometry(2, 128, 48));
  const run = () =>
    cleanSurface(mesh, topology, noise, step, { ...cleanDefaults, triangles: null });
  const build = vi.spyOn(filter, 'normalPairs');
  try {
    const actual = run();
    expect(build.mock.results[0].value?.values.length).toBeGreaterThan(0);
    build.mockReturnValue(null);
    const expected = run();
    expect(Buffer.from(actual.position.buffer).equals(Buffer.from(expected.position.buffer))).toBe(
      true,
    );
  } finally {
    build.mockRestore();
  }
});
