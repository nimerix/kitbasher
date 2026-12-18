import { expect, it } from 'vitest';
import { BoxGeometry, BufferAttribute, PlaneGeometry, SphereGeometry, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { pointQuery } from '../../src/core/point-query';
import { buildSpatialIndex } from '../../src/core/spatial-index';

it('matches exact points, face order and range pruning across mesh layouts and refits', () => {
  const split = new BoxGeometry(6, 7, 8, 10, 10, 10);
  const single = new PlaneGeometry(2, 2);
  const doubles = new PlaneGeometry(2, 2, 4, 4);
  doubles.setAttribute(
    'position',
    new BufferAttribute(new Float64Array(doubles.attributes.position.array), 3),
  );
  for (const tree of [
    buildSpatialIndex(single),
    buildSpatialIndex(doubles),
    new MeshBVH(split),
    buildSpatialIndex(new BoxGeometry(5, 5, 5, 24, 24, 24)),
    new MeshBVH(new SphereGeometry(5, 32, 20)),
    buildSpatialIndex(new SphereGeometry(5, 80, 42).toNonIndexed()),
  ]) {
    const query = pointQuery(tree);
    const hit = { point: new Vector3(), distance: -1, faceIndex: -1 };
    const match = (point: Vector3, range = Infinity) => {
      const expected = tree.closestPointToPoint(point, undefined, 0, range);
      const result = query.closest(point, hit, range);
      expect(result).toEqual(expected);
      if (result) expect(result).toBe(hit);
      expect(query.closest(point, undefined, range)).toEqual(expected);
    };
    for (let i = 0; i < 96; i++) {
      const point = new Vector3(Math.sin(i) * 4, Math.cos(i) * 4, (i % 11) - 5);
      match(point);
      match(point, [0, 0.2, 0.5, 2.25][i % 4]);
    }
    match(new Vector3());
    match(new Vector3(1, 1, 0));
    tree.geometry.translate(-7, 1, 6);
    tree.refit();
    match(new Vector3(-6, 2, 6));
    match(new Vector3(5, 7, 8), 1);
    tree.geometry.dispose();
  }
});

it('keeps prior results independent and refreshes replaced attribute buffers', () => {
  const geometry = new PlaneGeometry(10, 10, 4, 4);
  const tree = buildSpatialIndex(geometry);
  const query = pointQuery(tree);
  const hit = query.closest(new Vector3(0, 0, 2))!;
  query.closest(new Vector3(2, 3, 4));
  expect(hit).toEqual(tree.closestPointToPoint(new Vector3(0, 0, 2)));
  geometry.setAttribute('position', geometry.attributes.position.clone());
  geometry.translate(0, 0, 5);
  tree.refit();
  expect(pointQuery(tree).closest(new Vector3(0, 0, 6))?.distance).toBe(1);
});
