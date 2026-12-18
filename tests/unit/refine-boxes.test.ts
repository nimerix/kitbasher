import { expect, it } from 'vitest';
import { orderedBoxQuery, orderedPointQuery } from '../../src/core/refine-boxes';
import type { Vec3 } from '../../src/core/types';

it('retains tied endpoints in discovery order, including on the search boundary', () => {
  const points = Array.from({ length: 97 }, (_, i): Vec3 => [i * 7 + 20, i, -i]);
  points[0] = points[68] = [2, 0, 0];
  points[12] = [-2, 0, 0];
  points[33] = [0, 0, 2];
  points[96] = [0, 2 + 1e-13, 0];
  const find = orderedPointQuery(points);
  expect(find([0, 0, 0], 2)).toEqual([0, 12, 33, 68]);
  expect(find([2, 0, 0], 0)).toEqual([0, 68]);
  expect(orderedPointQuery([])([0, 0, 0], 1)).toEqual([]);
});

it('visits the same curves as an ordered scan of their expanded bounds', () => {
  const boxes = Array.from({ length: 213 }, (_, i) => {
    const x = (i * 41) % 47,
      y = i % 5,
      z = i % 21;
    const lo: Vec3 = [x - 2, y, z];
    const hi: Vec3 = [x + (i % 13), y + (i % 3), z + 1];
    return { lo, hi };
  });
  const find = orderedBoxQuery(boxes);
  for (const { lo, hi } of boxes) {
    const gap = hi[0] % 3;
    const hits = boxes.flatMap((b, i) =>
      b.lo.every((x, k) => x <= hi[k] + gap && b.hi[k] >= lo[k] - gap) ? [i] : [],
    );
    expect(find(lo, hi, gap)).toEqual(hits);
  }
});
