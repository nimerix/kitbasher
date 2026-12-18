import { SphereGeometry } from 'three';
import { expect, it, vi } from 'vitest';
import { cleanSurface, cleanDefaults, hardSurfaceDefaults } from '../../src/core/refine-clean';
import * as filter from '../../src/core/refine-filter';
import { filterKernel } from '../../src/core/refine-kernel';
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
    expect(build.mock.results[1].value?.kernel?.filter).toBeTypeOf('function');
    vi.stubGlobal('WebAssembly', undefined);
    const portable = run();
    expect(build.mock.results[4].value?.kernel?.filter).toBeUndefined();
    build.mockReturnValue(null);
    const expected = run();
    for (const [i, result] of actual.entries()) {
      for (const key of ['moved', 'position', 'triangles', 'corners'] as const) {
        const reference = Buffer.from(expected[i][key].buffer);
        expect(reference.equals(Buffer.from(result[key].buffer))).toBe(true);
        expect(reference.equals(Buffer.from(portable[i][key].buffer))).toBe(true);
      }
      expect(result.held).toBe(expected[i].held);
    }
  } finally {
    vi.unstubAllGlobals();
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

it('keeps the portable fit if a sparse face graph has too little scratch space', () => {
  const count = 4096;
  const kernel = filterKernel(count, 0);
  expect(kernel).not.toBeNull();
  const position = Float64Array.of(1, 2, 3);
  expect(
    kernel!.fit(
      position,
      new Float64Array(count * 3),
      new Float32Array(1),
      new Uint32Array(count * 3),
      new Uint32Array(2),
      new Uint32Array(count * 3),
      10,
    ),
  ).toBe(false);
  expect(position).toEqual(Float64Array.of(1, 2, 3));
  expect(filterKernel(1 << 21, 1 << 24)).toBeNull();
});
