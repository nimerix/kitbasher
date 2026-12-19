import { describe, expect, it } from 'vitest';
import { BufferGeometry, Float32BufferAttribute, PlaneGeometry } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ExtendedTriangle } from 'three-mesh-bvh';
import { cleanSurface } from '../../src/core/refine-clean';
import { reconstructionDefaults } from '../../src/core/refine-clean-settings';
import { foldedFanTest } from '../../src/core/refine-folds';
import { sharedNormalAxes, weldedCorner, type RefineMesh } from '../../src/core/refine-mesh';
import { modelOf } from '../helpers/refine';

function foldedPatch(extra?: PlaneGeometry, secondX = 0.2) {
  const geometry = new PlaneGeometry(12, 12, 12, 12);
  const position = geometry.getAttribute('position');
  position.setXYZ(84, 1.8, 0.1, 0.4);
  position.setXYZ(85, secondX, 0.1, 0.45);
  return modelOf(extra ? mergeGeometries([geometry, extra]) : geometry);
}

const settings = {
  smooth: 0,
  sharpen: 0,
  depth: 0,
  square: 0,
  size: null,
  repairFolds: true,
  triangles: null,
};

function crossings(mesh: RefineMesh) {
  const faces = Array.from({ length: mesh.triangleCount }, (_, t) => {
    const face = new ExtendedTriangle();
    const vertices = ([0, 1, 2] as const).map((i) => weldedCorner(mesh, t, i));
    [face.a, face.b, face.c].forEach((p, i) => p.fromArray(mesh.position, vertices[i] * 3));
    return { face, vertices };
  });
  const pairs: number[][] = [];
  for (const [i, a] of faces.entries())
    for (let j = 0; j < i; j++) {
      const b = faces[j];
      if (!a.vertices.some((v) => b.vertices.includes(v)) && a.face.intersectsTriangle(b.face))
        pairs.push([i, j]);
    }
  return pairs;
}

