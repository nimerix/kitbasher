import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Matrix4,
  Mesh,
  PlaneGeometry,
  Ray,
  Raycaster,
  Vector3,
} from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { cutAlongField } from '../../src/core/refine-cut';
import {
  buildRefineMesh,
  buildTopology,
  cloneRefineMesh,
  moveVertex,
  type RefineMesh,
  writeRefinedGeometry,
} from '../../src/core/refine-mesh';
import { patchRefinedGeometry, patchRefinedVertices } from '../../src/core/refine-preview';
import { wideFan } from '../helpers/refine';

const identity = new Matrix4();

/** The node buffers of a tree, for comparing two trees' bounds. */
const nodes = (tree: MeshBVH) =>
  MeshBVH.serialize(tree, { cloneBuffers: true }).roots.map((root) => new Float32Array(root));

/** Whether a box or sphere holds every vertex of `geometry`. */
const holds = (box: Pick<Box3, 'containsPoint'>, geometry: BufferGeometry) => {
  const position = geometry.getAttribute('position');
  const point = new Vector3();
  for (let i = 0; i < position.count; i++)
    if (!box.containsPoint(point.fromBufferAttribute(position, i))) return false;
  return true;
};

function grid(segments: number) {
  const source = new PlaneGeometry(8, 8, segments, segments).toNonIndexed();
  const mesh = buildRefineMesh(source, identity);
  const topology = buildTopology(mesh);
  const preview = writeRefinedGeometry(source, identity, mesh);
  preview.boundsTree = new MeshBVH(preview, { indirect: true, targetLeafSize: 10 });
  // Refitted once, so its bounds are as tight as a refit leaves them.
  preview.boundsTree.refit();
  return { source, mesh, topology, preview };
}

/** Moves the welded vertices `vertices` up by `lift`, in place. */
const lift = (mesh: RefineMesh, vertices: number[], by: number) => {
  for (const v of vertices)
    moveVertex(
      mesh,
      v,
      mesh.position[v * 3],
      mesh.position[v * 3 + 1],
      mesh.position[v * 3 + 2] + by,
    );
};

describe('exact corner picks', () => {
  const hits = (preview: BufferGeometry, x: number, y: number) => {
    const ray = new Raycaster(new Vector3(x, y, 2), new Vector3(0, 0, -1));
    return ray.intersectObject(new Mesh(preview)).length > 0;
  };

  it.each(['initial write', 'whole-surface refill'])(
    'keeps the corner pickable after the %s',
    (stage) => {
      // The furthest corners are exactly 26 squared units from the centre. Squaring sqrt(26)
      // rounds down, so a downward ray through a corner can miss the sphere.
      const source = new PlaneGeometry(2, 10, 16, 16).toNonIndexed();
      const mesh = buildRefineMesh(source, identity);
      const preview = writeRefinedGeometry(source, identity, mesh);
      if (stage === 'whole-surface refill') {
        const next = cloneRefineMesh(mesh, false);
        lift(
          next,
          Array.from({ length: mesh.weldedCount }, (_, v) => v),
          0.25,
        );
        expect(
          patchRefinedGeometry(preview, source, identity, mesh, next, buildTopology(mesh)),
        ).toBe(true);
      }
      expect(hits(preview, 1, 5)).toBe(true);
      expect(holds(preview.boundingSphere!, preview)).toBe(true);
    },
  );

  it.each([
    [0, -2.75, 2.75], // Growth can leave the moved point outside.
    [2, 3, 3], // Shifting the centre can exclude the opposite, untouched corner.
  ])('keeps both ends of the diagonal pickable after moving corner %i', (corner, x, y) => {
    const source = new PlaneGeometry(2, 2).toNonIndexed();
    const mesh = buildRefineMesh(source, identity);
    const preview = writeRefinedGeometry(source, identity, mesh);
    const next = cloneRefineMesh(mesh, false);
    const v = mesh.weldOf[corner];
    moveVertex(next, v, x, y, 0);
    expect(
      patchRefinedVertices(preview, source, identity, mesh, next, buildTopology(mesh), [v]),
    ).toBe(true);
    expect(hits(preview, x, y)).toBe(true);
    expect(hits(preview, -mesh.position[3 * v], -mesh.position[3 * v + 1])).toBe(true);
    expect(holds(preview.boundingSphere!, preview)).toBe(true);
  });
});

