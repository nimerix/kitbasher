import { expect, it } from 'vitest';
import {
  BoxGeometry,
  BufferAttribute,
  DoubleSide,
  PlaneGeometry,
  Ray,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from 'three';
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

it('preserves double-sided first hits and signed crossings for open, closed and refitted meshes', () => {
  const hit = { point: new Vector3(), normal: new Vector3(), distance: 0, faceIndex: 0 };
  const sheet = new PlaneGeometry(10, 10, 5, 5);
  const grouped = new BoxGeometry(10, 10, 10, 5, 5, 5);
  for (const tree of [
    buildSpatialIndex(sheet),
    new MeshBVH(grouped),
    new MeshBVH(new TorusGeometry(4, 2, 12, 20)),
    buildSpatialIndex(new BoxGeometry(10, 10, 10, 20, 20, 20)),
    buildSpatialIndex(new SphereGeometry(5, 80, 42).toNonIndexed()),
  ]) {
    const query = pointQuery(tree);
    const check = (origin: Vector3, direction: Vector3) => {
      const ray = new Ray(origin, direction.normalize());
      const expected = tree.raycastFirst(ray, DoubleSide);
      const winding = tree
        .raycast(ray, DoubleSide)
        .reduce((sum, h) => sum + Math.sign(h.face!.normal.dot(ray.direction)), 0);
      const first = query.first(ray, hit);
      expect(first).toEqual(
        expected && {
          point: expected.point,
          normal: expected.face!.normal,
          distance: expected.distance,
          faceIndex: expected.faceIndex,
        },
      );
      expect(query.winding(ray)).toBe(winding);
    };
    for (const x of [-5, 0, 5]) {
      for (const y of [-5, 0, 5]) {
        check(new Vector3(x, y, -10), new Vector3(0, -0, 1));
        check(new Vector3(x, y, 10), new Vector3(-0, 0, -1));
        check(new Vector3(x, y, 0), new Vector3(1, 0, 0));
      }
    }
    for (let i = 0; i < 96; i++) {
      const origin = new Vector3(Math.sin(i) * 5, Math.cos(i) * 5, (i % 13) - 6);
      check(origin, new Vector3(Math.cos(i / 3), 0.1, Math.sin(i / 2)));
      check(origin, origin.clone().negate());
    }
    tree.geometry.translate(-7, 1, 6);
    tree.refit();
    check(new Vector3(-7, 1, 6), new Vector3(0, 0, -1));
    tree.geometry.dispose();
  }
});

it('matches each triangle region and degenerate edge at several coordinate scales', () => {
  const geometry = new PlaneGeometry(1, 1).toNonIndexed();
  geometry.clearGroups();
  const coordinates = new Float32Array(9);
  geometry.setAttribute('position', new BufferAttribute(coordinates, 3));
  const tree = buildSpatialIndex(geometry);
  const query = pointQuery(tree);
  const point = new Vector3();
  for (let i = 0; i < 120; i++) {
    const scale = [1e-6, 1, 1e6][i % 3];
    for (let k = 0; k < 9; k++) coordinates[k] = scale * Math.sin((i * 9 + k) ** 2);
    if (i % 5 === 0) coordinates.copyWithin(3, 0, 3);
    if (i % 7 === 0) coordinates.copyWithin(6, 3, 6);
    if (i % 11 === 0) coordinates.copyWithin(6, 0, 3);
    tree.refit();
    for (let j = 0; j < 15; j++) {
      point.set(Math.sin(i + j), Math.cos(i * j), j / 7 - 1).multiplyScalar(scale);
      if (j < 3) point.fromArray(coordinates, j * 3);
      expect(query.closest(point)).toEqual(tree.closestPointToPoint(point));
    }
  }
});
