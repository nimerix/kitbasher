import { describe, expect, it, vi } from 'vitest';
import { BoxGeometry, PlaneGeometry, Quaternion, Vector3 } from 'three';
import { ExtendedTriangle } from 'three-mesh-bvh';
import { partMatrix, vec } from '../../src/core/geometry';
import { nearestSnap, projectSnap, snapPath } from '../../src/core/snapping';
import { parseScene, readSceneFile, sceneFileBlob } from '../../src/core/scene-file';
import { applyPatch, diffScenes } from '../../src/core/sync';
import { serializeScene } from '../helpers/legacy-scene';
import type { Part, SceneDocument, SnapGuide, Vec3 } from '../../src/core/types';

const point = (id: string, point: Vec3): SnapGuide => ({ id, kind: 'point', point });
function part(id: string, snaps: SnapGuide[] = []): Part {
  return {
    id,
    name: id,
    geometry: new BoxGeometry(2, 2, 2),
    position: [0, 0, 0],
    quaternion: [0, 0, 0, 1],
    scale: [1, 1, 1],
    color: '#aaaaaa',
    visible: true,
    locked: false,
    source: 'test',
    snaps,
  };
}

const line: SnapGuide = {
  id: 'line',
  kind: 'line',
  points: [
    [-1, 0, 1],
    [1, 0, 1],
  ],
};
const curve: SnapGuide = {
  id: 'curve',
  kind: 'curve',
  points: [
    [-1, 0, 1],
    [0, 1, 1],
    [1, 0, 1],
  ],
};
const area: SnapGuide = { id: 'paint', kind: 'area', faces: [0] };