describe('local scan folds', () => {
  it('only skips fans safely inside the 120 degree fold threshold', () => {
    for (const angle of [50, 59.999, 60.001, 85]) {
      const c = Math.cos((angle * Math.PI) / 180),
        s = Math.sin((angle * Math.PI) / 180);
      const geometry = new BufferGeometry();
      geometry.setAttribute(
        'position',
        new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, c, s, 0, -c, s], 3),
      );
      geometry.setIndex([0, 1, 2, 1, 0, 3]);
      const { mesh, topology } = modelOf(geometry);
      const v = mesh.weldOf[0];
      for (const flipped of [true, false]) {
        mesh.flipped = flipped;
        expect(foldedFanTest(mesh, topology)(v)).toBe(angle > 60);
        expect(Boolean(sharedNormalAxes(mesh)[v])).toBe(angle === 50);
      }
      for (const scale of [0, 1e-75, 1e80, Infinity]) {
        const position = mesh.position.map((x) => x * scale);
        expect(sharedNormalAxes({ ...mesh, position })[v]).toBe(0);
      }
    }
  });

  it('untangles a folded patch without changing vertices away from its crossings', () => {
    const { mesh, topology, step, noise } = foldedPatch();
    const before = mesh.position.slice();
    const pairs = crossings(mesh);
    expect(pairs).toHaveLength(5);
    const crossed = new Set(
      pairs.flatMap((pair) =>
        pair.flatMap((t) => [0, 1, 2].map((k) => mesh.weldOf[mesh.corners[3 * t + k]])),
      ),
    );
    const result = cleanSurface(mesh, topology, noise, step, settings);
    const position = mesh.position.slice();
    result.moved.forEach((v, i) => {
      expect(crossed.has(v)).toBe(true);
      position.set(result.position.subarray(3 * i, 3 * i + 3), 3 * v);
    });
    expect(crossings({ ...mesh, position })).toHaveLength(0);
    expect(result.repaired).toBe(5);
    expect(result.triangles).toHaveLength(0);
    expect(mesh.position).toEqual(before);
  });
  it('leaves an intersecting surface on a different sheet alone', () => {
    const sheet = new PlaneGeometry(5, 5, 5, 5).rotateY(Math.PI / 2).translate(0.37, 0.2, 0);
    const { mesh, topology, step, noise } = foldedPatch(sheet);
    expect(crossings(mesh).length).toBeGreaterThan(5);
    expect(cleanSurface(mesh, topology, noise, step, settings).moved).toHaveLength(0);
  });
  it('relaxes two contacting folds only when a short path joins them along the sheet', () => {
    for (const gap of [6, 7]) {
      const geometry = new PlaneGeometry(14, 14, 14, 14);
      const p = geometry.getAttribute('position');
      p.setXYZ(109, 0.6, 0.1, 0.6);
      p.setXYZ(109 + gap, -0.6, -0.2, 0.5);
      const { mesh, topology, step, noise } = modelOf(geometry);
      const count = crossings(mesh).length;
      expect(count).toBeGreaterThan(0);
      const result = cleanSurface(mesh, topology, noise, step, settings);
      if (gap === 7) {
        expect(result.moved).toHaveLength(0);
        continue;
      }
      expect(result.repaired).toBe(count);
      const position = mesh.position.slice();
      result.moved.forEach((v, i) => {
        const next = result.position.subarray(3 * i, 3 * i + 3);
        const delta = next.map((x, k) => x - mesh.position[3 * v + k]);
        expect(Math.hypot(...delta)).toBeLessThanOrEqual(1.5 * step + 1e-10);
        position.set(next, 3 * v);
      });
      expect(crossings({ ...mesh, position })).toHaveLength(0);
    }
  });
  it('finishes a deeper fold within the same total displacement limit', () => {
    const { mesh, topology, step, noise } = foldedPatch(undefined, -0.5);
    const result = cleanSurface(mesh, topology, noise, step, settings);
    const position = mesh.position.slice();
    expect(result.repaired).toBeGreaterThan(0);
    result.moved.forEach((v, i) => {
      const j = v * 3;
      position.set(result.position.subarray(i * 3, i * 3 + 3), j);
      const delta = [0, 1, 2].map((k) => position[j + k] - mesh.position[j + k]);
      expect(Math.hypot(...delta)).toBeLessThanOrEqual(1.5 * step);
    });
    expect(crossings({ ...mesh, position })).toHaveLength(0);
  });
  it('respects the paint boundary and protected creases', () => {
    const { mesh, topology, step, noise } = foldedPatch();
    const paint = Uint32Array.of(131, 132, 135, 154, 155, 158);
    expect(
      cleanSurface(mesh, topology, noise, step, { ...settings, triangles: paint }).moved,
    ).toHaveLength(0);
    const all = Uint32Array.from({ length: mesh.triangleCount }, (_, t) => t);
    const protect = { ...reconstructionDefaults, strength: 0, outside: 0.5 };
    const run = (triangles: Uint32Array) =>
      cleanSurface(mesh, topology, noise, step, {
        ...settings,
        reconstruction: protect,
        triangles,
      });
    expect(run(all).moved).toHaveLength(0);
    expect(run(paint).repaired).toBe(0);
    expect(run(Uint32Array.of(0, 1)).repaired).toBe(5);
    const excluding = (excluded: Uint32Array) =>
      cleanSurface(mesh, topology, noise, step, {
        ...settings,
        reconstruction: reconstructionDefaults,
        excluded,
      });
    expect(excluding(paint).repaired).toBe(0);
    expect(excluding(Uint32Array.of(0, 1)).repaired).toBe(5);
    expect(
      cleanSurface(mesh, topology, noise, step, { ...settings, triangles: all }).repaired,
    ).toBe(5);
    mesh.crease[mesh.weldOf[84]] = 1;
    expect(cleanSurface(mesh, topology, noise, step, settings).moved).toHaveLength(0);
  });
});
