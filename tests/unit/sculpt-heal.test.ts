import {
  BufferGeometry,
  CylinderGeometry,
  Matrix4,
  Mesh,
  PlaneGeometry,
  Raycaster,
  SphereGeometry,
  Vector3,
} from 'three';
import { describe, expect, it } from 'vitest';
import { SculptMesh, type SculptDab } from '../../src/core/sculpt-mesh';
import { softBox } from '../helpers/soft-edges';

const identity = new Matrix4();
const side = 32;
const center = (side * (side + 2)) / 2;
const heal = (overrides: Partial<SculptDab> = {}): SculptDab => ({
  point: new Vector3(),
  normal: new Vector3(0, 0, 1),
  face: side * (side + 1),
  radius: 2,
  strength: 1,
  detail: 0.5,
  minEdge: 0.04,
  brush: 'heal',
  falloff: 'soft',
  ...overrides,
});

function tile(height: (x: number, y: number) => number) {
  const geometry = new PlaneGeometry(8, 8, side, side);
  const p = geometry.getAttribute('position');
  for (let i = 0; i < p.count; i++) p.setZ(i, height(p.getX(i), p.getY(i)));
  geometry.computeVertexNormals();
  return geometry;
}

function pointAt(geometry: BufferGeometry, vertex: number) {
  return new Vector3().fromBufferAttribute(geometry.getAttribute('position'), vertex);
}

describe('Spot heal', () => {
  it.each([-1, 1])(
    'reconstructs a damaged curved patch (sign %i) from the surrounding surface',
    (sign) => {
      const surface = (x: number, y: number) => -(x * x + 1.5 * y * y) / 12;
      const source = tile((x, y) => surface(x, y) + sign * Math.max(0, 0.45 - Math.hypot(x, y)));
      const point = pointAt(source, center);
      const draft = new SculptMesh(source, identity);
      expect(draft.dab(heal({ point }))).toBe(true);
      const result = draft.finish()!;
      expect(Math.abs(pointAt(result, center).z)).toBeLessThan(0.02);
      expect(pointAt(result, center + 3).z).toBeCloseTo(surface(0.75, 0), 2);
      for (let i = 0; i < source.getAttribute('position').count; i++) {
        const original = pointAt(source, i);
        if (original.distanceTo(point) >= 2) expect(pointAt(result, i)).toEqual(original);
      }
      expect(pointAt(source, center)).toEqual(point);
    },
  );

  it.each([-1, 1])('restores a softened edge between two planar flanks (sign %i)', (sign) => {
    const source = tile((x) => sign * (Math.abs(x) < 0.5 ? x * x + 0.25 : Math.abs(x)));
    const point = pointAt(source, center);
    const draft = new SculptMesh(source, identity);
    expect(draft.dab(heal({ point }))).toBe(true);
    const result = draft.finish()!;
    expect(Math.abs(pointAt(result, center).z)).toBeLessThan(0.02);
    expect(pointAt(result, center + 4)).toEqual(pointAt(source, center + 4));
    expect(pointAt(result, center - 4)).toEqual(pointAt(source, center - 4));
  });

  it('removes a narrow groove in rotated, nonuniformly scaled geometry with mask and falloff', () => {
    const source = tile((x) => -Math.max(0, 0.35 - Math.abs(x)));
    const world = new Matrix4()
      .makeRotationY(1.1)
      .scale(new Vector3(1.5, 1, 2))
      .setPosition(9, 4, -1);
    const weights = new Float32Array(source.getAttribute('position').count);
    weights[center] = 0.5;
    weights[center + side + 1] = 1;
    const draft = new SculptMesh(source, world, weights);
    const point = pointAt(source, center).applyMatrix4(world);
    const normal = new Vector3(0, 0, 1).transformDirection(world);
    const dab = heal({ point, normal, strength: 0.8 });
    expect(draft.dab({ ...dab, mirror: dab })).toBe(true);
    const result = draft.finish()!;
    expect(pointAt(result, center).z).toBeCloseTo(-0.35 * 0.6, 3);
    expect(pointAt(result, center + side + 1)).toEqual(pointAt(source, center + side + 1));
    expect(pointAt(result, center - side - 1).z).toBeCloseTo(-0.07, 3);
    expect(pointAt(result, center - 6 * (side + 1)).z).toBeCloseTo(-0.21, 3);
  });

  it('fills a wide dent across the brush center without leaving a sunken ring', () => {
    const source = tile((x, y) => (Math.hypot(x, y) <= 0.75 ? -0.6 : 0));
    const draft = new SculptMesh(source, identity);
    expect(draft.dab(heal({ point: pointAt(source, center) }))).toBe(true);
    const result = draft.finish()!.getAttribute('position');
    for (let i = 0; i < result.count; i++) expect(result.getZ(i)).toBeCloseTo(0, 5);
  });

  it.each(['sphere', 'cylinder'])('heals a dent without raising a ridge on a %s', (shape) => {
    const sphere = shape === 'sphere';
    const source = sphere
      ? new SphereGeometry(3, 128, 64)
      : new CylinderGeometry(3, 3, 6, 128, 64, true, Math.PI / 2);
    const repair = () => {
      const ray = new Raycaster(new Vector3(0.02, 0.02, 5), new Vector3(0, 0, -1));
      const hit = ray.intersectObject(new Mesh(source))[0];
      const draft = new SculptMesh(source, identity);
      draft.dab(
        heal({ radius: 1.25, point: hit.point, normal: hit.face!.normal, face: hit.faceIndex! }),
      );
      return draft.finish();
    };
    expect(repair()).toBeNull();
    const p = source.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i),
        y = p.getY(i),
        z = p.getZ(i);
      if (z < 0) continue;
      const noise = 0.008 * Math.sin(x * 181 + y * 18.33 + z * 117);
      p.setZ(i, z + noise - Math.max(0, 0.25 - Math.hypot(x, y)));
    }
    source.computeVertexNormals();
    const output = repair()!.getAttribute('position');
    let error = 0;
    for (let i = 0; i < output.count; i++) {
      const r = Math.hypot(output.getX(i), sphere ? output.getY(i) : 0, output.getZ(i));
      error = Math.max(error, Math.abs(r - 3));
    }
    expect(error).toBeLessThan(0.015);
  });

  it('leaves a clean, sparse plane unchanged, including its topology', () => {
    const source = new PlaneGeometry(8, 8);
    const draft = new SculptMesh(source, identity);
    expect(draft.dab(heal({ face: 0 }))).toBe(false);
    expect(draft.finish()).toBeNull();
    expect(draft.geometry.index!.count).toBe(6);
  });
});

