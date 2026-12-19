import {
  BufferAttribute,
  BufferGeometry,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Raycaster,
  Vector3,
  type Intersection,
} from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { describe, expect, it } from 'vitest';
import {
  clearSculptIncidence,
  SculptMesh,
  sculptFaceLimit,
  type SculptDab,
} from '../../src/core/sculpt-mesh';

const identity = new Matrix4();
const dab = (point: Vector3, settings: Partial<SculptDab> = {}): SculptDab => ({
  point,
  normal: new Vector3(0, 0, 1),
  face: 0,
  radius: 0.8,
  strength: 1,
  detail: 0.6,
  minEdge: 0.04,
  brush: 'draw',
  falloff: 'soft',
  ...settings,
});

function mesh(positions: number[], corners?: number[]) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(Float32Array.from(positions), 3));
  if (corners) geometry.setIndex(corners);
  geometry.computeVertexNormals();
  return geometry;
}

describe('sculpt mesh', () => {
  it.each([6, 48])('shares the strongest mask across a fan of %i separate corners', (count) => {
    const ring = Array.from({ length: count }, (_, i) => {
      const angle = (i * Math.PI * 2) / count;
      return [3 * Math.cos(angle), 3 * Math.sin(angle), 0];
    });
    const source = mesh(ring.flatMap((v, i) => [0, 0, 0, ...v, ...ring[(i + 1) % count]]));
    const weights = new Float32Array(3 * count);
    weights[3] = 0.25;
    weights[3 * (count - 1)] = 0.5;
    const draft = new SculptMesh(source, identity, weights);
    expect(draft.dab(dab(new Vector3(), { brush: 'mask', strength: 0.25, minEdge: 100 }))).toBe(
      true,
    );
    const mask = draft.getMask();
    expect(draft.dab(dab(new Vector3(), { minEdge: 100 }))).toBe(true);
    const positions = draft.finish()!.getAttribute('position');
    expect(positions.getZ(0)).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      expect(mask.slice(i * 3, i * 3 + 3)).toEqual(new Float32Array([0.75, 0, 0]));
      expect(positions.getZ(i * 3)).toBe(positions.getZ(0));
    }
  });

  it.each([8, 52])('preserves distinct corner normals on a %i-cell unindexed sheet', (side) => {
    const sheet = new PlaneGeometry(12, 12, side, side).toNonIndexed();
    const normals = sheet.getAttribute('normal');
    for (let i = 0; i < normals.count; i++) normals.setXYZ(i, (i % 3) / 5, (i % 7) / 10, 1);
    const indexed = sheet.clone().setIndex(Array.from({ length: normals.count }, (_, i) => i));
    const mask = Float32Array.from({ length: normals.count }, (_, i) => (i % 5) / 8);
    const deform = (source: BufferGeometry) => {
      const draft = new SculptMesh(source, identity, mask);
      expect(
        draft.dab(
          dab(new Vector3(), {
            face: side * side + side,
            radius: 12,
            strength: 0.2,
            minEdge: 100,
          }),
        ),
      ).toBe(true);
      return draft.finish()!;
    };
    const actual = deform(sheet);
    const reference = deform(indexed);
    for (const key of ['position', 'normal']) {
      const bytes = (geometry: BufferGeometry) => {
        const array = geometry.getAttribute(key).array;
        return Buffer.from(array.buffer, array.byteOffset, array.byteLength);
      };
      expect(bytes(actual).equals(bytes(reference)), key).toBe(true);
    }
  });

  it('protects the full footprint of a large mask on a dense surface', () => {
    const segments = 200;
    const source = new PlaneGeometry(100, 100, segments, segments);
    const draft = new SculptMesh(source, identity);
    expect(
      draft.dab(
        dab(new Vector3(), {
          face: 2 * ((segments / 2) * segments + segments / 2),
          radius: 30,
          brush: 'mask',
          falloff: 'hard',
          detail: 0,
        }),
      ),
    ).toBe(true);
    const positions = source.getAttribute('position');
    const weights = draft.getMask();
    for (let i = 0; i < positions.count; i++)
      expect(weights[i]).toBe(Math.hypot(positions.getX(i), positions.getY(i)) < 30 ? 1 : 0);
  });
  it('updates area-weighted normals across a dense draw footprint', () => {
    const source = new PlaneGeometry(20, 20, 80, 80);
    const draft = new SculptMesh(source, identity);
    expect(draft.dab(dab(new Vector3(), { face: 6480, radius: 8, minEdge: 100 }))).toBe(true);
    const output = draft.finish()!;
    const actual = output.getAttribute('normal');
    const reference = output.clone();
    reference.computeVertexNormals();
    const expected = reference.getAttribute('normal');
    const difference = new Vector3();
    const normal = new Vector3();
    let maxError = 0;
    for (let vertex = 0; vertex < actual.count; vertex++) {
      difference
        .fromBufferAttribute(actual, vertex)
        .sub(normal.fromBufferAttribute(expected, vertex));
      maxError = Math.max(maxError, difference.length());
    }
    expect(maxError).toBeLessThan(1e-6);
  });

  it('adds detail under a small dab in a coarse face, keeping original positions and winding', () => {
    const source = mesh([-4, -3, 0, 4, -3, 0, 0, 4, 0], [0, 1, 2]);
    const draft = new SculptMesh(source, identity);
    expect(draft.dab(dab(new Vector3(0.3, 0.4, 0)))).toBe(true);
    const output = draft.finish()!;
    const positions = output.getAttribute('position');
    expect(positions.count).toBeGreaterThan(3);
    expect(Array.from(positions.array.slice(0, 9))).toEqual(
      Array.from(source.getAttribute('position').array),
    );
    expect(
      Array.from({ length: positions.count }, (_, vertex) => positions.getZ(vertex)).some(
        (z) => z > 0,
      ),
    ).toBe(true);
    const meshObject = new Mesh(draft.geometry, new MeshBasicMaterial());
    const caster = new Raycaster(new Vector3(0.3, 0.4, 3), new Vector3(0, 0, -1));
    expect(caster.intersectObject(meshObject)[0]?.point.z).toBeGreaterThan(0);
    expect(source.index?.count).toBe(3);
  });

  it('splits both sides of an unindexed color and normal seam at matching positions', () => {
    const source = mesh([-4, 0, 0, 4, 0, 0, 0, 4, 0, 4, 0, 0, -4, 0, 0, 0, -4, 2]);
    source.setAttribute(
      'color',
      new BufferAttribute(
        Float32Array.from([1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        3,
      ),
    );
    const original = source.getAttribute('color');
    const colors = original.array.slice();
    const draft = new SculptMesh(source, identity);
    expect(draft.geometry.getAttribute('color')).not.toBe(original);
    expect(draft.geometry.getAttribute('color').array).toBe(original.array);
    expect(draft.dab(dab(new Vector3(0, 0, 0), { brush: 'mask' }))).toBe(true);
    expect(draft.geometry.getAttribute('color').array).not.toBe(original.array);
    expect(original.array).toEqual(colors);
    const output = draft.finish()!;
    const pos = output.getAttribute('position');
    const color = output.getAttribute('color');
    const normal = output.getAttribute('normal');
    const midpoint = [...Array(pos.count).keys()].filter(
      (v) => pos.getX(v) === 0 && pos.getY(v) === 0,
    );
    expect(midpoint).toHaveLength(2);
    expect(color.getX(midpoint[0])).not.toBe(color.getX(midpoint[1]));
    expect(normal.getY(midpoint[0])).not.toBe(normal.getY(midpoint[1]));
    expect(draft.getMask()[midpoint[0]]).toBe(draft.getMask()[midpoint[1]]);
    expect(output.getAttribute('sculptMask')).toBeUndefined();
  });

  it('keeps protection and pending topology unchanged when a sculpt dab has no effect', () => {
    const source = mesh([-4, -3, 0, 4, -3, 0, 0, 4, 0]);
    const draft = new SculptMesh(source, identity, new Float32Array([1, 1, 1]));
    expect(draft.dab(dab(new Vector3(0, 0, 0)))).toBe(false);
    expect(draft.finish()).toBeNull();
    expect(draft.getMask()).toEqual(new Float32Array([1, 1, 1]));
    expect(draft.geometry.drawRange.count).toBe(3);
  });

  it('protects points proportionally and applies overlapping symmetry once in world units', () => {
    const source = mesh([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]);
    const transform = new Matrix4().makeScale(2, 3, 5).setPosition(4, 8, 1);
    const point = new Vector3(4, 8, 1);
    const settings = { minEdge: 100, mirror: { point, normal: new Vector3(0, 0, 1), face: 0 } };
    const direct = new SculptMesh(source, transform);
    const masked = new SculptMesh(source, transform, new Float32Array([0.5, 0, 0]));
    direct.dab(dab(point, { minEdge: 100 }));
    masked.dab(dab(point, settings));
    expect(masked.finish()!.getAttribute('position').getZ(0)).toBeCloseTo(
      direct.finish()!.getAttribute('position').getZ(0) / 2,
    );
  });

  it('ignores a nearby disconnected shell', () => {
    const source = mesh([
      -2, -2, 0, 2, -2, 0, 0, 2, 0, -2, -2, -0.000001, 2, -2, -0.000001, 0, 2, -0.000001,
    ]);
    const draft = new SculptMesh(source, identity);
    expect(draft.dab(dab(new Vector3(0, 0, 0)))).toBe(true);
    const output = draft.finish()!;
    const corners = output.getIndex()!;
    expect([corners.getX(3), corners.getX(4), corners.getX(5)]).toEqual([3, 4, 5]);
  });

  it('keeps a third face at a seam out of the opposite pair', () => {
    const source = mesh(
      [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1],
      [0, 1, 2, 1, 0, 3, 1, 0, 4],
    ).toNonIndexed();
    const draft = new SculptMesh(source, identity);
    expect(draft.dab(dab(new Vector3(), { radius: 2, minEdge: 100 }))).toBe(true);
    const positions = draft.finish()!.getAttribute('position');
    expect(positions.getZ(0)).toBeGreaterThan(0);
    expect(positions.getZ(4)).toBe(0);
    expect(positions.getZ(7)).toBe(0);
  });

  it('preserves folded indices without bridging a collapsed seam', () => {
    const corners = [0, 1, 2, 0, 1, 1, 4, 3, 4];
    const source = mesh([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0], corners);
    const draft = new SculptMesh(source, identity);
    draft.prepare();
    expect(Array.from(draft.geometry.index!.array)).toEqual(corners);
    expect(draft.dab(dab(new Vector3(), { brush: 'mask', minEdge: 100 }))).toBe(true);
    expect(draft.getMask()).toEqual(new Float32Array([1, 0, 0, 0, 0]));
  });

  it('counts a repeated edge on one collapsed face only once', () => {
    const source = mesh([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2, 1, 0, 1]).toNonIndexed();
    const draft = new SculptMesh(source, identity);
    expect(draft.dab(dab(new Vector3(), { brush: 'mask', minEdge: 100 }))).toBe(true);
    expect(draft.getMask()).toEqual(new Float32Array([1, 0, 0, 0, 0, 0]));
  });

  it.each([false, true])(
    'keeps separate shells independent at a coincident corner (indexed: %s)',
    (indexed) => {
      const source = mesh(
        [0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 0, -2, 0, 0, 0, -2, 0],
        indexed ? [0, 1, 2, 3, 4, 5] : undefined,
      );
      const draft = new SculptMesh(source, identity);
      expect(draft.dab(dab(new Vector3(), { minEdge: 100 }))).toBe(true);
      const positions = draft.finish()!.getAttribute('position');
      expect(positions.getZ(0)).toBeGreaterThan(0);
      expect(positions.getZ(3)).toBe(0);
    },
  );

  it.each(['draw', 'mask'] as const)(
    'isolates a shared indexed corner during a %s dab',
    (brush) => {
      const source = mesh([0, 0, 0, 2, 0, 0, 0, 2, 0, -2, 0, 0, 0, -2, 0], [0, 1, 2, 0, 3, 4]);
      source.addGroup(0, 3, 0);
      source.addGroup(3, 3, 1);
      source.setAttribute(
        'color',
        new BufferAttribute(Uint8Array.from([127, 0, 0, 0, 0]), 1, true),
      );
      const draft = new SculptMesh(source, identity, Float32Array.from([0.25, 0, 0, 0, 0]));
      expect(draft.dab(dab(new Vector3(), { brush, minEdge: 100 }))).toBe(true);
      const output = draft.finish()!;
      const first = output.index!.getX(0);
      const second = output.index!.getX(3);
      expect(first).not.toBe(second);
      expect(output.groups).toEqual(source.groups);
      expect(output.getAttribute('color').array[second]).toBe(127);
      expect(output.getAttribute('position').getZ(second)).toBe(0);
      expect(draft.getMask()[second]).toBe(0.25);
      if (brush === 'draw') expect(output.getAttribute('position').getZ(first)).toBeGreaterThan(0);
      else expect(draft.getMask()[first]).toBe(1);
      expect(Array.from(source.index!.array)).toEqual([0, 1, 2, 0, 3, 4]);
    },
  );

  it('reuses source ray acceleration and picks live triangle positions after splits', () => {
    const source = mesh([-4, -3, 0, 4, -3, 0, 0, 4, 0], [0, 1, 2]);
    source.boundsTree = new MeshBVH(source, { indirect: true, targetLeafSize: 1 });
    const draft = new SculptMesh(source, identity);
    const point = new Vector3(0.3, 0.4, 0);
    draft.dab(dab(point));
    const object = new Mesh(draft.geometry, new MeshBasicMaterial());
    const caster = new Raycaster(point.clone().setZ(3), new Vector3(0, 0, -1));
    caster.firstHitOnly = true;
    const hits: Intersection[] = [];
    draft.raycast(caster, object, hits);
    expect(hits).toHaveLength(1);
    expect(hits[0].point.z).toBeGreaterThan(0);
    expect(hits[0].faceIndex).toBeLessThan(object.geometry.drawRange.count / 3);
    expect(hits[0].point.z).toBeCloseTo(caster.intersectObject(object)[0].point.z);
  });

  it('refits an immutable committed picking tree after deformation without subdivision', () => {
    const source = mesh([0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 5, 0, 6, 5, 0, 5, 6, 0], [0, 1, 2, 3, 4, 5]);
    source.boundsTree = new MeshBVH(source, { indirect: true, targetLeafSize: 1 });
    const point = new Vector3(0, 0, 0);
    const draft = new SculptMesh(source, identity);
    expect(draft.dab(dab(point, { minEdge: 100 }))).toBe(true);
    const output = draft.finish()!;
    const ray = new Raycaster(new Vector3(0.05, 0.05, 1), new Vector3(0, 0, -1)).ray;
    expect((output.boundsTree as MeshBVH).raycastFirst(ray)?.point.z).toBeGreaterThan(0);
    expect((source.boundsTree as MeshBVH).raycastFirst(ray)?.point.z).toBe(0);
    expect(output.index?.count).toBe(6);
  });

  it('keeps the original grab weights across a long drag and after refinement', () => {
    const source = mesh([-4, -3, 0, 4, -3, 0, 0, 4, 0], [0, 1, 2]);
    const draft = new SculptMesh(source, identity);
    const point = new Vector3(0.3, 0.4, 0);
    const grab = dab(point, { brush: 'grab', grab: new Vector3(1.5, 0, 0) });
    expect(draft.dab(grab)).toBe(true);
    const first = draft.finish()!.getAttribute('position');
    expect(draft.dab(grab)).toBe(true);
    const second = draft.finish()!.getAttribute('position');
    expect(second.count).toBe(first.count);
    expect(second.array).not.toEqual(first.array);
  });

  it('softens, erases, inverts, and clears mask values without committing dense geometry', () => {
    const source = mesh([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]);
    const draft = new SculptMesh(source, identity, new Float32Array([1, 0, 0]));
    const settings = dab(new Vector3(), { brush: 'mask', minEdge: 100, strength: 0.25 });
    expect(draft.dab({ ...settings, softenMask: true })).toBe(true);
    expect(draft.getMask()).toEqual(new Float32Array([0.75, 0, 0]));
    expect(draft.dab({ ...settings, inverted: true })).toBe(true);
    expect(draft.getMask()).toEqual(new Float32Array([0.5, 0, 0]));
    expect(draft.invertMask()).toBe(true);
    expect(draft.getMask()).toEqual(new Float32Array([0.5, 1, 1]));
    expect(draft.clearMask()).toBe(true);
    expect(draft.getMask()).toEqual(new Float32Array(3));
    expect(draft.finish()).toBeNull();
  });

  it.each([
    { faces: [0, 1, 3], mean: 0.5 },
    { faces: [1, 0, 3], mean: (1 + 0.5 + 0.25) / 3 },
    { faces: [1, 0, 3, 1, 0, 4], mean: (0.5 + 0.25 + 0.125) / 3 },
    { faces: [1, 0, 0], mean: 0.5 },
  ])('softens a mask only along valid edges with neighbors $faces', ({ faces, mean }) => {
    const source = mesh([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0, 0, -1, 1], [0, 1, 2, ...faces]);
    const draft = new SculptMesh(source, identity, Float32Array.of(0, 1, 0.5, 0.25, 0.125));
    draft.dab(dab(new Vector3(), { brush: 'mask', minEdge: 100, softenMask: true }));
    expect(draft.getMask()[0]).toBe(Math.fround(mean));
  });

  it('keeps visiting vertices as the brush crosses the mesh on a long stroke', () => {
    const source = mesh([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]);
    const draft = new SculptMesh(source, identity);
    for (let i = 0; i < 300; i++) {
      const point = new Vector3(i % 2, 0, 0);
      draft.dab(dab(point, { brush: 'mask', minEdge: 100, strength: 1 / 256 }));
    }
    expect(draft.getMask()).toEqual(Float32Array.of(150 / 256, 150 / 256, 0));
  });

  it('can refine and sculpt a previously subdivided mask commit', () => {
    const source = mesh([-4, -3, 0, 4, -3, 0, 0, 4, 0], [0, 1, 2]);
    const paint = new SculptMesh(source, identity);
    expect(paint.dab(dab(new Vector3(0.3, 0.4, 0), { brush: 'mask', strength: 0.4 }))).toBe(true);
    const painted = paint.finish()!;
    const next = new SculptMesh(painted, identity, paint.getMask());
    const point = new Vector3(0.3, 0.4, 0);
    const object = new Mesh(next.geometry, new MeshBasicMaterial());
    const caster = new Raycaster(point.clone().setZ(3), new Vector3(0, 0, -1));
    const hit = caster.intersectObject(object)[0];
    expect(next.dab(dab(point, { face: hit.faceIndex!, detail: 1 }))).toBe(true);
    expect(next.finish()!.index!.count).toBeGreaterThanOrEqual(painted.index!.count);
    expect(paint.getMask()).toHaveLength(painted.getAttribute('position').count);
  });

  it('pinches Crease and Ridge in opposite depth directions and inverts each brush', () => {
    const source = mesh([0, 0, 0, 0.5, 0, 0, 0, 0.5, 0], [0, 1, 2]);
    const settings = dab(new Vector3(), {
      pinch: 1,
      tangent: new Vector3(0, 1, 0),
      minEdge: 100,
    });
    const positions = (brush: 'crease' | 'ridge', inverted = false) => {
      const draft = new SculptMesh(source, identity);
      expect(draft.dab({ ...settings, brush, inverted })).toBe(true);
      return draft.finish()!.getAttribute('position');
    };

    const groove = positions('crease');
    const ridge = positions('ridge');
    expect(groove.getX(1)).toBeLessThan(0.5);
    expect(ridge.getX(1)).toBe(groove.getX(1));
    expect(groove.getZ(0)).toBeLessThan(0);
    expect(ridge.getZ(0)).toBe(-groove.getZ(0));
    expect(ridge.array).toEqual(positions('crease', true).array);
    expect(groove.array).toEqual(positions('ridge', true).array);
  });

  it('builds clay toward a surface plane and inflates using an individual vertex normal', () => {
    const source = mesh([0, 0, 0, 0.5, 0, 0, 0, 0.5, 0, -0.5, 0, 0.5], [0, 1, 2, 0, 2, 3]);
    const clay = new SculptMesh(source, identity);
    const inflate = new SculptMesh(source, identity);
    const settings = dab(new Vector3(), { minEdge: 100 });
    expect(clay.dab({ ...settings, brush: 'clay' })).toBe(true);
    expect(inflate.dab({ ...settings, brush: 'inflate' })).toBe(true);
    const buildup = clay.finish()!.getAttribute('position');
    const inflated = inflate.finish()!.getAttribute('position');
    expect(buildup.getZ(0)).toBeGreaterThan(0);
    expect(buildup.getX(0)).toBe(0);
    expect(inflated.getX(0)).toBeGreaterThan(0);
    expect(inflated.getZ(0)).toBeGreaterThan(0);
  });

  it('limits refinement work per dab', () => {
    const source = mesh([-20, -20, 0, 20, -20, 0, 0, 20, 0], [0, 1, 2]);
    const draft = new SculptMesh(source, identity);
    const changed = draft.dab(
      dab(new Vector3(), {
        brush: 'mask',
        radius: 5,
        detail: 1,
        minEdge: 0.01,
      }),
    );
    expect(changed).toBe(true);
    expect(draft.geometry.index!.count / 3).toBeLessThanOrEqual(1 + 2 * 192);
  });

  it('keeps adding detail to a small mesh across committed strokes', () => {
    const positions: number[] = [];
    const faces: number[] = [];
    for (let i = 0; i < 60; i++) {
      const x = i * 100;
      positions.push(x - 20, -20, 0, x + 20, -20, 0, x, 20, 0);
      faces.push(i * 3, i * 3 + 1, i * 3 + 2);
    }
    let source = mesh(positions, faces);
    for (let i = 0; i < 60; i++) {
      const draft = new SculptMesh(source, identity);
      draft.dab(
        dab(new Vector3(i * 100, 0, 0), {
          brush: 'mask',
          face: i,
          radius: 5,
          detail: 1,
          minEdge: 0.01,
        }),
      );
      expect(draft.detailLimited).toBe(false);
      source = draft.finish()!;
    }
    // Each stroke splits 192 edges of its own triangle, and every split adds a face.
    expect(source.index!.count / 3).toBeGreaterThanOrEqual(60 + 60 * 192);
  });

  it('sculpts the same mesh with or without the previous stroke kept in memory', () => {
    const caster = new Raycaster(new Vector3(), new Vector3(0, 0, -1));
    caster.firstHitOnly = true;
    const material = new MeshBasicMaterial();
    const brushes = ['draw', 'smooth', 'inflate', 'crease'] as const;
    const sculpt = (remember: boolean) => {
      let source: BufferGeometry = new PlaneGeometry(20, 20, 6, 6);
      for (let stroke = 0; stroke < 8; stroke++) {
        if (!remember) clearSculptIncidence();
        const draft = new SculptMesh(source, identity);
        const object = new Mesh(draft.geometry, material);
        // Strokes cross at the middle, so later ones work on triangles that earlier ones split.
        const angle = (stroke * Math.PI) / 8;
        for (let step = -4; step <= 4; step++) {
          caster.ray.origin.set(Math.cos(angle) * step * 1.5, Math.sin(angle) * step * 1.5, 5);
          const hits: Intersection[] = [];
          draft.raycast(caster, object, hits);
          draft.dab(
            dab(hits[0].point, {
              normal: hits[0].face!.normal,
              face: hits[0].faceIndex!,
              brush: brushes[stroke % brushes.length],
              radius: 2,
              strength: 0.3,
              detail: 0.7,
            }),
          );
        }
        source = draft.finish()!;
      }
      return source;
    };
    const remembered = sculpt(true);
    const rebuilt = sculpt(false);
    expect(remembered.index!.count / 3).toBeGreaterThan(1000);
    expect(remembered.index!.array).toEqual(rebuilt.index!.array);
    expect(remembered.getAttribute('position').array).toEqual(
      rebuilt.getAttribute('position').array,
    );
    expect(remembered.getAttribute('normal').array).toEqual(rebuilt.getAttribute('normal').array);
  });

  it('stops adding detail at the face limit and keeps brushing', () => {
    // A ribbon of 0.01 mm quads, two across, that is four triangles short of the limit.
    const rows = sculptFaceLimit / 4 - 1;
    const source = new PlaneGeometry(0.02, rows * 0.01, 2, rows);
    const draft = new SculptMesh(source, identity);
    const changed = draft.dab(
      dab(new Vector3(0.002, 0.002, 0), {
        face: 2 * (((rows - 1) / 2) * 2 + 1),
        radius: 0.02,
        detail: 1,
        minEdge: 0.0001,
      }),
    );
    const faces = draft.geometry.index!.count / 3;
    expect(changed).toBe(true);
    expect(draft.detailLimited).toBe(true);
    expect(faces).toBeGreaterThan(sculptFaceLimit - 4);
    expect(faces).toBeLessThanOrEqual(sculptFaceLimit);
  }, 30_000);
});