describe('whole-surface preview changes', () => {
  it.each([true, false])(
    'updates arrays and picking in place through undo, indexed %s',
    (indexed) => {
      const plane = new PlaneGeometry(8, 8, 48, 48);
      const source = indexed ? plane : plane.toNonIndexed();
      const mesh = buildRefineMesh(source, identity);
      const topology = buildTopology(mesh);
      const preview = writeRefinedGeometry(source, identity, mesh);
      const tree = new MeshBVH(preview, { indirect: true });
      preview.boundsTree = tree;
      const { position, normal } = preview.attributes;
      const next = cloneRefineMesh(mesh, false);
      for (let v = 0; v < mesh.weldedCount; v++) if (v % 3) lift(next, [v], Math.sin(v) * 0.3);
      for (const [before, after] of [
        [mesh, next],
        [next, mesh],
      ]) {
        expect(patchRefinedGeometry(preview, source, identity, before, after, topology)).toBe(true);
        const fresh = writeRefinedGeometry(source, identity, after, topology);
        expect(preview.attributes.position).toBe(position);
        expect(preview.attributes.normal).toBe(normal);
        for (const name of ['position', 'normal'])
          expect(
            isDeepStrictEqual(preview.attributes[name].array, fresh.attributes[name].array),
          ).toBe(true);
        expect(preview.boundingBox).toEqual(fresh.boundingBox);
        expect(preview.boundingSphere).toEqual(fresh.boundingSphere);
        const patched = nodes(tree);
        tree.refit();
        expect(isDeepStrictEqual(patched, nodes(tree))).toBe(true);
      }
    },
  );

  it('leaves the preview intact when a new crease requires extra indexed vertices', () => {
    const source = new PlaneGeometry(8, 8, 24, 24);
    const mesh = buildRefineMesh(source, identity);
    const topology = buildTopology(mesh);
    const preview = writeRefinedGeometry(source, identity, mesh);
    const next = cloneRefineMesh(mesh, false);
    for (let v = 0; v < mesh.weldedCount; v++) {
      lift(next, [v], 0.1);
      if (mesh.position[v * 3 + 1] === 0) next.crease[v] = 1;
    }
    const changed = writeRefinedGeometry(source, identity, next, topology);
    expect(changed.attributes.position.count).toBeGreaterThan(source.attributes.position.count);
    expect(patchRefinedGeometry(preview, source, identity, mesh, next, topology)).toBe(false);
    expect(preview.attributes.position.array).toEqual(source.attributes.position.array);
    expect(preview.attributes.normal.array).toEqual(source.attributes.normal.array);
    expect(preview.index!.array).toEqual(Uint32Array.from(source.index!.array));
  });
});