describe('model snap geometry', () => {
  const corner: Vec3 = [1, 1, 0];
  const targets: (SnapGuide | null)[] = [
    point('corner', corner),
    {
      id: 'edge',
      kind: 'line',
      points: [
        [1, 1, -1],
        [1, 1, 1],
      ],
    },
    { id: 'bend', kind: 'curve', points: [[0, 0, -1], corner, [0, 0, 1]] },
    { id: 'patch', kind: 'area', faces: [0, 1, 4, 5] },
    null,
  ];
  it.each(targets)('catches a short pass grazing %j between two out-of-range samples', (guide) => {
    const target = part('target', guide ? [guide] : []);
    const source = part('source', [point('tip', [0, 0, 0])]);
    // A 0.72 mm drag across a box corner. The samples are 1.016 mm away, the middle 0.95 mm.
    const sample = (along: number, gap: number): Part => ({
      ...source,
      position: [1 + (gap + along) / Math.SQRT2, 1 + (gap - along) / Math.SQRT2, 0],
    });
    const pass = (gap: number, continuous: boolean) =>
      nearestSnap(sample(0.36, gap), [target], 1, !guide, undefined, {
        from: sample(-0.36, gap),
        continuous,
      });
    expect(pass(0.95, false)).toBeNull();
    expect(pass(1.01, true)).toBeNull();
    const hit = pass(0.95, true);
    expect(hit?.guide).toBe(guide);
    expect(hit?.point.distanceTo(vec(corner))).toBeLessThan(1e-8);
  });

  it('rules out a full mesh sweep when moving directly away from or towards a plane', () => {
    const target = { ...part('target'), geometry: new PlaneGeometry(10, 10, 40, 40) };
    const source = part('source', [point('tip', [0, 0, 0])]);
    const at = (z: number): Part => ({ ...source, position: [0, 0, z] });
    const pass = (from: number, to: number) =>
      nearestSnap(at(to), [target], 20, true, undefined, { from: at(from), continuous: true });
    const triangles = vi.spyOn(ExtendedTriangle.prototype, 'closestPointToSegment');
    try {
      expect(pass(0.02, 0.27)).toBeNull();
      expect(pass(0.27, 0.02)?.point.toArray()).toEqual([0, 0, 0]);
      expect(triangles).not.toHaveBeenCalled();
    } finally {
      triangles.mockRestore();
    }
  });

  it('keeps the entry face when a short pass ends exactly on the opposite face', () => {
    const target = part('target');
    const source = part('source', [point('tip', [0, 0, 0])]);
    const hit = nearestSnap({ ...source, position: [0, 0, -1] }, [target], 5, true, undefined, {
      from: { ...source, position: [0, 0, 1.02] },
      continuous: true,
    });
    expect(hit?.point.toArray()).toEqual([0, 0, 1]);
  });

  it.each([
    [-3, 2],
    [-4, 3],
  ])('keeps the first equally close contact along a box edge at y = %i', (y, z) => {
    const target = { ...part('target'), geometry: new BoxGeometry(2, 2, 2, 3, 3, 3) };
    const source = part('source', [point('tip', [0, 0, 0])]);
    const hit = nearestSnap({ ...source, position: [-4, y, 0] }, [target], 20, true, undefined, {
      from: { ...source, position: [-4, y, z] },
      continuous: true,
    });
    expect(hit?.point.toArray()).toEqual([-1, -1, 1]);
  });

  it.each(['surface', 'painted area'])(
    'catches the first %s on a drag parallel to two faces',
    (kind) => {
      const surface = kind === 'surface';
      const box = (id: string, position: Vec3): Part => ({
        ...part(id, surface ? [] : [{ id: `${id}-top`, kind: 'area', faces: [4, 5] }]),
        position,
      });
      const first = box('first', [0, -1.28, 0]);
      const second = box('second', [0.2, -1.2, 0]);
      const source = part('source', [point('tip', [0, 0, 0])]);
      const at = (x: number): Part => ({ ...source, position: [x, 0.45, 0] });
      // The first top face plus its 0.73 mm gap rounds just below the drag height.
      const hit = nearestSnap(at(-0.65), [first, second], 1, surface, undefined, {
        from: at(-1.35),
        continuous: true,
      });
      expect(hit?.part.id).toBe(first.id);
      expect(hit?.point.toArray()).toEqual([-1, -0.28, 0]);
    },
  );

  it.each([
    ['surface', 1, 'X', 59, 0],
    ['painted area', 1, 'X', 59, 0],
    ['surface', 6, 'Z', 5, 0],
    ['painted area', 6, 'Z', 5, 0],
    ['painted area', 1, 'Z', 48, 10000],
  ] as const)(
    'keeps the first %s at subdivision level %i with %s rotation of %i degrees and offset %i',
    (kind, n, axis, degrees, shift) => {
      // The pin moves parallel to both plates. Only the orientation in world space changes.
      const direction = axis === 'X' ? new Vector3(1, 0, 0) : new Vector3(0, 0, 1);
      const q = new Quaternion().setFromAxisAngle(direction, (2 * Math.PI * degrees) / 360);
      const origin = new Vector3(shift, -shift, shift);
      const at = (x: number, y: number) => new Vector3(x, y, 0).applyQuaternion(q).add(origin);
      const surface = kind === 'surface';
      const faces = Array.from({ length: 2 * n * n }, (_, i) => 4 * n * n + i);
      const plate = (id: string, x: number, y: number, height: number): Part => ({
        ...part(id, surface ? [] : [{ id: id + '-top', kind: 'area', faces }]),
        geometry: new BoxGeometry(2, 2, 2, n, n, n),
        scale: [1, height, 1],
        position: at(x, y).toArray(),
        quaternion: q.toArray(),
      });
      const plates = [plate('first', 0, -1.28, 1), plate('second', 0.2, -0.21, 0.01)];
      const source = part('pin', [point('tip', [0, -1, 0])]);
      const pin = (travel: number, drop: number): Part => ({
        ...source,
        scale: [0.01, 0.01, 0.01],
        position: at(-1.35 + travel, 0.46 - drop).toArray(),
        quaternion: q.toArray(),
      });
      const pass = (range: number, drop = 0, travel = 0.7, start = 0) =>
        nearestSnap(pin(start + travel, drop), plates, range, surface, undefined, {
          from: pin(start, 0),
          continuous: true,
        });
      // The pin may stop above the plates or travel beyond both in a single sample.
      for (const travel of [0.7, 3.75]) {
        const hit = pass(1, 0, travel);
        expect(hit?.part.id).toBe('first');
        expect(hit?.point.distanceTo(at(-1, -0.28))).toBeLessThan(1e-10);
      }
      // Starting over both faces and maintaining the same gap is not an approach.
      expect(pass(1, 0, 0.7, 0.95)).toBeNull();
      // A genuinely closer endpoint or a smaller range must still change the winner.
      expect(pass(1, 0.00001)?.part.id).toBe('second');
      expect(pass(0.73 - 5e-11)?.part.id).toBe('second');
      expect(pass(0.65 - 5e-11)).toBeNull();
    },
  );

  it.each([
    [
      [-1.5, 1, -3],
      [-1.5, 0, 2],
      [-1, 0.6, -1],
    ],
    [
      [1.5, 2.5, -1.5],
      [1.5, -2, 4],
      [1, 1, 1 / 3],
    ],
  ] as [Vec3, Vec3, Vec3][])(
    'uses the entry edge of a subdivided face from %j',
    (from, to, expected) => {
      const target = { ...part('target'), geometry: new BoxGeometry(2, 2, 2, 3, 3, 3) };
      const source = part('source', [point('tip', [0, 0, 0])]);
      const hit = nearestSnap({ ...source, position: to }, [target], 20, true, undefined, {
        from: { ...source, position: from },
        continuous: true,
      });
      expect(hit?.point.distanceTo(vec(expected))).toBeLessThan(1e-10);
    },
  );

  it('chooses the closest pair of points in world millimeters and skips hidden or excluded parts', () => {
    const source = part('source', [point('far', [0, -1, 0]), point('tip', [1, 0, 0])]);
    source.scale = [-2, 1, 1];
    source.quaternion = new Quaternion()
      .setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2)
      .toArray();
    const target = part('target', [point('low', [0, -1, 0]), point('near', [0, 1, 0])]);
    target.position = [0, -3.25, 0];
    target.locked = true;
    const hidden = { ...target, id: 'hidden', visible: false, position: [0, -3, 0] as Vec3 };
    const ignored = { ...hidden, id: 'other', visible: true };
    const find = (range: number) =>
      nearestSnap(source, [source, hidden, ignored, target], range, false, new Set(['other']));
    expect(find(0.24)).toBeNull();
    const hit = find(0.25)!;
    expect(hit.source.id).toBe('tip');
    expect(hit.part).toBe(target);
    expect(hit.guide?.id).toBe('near');
    expect(hit.point.toArray()).toEqual([0, -2.25, 0]);
  });

  it('limits a line to its endpoints and tests the interior after nonuniform scaling', () => {
    const target = part('wall');
    target.scale = [2, -1, 1];
    const diagonal: SnapGuide = {
      ...line,
      points: [
        [0, 0, 1],
        [1, 1, 1],
      ],
    };
    expect(projectSnap(target, diagonal, vec([1, 0, 1]))!.toArray()).toEqual([0.8, -0.4, 1]);
    expect(projectSnap(target, line, vec([12, 5, 1]))!.toArray()).toEqual([2, 0, 1]);
    expect(projectSnap(target, line, vec([12, 5, 1]), 1)).toBeNull();
  });

  it('snaps to the smooth path drawn through the picks, including between samples', () => {
    const target = part('wall');
    const path = snapPath(curve);
    expect(path[0].toArray()).toEqual([-1, 0, 1]);
    expect(path.at(-1)!.toArray()).toEqual([1, 0, 1]);
    const i = Math.floor(path.length / 4);
    const halfway = path[i].clone().lerp(path[i + 1], 0.5);
    expect(halfway.y).toBeGreaterThan(1 + halfway.x);
    const hit = projectSnap(target, curve, halfway.clone().add(vec([0, 0, 0.1])), 0.11)!;
    expect(hit.distanceTo(halfway)).toBeLessThan(1e-8);
    expect(projectSnap(target, curve, vec([0, 1, 1]))!.distanceTo(vec([0, 1, 1]))).toBeLessThan(
      1e-8,
    );
  });

  it('only accepts painted triangles, even if the nearer face is unpainted', () => {
    const wall = part('wall', [area]);
    wall.geometry = new PlaneGeometry(2, 2);
    wall.scale = [-2, 1, 1];
    const p = vec([-1, -0.5, 0.2]);
    expect(projectSnap(wall, area, p, 0.3)).toBeNull();
    const edge = projectSnap(wall, area, p)!;
    expect(edge.x).toBeCloseTo(-0.6, 8);
    expect(edge.y).toBeCloseTo(0.3, 8);
    expect(edge.z).toBe(0);
    expect(projectSnap(wall, null, p, 0.3)!.toArray()).toEqual([-1, -0.5, 0]);
    const source = part('tip', [point('p', p.toArray())]);
    expect(nearestSnap(source, [wall], 0.3, false)).toBeNull();
    expect(nearestSnap(source, [wall], 0.3, true)?.guide).toBeNull();
    expect(nearestSnap(source, [wall], 1, true)?.guide).toBe(area);
  });

  it('prefers a marked point over a path or generic face in reach', () => {
    const source = part('tip', [point('p', [0, 0, 1])]);
    const target = part('wall', [line, point('socket', [0.25, 0, 1])]);
    expect(nearestSnap(source, [target], 1, true)?.guide?.id).toBe('socket');
    expect(nearestSnap(source, [target], 0.1, true)?.guide).toBe(line);
    expect(nearestSnap(part('empty', [line]), [target], 2, true)).toBeNull();
  });

  it('evaluates the actual transformed mesh, including mirrors and rotation', () => {
    const wall = part('wall');
    wall.scale = [0.5, -2, 4];
    wall.position = [1, 3, -5];
    wall.quaternion = new Quaternion().setFromAxisAngle(vec([0, 1, 0]), 1.2).toArray();
    const p = vec([1.2, 0.3, 0.1]).applyMatrix4(partMatrix(wall));
    const closest = vec([1, 0.3, 0.1]).applyMatrix4(partMatrix(wall));
    expect(projectSnap(wall, null, p, 0.09)).toBeNull();
    expect(projectSnap(wall, null, p, 0.11)!.distanceTo(closest)).toBeLessThan(1e-8);
  });
});

