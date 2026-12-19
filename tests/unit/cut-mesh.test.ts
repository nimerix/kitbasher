import { afterEach, describe, expect, it, vi } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import {
  BoxGeometry,
  BufferAttribute,
  type BufferGeometry,
  Euler,
  Matrix4,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import Module from 'manifold-3d';
import {
  cutFrame,
  defaultPlane,
  keyOutline,
  type CutKeys,
  type CutPlane,
  type CutPoint,
} from '../../src/core/cut';
import { CutMesh, CutSource } from '../../src/core/cut-mesh';
import { export3mf, exportStl } from '../../src/core/files';
import { binaryGeometry, partMatrix } from '../../src/core/geometry';
import { solidVolume } from '../../src/core/inspection';
import { assertClosed } from '../../src/core/merge';
import { hasClosedEdges } from '../../src/core/mesh-topology';
import { createSample } from '../../src/core/sample';
import type { Part } from '../../src/core/types';

const api = await Module();
api.setup();
const part = (geometry: BufferGeometry = new BoxGeometry(20, 20, 20)): Part => ({
  id: 'model',
  name: 'Model',
  source: 'model.stl',
  geometry,
  color: '#c7c8cc',
  quaternion: [0, 0, 0, 1],
  position: [0, 0, 0],
  scale: [1, 1, 1],
  visible: true,
  locked: false,
});
const keys: CutKeys = {
  centers: [[0, 0]],
  profile: 'D',
  diameter: 4,
  depth: 3,
  clearance: 0.2,
  reverse: false,
};
const cuts: CutMesh[] = [];
function prepare(p: Part, plane: CutPlane = defaultPlane) {
  const frame = cutFrame(p, plane);
  const cut = new CutMesh(api, binaryGeometry(p.geometry), frame.localToCut.toArray());
  cuts.push(cut);
  return cut;
}
afterEach(() => {
  cuts.splice(0).forEach((cut) => cut.dispose());
});
function area(points: CutPoint[]) {
  return points.reduce((sum, [x, y], i) => {
    const [u, v] = points[(i + 1) % points.length];
    return sum + (x * v - y * u) / 2;
  }, 0);
}

describe('model cutting', () => {
  it('keeps the original solid intact through a missed plane and several keyed cuts', () => {
    const geometry = new BoxGeometry(20, 20, 20).toNonIndexed();
    geometry.setAttribute('color', geometry.attributes.normal.clone());
    const source = new CutSource(api, binaryGeometry(geometry));
    try {
      expect(
        () => new CutMesh(api, source, new Matrix4().makeTranslation(0, 0, 300).toArray()),
      ).toThrow('plane');
      for (const offset of [-2, 0, 3]) {
        const matrix = new Matrix4().makeTranslation(0, 0, offset).toArray();
        const reused = new CutMesh(api, source, matrix);
        const fresh = new CutMesh(api, binaryGeometry(geometry), matrix);
        try {
          expect(reused.face).toEqual(fresh.face);
          const expected = fresh.preview(keys);
          const actual = reused.preview(keys);
          expect(actual.map(binaryGeometry)).toEqual(expected.map(binaryGeometry));
          [...actual, ...expected].forEach((piece) => piece.dispose());
        } finally {
          reused.dispose();
          fresh.dispose();
        }
      }
    } finally {
      source.dispose();
    }
  });

  it.each(['X', 'Y', 'Z'] as const)(
    'cuts STL triangle soup on %s and caps both sides without moving the part',
    (axis) => {
      const original = part(new BoxGeometry(20, 20, 20).translate(43, -10, 25).toNonIndexed());
      const source = original.geometry.attributes.position.array.slice();
      const cut = prepare(original, { ...defaultPlane, axis, offset: 2 });
      expect(cut.face).toHaveLength(1);
      expect(area(cut.face[0])).toBeCloseTo(400, 4);
      const [a, b] = cut.preview();
      expect(solidVolume(a)).toBeCloseTo(4800, 3);
      expect(solidVolume(b)).toBeCloseTo(3200, 3);
      for (const geometry of [a, b]) assertClosed(part(geometry));
      expect(original.geometry.attributes.position.array).toEqual(source);
    },
  );

  it.each([false, true])(
    'builds a matched D key with space along the flat, curved walls and tip (reverse %s)',
    (reverse) => {
      const cut = prepare(part());
      const options = { ...keys, reverse };
      const pieces = cut.preview(options);
      const [peg, socket] = reverse ? [pieces[1], pieces[0]] : pieces;
      for (const geometry of pieces) assertClosed(part(geometry));
      const pin = keyOutline(keys),
        hole = keyOutline(keys, keys.clearance);
      for (const [i, [x, y]] of pin.entries()) {
        const [u, v] = pin[(i + 1) % pin.length];
        const [a, b] = hole[i];
        expect(((a - x) * (v - y) - (b - y) * (u - x)) / Math.hypot(u - x, v - y)).toBeCloseTo(
          0.2,
          6,
        );
      }
      expect(area(pin)).toBeLessThan(Math.PI * 4);
      expect(solidVolume(peg)).toBeCloseTo(4000 + area(pin) * 3, 3);
      expect(solidVolume(socket)).toBeCloseTo(4000 - area(hole) * 3.2, 3);
      expect(reverse ? peg.boundingBox!.min.y : peg.boundingBox!.max.y).toBeCloseTo(
        reverse ? -3 : 3,
      );
      const blank = cut.preview();
      expect(blank.map(solidVolume)).toEqual([4000, 4000]);
    },
  );

  it('places several keys in world mm through an oblique, mirrored, nonuniformly scaled model', () => {
    const p = part(new BoxGeometry(32, 30, 30).translate(6, -7, 10));
    p.scale = [-1.5, 0.75, 2];
    p.quaternion = new Quaternion().setFromEuler(new Euler(0.2, 0.45, -0.1)).toArray();
    p.position = [110, 15, -27];
    const plane: CutPlane = { axis: 'X', pitch: 32, yaw: -27, offset: 1.5 };
    const options: CutKeys = {
      ...keys,
      profile: 'round',
      centers: [
        [-5, 2],
        [5, -1],
      ],
    };
    const cut = prepare(p, plane);
    const pieces = cut.preview(options);
    const frame = cutFrame(p, plane);
    const center = p.geometry.boundingBox!.getCenter(new Vector3()).applyMatrix4(partMatrix(p));
    const volumes = pieces.map((geometry) => {
      assertClosed(part(geometry));
      const stl = new STLLoader().parse(exportStl([{ ...p, geometry }]));
      assertClosed(part(stl));
      return solidVolume(stl);
    });
    expect(volumes[0] + volumes[1]).toBeCloseTo(
      32 * 30 * 30 * 1.5 * 0.75 * 2 -
        2 * (area(keyOutline(options, 0.2)) * 3.2 - area(keyOutline(options)) * 3),
      1,
    );
    for (const [i, piece] of pieces.entries()) {
      const positions = piece.attributes.position;
      const points = Array.from({ length: positions.count }, (_, index) =>
        new Vector3()
          .fromBufferAttribute(positions, index)
          .applyMatrix4(partMatrix(p))
          .sub(center)
          .applyQuaternion(frame.rotation.clone().invert()),
      );
      for (const [x, y] of options.centers) {
        const rim = points.filter(
          (pt) =>
            Math.abs(pt.z - plane.offset - (i ? 3.2 : 3)) < 0.0001 &&
            Math.hypot(pt.x - x, pt.y - y) < 3,
        );
        expect(rim.length).toBeGreaterThan(45);
        for (const pt of rim) expect(Math.hypot(pt.x - x, pt.y - y)).toBeCloseTo(i ? 2.2 : 2, 3);
      }
    }
  });

  it('consumes a prepared pair once and discards it for any change to the keys or section', () => {
    const cut = prepare(part());
    const changed = vi.fn();
    const input = structuredClone(keys);
    cut.preparePreview(input);
    input.centers[0][0] = 2;
    const pieces = cut.preview(keys, changed);
    expect(changed).not.toHaveBeenCalled();
    for (const piece of pieces) assertClosed(part(piece));
    cut.preview(keys, changed);
    expect(changed).toHaveBeenCalled();
    for (const patch of [
      { profile: 'round' as const },
      { diameter: 3 },
      { depth: 4 },
      { clearance: 0.1 },
      { reverse: true },
      { centers: [] },
      { centers: [[1, 0]] as CutPoint[] },
      { centers: [[0, 1]] as CutPoint[] },
    ]) {
      cut.preparePreview(keys);
      changed.mockClear();
      const adjusted = cut.preview({ ...keys, ...patch }, changed);
      expect(changed).toHaveBeenCalled();
      adjusted.forEach((piece) => piece.dispose());
    }
    cut.preparePreview(keys);
    expect(() => cut.preview({ ...keys, section: 0 })).toThrow(/section/);
    cut.preparePreview(keys);
    expect(() => cut.preview({ ...keys, depth: 40 })).toThrow(/break through/);
  });

  it('checks full sockets and spacing, including after invalid previews', () => {
    const cut = prepare(part());
    for (const options of [{ diameter: 0 }, { depth: NaN }, { clearance: -1 }])
      expect(() => cut.preview({ ...keys, ...options })).toThrow(/positive/);
    expect(() => cut.preview({ ...keys, depth: 9.85 })).toThrow(/break through/);
    expect(() => cut.preview({ ...keys, centers: [[8, 0]] })).toThrow(/break through/);
    expect(() =>
      cut.preview({
        ...keys,
        centers: [
          [0, 0],
          [4.3, 0],
        ],
      }),
    ).toThrow(/overlaps/);
    expect(() =>
      cut.preview({
        ...keys,
        centers: [
          [0, 0],
          [5, 0],
        ],
      }),
    ).not.toThrow();
    const curved = prepare(part(new SphereGeometry(10, 64, 48)));
    expect(() => curved.preview({ ...keys, depth: 6, centers: [[6, 0]] })).toThrow(/break through/);
    expect(() => curved.preview({ ...keys, depth: 6, centers: [[4, 0]] })).not.toThrow();
  });

  it('reuses a dense surface but checks a void off the socket axis and the curved outer wall', () => {
    const outer = new SphereGeometry(20, 100, 50);
    const voidShell = new SphereGeometry(0.3, 12, 8).translate(1.5, 2, 0);
    voidShell.index!.array.reverse();
    const cut = prepare(part(mergeGeometries([outer, voidShell])!));
    // Transforms return the underlying WASM class, one level below the JS wrapper.
    const prototype = Object.getPrototypeOf(api.Manifold.prototype);
    const read = vi.spyOn(prototype, 'getMesh64');
    const winding = vi.spyOn(prototype, 'windingNumber');
    try {
      for (const x of [-7, 7]) {
        const pieces = cut.preview({ ...keys, centers: [[x, 0]] });
        for (const geometry of pieces) assertClosed(part(geometry));
      }
      expect(winding).toHaveBeenCalledTimes(2);
      expect(read).toHaveBeenCalledTimes(1);
      expect(() => cut.preview(keys)).toThrow(/break through/);
      expect(() => cut.preview({ ...keys, centers: [[18, 0]] })).toThrow(/break through/);
      expect(() => cut.preview({ ...keys, centers: [[30, 0]] })).toThrow(/break through/);
      expect(() => cut.preview({ ...keys, reverse: true })).not.toThrow();
    } finally {
      read.mockRestore();
      winding.mockRestore();
    }
  });

  it('keeps both cut faces on a connected loop and checks the fit through insertion', () => {
    const loop = part(new TorusGeometry(8, 3, 36, 80));
    const cut = prepare(loop);
    expect(cut.face).toHaveLength(2);
    // A ring would still be attached at the other cut, so neither
    // cross-section can be detached independently.
    expect(cut.sections).toHaveLength(0);
    const sides = cut.preview({
      ...keys,
      centers: [
        [-8, 0],
        [8, 0],
      ],
      diameter: 2,
      depth: 2,
    });
    const [a, b] = sides.map((geometry) => {
      assertClosed(part(geometry));
      const mesh = new api.Mesh({
        numProp: 3,
        vertProperties: binaryGeometry(geometry).positions,
        triVerts: new Uint32Array(geometry.index!.array),
      });
      return new api.Manifold(mesh.merge());
    });
    const overlap = (shift: number, separation: number) => {
      const moved = b.translate([shift, separation, 0]);
      const collision = a.intersect(moved);
      try {
        return collision.volume();
      } finally {
        collision.delete();
        moved.delete();
      }
    };
    try {
      for (const separation of [2, 1.5, 1, 0.5, 0]) {
        expect(overlap(0, separation)).toBeCloseTo(0, 5);
        expect(overlap(0.15, separation)).toBeCloseTo(0, 5);
      }
      expect(overlap(0.3, 0)).toBeGreaterThan(0);
    } finally {
      a.delete();
      b.delete();
    }
  });

  it('preserves a hollow shell and refuses a key in the cavity', () => {
    const outer = new BoxGeometry(30, 30, 30);
    const inner = new BoxGeometry(10, 10, 10);
    inner.index!.array.reverse();
    const cut = prepare(part(mergeGeometries([outer, inner])!));
    expect(cut.face.length).toBe(2);
    expect(cut.sections).toHaveLength(0);
    expect(cut.face.map(area).reduce((a, b) => a + b)).toBeCloseTo(800, 3);
    expect(() => cut.preview(keys)).toThrow(/break through/);
    const pieces = cut.preview({ ...keys, centers: [[9, 0]], clearance: 0 });
    for (const geometry of pieces) assertClosed(part(geometry));
    expect(solidVolume(pieces[0]) + solidVolume(pieces[1])).toBeCloseTo(26000, 3);
  });

  it.each([false, true])(
    'detaches one keyed leg without splitting the other (inverted %s)',
    (inverted) => {
      const body = mergeGeometries([
        new BoxGeometry(6, 16, 6).translate(-7, -2, 0),
        new BoxGeometry(6, 16, 6).translate(7, -2, 0),
        new BoxGeometry(20, 6, 6).translate(0, 7, 0),
      ])!;
      if (inverted) body.rotateZ(Math.PI);
      const cut = prepare(part(body));
      const side = inverted ? 1 : 0;
      expect(cut.sections.map((s) => s.side)).toEqual([side, side]);
      for (const section of [0, 1]) {
        const x = section ? 7 : -7;
        const options = { ...keys, section, reverse: inverted };
        expect(() => cut.preview({ ...options, centers: [[-x, 0]] })).toThrow(/selected section/);
        const pieces = cut.preview({ ...options, centers: [[x, 0]] });
        for (const geometry of pieces) assertClosed(part(geometry));
        expect(solidVolume(pieces[side])).toBeCloseTo(360 + area(keyOutline(keys)) * 3, 3);
        expect(solidVolume(pieces[1 - side])).toBeCloseTo(
          1368 - area(keyOutline(keys, 0.2)) * 3.2,
          3,
        );
        expect(pieces[side].boundingBox!.min.x).toBeCloseTo(x - 3);
        // The other leg is still joined to the body and can be cut later.
        const next = prepare(part(pieces[1 - side]));
        expect(next.face).toHaveLength(1);
      }
      expect(solidVolume(cut.preview()[side])).toBeCloseTo(720, 3);
    },
  );

  it('ignores a coplanar shelf where the plane merely touches a part', () => {
    const bodies = mergeGeometries([
      new BoxGeometry(6, 10, 6).translate(-7, 0, 0),
      new BoxGeometry(6, 5, 6).translate(7, 2.5, 0),
    ])!;
    const cut = prepare(part(bodies), { ...defaultPlane, axis: 'Y' });
    expect(cut.face).toHaveLength(1);
    expect(area(cut.face[0])).toBeCloseTo(36);
    expect(cut.sections).toHaveLength(0);
  });

  it('fuses overlapping positive shells and keeps black paint distinct from new faces', () => {
    const g = mergeGeometries([
      new BoxGeometry(10, 10, 10),
      new BoxGeometry(10, 10, 10).translate(5, 0, 0),
    ])!;
    g.setAttribute(
      'color',
      new BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3),
    );
    const cut = prepare(part(g));
    const sides = cut.preview();
    for (const geometry of sides) {
      assertClosed(part(geometry));
      expect(solidVolume(geometry)).toBeCloseTo(750, 4);
      expect(new Set(geometry.attributes.color.array)).toEqual(new Set([0, 1]));
    }
  });

  it('makes the sample suit cuttable without open seams', () => {
    const suit = createSample().parts.find((p) => p.id === 'torso')!;
    const cut = prepare(suit);
    const pieces = cut.preview(keys);
    for (const geometry of pieces) assertClosed({ ...suit, geometry });
  });

  it('can cut a keyed piece again', () => {
    const cut = prepare(part());
    const [a] = cut.preview(keys);
    const next = prepare(part(a), { ...defaultPlane, axis: 'X', offset: 5 });
    const [b, c] = next.preview({ ...keys, depth: 1, centers: [[0, -2]] });
    for (const geometry of [b, c]) assertClosed(part(geometry));
  });

  it('shares the cut rim and socket vertices within each printable 3MF object', () => {
    const parts = prepare(part())
      .preview(keys)
      .map((g, i) => ({ ...part(g), id: String(i) }));
    const zip = export3mf({ name: 'Keyed body', parts, joints: [] }, parts);
    const xml = strFromU8(unzipSync(zip)['3D/3dmodel.model']);
    const objects = [...xml.matchAll(/<mesh>(.*?)<\/mesh>/g)];
    expect(objects).toHaveLength(2);
    for (const [i, [, mesh]] of objects.entries()) {
      const positions = [...mesh.matchAll(/<vertex x="(.*?)" y="(.*?)" z="(.*?)"\/>/g)].map((m) =>
        m.slice(1).map(Number),
      );
      const indices = [...mesh.matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"\/>/g)].flatMap(
        (m) => m.slice(1).map(Number),
      );
      expect(hasClosedEdges(indices, positions.length)).toBe(true);
      const source = parts[i].geometry;
      expect(indices).toHaveLength(source.index!.count);
      for (const [j, index] of indices.entries()) {
        const point = new Vector3().fromBufferAttribute(
          source.attributes.position,
          source.index!.getX(j),
        );
        expect(positions[index]).toEqual(point.toArray().map((n) => n || 0));
      }
    }
  });

  it('rejects open inputs, missed cuts, tangent planes and gaps between solids', () => {
    expect(() => prepare(part(new PlaneGeometry(20, 20)))).toThrow(/closed/);
    for (const offset of [-20, -10, 10, 20])
      expect(() => prepare(part(), { ...defaultPlane, offset })).toThrow(/plane/);
    const disjoint = mergeGeometries([
      new BoxGeometry(10, 10, 10),
      new BoxGeometry(10, 10, 10).translate(0, 20, 0),
    ])!;
    expect(() => prepare(part(disjoint))).toThrow(/plane/);
    expect(
      () => new CutMesh(api, binaryGeometry(disjoint), new Matrix4().makeScale(1, 0, 2).toArray()),
    ).toThrow(/scale/);
  });
});
