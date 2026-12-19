import { Matrix4, SphereGeometry } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { fair, settleNormals } from '../../src/core/reconstruct/fair';
import { fieldBlur, neighbourhood, scanOf, withPositions } from '../../src/core/reconstruct/scan';
import { buildRefineMesh, buildTopology } from '../../src/core/refine-mesh';
import { cleanSurface, cleanDefaults } from '../../src/core/refine-clean';
import { VertexNormals, vertexCurvature } from '../../src/core/refine-curvature';
import { smoothTargets } from '../../src/core/refine-smooth';
import { squareCorners } from '../../src/core/refine-square';
import * as kernels from '../../src/core/refine-kernel';
import { curvatureKernel, smoothingKernel } from '../../src/core/refine-kernel';
import { estimateNoise, fitShape } from '../../src/core/refine-fit';
import { coneBehindApex, modelOf, ringedCloud } from '../helpers/refine';
import { rivetedPlate, softStep } from '../helpers/soft-edges';

describe('Square patch search', () => {
  it('keeps the same three planes and source vertices when five seeds tie', () => {
    // The five outside vertices are one edge from vertex zero. Two supply
    // the same patch. Isolated vertices bring the graph above the kernel threshold.
    const n = 4096;
    const position = new Float64Array(3 * n);
    position.set([0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1, 0, 0, 0, 1]);
    const triangleStart = new Uint32Array(n + 1).fill(5);
    triangleStart.set([0, 0, 1, 2, 3, 4]);
    const neighbourStart = new Uint32Array(n + 1).fill(10);
    neighbourStart.set([0, 5, 6, 7, 8, 9]);
    const graph = {
      triangleStart,
      trianglesOf: Uint32Array.of(0, 1, 2, 3, 4),
      neighbourStart,
      neighbours: Uint32Array.of(1, 2, 3, 4, 5, 0, 0, 0, 0, 0),
    };
    const search = (reach: number) =>
      kernels.patchSearchKernel(n, graph, position, Int32Array.of(1, 2, 1, 3, 4), reach)!;
    const result = search(1);
    expect(result.count[0]).toBe(3);
    expect(result.patch.slice(0, 3)).toEqual(Int32Array.of(3, 1, 2));
    expect(result.from.slice(0, 3)).toEqual(Int32Array.of(4, 3, 2));
    expect(result.distance.slice(0, 3)).toEqual(Float64Array.of(1, 1, 1));
    expect(result.count[6]).toBe(0);
    expect(search(1 - Number.EPSILON).count[0]).toBe(0);
  });

  it('discards a partial search when the queue cannot hold all seeds', () => {
    const n = 4096;
    const graph = {
      triangleStart: Uint32Array.from({ length: n + 1 }, (_, i) => i * 4),
      trianglesOf: Uint32Array.from({ length: 4 * n }, (_, i) => i % 4),
      neighbourStart: new Uint32Array(n + 1),
      neighbours: new Uint32Array(0),
    };
    expect(
      kernels.patchSearchKernel(n, graph, new Float64Array(3 * n), Int32Array.of(0, 1, 2, 3), 1),
    ).toBeNull();
  });

  it('cuts and creases the same corners with the portable queue', () => {
    const { mesh, topology, noise, step } = modelOf(
      softStep(0.3, { step: 0.07, ripple: 0, noise: 0.002 }),
    );
    const run = () =>
      squareCorners(mesh, topology, noise, step, { strength: 1, reach: 0.6, free: null });
    const kernel = vi.spyOn(kernels, 'patchSearchKernel');
    try {
      const result = run();
      expect(kernel.mock.results[0].value).toBeTruthy();
      expect(result.edge.length).toBeGreaterThan(0);
      kernel.mockReturnValue(null);
      const portable = run();
      expect(result.edge).toEqual(portable.edge);
      expect(result.children).toEqual(portable.children);
      for (const key of ['position', 'corners', 'crease'] as const) {
        const a = result.mesh[key],
          b = portable.mesh[key];
        expect(
          Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(
            Buffer.from(b.buffer, b.byteOffset, b.byteLength),
          ),
          key,
        ).toBe(true);
      }
    } finally {
      kernel.mockRestore();
    }
  });
});