describe('patchRefinedVertices', () => {
  it.each([false, true])('checks the output layout when smoothing a cut, indexed %s', (indexed) => {
    const plane = new PlaneGeometry(2, 2);
    const source = indexed ? plane : plane.toNonIndexed();
    const mesh = buildRefineMesh(source, identity);
    const vertices = Uint32Array.from({ length: mesh.weldedCount }, (_, v) => v);
    const { chain } = cutAlongField(
      mesh,
      buildTopology(mesh),
      vertices,
      Float32Array.from(vertices, (v) => mesh.position[3 * v]),
      (x, y, z, out) => {
        out.set([x, y, z + 0.3]);
      },
    );
    const topology = buildTopology(mesh);
    const preview = writeRefinedGeometry(source, identity, mesh, topology);
    const original = preview.clone();
    const next = cloneRefineMesh(mesh, false);
    // Only the middle flag changes. The fans at both ends of the ridge change too.
    const middle = chain.find((v) => mesh.position[3 * v + 1] === 0)!;
    next.crease[middle] = 0;
    const fresh = writeRefinedGeometry(source, identity, next, topology);
    expect(fresh.attributes.normal.array).not.toEqual(original.attributes.normal.array);
    expect(preview.attributes.position.count).toBe(indexed ? 10 : 18);
    expect(fresh.attributes.position.count).toBe(indexed ? 7 : 18);
    expect(patchRefinedVertices(preview, source, identity, mesh, next, topology, [middle])).toBe(
      !indexed,
    );
    if (indexed) {
      expect(preview.index!.array).toEqual(original.index!.array);
      for (const name of ['position', 'normal']) {
        expect(preview.attributes[name].array).toEqual(original.attributes[name].array);
        expect((preview.attributes[name] as BufferAttribute).updateRanges).toEqual([]);
      }
    } else {
      expect(preview.attributes.normal.array).toEqual(fresh.attributes.normal.array);
      expect(patchRefinedGeometry(preview, source, identity, next, mesh, topology)).toBe(true);
      expect(preview.attributes.normal.array).toEqual(original.attributes.normal.array);
    }
  });

  it('keeps separate normals where disconnected faces share only the moved point', () => {
    const source = new BufferGeometry();
    source.setAttribute(
      'position',
      new BufferAttribute(
        new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, -1, 0, 0, 0, 1]),
        3,
      ),
    );
    source.computeVertexNormals();
    const mesh = buildRefineMesh(source, identity);
    const topology = buildTopology(mesh);
    const preview = writeRefinedGeometry(source, identity, mesh);
    const next = cloneRefineMesh(mesh, false);
    lift(next, [0], 0.25);
    expect(patchRefinedVertices(preview, source, identity, mesh, next, topology, [0])).toBe(true);
    const fresh = writeRefinedGeometry(source, identity, next, topology);
    expect(preview.attributes.normal.getX(0)).not.toBe(preview.attributes.normal.getX(3));
    expect(preview.attributes.normal.array).toEqual(fresh.attributes.normal.array);
  });

  it.each([false, true])(
    'matches fresh normals for large then small fans through undo, indexed %s',
    (indexed) => {
      const fan = wideFan(37);
      const source = indexed ? fan : fan.toNonIndexed();
      // Preserve the writer's float32 rounding even with wider normal storage.
      source.setAttribute(
        'normal',
        new BufferAttribute(new Float64Array(source.attributes.normal.array), 3),
      );
      const matrix = new Matrix4().makeRotationX(0.4).scale(new Vector3(-2, 0.5, 3));
      const mesh = buildRefineMesh(source, matrix);
      const topology = buildTopology(mesh);
      const preview = writeRefinedGeometry(source, matrix, mesh);
      const next = cloneRefineMesh(mesh, false);
      lift(next, [0, 1], 0.25);
      const again = cloneRefineMesh(next, false);
      lift(again, [2], 0.125);
      for (const [before, after, moved] of [
        [mesh, next, [0, 1, 0]],
        [next, again, [2]],
        [again, mesh, [0, 1, 2]],
      ] as const) {
        expect(patchRefinedVertices(preview, source, matrix, before, after, topology, moved)).toBe(
          true,
        );
        const fresh = writeRefinedGeometry(source, matrix, after, topology);
        for (const name of ['position', 'normal'])
          expect(preview.attributes[name].array).toEqual(fresh.attributes[name].array);
        expect(holds(preview.boundingBox!, preview)).toBe(true);
        expect(holds(preview.boundingSphere!, preview)).toBe(true);
      }
    },
  );

  it('queues both distant dabs for upload without changing unrelated attributes', () => {
    const { source, mesh, topology, preview } = grid(12);
    const uv = source.attributes.uv.clone();
    preview.setAttribute('uv', uv);
    let shown = mesh;
    for (const v of [0, mesh.weldedCount - 1]) {
      const next = cloneRefineMesh(shown, false);
      lift(next, [v], 0.2);
      expect(patchRefinedVertices(preview, source, identity, shown, next, topology, [v])).toBe(
        true,
      );
      shown = next;
    }
    expect(preview.attributes.uv).toBe(uv);
    expect(uv.array).toEqual(source.attributes.uv.array);
    const fresh = writeRefinedGeometry(source, identity, shown, topology);
    for (const name of ['position', 'normal']) {
      const { array, updateRanges } = preview.attributes[name] as BufferAttribute;
      expect(array).toEqual(fresh.attributes[name].array);
      expect(updateRanges.reduce((total, range) => total + range.count, 0)).toBeLessThan(
        array.length,
      );
      expect(
        array.every(
          (value, i) =>
            value === source.attributes[name].array[i] ||
            updateRanges.some(({ start, count }) => i >= start && i < start + count),
        ),
      ).toBe(true);
    }
  });

  it('refits the picking tree where triangles moved, as a whole refit would', () => {
    const { source, mesh, topology, preview } = grid(60);
    const next = cloneRefineMesh(mesh, false);
    const shown = { touched: mesh.touched.slice(), crease: mesh.crease };
    const moved = Array.from({ length: 40 }, (_, i) => 1000 + i * 37);
    lift(next, moved, 0.3);
    expect(patchRefinedVertices(preview, source, identity, shown, next, topology, moved)).toBe(
      true,
    );
    const patched = nodes(preview.boundsTree as MeshBVH);
    preview.boundsTree!.refit();
    expect(patched).toEqual(nodes(preview.boundsTree as MeshBVH));
    expect(holds(preview.boundingBox!, preview)).toBe(true);
    expect(holds(preview.boundingSphere!, preview)).toBe(true);
  });

  it('grows the bounds on a diffing patch too', () => {
    const { source, mesh, topology, preview } = grid(20);
    const next = cloneRefineMesh(mesh, false);
    lift(next, [5], 2);
    expect(patchRefinedGeometry(preview, source, identity, mesh, next, topology)).toBe(true);
    expect(holds(preview.boundingBox!, preview)).toBe(true);
    expect(holds(preview.boundingSphere!, preview)).toBe(true);
    const patched = nodes(preview.boundsTree as MeshBVH);
    preview.boundsTree!.refit();
    expect(patched).toEqual(nodes(preview.boundsTree as MeshBVH));
  });

  it('matches whole refits over 3,000 seeded rays after local and far-moving dabs', () => {
    const source = new PlaneGeometry(12, 9, 48, 36);
    source.clearGroups();
    for (let group = 0; group < 4; group++) source.addGroup(group * 2592, 2592, 0);
    const start = buildRefineMesh(source, identity);
    const topology = buildTopology(start);
    const mesh = cloneRefineMesh(start, false);
    const preview = writeRefinedGeometry(source, identity, mesh);
    const tree = new MeshBVH(preview, { indirect: true, targetLeafSize: 6 });
    preview.boundsTree = tree;
    const wholeGeometry = preview.clone();
    const whole = MeshBVH.deserialize(MeshBVH.serialize(tree), wholeGeometry, { setIndex: false });
    let seed = 0x5a3fe28;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    const hits = (index: MeshBVH, ray: Ray) =>
      index
        .raycast(ray, DoubleSide)
        .map((hit) => hit.faceIndex!)
        .sort((a, b) => a - b);
    let rays = 0,
      farHits = 0,
      mismatches = 0;
    for (let round = 0; round < 40; round++) {
      const shown = { touched: mesh.touched.slice(), crease: mesh.crease };
      const x = Math.floor(random() * 41) + 2,
        y = Math.floor(random() * 29) + 2;
      const dx = round % 5 === 0 ? 15 : (random() - 0.5) * 0.06;
      const changed: number[] = [];
      for (let row = y; row < y + 4; row++)
        for (let column = x; column < x + 4; column++) {
          const v = row * 49 + column;
          changed.push(v);
          moveVertex(
            mesh,
            v,
            start.position[v * 3] + dx,
            start.position[v * 3 + 1],
            0.07 + random() * 0.05,
          );
        }
      expect(patchRefinedVertices(preview, source, identity, shown, mesh, topology, changed)).toBe(
        true,
      );
      const fresh = writeRefinedGeometry(source, identity, mesh);
      wholeGeometry.getAttribute('position').array.set(fresh.getAttribute('position').array);
      whole.refit();
      for (let sample = 0; sample < 75; sample++) {
        const focus = sample % 3 !== 0;
        const px = focus
          ? start.position[changed[5] * 3] + dx + random() * 0.22
          : random() * 27 - 6;
        const py = focus
          ? start.position[changed[5] * 3 + 1] - random() * 0.22
          : random() * 9 - 4.5;
        const ray = new Ray(new Vector3(px, py, 3), new Vector3(0, 0, -1));
        const expected = hits(whole, ray);
        rays++;
        if (px > 6 && expected.length) farHits++;
        if (JSON.stringify(hits(tree, ray)) !== JSON.stringify(expected)) mismatches++;
      }
      fresh.dispose();
    }
    expect(rays).toBe(3000);
    expect(farHits).toBeGreaterThan(0);
    expect(mismatches).toBe(0);
  });

  it('refits whole, and throws nothing, when the tree is not laid out as expected', () => {
    const source = new PlaneGeometry(4, 4, 12, 12);
    const start = buildRefineMesh(source, identity);
    const topology = buildTopology(start);
    const next = cloneRefineMesh(start, false);
    const preview = writeRefinedGeometry(source, identity, start);
    const tree = new MeshBVH(preview, { indirect: true });
    preview.boundsTree = tree;
    const data = MeshBVH.serialize(tree);
    const serialize = vi
      .spyOn(MeshBVH, 'serialize')
      .mockReturnValue({ ...data, roots: [new ArrayBuffer(33)] });
    const refit = vi.spyOn(tree, 'refit');
    try {
      moveVertex(next, 80, 11, 0, 0.1);
      expect(patchRefinedVertices(preview, source, identity, start, next, topology, [80])).toBe(
        true,
      );
      expect(refit).toHaveBeenCalledWith();
      const fresh = writeRefinedGeometry(source, identity, next);
      expect(preview.getAttribute('position').array).toEqual(fresh.getAttribute('position').array);
    } finally {
      serialize.mockRestore();
    }
  });
});

