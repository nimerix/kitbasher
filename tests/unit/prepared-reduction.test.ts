import { BoxGeometry, PlaneGeometry } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { binaryGeometry } from '../../src/core/geometry';
import { MeshProcessor } from '../../src/core/mesh-processing';
import { prepareWeldedReduction } from '../../src/core/prepared-reduction';
import type { BinaryGeometry } from '../../src/core/types';
import { MeshoptSimplifier } from '../../src/vendor/meshoptimizer/simplifier';

function expectSameMesh(a: BinaryGeometry, b: BinaryGeometry) {
  for (const key of ['positions', 'indices', 'normals', 'colors'] as const) {
    const actual = a[key],
      expected = b[key];
    if (!actual || !expected) {
      expect(actual).toBe(expected);
      continue;
    }
    expect(actual.constructor).toBe(expected.constructor);
    expect(
      Buffer.from(actual.buffer, actual.byteOffset, actual.byteLength).equals(
        Buffer.from(expected.buffer, expected.byteOffset, expected.byteLength),
      ),
    ).toBe(true);
  }
}

describe('prepared triangle reduction', () => {
  it('starts from the original edges after a transfer, changed target, changed border or remesh', async () => {
    const mesh = binaryGeometry(new BoxGeometry(10, 10, 10, 64, 64, 64).toNonIndexed());
    const before = structuredClone(mesh);
    const preview = new MeshProcessor(mesh);
    const regular = new MeshProcessor(mesh);
    const options = { mode: 'decimate' as const, ratio: 0.25, error: 0.001, lockBorder: true };
    await preview.prepareReduction(true);
    const simplify = vi.spyOn(MeshoptSimplifier, 'simplify');
    try {
      for (const settings of [
        options,
        { ...options, ratio: 0.45, error: 0.01 },
        { ...options, ratio: 0.85, lockBorder: false },
        options,
      ]) {
        simplify.mockClear();
        const result = await preview.process(settings, undefined, true);
        expect(simplify).not.toHaveBeenCalled();
        const reference = await regular.process(settings);
        expect(simplify).toHaveBeenCalledTimes(1);
        expect(result.error).toBe(reference.error);
        expectSameMesh(result.mesh, reference.mesh);
        structuredClone(result, {
          transfer: Object.values(result.mesh).flatMap((a) => (a ? [a.buffer] : [])),
        });
      }
      await preview.process({ mode: 'remesh', resolution: 32 });
      simplify.mockClear();
      await preview.process(options);
      expect(simplify).toHaveBeenCalledTimes(1);
      expectSameMesh(mesh, before);
    } finally {
      simplify.mockRestore();
    }
  });

  it('welds indexed seams and opposite signs of zero before preparing edges', async () => {
    const mesh = binaryGeometry(new BoxGeometry(8, 8, 8, 56, 56, 56));
    const side = 57 * 57 * 3;
    // Each face has its own copy of each corner along a shared edge.
    for (let i = 0; i < mesh.positions.length; ++i) {
      if (mesh.positions[i] === 0) mesh.positions[i] = Math.floor(i / side) % 2 ? -0 : 0;
    }
    const preview = new MeshProcessor(mesh);
    await preview.prepareReduction(true);
    const prepared = await preview.process({
      mode: 'decimate',
      ratio: 1,
      error: 0.001,
      lockBorder: true,
    });
    expect(prepared.mesh.positions.length / 3).toBe(6 * 56 * 56 + 2);
    const options = { mode: 'decimate' as const, ratio: 0.33, error: 0.001, lockBorder: true };
    const actual = await preview.process(options, undefined, true);
    const reference = await new MeshProcessor(mesh).process(options);
    expect(actual.error).toBe(reference.error);
    expectSameMesh(actual.mesh, reference.mesh);
  });

  it('returns to the regular kernel if the private instance cannot start', async () => {
    const data = binaryGeometry(new PlaneGeometry(8, 6, 160, 120));
    const options = { mode: 'decimate' as const, ratio: 0.45, error: 0.001, lockBorder: true };
    const reference = await new MeshProcessor(data).process(options);
    const preview = new MeshProcessor(data);
    await preview.prepare();
    const blocked = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function () {
      throw new RangeError('WebAssembly memory unavailable');
    });
    try {
      const result = await preview.process(options, undefined, true);
      expect(blocked).toHaveBeenCalledWith(MeshoptSimplifier.module);
      expect(result.error).toBe(reference.error);
      expectSameMesh(result.mesh, reference.mesh);
    } finally {
      blocked.mockRestore();
    }
  });

  it('keeps open borders independent and returns a fresh index buffer on every call', async () => {
    await MeshoptSimplifier.ready;
    const mesh = binaryGeometry(new PlaneGeometry(6, 10, 160, 120));
    const indices = Uint32Array.from(mesh.indices!);
    const plain = { ...mesh, indices };
    const united = prepareWeldedReduction(plain, false)!;
    const locked = prepareWeldedReduction(plain, true)!;
    for (const [run, ratio] of [
      [locked, 0.3],
      [united, 0.3],
      [locked, 0.97],
      [united, 0.12],
      [locked, 0.3],
    ] as const) {
      const count = Math.floor((indices.length * ratio) / 3) * 3;
      const [actual, error] = run.reduce(count, 0.0001);
      const [baseline, reference] = MeshoptSimplifier.simplify(
        indices,
        mesh.positions,
        3,
        count,
        0.0001,
        run.lockBorder ? ['LockBorder'] : [],
      );
      expect(error).toBe(reference);
      expect(Buffer.from(actual.buffer).equals(Buffer.from(baseline.buffer))).toBe(true);
      actual.fill(0);
    }
    expect(prepareWeldedReduction({ ...plain, colors: mesh.positions }, true)).toBeUndefined();
    expect(
      prepareWeldedReduction({ ...plain, indices: indices.slice(0, 900) }, true),
    ).toBeUndefined();
    expect(
      prepareWeldedReduction({ ...plain, indices: new Uint32Array(1_100_001) }, true),
    ).toBeUndefined();
  });
});
