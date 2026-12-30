import { describe, expect, it, vi } from 'vitest';
import {
  BoxGeometry,
  type BufferGeometry,
  Matrix4,
  OctahedronGeometry,
  PlaneGeometry,
  Quaternion,
  TetrahedronGeometry,
  Vector3,
} from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { inspectMeshes, inspectionGeometry, solidVolume } from '../../src/core/inspection';
import type {
  InspectionMesh,
  InspectionProgress,
  InspectionRequest,
  InspectionResponse,
} from '../../src/core/inspection-types';

function meshAt(id: string, geometry: BufferGeometry, x = 0, z = 0): InspectionMesh {
  return {
    id,
    name: id,
    positions: new Float32Array(geometry.getAttribute('position').array),
    indices: geometry.index ? new Uint32Array(geometry.index.array) : undefined,
    matrix: new Matrix4().makeTranslation(x, 0, z).toArray(),
  };
}

function box(id: string, x = 0, size = 10) {
  return meshAt(id, new BoxGeometry(size, size, size), x);
}

describe('interference inspection', () => {
  it.each(['same inspection', 'previous inspection'])(
    'finds the closest face of a small part after distant work in the %s',
    (when) => {
      const distant = [box('a'), box('b', 8)];
      for (const mesh of distant) mesh.matrix[14] = -100;
      const small = meshAt('tip', new TetrahedronGeometry(1));
      const large = meshAt('base', new BoxGeometry(10, 10, 10, 3, 3, 3), 0, -5.7);
      if (when === 'previous inspection') inspectMeshes({ meshes: distant, distance: 0.5 });
      const meshes = when === 'same inspection' ? [...distant, small, large] : [small, large];
      const result = inspectMeshes({ meshes, distance: 0.5 });
      const pair = result.pairs.find((pair) => pair.a === 'tip' && pair.b === 'base');
      expect(pair?.distance).toBeCloseTo(0.7 - 1 / Math.sqrt(3), 5);
      expect(pair?.points[0][2]).toBeCloseTo(-1 / Math.sqrt(3), 5);
      expect(pair?.points[1][2]).toBeCloseTo(-0.7, 5);
      expect(result.surfaces.filter((s) => s.id === 'tip' || s.id === 'base')).toHaveLength(2);
    },
  );

  it.each([
    { radius: 1, tip: 0.2, x: 1.3, other: 0.3, offset: -1 },
    { radius: 5, tip: 1, x: 5.7, other: 5, offset: -4 },
  ])(
    'keeps the gap after a solid intersection rebuilds the radius $radius tree',
    ({ radius, tip, x, other, offset }) => {
      inspectMeshes({ meshes: [box('p', -100), box('q', -92)], distance: 0.5 });
      // All three fit in a single inspection leaf. Intersecting the two
      // octahedra prepares a more finely split tree before the tip is checked.
      const result = inspectMeshes({
        meshes: [
          meshAt('other', new OctahedronGeometry(other), offset),
          meshAt('tip', new TetrahedronGeometry(tip), x),
          meshAt('base', new OctahedronGeometry(radius)),
        ],
        distance: 0.5,
      });
      const pair = result.pairs.find((pair) => pair.a === 'tip' && pair.b === 'base');
      expect(pair?.distance).toBeCloseTo(x - tip / Math.sqrt(3) - radius, 5);
      expect(pair?.points[0][0]).toBeCloseTo(x - tip / Math.sqrt(3), 5);
      expect(pair?.points[1][0]).toBeCloseTo(radius, 5);
      expect(result.surfaces.filter((s) => s.id === 'tip' || s.otherId === 'tip')).toHaveLength(2);
    },
  );

  it('keeps the zero gap marker on the touching faces after intersecting another box', () => {
    const meshes = [meshAt('a', new BoxGeometry(10, 10, 10, 2, 2, 2)), box('b'), box('c')];
    meshes.forEach((mesh, i) => {
      mesh.matrix = new Matrix4().makeTranslation(10, [20, 12, 30][i], 30).toArray();
    });
    const result = inspectMeshes({ meshes, distance: 0.5 });
    const pair = result.pairs.find((pair) => pair.a === 'a' && pair.b === 'c')!;
    expect(pair.distance).toBe(0);
    expect(pair.points[0]).toEqual(pair.points[1]);
    const [x, y, z] = pair.points[0];
    expect(Math.abs(x - 10)).toBeLessThanOrEqual(5);
    expect(y).toBeCloseTo(25);
    expect(Math.abs(z - 30)).toBeLessThanOrEqual(5);
  });

  it.each([true, false])(
    'locates coplanar crossing strips in either order, reversed %s',
    (reverse) => {
      const meshes = [
        meshAt('wide', new PlaneGeometry(10, 1).toNonIndexed(), 16, 2),
        meshAt('tall', new PlaneGeometry(1, 10, 3, 3), 16, 2),
      ];
      const [pair] = inspectMeshes({
        meshes: reverse ? meshes.reverse() : meshes,
        distance: 0.5,
      }).pairs;
      expect(pair.distance).toBe(0);
      expect(pair.points[0]).toEqual(pair.points[1]);
      const [x, y, z] = pair.points[0];
      expect(Math.abs(x - 16)).toBeLessThanOrEqual(0.500001);
      expect(Math.abs(y)).toBeLessThanOrEqual(0.500001);
      expect(z).toBeCloseTo(2);
    },
  );

  it('locates a coplanar triangle entirely inside another face in both orders', () => {
    const triangle = (id: string, vertices: number[]): InspectionMesh => ({
      id,
      name: id,
      positions: new Float32Array(vertices),
      matrix: new Matrix4().makeTranslation(0, 0, 5).toArray(),
    });
    const inner = triangle('inner', [1, 1, 0, 2, 1, 0, 1, 2, 0]);
    const outer = triangle('outer', [0, 0, 0, 10, 0, 0, 0, 10, 0]);
    for (const meshes of [
      [inner, outer],
      [outer, inner],
    ]) {
      const [pair] = inspectMeshes({ meshes, distance: 0.5 }).pairs;
      expect(pair.distance).toBe(0);
      expect(pair.points[0]).toEqual(pair.points[1]);
      const [x, y, z] = pair.points[0];
      expect(x).toBeGreaterThanOrEqual(1);
      expect(y).toBeGreaterThanOrEqual(1);
      expect(x + y).toBeLessThanOrEqual(3);
      expect(z).toBe(5);
    }
  });

  it('keeps the marker on a translated coplanar sheet when the query is reversed', () => {
    const sheet = meshAt('sheet', new PlaneGeometry(6, 6), 0, -45);
    sheet.matrix[13] = 5;
    const base = meshAt('base', new BoxGeometry(10, 10, 10, 3, 3, 3), 0, -50);
    const [pair] = inspectMeshes({ meshes: [sheet, base], distance: 0.5 }).pairs;
    expect(pair.distance).toBe(0);
    expect(pair.points[0]).toEqual(pair.points[1]);
    const [x, y, z] = pair.points[0];
    expect(Math.abs(x)).toBeLessThanOrEqual(3);
    expect(y).toBeGreaterThanOrEqual(2);
    expect(y).toBeLessThanOrEqual(5);
    expect(z).toBeCloseTo(-45);
  });

  it('announces each worker part immediately while throttling repeated indexing and pair updates', async () => {
    const messages: InspectionResponse[] = [];
    const host = {
      onmessage: null as ((event: MessageEvent<InspectionRequest>) => void) | null,
      postMessage: (message: InspectionResponse) => messages.push(message),
    };
    vi.stubGlobal('self', host);
    // Force consecutive parts into the same throttle window, independent of machine speed.
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      await import('../../src/core/inspection.worker');
      host.onmessage!({
        data: { meshes: [box('first'), box('second', 100), box('third', 200)], distance: 0 },
      } as MessageEvent<InspectionRequest>);
      const progress = messages.flatMap((message) =>
        'progress' in message ? [message.progress] : [],
      );
      for (const stage of ['validating', 'preparing', 'indexing']) {
        expect(
          progress
            .filter((message) => message.stage === stage)
            .map((message) => message.detail.split(': ').at(-1)),
        ).toEqual(['first', 'second', 'third']);
      }
      expect(progress.filter((message) => message.stage === 'pairs')).toHaveLength(1);
      expect(messages.at(-1)).toMatchObject({ result: { checkedPairs: 3 } });
    } finally {
      clock.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('reports real stages and pair counts while leaving exact analysis unchanged', () => {
    const meshes = [box('a'), box('b', 8), box('far', 30)];
    const progress: InspectionProgress[] = [];
    const result = inspectMeshes({ meshes, distance: 0.5 }, (value) => progress.push(value));
    expect(result.pairs[0].volume).toBeCloseTo(200, 4);
    expect(result.checkedPairs).toBe(3);
    expect(
      progress.filter((value) => value.stage === 'pairs').map((value) => value.fraction),
    ).toEqual([0, 1 / 3, 2 / 3]);
    expect(progress.some((value) => value.stage === 'indexing' && value.fraction === 1)).toBe(true);
    expect(progress.find((value) => value.stage === 'overlap')).toMatchObject({
      detail: 'Calculating solid overlap for pair 1 of 3: a / b',
      fraction: null,
    });
    expect(progress.some((value) => value.stage === 'surfaces' && value.fraction === 1)).toBe(true);
    expect(progress.at(-1)).toMatchObject({ stage: 'finishing' });
    expect(
      progress.every(
        (value) => value.fraction === null || (value.fraction >= 0 && value.fraction <= 1),
      ),
    ).toBe(true);
  });

  it('returns the actual solid intersection and nearby surfaces without changing source meshes', () => {
    const meshes = [box('a'), box('b', 8)];
    const original = meshes.map((mesh) => Array.from(mesh.positions));
    const result = inspectMeshes({ meshes, distance: 0.5 });
    expect(result.overlaps).toHaveLength(1);
    expect(result.pairs[0].volume).toBeCloseTo(200, 4);
    expect(result.pairs[0].distance).toBeCloseTo(0, 5);
    expect(result.surfaces.map((surface) => surface.id)).toEqual(['a', 'b']);
    expect(result.checkedPairs).toBe(1);
    expect(result.solidPairs).toBe(1);
    expect(result.warnings).toEqual([]);
    expect(meshes.map((mesh) => Array.from(mesh.positions))).toEqual(original);
  });

  it('consumes transferred positions and indices only after the last instance needs them', () => {
    const a = box('a', 3);
    const b = {
      ...a,
      id: 'b',
      name: 'b',
      matrix: new Matrix4()
        .makeTranslation(11, 0, 0)
        .scale(new Vector3(-1, 1, 1))
        .toArray(),
    };
    const request = { meshes: [a, b], distance: 1 };
    const expected = inspectMeshes(request);
    const transferred = structuredClone(request);
    expect(inspectMeshes(transferred, undefined, { consumeTransferred: true })).toEqual(expected);
    expect(transferred.meshes[0].positions).toBe(transferred.meshes[1].positions);
    expect(transferred.meshes[1].positions).not.toEqual(b.positions);
    expect(transferred.meshes[1].indices).not.toEqual(b.indices);
    expect(expected.pairs[0].volume).toBeCloseTo(200, 5);
  });

  it('finds the full volume for coincident parts and clips the near band to its threshold', () => {
    const result = inspectMeshes({ meshes: [box('a'), box('b')], distance: 0.01 });
    expect(result.overlaps).toHaveLength(1);
    expect(result.pairs[0].volume).toBeCloseTo(1000, 5);
    expect(result.surfaces).toHaveLength(2);
    const nearby = inspectMeshes({ meshes: [box('a'), box('b', 10.25)], distance: 0.3 });
    // The face edge band is clipped at 0.3 mm, not expanded to entire coarse box faces.
    const surface = nearby.surfaces.find((item) => item.id === 'a')!;
    const bvh = new MeshBVH(inspectionGeometry(box('b', 10.25)));
    const hit = { point: new Vector3(), distance: 0, faceIndex: 0 };
    for (let i = 0; i < surface.positions.length; i += 3) {
      bvh.closestPointToPoint(new Vector3().fromArray(surface.positions, i), hit);
      expect(hit.distance).toBeLessThanOrEqual(0.3 + nearby.resolution + 1e-6);
    }
  });

  it('distinguishes separation, near contact, and touching without inventing overlap volume', () => {
    const near = inspectMeshes({ meshes: [box('a'), box('b', 10.25)], distance: 0.5 });
    expect(near.overlaps).toEqual([]);
    expect(near.surfaces).toHaveLength(2);
    expect(near.pairs[0].distance).toBeCloseTo(0.25, 6);
    const [a, b] = near.pairs[0].points.map((point) => new Vector3(...point));
    expect(a.distanceTo(b)).toBeCloseTo(0.25, 6);
    const outside = inspectMeshes({ meshes: [box('a'), box('b', 10.25)], distance: 0.2 });
    expect(outside.surfaces).toEqual([]);
    expect(outside.overlaps).toEqual([]);
    expect(outside.pairs).toEqual([]);
    const touching = inspectMeshes({ meshes: [box('a'), box('b', 10)], distance: 0.1 });
    expect(touching.overlaps).toEqual([]);
    expect(touching.surfaces).toHaveLength(2);
    expect(touching.pairs[0].volume).toBe(0);
    expect(touching.pairs[0].distance).toBeCloseTo(0, 6);
  });

  it('detects a fully contained part even when its surfaces are far from the outer shell', () => {
    const result = inspectMeshes({ meshes: [box('outer'), box('inner', 0, 2)], distance: 0.5 });
    expect(result.overlaps).toHaveLength(1);
    expect(result.pairs[0].volume).toBeCloseTo(8, 5);
    expect(result.pairs[0].distance).toBeCloseTo(4, 5);
    expect(result.surfaces).toEqual([]);
  });

  it('uses world transforms, including nonuniform scale and a reflection, at distant origins', () => {
    const a = box('a'),
      b = box('b');
    const pose = new Matrix4().compose(
      new Vector3(10000, -500, 1000),
      new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.7),
      new Vector3(-2, 1, 0.5),
    );
    a.matrix = pose.toArray();
    b.matrix = pose
      .clone()
      .multiply(new Matrix4().makeTranslation(8, 0, 0))
      .toArray();
    const result = inspectMeshes({ meshes: [a, b], distance: 0.5 });
    expect(result.pairs[0].volume).toBeCloseTo(200, 1);
    expect(result.overlaps).toHaveLength(1);
    const geometry = inspectionGeometry(a);
    expect(solidVolume(geometry)).toBeCloseTo(1000, 1);
    geometry.dispose();
  });

  it('checks near surfaces on open scans while flagging the missing solid result', () => {
    const plane = new PlaneGeometry(100, 100);
    const a: InspectionMesh = {
      id: 'open',
      name: 'Open scan',
      positions: new Float32Array(plane.getAttribute('position').array),
      indices: new Uint32Array(plane.index!.array),
      matrix: new Matrix4().toArray(),
    };
    const b = box('small', 0, 2);
    b.matrix = new Matrix4().makeTranslation(0, 0, 1.2).toArray();
    const result = inspectMeshes({ meshes: [a, b], distance: 0.3 });
    expect(result.overlaps).toEqual([]);
    expect(result.solidPairs).toBe(0);
    expect(result.warnings[0].message).toContain('Open scan');
    expect(result.pairs[0].volume).toBeNull();
    expect(result.pairs[0].distance).toBeCloseTo(0.2, 5);
    // The small contact patch is inside a coarse face: none of its original vertices is close.
    expect(
      result.surfaces.find((surface) => surface.id === 'open')!.positions.length,
    ).toBeGreaterThan(9);
    const positions = result.surfaces.find((surface) => surface.id === 'open')!.positions;
    for (let i = 0; i < positions.length; i += 3) {
      expect(Math.abs(positions[i])).toBeLessThan(1.5);
      expect(Math.abs(positions[i + 1])).toBeLessThan(1.5);
    }
  });

  it('rejects invalid distance settings', () => {
    for (const distance of [-1, Infinity, NaN])
      expect(() => inspectMeshes({ meshes: [box('a'), box('b')], distance })).toThrow('distance');
  });
});