const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];

it.skipIf(!process.env.KITBASHER_REFINE_BENCH)(
  'patches one vertex and dabs of 613 and 800 vertices on a 430,000-vertex mesh',
  () => {
    const source = new PlaneGeometry(86, 50, 859, 499).toNonIndexed();
    const mesh = buildRefineMesh(source, identity);
    const topology = buildTopology(mesh);
    expect(mesh.weldedCount).toBe(430_000);
    const preview = writeRefinedGeometry(source, identity, mesh);
    preview.boundsTree = new MeshBVH(preview, { indirect: true, targetLeafSize: 10 });
    // A moved mesh, so the preview is past its first write.
    const base = cloneRefineMesh(mesh, false);
    lift(base, [0], 0.001);
    expect(patchRefinedGeometry(preview, source, identity, mesh, base, topology)).toBe(true);
    const centre = 215_000 + 300;
    const disc: number[] = [];
    const candidates: number[] = [];
    for (let row = -17; row <= 17; row++)
      for (let column = -17; column <= 17; column++) {
        const v = centre + row * 860 + column;
        candidates.push(v);
        if (row * row + column * column <= 14 * 14) disc.push(v);
      }
    // Preserve the original disc and measure a second dab using the nearest 800 positions.
    const distanceSq = (v: number) =>
      (mesh.position[3 * v] - mesh.position[3 * centre]) ** 2 +
      (mesh.position[3 * v + 1] - mesh.position[3 * centre + 1]) ** 2;
    const nearest = candidates.sort((a, b) => distanceSq(a) - distanceSq(b) || a - b).slice(0, 800);
    expect(disc).toHaveLength(613);
    expect(nearest).toHaveLength(800);
    const timings = {
      oneDiff: [] as number[],
      oneListed: [] as number[],
      dab613: [] as number[],
      dab800: [] as number[],
    };
    const time = (samples: number[], patch: () => boolean) => {
      const start = performance.now();
      const success = patch();
      samples.push(performance.now() - start);
      expect(success).toBe(true);
    };
    let shown = base;
    const listed = (samples: number[], vertices: number[]) => {
      const next = cloneRefineMesh(shown, false);
      lift(next, vertices, 0.001);
      time(samples, () =>
        patchRefinedVertices(preview, source, identity, shown, next, topology, vertices),
      );
      shown = next;
    };
    for (let i = 0; i < 11; i++) {
      const one = cloneRefineMesh(shown, false);
      lift(one, [centre], 0.001);
      time(timings.oneDiff, () =>
        patchRefinedGeometry(preview, source, identity, shown, one, topology),
      );
      shown = one;
      listed(timings.oneListed, [centre]);
      listed(timings.dab613, disc);
    }
    // Touching the wider ring first would add work to the original disc's normal updates.
    for (let i = 0; i < 11; i++) listed(timings.dab800, nearest);
    const result = Object.fromEntries(
      Object.entries(timings).map(([name, values]) => [name, median(values.slice(1))]),
    );
    console.log('refine preview patch, ms (median)', result);
    // A diffing patch also scans every vertex for what changed; it is reported, not held to 2 ms.
    expect(result.oneListed).toBeLessThan(2);
    expect(result.dab613).toBeLessThan(5);
  },
  120_000,
);