describe('Spot heal sampling', () => {
  it.each([false, true])(
    'recovers a noisy scanned fillet toward the original corner (indexed %s)',
    (indexed) => {
      const source = softBox([4, 3, 2], 0.6, { step: 0.2, ripple: 0.04, noise: 0.008, indexed });
      const toward = new Vector3(0, -1, -1).normalize();
      for (const x of [-1.3, 0, 1.3]) {
        const ray = new Raycaster(new Vector3(x, 5, 4), toward);
        const hit = ray.intersectObject(new Mesh(source))[0];
        const draft = new SculptMesh(source, identity);
        expect(
          draft.dab(
            heal({
              point: hit.point,
              normal: hit.face!.normal,
              face: hit.faceIndex!,
              radius: 1.25,
            }),
          ),
        ).toBe(true);
        const repaired = ray.intersectObject(new Mesh(draft.finish()!))[0];
        const corner = new Vector3(x, 3, 2);
        expect(repaired.point.distanceTo(corner)).toBeLessThan(hit.point.distanceTo(corner) / 3);
      }
    },
  );
  it('fills a pit supported by just the adjacent triangles of a coarse mesh', () => {
    const source = new PlaneGeometry(4, 4, 2, 2);
    source.getAttribute('position').setZ(4, -0.4);
    source.computeVertexNormals();
    const draft = new SculptMesh(source, identity);
    expect(draft.dab(heal({ face: 6, point: pointAt(source, 4), radius: 1.4 }))).toBe(true);
    expect(Math.abs(pointAt(draft.finish()!, 4).z)).toBeLessThan(0.02);
  });

  it('reads both flanks even when the pointer lands on a steep side of a narrow seam', () => {
    const source = tile((x) => (x === 0 ? -0.6 : 0));
    const draft = new SculptMesh(source, identity);
    const point = new Vector3(0.05, -0.1, -0.48);
    expect(draft.dab(heal({ point, normal: new Vector3(-0.6, 0, 0.25).normalize() }))).toBe(true);
    const result = draft.finish()!;
    expect(Math.abs(pointAt(result, center).z)).toBeLessThan(0.03);
  });

  it('does not erase the shoulder of a sharp edge or change an undamaged curved patch', () => {
    for (const z of [
      (x: number) => -Math.abs(x),
      (x: number) => -0.035 * x * x,
      (x: number) => -0.006 * x * x,
    ]) {
      const source = tile(z);
      const draft = new SculptMesh(source, identity);
      draft.dab(heal());
      const output = draft.finish() ?? source;
      let error = 0;
      for (let i = 0; i < source.getAttribute('position').count; i++)
        error = Math.max(error, pointAt(output, i).distanceTo(pointAt(source, i)));
      expect(error).toBeLessThan(0.002);
    }
  });
});
