import { expect, it, vi } from 'vitest';
import { Box3, BufferAttribute, BufferGeometry, Float16BufferAttribute, Vector3 } from 'three';
import { finiteVectors, meshBox, positionBounds, setMeshBounds } from '../../src/core/mesh-arrays';
import * as kernels from '../../src/core/topology-kernel';
import { expectTightSphere } from '../helpers/mesh-bounds';

function scan(n: number) {
  // Use a subarray starting at a non-vector-aligned address. Padding on
  // either side would change the result if read as positions.
  const points = new Float32Array(n * 3 + 2).fill(Infinity).subarray(1, -1);
  for (let i = 0; i < n; i++) {
    points[3 * i] = i % 19;
    points[3 * i + 1] = i % 31;
    points[3 * i + 2] = i % 2 ? 0 : -0;
  }
  return points;
}

function geometry(points: Float32Array) {
  return new BufferGeometry().setAttribute('position', new BufferAttribute(points, 3));
}

it.each([2, 32769])('encloses the farthest of %i points without inflating exact radii', (count) => {
  for (const [x, y] of [
    [1, 5],
    [3, 4],
    [0, 0],
  ]) {
    const points = new Float32Array(count * 3);
    points.set([-x, -y, 0]);
    points.set([x, y, 0], points.length - 3);
    const reference = geometry(points);
    reference.computeBoundingSphere();
    const actual = geometry(points);
    setMeshBounds(actual);
    expectTightSphere(actual, reference);
  }
});

it('finds every extremum in a packed mesh, including the final one to three vertices', () => {
  const run = vi.spyOn(kernels, 'extentsKernel');
  try {
    for (const n of [0, 1, 32767, 32768, 32769, 32770, 32771, 50001]) {
      const points = scan(n);
      if (n > 10) {
        points.set([-1e21, 5, 0], 0);
        points.set([55, -800, -0], points.length - 9);
        points.set([1e15, 2500, 0], points.length - 3);
      }
      const expected = geometry(points);
      expected.computeBoundingBox();
      expected.computeBoundingSphere();
      const input = geometry(points);
      setMeshBounds(input, points);
      expect(input.boundingBox).toStrictEqual(expected.boundingBox);
      expect(input.boundingSphere).toStrictEqual(expected.boundingSphere);
    }
    expect(run.mock.results.some((r) => r.value != null)).toBe(true);
    const points = scan(32771);
    const result = positionBounds(points);
    run.mockReturnValue(null);
    expect(positionBounds(points)).toStrictEqual(result);
  } finally {
    run.mockRestore();
  }
});

it('keeps double precision for pairs, single points and the portable radius calculation', () => {
  const radius = vi.spyOn(kernels, 'radiusKernel');
  try {
    const points = scan(32771);
    for (let i = 0; i < points.length; i++) points[i] = Math.sin(i * 0.03) * 53.4;
    // Make the last vertex determine the radius and avoid an integral center.
    points.set([-140, 0, 0, 0, -90, 0, 0, 0, -65], 0);
    points.set([145.2498, 95.3, 67.32], points.length - 3);
    const expected = geometry(points);
    expected.computeBoundingSphere();
    const input = geometry(points);
    setMeshBounds(input, points);
    expect(radius.mock.results[0].value).toEqual(expect.any(Number));
    expect(input.boundingSphere).toStrictEqual(expected.boundingSphere);
    radius.mockReturnValue(null);
    input.boundingSphere = null;
    setMeshBounds(input, points);
    expect(input.boundingSphere).toStrictEqual(expected.boundingSphere);
  } finally {
    radius.mockRestore();
  }
});

it('propagates invalid coordinates and preserves the signs of tied zeros', () => {
  const points = scan(40003);
  const box = positionBounds(points);
  expect(finiteVectors(points)).toBe(true);
  expect(box.min.z).toBe(-0);
  expect(box.max.z).toBe(0);
  for (const offset of [0, 16355, 16356, 49068, points.length - 13, points.length - 1]) {
    const old = points[offset];
    const k = offset % 3;
    points[offset] = NaN;
    expect(finiteVectors(points)).toBe(false);
    const invalid = positionBounds(points);
    expect(invalid.min.getComponent(k)).toBeNaN();
    expect(invalid.max.getComponent(k)).toBeNaN();
    points[offset] = Infinity;
    expect(finiteVectors(points)).toBe(false);
    expect(positionBounds(points).max.getComponent(k)).toBe(Infinity);
    points[offset] = -Infinity;
    expect(finiteVectors(points)).toBe(false);
    expect(positionBounds(points).min.getComponent(k)).toBe(-Infinity);
    points[offset] = old;
  }
});

it('reuses an explicit box and leaves custom bounds, morphs and attribute conversion to Three', () => {
  const g = geometry(scan(40000));
  expect(meshBox(g)).toBe(g.boundingBox);
  const custom = new Box3(new Vector3(-1, -2, -3), new Vector3(1, 2, 3));
  g.boundingBox = custom;
  expect(meshBox(g)).toBe(custom);
  g.boundingBox = null;
  g.computeBoundingBox = () => {
    g.boundingBox = custom;
  };
  expect(meshBox(g)).toBe(custom);
  const morph = geometry(scan(40000));
  const shifted = scan(40000);
  shifted[0] = 1000;
  morph.morphAttributes.position = [new BufferAttribute(shifted, 3)];
  expect(meshBox(morph).max.x).toBe(1000);
  const half = new BufferGeometry().setAttribute(
    'position',
    new Float16BufferAttribute([0x3c00, 0x4000, 0x4200], 3),
  );
  expect(meshBox(half).min.toArray()).toEqual([1, 2, 3]);
  const normalized = new BufferGeometry().setAttribute(
    'position',
    new BufferAttribute(new Uint8Array([0, 255, 0]), 3, true),
  );
  expect(meshBox(normalized).min.y).toBe(1);
});