describe('snap guide storage', () => {
  const scene: SceneDocument = {
    name: 'Snaps',
    parts: [part('a', [line, curve, area, point('p', [1, 0, 0])])],
    joints: [],
  };
  it('round trips all guide kinds and includes them in shared undo and redo', async () => {
    const before = { ...scene, parts: [part('a')] };
    before.parts[0].geometry = scene.parts[0].geometry;
    const changes = diffScenes(before, scene);
    expect(applyPatch(scene, changes, 'undo').scene.parts[0].snaps).toEqual([]);
    expect(applyPatch(before, changes, 'redo').scene.parts[0].snaps).toEqual(scene.parts[0].snaps);
    const restored = await readSceneFile(await sceneFileBlob(scene));
    expect(restored.parts[0].snaps).toEqual(scene.parts[0].snaps);
    expect(projectSnap(restored.parts[0], area, vec([2, 0, 0]))!.x).toBe(1);
  });
  it('rejects invalid guides before they reach the renderer', () => {
    for (const snaps of [
      {},
      [null],
      [line, line],
      [{ ...line, id: '' }],
      [{ ...line, kind: 'unknown' }],
      [{ ...line, points: [[0, 0, 0]] }],
      [
        {
          ...line,
          points: [
            [0, 0, 0],
            [0, 0, 0],
          ],
        },
      ],
      [{ ...curve, points: line.points }],
      [point('p', [NaN, 0, 0])],
      ...[[], [-1], [1.5], [12], [1, 1]].map((faces) => [{ ...area, faces }]),
    ]) {
      const file = serializeScene(scene);
      Object.assign(file.parts[0], { snaps });
      expect(() => parseScene(file)).toThrow(/snap/i);
    }
  });
});