describe('Refine noise sampling', () => {
  it.each([false, true])('matches the portable fit with partial incidence %s', (masked) => {
    const mesh = buildRefineMesh(
      new SphereGeometry(3, 64, 32).toNonIndexed(),
      new Matrix4().makeScale(-1, 1, 1),
    );
    for (let i = 0; i < mesh.weldedCount; i++) mesh.position[3 * i + 1] += 0.01 * Math.sin(i);
    const topology = buildTopology(
      mesh,
      masked ? Uint8Array.from({ length: mesh.triangleCount }, (_, t) => +(t % 7 > 1)) : undefined,
    );
    const samples = Math.min(mesh.weldedCount, 2000);
    const residuals = kernels.noiseSamples(mesh, topology, samples, 4, 1e-6)!;
    expect(residuals.length).toBeGreaterThan(0);
    const actual = estimateNoise(mesh, topology, undefined, 4);
    expect(actual).toBe(residuals.sort()[(residuals.length - 1) >> 1]);
    try {
      vi.stubGlobal('WebAssembly', undefined);
      expect(estimateNoise(mesh, topology, undefined, 4)).toBe(actual);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('falls back when one pole reaches more samples than the fit can hold', () => {
    const mesh = buildRefineMesh(new SphereGeometry(1, 16400, 2), new Matrix4());
    const topology = buildTopology(mesh);
    expect(topology.neighbourStart[1]).toBeGreaterThan(16384);
    expect(kernels.noiseSamples(mesh, topology, 256, 4, 1e-6)).toBeNull();
  });
});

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

it('keeps the Depth boundary fixed and preserves the filter table for Polish', () => {
  const { mesh, topology, step, noise } = modelOf(new SphereGeometry(3, 128, 96));
  const triangles = Uint32Array.from({ length: mesh.triangleCount >> 1 }, (_, i) => i);
  const input = { ...cleanDefaults, triangles, sharpen: 0, depth: 1, size: 3 * step, polish: 0.7 };
  const run = () => {
    const progress: number[] = [];
    const result = cleanSurface(mesh, topology, noise, step, input, (f) => progress.push(f));
    return { progress, moved: result.moved, position: Buffer.from(result.position.buffer) };
  };
  const prepare = vi.spyOn(kernels, 'depthKernel');
  try {
    const actual = run();
    const [, , fixed, reuse] = prepare.mock.calls[0];
    expect(fixed.includes(1)).toBe(true);
    expect(actual.moved.length).toBeGreaterThan(0);
    expect(prepare.mock.results[0].value.positions.buffer === reuse!.scratch.buffer).toBe(true);
    vi.stubGlobal('WebAssembly', undefined);
    const expected = run();
    expect(prepare).toHaveLastReturnedWith(null);
    expect(actual.moved).toEqual(expected.moved);
    expect(actual.position.equals(expected.position)).toBe(true);
    expect(actual.progress).toEqual(expected.progress);
  } finally {
    prepare.mockRestore();
    vi.unstubAllGlobals();
  }
});

describe('Reconstruction normal relaxation', () => {
  it('preserves each position bit on a mirrored mesh with pinned and reserved vertices', () => {
    const { mesh, topology, step } = modelOf(
      new SphereGeometry(3, 96, 64),
      new Matrix4().makeScale(-1, 0.7, 1),
    );
    const n = mesh.weldedCount,
      check = vi.fn();
    for (let i = 0; i < 3 * n; i++) mesh.position[i] += 0.01 * Math.sin(i);
    const scan = scanOf(mesh, topology, step, check);
    const pin = Float32Array.from({ length: n }, (_, v) => (v % 12) / 21);
    const weight = Float32Array.from({ length: n }, (_, v) => (v % 13) / 13);
    const run = () => {
      const s = withPositions(scan, mesh.position.slice());
      settleNormals(s, pin, new Set([7, 25, 129]), weight);
      return Buffer.from(s.mesh.position.buffer);
    };
    const kernel = vi.spyOn(kernels, 'relaxKernel');
    try {
      const actual = run();
      expect(kernel).toHaveReturnedWith(true);
      expect(check).toHaveBeenCalledTimes(7);
      expect(actual.equals(Buffer.from(mesh.position.buffer))).toBe(false);
      vi.stubGlobal('WebAssembly', undefined);
      expect(actual.equals(run())).toBe(true);
      expect(kernel).toHaveLastReturnedWith(false);
      expect(check).toHaveBeenCalledTimes(14);
    } finally {
      kernel.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('keeps paint boundaries local and checks cancellation between rounds', () => {
    const { mesh, topology, step } = modelOf(new SphereGeometry(1, 4096, 2));
    const pin = new Float32Array(mesh.weldedCount);
    const paint = new Uint8Array(mesh.triangleCount).fill(1);
    paint[4] = 0;
    const local = buildTopology(mesh, paint);
    const check = vi.fn();
    const partial = scanOf(mesh, local, step, check);
    const gain = new Float64Array(mesh.weldedCount).fill(0.66);
    expect(kernels.relaxKernel(mesh, local, partial.index, gain, pin, 7, check)).toBe(false);
    expect(check).not.toHaveBeenCalled();
    check
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error('cancelled');
      });
    const full = scanOf(mesh, topology, step, check);
    expect(() => settleNormals(full, pin, new Set(), pin)).toThrow('cancelled');
    expect(check).toHaveBeenCalledTimes(2);
  });
});

describe('Reconstruction neighbourhoods', () => {
  it('keeps a long row in order, even when repeated entries require the compact search', () => {
    const { mesh, topology } = modelOf(new SphereGeometry(1, 96, 48));
    const fan = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    for (const row of [fan, [1, 2, 1, ...fan.slice(2)]]) {
      const neighbourStart = new Uint32Array(mesh.weldedCount + 1).fill(row.length + 1);
      neighbourStart[0] = 0;
      neighbourStart[1] = row.length;
      const neighbours = new Uint32Array(10 * mesh.weldedCount);
      neighbours.set([...row, 12]);
      const get = kernels.connectedKernel(mesh, { ...topology, neighbourStart, neighbours }, 2048)!;
      expect(Array.from(get(0, 3))).toEqual([0, ...fan, 12]);
      expect(Array.from(get(1, 3))).toEqual([1, 12]);
    }
  });

  it('switches only after repeated overlap and preserves order at the radius and queue limits', () => {
    const { mesh, topology, step } = modelOf(new SphereGeometry(1, 4096, 2));
    const scan = scanOf(mesh, topology, step, () => {});
    const p = mesh.position;
    const dx = p[0] - p[3],
      dy = p[1] - p[4],
      dz = p[2] - p[5];
    const boundary = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const queries = [
      [0, 3],
      [1, 3],
      [2, 3],
      [3, 3],
      [4, 3],
      [0, 0],
      [0, boundary],
      [0, 3],
      [1, 3],
      [0, 3],
    ];
    const run = () => {
      const patch = neighbourhood(scan);
      return queries.map(([v, r]) => patch(v, r).slice());
    };
    const prepare = vi.spyOn(kernels, 'connectedKernel');
    try {
      const patch = neighbourhood(scan);
      patch(0, step);
      expect(prepare).not.toHaveBeenCalled();
      const actual = run();
      expect(prepare).toHaveReturnedWith(expect.any(Function));
      expect(actual.at(-1)).toHaveLength(2048);
      expect(actual[5]).toEqual(new Uint32Array([0]));
      vi.stubGlobal('WebAssembly', undefined);
      expect(run()).toEqual(actual);
      expect(prepare).toHaveLastReturnedWith(null);
    } finally {
      prepare.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('Reconstruction field blur', () => {
  it('preserves empty rows, short fans, overflow and cancellation points across both blends', () => {
    const mesh = buildRefineMesh(new SphereGeometry(1, 4105, 2), new Matrix4());
    const paint = new Uint8Array(mesh.triangleCount).fill(1);
    for (let i = 0; i < mesh.corners.length; i++)
      if (mesh.weldOf[mesh.corners[i]] === 3) paint[Math.floor(i / 3)] = 0;
    const topology = buildTopology(mesh, paint);
    expect(topology.neighbourStart[4]).toBe(topology.neighbourStart[3]);
    const prepare = vi.spyOn(kernels, 'diffuseKernel');
    const run = (keep: 0.2 | 0.3) => {
      const check = vi.fn();
      const blur = fieldBlur(topology, keep, check);
      const outputs = [13, 1, 6, 32].map((steps) => {
        const signal = Float32Array.from(
          { length: mesh.weldedCount },
          (_, v) => Math.sin(steps * v) * 100,
        );
        expect(blur(signal, steps)).toBe(signal);
        return Buffer.from(signal.buffer);
      });
      expect(check).toHaveBeenCalledTimes(8);
      return Buffer.concat(outputs);
    };
    try {
      const a = run(0.2),
        b = run(0.3);
      expect(prepare).toHaveReturnedWith(expect.any(Function));
      expect(a.equals(b)).toBe(false);
      vi.stubGlobal('WebAssembly', undefined);
      expect(a.equals(run(0.2))).toBe(true);
      expect(b.equals(run(0.3))).toBe(true);
      expect(prepare).toHaveLastReturnedWith(null);
    } finally {
      prepare.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('Refine shape fitting', () => {
  it.each(['cylinder', 'sphere', 'cone'] as const)(
    'matches each weighted and unweighted %s fit',
    (kind) => {
      const { points, normals } = ringedCloud(kind);
      const weights = Float64Array.from({ length: points.length / 3 }, (_, i) =>
        i % 11 === 0 ? 0 : 1 + (i % 7) / 8,
      );
      const fit = () => [
        fitShape(points, normals, kind, 0.001),
        fitShape(points, normals, kind, 0.001, weights),
      ];
      const prepare = vi.spyOn(kernels, 'fitEquations');
      try {
        const actual = fit();
        expect(prepare).toHaveBeenCalledTimes(2);
        expect(prepare).toHaveLastReturnedWith(
          expect.objectContaining({ solve: expect.any(Function) }),
        );
        expect(actual[0]?.shape.kind).toBe(kind);
        expect(actual[1]?.shape.kind).toBe(kind);
        expect(actual[0]).not.toEqual(actual[1]);
        vi.stubGlobal('WebAssembly', undefined);
        expect(fit()).toEqual(actual);
        expect(prepare).toHaveLastReturnedWith(null);
      } finally {
        prepare.mockRestore();
        vi.unstubAllGlobals();
      }
    },
  );

  it('matches the portable fit on both sides of a cone apex', () => {
    const { sample } = coneBehindApex();
    const fit = () => fitShape(...sample, 'cone', 0.004);
    const actual = fit();
    expect(actual?.shape.kind).toBe('cone');
    vi.stubGlobal('WebAssembly', undefined);
    try {
      expect(fit()).toEqual(actual);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('loans each small workspace to one fit at a time and drops it after the batch', async () => {
    const points = new Float64Array(320 * 3);
    expect(kernels.fitEquations(points, 7)).toBeNull();
    expect(kernels.fitEquations(points.subarray(0, 95 * 3), 4)).toBeNull();
    const a = kernels.fitEquations(points, 5)!;
    const b = kernels.fitEquations(points, 4)!;
    expect(a.current.buffer).not.toBe(b.current.buffer);
    a.release();
    const c = kernels.fitEquations(points, 4)!;
    expect(c.current.buffer).toBe(a.current.buffer);
    a.release();
    const d = kernels.fitEquations(points, 5)!;
    expect(d.current.buffer).not.toBe(c.current.buffer);
    d.release();
    b.release();
    c.release();
    await Promise.resolve();
    expect(kernels.fitEquations(points, 5)!.current.buffer).not.toBe(c.current.buffer);
  });
});

describe('Reconstruction smoothing', () => {
  it('keeps coordinates and progress identical across pins, large fans and isolated vertices', () => {
    const { mesh, step } = modelOf(new SphereGeometry(3, 96, 64));
    const n = mesh.weldedCount;
    const paint = new Uint8Array(mesh.triangleCount).fill(1);
    for (let i = 0; i < mesh.corners.length; i++)
      if (mesh.weldOf[mesh.corners[i]] === 108) paint[Math.floor(i / 3)] = 0;
    const topology = buildTopology(mesh, paint);
    expect(topology.neighbourStart[108]).toBe(topology.neighbourStart[109]);
    const scan = scanOf(mesh, topology, step, () => {});
    const pin = Float32Array.from({ length: n }, (_, v) => [0, 0.18, 0.31, 0.45, 0.8, 1, 0][v % 7]);
    const goal = mesh.position.map((x, i) => x + Math.sin(i) * 0.02);
    const profiles = { pin, goal, angle: new Float32Array(n), arcs: [] };
    const prepare = vi.spyOn(kernels, 'fairKernel');
    const blur = vi.spyOn(kernels, 'bendKernel');
    const run = () => {
      const steps: number[] = [];
      const out = fair(scan, profiles, (f) => steps.push(f));
      expect(out.mesh.position.buffer.byteLength).toBe(mesh.position.byteLength);
      return { steps, positions: Buffer.from(out.mesh.position.buffer) };
    };
    try {
      const actual = run();
      expect(prepare).toHaveReturnedWith(expect.objectContaining({ move: expect.any(Function) }));
      expect(blur).toHaveReturnedWith(true);
      expect(blur.mock.calls[0].at(-1)).toBe(prepare.mock.results[0].value);
      expect(actual.positions.equals(Buffer.from(mesh.position.buffer))).toBe(false);
      expect(() =>
        fair(scan, profiles, (f) => {
          if (f >= 0.45) throw new Error('cancelled');
        }),
      ).toThrow('cancelled');
      vi.stubGlobal('WebAssembly', undefined);
      const expected = run();
      expect(actual.positions.equals(expected.positions)).toBe(true);
      expect(actual.steps).toEqual(expected.steps);
      expect(prepare).toHaveLastReturnedWith(null);
      expect(blur).toHaveLastReturnedWith(false);
    } finally {
      prepare.mockRestore();
      blur.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
