import { BufferGeometry, Float32BufferAttribute, Matrix4 } from 'three';
import { expect, it, vi } from 'vitest';
import * as mesh from '../../src/core/refine-mesh';
import { insideShare, RegionOverlap } from '../../src/core/refine-overlap';

function withAreas(...areas: number[]) {
  const positions = areas.flatMap((area, z) => [0, 0, z, 2, 0, z, 0, area, z]);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  return mesh.buildRefineMesh(geometry, new Matrix4());
}

const ids = (...triangles: number[]) => new Uint32Array(triangles);

it('weights each occurrence on the first side and checks membership on the second', () => {
  const overlap = new RegionOverlap(withAreas(1, 1, 2, 0));
  const all = ids(0, 1, 2, 3);
  expect(overlap.share(all, ids(0, 1, 1))).toBe(0.5);
  expect(overlap.share(all, ids(2))).toBe(0.5);
  expect(overlap.share(ids(0, 0, 1), ids(0))).toBe(2 / 3);
  expect(overlap.share(ids(0, 1), ids(0, 0, 1))).toBe(1);
  expect(overlap.share(ids(3), all)).toBe(0);
  expect(overlap.share(ids(), all)).toBe(0);
  expect(overlap.share(all, ids())).toBe(0);
});

it('preserves the input order when rounding can shift a share across half', () => {
  const overlap = new RegionOverlap(withAreas(2 ** 53, 1, 1, 2 ** 53));
  const covered = ids(0, 1, 2);
  expect(overlap.share(ids(0, 1, 2, 3), covered)).toBe(0.5);
  expect(overlap.share(ids(1, 2, 0, 3), covered)).toBe(0.5000000000000001);
});

it('matches the direct calculation in both directions without reordering any region', () => {
  const surface = withAreas(0, 0.1, 2, 0.7, 5, 9, 0.03);
  const overlap = new RegionOverlap(surface);
  const lists = [
    ids(),
    ids(0),
    ids(2, 2, 4),
    ids(0, 1, 2, 3),
    ids(2, 3, 5, 6),
    ids(6, 1, 3, 3),
    ids(4, 0, 2),
    ids(3, 5, 1, 6),
    ids(0, 1, 2, 3, 4, 5, 6),
  ];
  const original = lists.map((list) => list.slice());
  for (const triangles of lists) {
    for (const other of lists) {
      const expected = insideShare(triangles, new Set(other), surface);
      expect(insideShare(triangles, other, surface)).toBe(expected);
      expect(overlap.share(triangles, other)).toBe(expected);
    }
  }
  expect(lists).toEqual(original);
});

it('skips area work for disjoint regions and reuses the total across matches', () => {
  const overlap = new RegionOverlap(withAreas(1, 1, 1, 1, 1, 1));
  const triangles = ids(0, 2, 4);
  const area = vi.spyOn(mesh, 'triangleArea');
  try {
    expect(overlap.share(triangles, ids(5))).toBe(0);
    expect(overlap.share(triangles, ids(1, 3))).toBe(0);
    expect(area).not.toHaveBeenCalled();
    expect(overlap.share(triangles, ids(0))).toBe(1 / 3);
    area.mockClear();
    expect(overlap.share(triangles, ids(4))).toBe(1 / 3);
    expect(area).toHaveBeenCalledTimes(1);
    area.mockClear();
    const full = ids(0, 1, 2, 3, 4, 5);
    expect(overlap.share(full, full.slice())).toBe(1);
    expect(area).toHaveBeenCalledTimes(full.length);
  } finally {
    area.mockRestore();
  }
});
