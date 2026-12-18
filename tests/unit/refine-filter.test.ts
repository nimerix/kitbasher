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
  const inputs = [mesh.position, mesh.corners, ...Object.values(topology)];
  const before = inputs.map((a) => Buffer.from(a.slice().buffer));
  const run = () => [
    cleanSurface(mesh, topology, noise, step, { ...cleanDefaults, triangles: painted }),
    cleanSurface(mesh, topology, noise, step, { ...hardSurfaceDefaults, triangles: null }),
  ];
  const build = vi.spyOn(filter, 'normalPairs');
  try {
    const actual = run();
    expect(actual[1].triangles.length).toBeGreaterThan(0);
    // Flipping diagonals for Polish must leave the source rows intact for undo.
    for (const [i, a] of inputs.entries())
      expect(before[i].equals(Buffer.from(a.buffer, a.byteOffset, a.byteLength))).toBe(true);
    // Once per scan, then once more to polish after flipping diagonals.
    expect(build).toHaveBeenCalledTimes(3);
    expect(build.mock.results[1].value?.kernel?.filter).toBeTypeOf('function');
    expect(build.mock.results[2].value?.kernel).toBe(build.mock.results[1].value?.kernel);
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

it('reuses only a workspace that can fit every distinct pair', () => {
  // Two copies share all three corners. Each counts as one neighbour
  // even though the fan sizes suggest three times as many visits.
  const n = 4096;
  const start = Uint32Array.from({ length: (3 * n) / 2 + 1 }, (_, i) => i * 2);
  const faces = Uint32Array.from({ length: 3 * n }, (_, i) => 2 * Math.floor(i / 6) + (i % 2));
  const corners = Uint32Array.from({ length: 3 * n }, (_, i) => 3 * Math.floor(i / 6) + (i % 3));
  const short = filterKernel(n, n - 2);
  expect(short).not.toBeNull();
  expect(filter.normalPairs(start, faces, corners, short)).toBeNull();
  const exact = filterKernel(n, n)!;
  const rows = filter.normalPairs(start, faces, corners, exact)!;
  expect(rows.kernel).toBe(exact);
  expect(rows.start[n]).toBe(n);
  expect(rows.ids[n - 1]).toBe(n - 2);
});

it('keeps weights across blocks when the last rows only reference earlier pairs', () => {
  // Fill the table exactly, then visit the same pairs in reverse for
  // several complete blocks and one partial block.
  const half = 2051,
    n = 2 * half;
  const start = Uint32Array.from({ length: 3 * half + 1 }, (_, i) => 2 * i);
  const faces = Uint32Array.from({ length: 3 * n }, (_, i) => Math.floor(i / 6) + (i % 2) * half);
  const corners = Uint32Array.from({ length: 3 * n }, (_, i) => i % (3 * half));
  const kernel = filterKernel(n, n)!;
  const rows = filter.normalPairs(start, faces, corners, kernel)!;
  expect(rows.kernel).toBe(kernel);
  expect(rows.bias.length).toBe(half);
  try {
    vi.stubGlobal('WebAssembly', undefined);
    const reference = filter.normalPairs(start, faces, corners)!;
    expect(reference.kernel).toBeNull();
    expect(rows.start).toEqual(reference.start);
    expect(rows.first).toEqual(reference.first);
    expect(rows.ids).toEqual(reference.ids.subarray(0, n));
    const normals = Float64Array.from({ length: 3 * n }, (_, i) => Math.sin(i));
    const area = Float64Array.from({ length: n }, (_, i) => 1 + (i % 5));
    const progress = vi.fn();
    for (const rounds of [1, 4, 5]) {
      const centre = Float64Array.from(normals, (x) => (x * rounds) / 3);
      const actual = filter.filterPairs(rows, normals, centre, area, 0.1, 0.3, rounds, progress);
      const expected = filter.filterPairs(
        reference,
        normals.slice(),
        centre,
        area,
        0.1,
        0.3,
        rounds,
        () => {},
      );
      expect(
        Buffer.from(actual.buffer, actual.byteOffset, actual.byteLength).equals(
          Buffer.from(expected.buffer),
        ),
      ).toBe(true);
    }
    expect(progress).toHaveBeenCalledTimes(10);
  } finally {
    vi.unstubAllGlobals();
  }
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

it('keeps exact positions across overlapping regions, including a separate polish pass', () => {
  const { mesh, topology, noise, step } = modelOf(new SphereGeometry(4, 240, 160));
  const run = () =>
    cleanSurface(mesh, topology, noise, step, {
      ...hardSurfaceDefaults,
      repairFolds: false,
      triangles: null,
    });
  const original = filter.filterTiles;
  const pairs = vi.spyOn(filter, 'normalPairs').mockReturnValue(null);
  const tiled = vi.spyOn(filter, 'filterTiles');
  try {
    // Use a smaller workspace so even this fixture needs several regions.
    tiled.mockImplementation((work, p, local, spatial, similar, rounds, fit, progress) =>
      original(work, p, local, spatial, similar, rounds, fit, progress, 32768),
    );
    const result = run();
    const passes = tiled.mock.results.map(({ value }) =>
      value?.position ? 'position' : value?.normals ? 'normals' : 'fallback',
    );
    expect(passes).toEqual(['position', 'position', 'normals']);
    tiled.mockReturnValue(null);
    const reference = run();
    for (const key of ['position', 'moved', 'triangles', 'corners'] as const)
      expect(Buffer.from(result[key].buffer).equals(Buffer.from(reference[key].buffer))).toBe(true);
    expect(result.held).toBe(reference.held);
  } finally {
    pairs.mockRestore();
    tiled.mockRestore();
  }
});

it('discards completed regions if a later fan exceeds the remaining workspace', () => {
  // The first 2,560 faces form small islands. The next island has 7,680
  // incident faces, more than can fit even before adding the margin.
  const n = 10240;
  const corners = Uint32Array.from(
    { length: 3 * n },
    (_, i) => 3 * Math.min(640, Math.floor(i / 12)) + (i % 3),
  );
  const count = 641 * 3;
  const faceStart = new Uint32Array(count + 1);
  for (const v of corners) faceStart[v + 1]++;
  for (let i = 1; i <= count; i++) faceStart[i] += faceStart[i - 1];
  const next = faceStart.slice(),
    faces = new Uint32Array(corners.length);
  for (let i = 0; i < corners.length; i++) faces[next[corners[i]]++] = Math.floor(i / 3);
  const weight = new Float32Array(count).fill(1);
  const position = Float64Array.from({ length: 3 * count }, (_, i) => Math.sin(i));
  const before = position.slice();
  const progress = vi.fn();
  expect(
    filter.filterTiles(
      { faceStart, faces, corners, weight, sign: 1 },
      position,
      new Int32Array(n),
      0.4,
      0.5,
      3,
      10,
      progress,
      4096,
    ),
  ).toBeNull();
  expect(progress).toHaveBeenLastCalledWith(0.2);
  expect(Buffer.from(position.buffer).equals(Buffer.from(before.buffer))).toBe(true);
});
