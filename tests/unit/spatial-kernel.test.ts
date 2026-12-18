import {
  Box3,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  PlaneGeometry,
  Ray,
  SphereGeometry,
  Vector3,
} from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { afterEach, expect, it, vi } from 'vitest';
import { boxQuery } from '../../src/core/box-query';
import { buildSpatialIndex } from '../../src/core/spatial-index';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function sameTree(expected: MeshBVH, actual: MeshBVH) {
  const stock = MeshBVH.serialize(expected, { cloneBuffers: false });
  const packed = MeshBVH.serialize(actual, { cloneBuffers: false });
  expect(packed.roots.length).toBe(stock.roots.length);
  for (const [i, root] of stock.roots.entries())
    expect(Buffer.from(packed.roots[i]).equals(Buffer.from(root))).toBe(true);
  expect(packed.indirectBuffer!.constructor).toBe(stock.indirectBuffer!.constructor);
  expect(
    Buffer.from(packed.indirectBuffer!.buffer).equals(Buffer.from(stock.indirectBuffer!.buffer)),
  ).toBe(true);
  expect(actual.geometry.boundingBox).toEqual(expected.geometry.boundingBox);
  const ray = new Ray(new Vector3(0.5, 0.5, 10), new Vector3(0, 0, -1));
  expect(actual.raycastFirst(ray)).toEqual(expected.raycastFirst(ray));
}

it('visits box candidates in shapecast order across refits and early exits', () => {
  const sphere = new SphereGeometry(1, 80, 56);
  const one = new PlaneGeometry();
  const grouped = new BoxGeometry(1, 1, 1, 5, 5, 5);
  for (const tree of [
    buildSpatialIndex(sphere),
    buildSpatialIndex(one),
    new MeshBVH(grouped),
    new MeshBVH(sphere.clone()),
  ]) {
    const query = boxQuery(tree);
    const box = new Box3();
    for (let k = 0; k < 20; k++) {
      if (k === 10) {
        tree.geometry.translate(0.25, -0.09, 0);
        tree.refit();
      }
      const x = (k % 10) * 0.3 - 1.5;
      box.min.set(x, -0.37, -0.2);
      box.max.set(x + 0.27, 0.56, 1.1);
      const expected: number[] = [];
      tree.shapecast({
        intersectsBounds: (bounds) => bounds.intersectsBox(box),
        intersectsTriangle: (_, i) => {
          expected.push(i);
          return false;
        },
      });
      for (const limit of [5, Infinity]) {
        const hits: number[] = [];
        expect(query(box, (i) => hits.push(i) >= limit)).toBe(expected.length >= limit);
        expect(hits).toEqual(expected.slice(0, limit));
      }
    }
  }
});

it('matches serialized nodes, tie order and picking for both face index widths', () => {
  const deserialize = vi.spyOn(MeshBVH, 'deserialize');
  const cases = [
    new PlaneGeometry(1, 1, 128, 256),
    new BoxGeometry(10, 10, 10, 48, 48, 48),
    new SphereGeometry(2, 64, 48).toNonIndexed(),
    new SphereGeometry(2, 256, 144),
  ];
  for (const geometry of cases) {
    const before = geometry.index?.array.slice();
    const reference = geometry.clone();
    const progress = vi.fn();
    const actual = buildSpatialIndex(geometry, { onProgress: progress });
    expect(progress).toHaveBeenLastCalledWith(1);
    sameTree(new MeshBVH(reference, { indirect: true }), actual);
    expect(geometry.index?.array).toEqual(before);
  }
  expect(deserialize).toHaveBeenCalledTimes(cases.length);
});

it('preserves double precision inputs and uneven splits for different leaf sizes', () => {
  const deserialize = vi.spyOn(MeshBVH, 'deserialize');
  let state = 7139;
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const points = Float64Array.from({ length: 10000 * 9 }, (_, i) =>
    i % 5 ? (random() - 0.5) * (i % 3 ? 300 : 50) : -0,
  );
  const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(points, 3));
  for (const targetLeafSize of [3, 6, 8, 10]) {
    const options = { targetLeafSize, setBoundingBox: false };
    sameTree(
      new MeshBVH(geometry.clone(), { indirect: true, ...options }),
      buildSpatialIndex(geometry, options),
    );
    expect(geometry.boundingBox).toBeNull();
  }
  expect(deserialize).toHaveBeenCalledTimes(4);
});

it('handles coincident triangles that cannot be split', () => {
  const data = new Float32Array(10000 * 9);
  for (let i = 0; i < data.length; i += 9) data.set([0, -0, 0, -1, 1, 0, 1, 1, 0], i);
  const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(data, 3));
  sameTree(new MeshBVH(geometry.clone(), { indirect: true }), buildSpatialIndex(geometry));
});

it('leaves partial draw ranges, group gaps and unsupported runtimes to the library', () => {
  const deserialize = vi.spyOn(MeshBVH, 'deserialize');
  const partial = new PlaneGeometry(10, 10, 100, 100);
  partial.setDrawRange(9, 30000);
  const gap = new BoxGeometry(10, 10, 10, 32, 32, 32);
  gap.groups.splice(2, 1);
  for (const geometry of [partial, gap])
    sameTree(new MeshBVH(geometry.clone(), { indirect: true }), buildSpatialIndex(geometry));
  vi.stubGlobal('WebAssembly', undefined);
  const plane = new PlaneGeometry(10, 10, 100, 100);
  sameTree(new MeshBVH(plane.clone(), { indirect: true }), buildSpatialIndex(plane));
  expect(deserialize).not.toHaveBeenCalled();
});

it.skipIf(!process.env.KITBASHER_INDEX_BENCH)(
  'compares midpoint index construction on three million triangles',
  () => {
    const geometry = new PlaneGeometry(10, 10, 1250, 1200).toNonIndexed();
    geometry.computeBoundingBox();
    const stock = () => new MeshBVH(geometry, { indirect: true, targetLeafSize: 10 });
    const packed = () => buildSpatialIndex(geometry);
    const time = (build: () => MeshBVH) => {
      const start = performance.now();
      const tree = build();
      return { tree, ms: performance.now() - start };
    };
    const samples = [];
    for (let i = 0; i < 5; i++) {
      const first = time(i % 2 ? packed : stock);
      const second = time(i % 2 ? stock : packed);
      sameTree(first.tree, second.tree);
      const [a, b] = i % 2 ? [second, first] : [first, second];
      samples.push({ libraryMs: a.ms, packedMs: b.ms });
    }
    console.log(JSON.stringify({ samples }));
  },
  60_000,
);
