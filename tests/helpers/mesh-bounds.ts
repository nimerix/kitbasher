import { type BufferGeometry, Vector3 } from 'three';
import { expect } from 'vitest';

/** Require Three's sphere unless it excludes a vertex when its radius is squared. */
export function expectTightSphere(actual: BufferGeometry, reference: BufferGeometry) {
  const sphere = actual.boundingSphere!;
  const { center, radius } = reference.boundingSphere!;
  expect(sphere.center).toEqual(center);
  expect(sphere.radius).toBeGreaterThanOrEqual(radius);
  const points = reference.getAttribute('position');
  const point = new Vector3();
  let farthest = 0;
  for (let i = 0; i < points.count; i++)
    farthest = Math.max(farthest, point.fromBufferAttribute(points, i).distanceToSquared(center));
  expect(sphere.radius ** 2).toBeGreaterThanOrEqual(farthest);
  if (radius ** 2 >= farthest) expect(sphere.radius).toBe(radius);
  else expect(sphere.radius).toBeLessThanOrEqual(radius * (1 + Number.EPSILON));
}
