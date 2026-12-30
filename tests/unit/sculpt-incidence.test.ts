import { Matrix4, Mesh, PlaneGeometry, Raycaster, Vector3, type BufferGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { buildCornerIncidence, updateCornerIncidence } from '../../src/core/sculpt-incidence';
import { clearSculptIncidence, SculptMesh } from '../../src/core/sculpt-mesh';

describe('sculpt corner lists', () => {
  it('preserves untouched ranges and repeated seam corners across face changes and appends', () => {
    const count = 1536;
    const weldOf = Uint32Array.from({ length: count + 4 }, (_, i) => i);
    // Two render vertices share a weld. Some triangles visit it twice.
    weldOf[1] = 0;
    weldOf[800] = 0;
    const original = Uint32Array.from({ length: count }, (_, i) => i);
    const previous = buildCornerIncidence(weldOf, count, original);
    const corners = new Uint32Array(count + 6);
    corners.set(original);
    corners.set([0, count, 1], 0);
    corners.set([count + 3, 0, count], 768);
    corners.set([count, 1, count + 3, 0, count - 1, 1], count);
    const changes = new Map<number, Set<number>>();
    for (const weld of [count + 3, 768, 769, 770, count, count - 1, 2, 0])
      changes.set(weld, new Set());
    // Edits encounter the same triangles in a different order than a rebuild.
    for (let i = corners.length - 1; i >= 0; i--)
      changes.get(weldOf[corners[i]])?.add(Math.floor(i / 3));
    const actual = updateCornerIncidence(weldOf, count + 4, corners, previous, changes);
    expect(actual).toEqual(buildCornerIncidence(weldOf, count + 4, corners));
    expect(previous).toEqual(buildCornerIncidence(weldOf, count, original));
  });

  it.each([true, false])('matches a fresh rebuild across local strokes (indexed %s)', (indexed) => {
    const sculpt = (reuse: boolean) => {
      const sheet = new PlaneGeometry(16, 16, 80, 80);
      let source: BufferGeometry = indexed ? sheet : sheet.toNonIndexed();
      const ray = new Raycaster(new Vector3(), new Vector3(0, 0, -1));
      for (const [x, y, brush] of [
        [-0.06, 0.03, 'draw'],
        [0.04, -0.05, 'inflate'],
        [-0.03, 0.04, 'smooth'],
      ] as const) {
        if (!reuse) clearSculptIncidence();
        const draft = new SculptMesh(source, new Matrix4());
        ray.ray.origin.set(x, y, 1);
        const hit = ray.intersectObject(new Mesh(draft.geometry))[0];
        expect(
          draft.dab({
            point: hit.point,
            normal: hit.face!.normal,
            face: hit.faceIndex!,
            brush,
            radius: 0.3,
            strength: 0.4,
            detail: 0.5,
            minEdge: 0.075,
            falloff: 'soft',
          }),
        ).toBe(true);
        source = draft.finish()!;
      }
      return source;
    };
    const actual = sculpt(true);
    const fresh = sculpt(false);
    expect(actual.index!.count).toBeGreaterThan(80 * 80 * 6);
    for (const key of ['position', 'normal', 'uv']) {
      const expected = Buffer.from(fresh.attributes[key].array.buffer);
      expect(Buffer.from(actual.attributes[key].array.buffer).equals(expected), key).toBe(true);
    }
    expect(
      Buffer.from(actual.index!.array.buffer).equals(Buffer.from(fresh.index!.array.buffer)),
    ).toBe(true);
  });
});
