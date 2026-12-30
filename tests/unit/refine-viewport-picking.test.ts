import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BufferAttribute,
  BufferGeometry,
  type Intersection,
  Matrix4,
  Mesh,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  Vector2,
  Vector3,
} from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { pickRaycast, type BvhRequest } from '../../src/core/bvh';
import { triangleCount } from '../../src/core/geometry';
import {
  buildRefineMesh,
  buildTopology,
  cloneRefineMesh,
  moveVertex,
  writeRefinedGeometry,
} from '../../src/core/refine-mesh';
import { patchRefinedVertices } from '../../src/core/refine-preview';
import { workerIndexTriangles } from '../../src/core/spatial-index';
import { useEditor } from '../../src/core/store';
import { asPointerMove, previewRaycast } from '../../src/components/RefinePointer';
import { boxPart, editor, ready, session, setup, surfacePoint } from '../helpers/refine-session';
import { softBox } from '../helpers/soft-edges';

afterEach(() => {
  editor().cancelRefine();
  useEditor.setState({ tool: 'select' });
  vi.unstubAllGlobals();
});

/** The viewport's picking of a Refine preview. */
const viewportPick = previewRaycast(pickRaycast);

/** Rays down onto the top face and in onto the front face, over a grid across the box. */
function rays() {
  const list: Raycaster[] = [];
  for (let x = -1.8; x <= 1.8; x += 0.3)
    for (let t = -0.8; t <= 0.8; t += 0.4) {
      list.push(new Raycaster(new Vector3(x, 3, t), new Vector3(0, -1, 0)));
      list.push(new Raycaster(new Vector3(x, t * 1.5, 3), new Vector3(0, 0, -1)));
    }
  return list;
}

/**
 * Every ray picks the same triangle at the same point with the picking the viewport uses (the
 * preview's own tree, kept by the store, or every triangle while that tree is built) as by testing
 * every triangle of the preview.
 */
function expectPickingMatches(preview: BufferGeometry) {
  const plain = new BufferGeometry();
  plain.setAttribute('position', preview.getAttribute('position'));
  plain.setIndex(preview.index);
  const viewport = new Mesh(preview),
    everyTriangle = new Mesh(plain);
  let compared = 0;
  for (const ray of rays()) {
    ray.firstHitOnly = true;
    const picked: Intersection[] = [],
      exact: Intersection[] = [];
    viewportPick.call(viewport, ray, picked);
    Mesh.prototype.raycast.call(everyTriangle, ray, exact);
    exact.sort((a, b) => a.distance - b.distance);
    expect(picked.length > 0).toBe(exact.length > 0);
    if (!exact.length) continue;
    expect(picked[0].faceIndex).toBe(exact[0].faceIndex);
    expect(picked[0].point.distanceTo(exact[0].point)).toBeLessThan(1e-9);
    compared++;
  }
  expect(compared).toBeGreaterThan(50);
}

const crest = (x: number) => surfacePoint([x, 1.5 - 0.0879, 1 - 0.0879]);
const top = (x: number, z = 0) => surfacePoint([x, 1.5, z]);

describe('picking a Refine preview', () => {
  it.each([
    [1, 1.25, 11.2, true],
    [1, 1.25, 11.2, false],
    [224, 1.03125, 2.43, true],
  ] as const)(
    'picks a moved corner on a %i-segment grid at %f from %f, indexed geometry %s',
    (segments, offset, height, indexed) => {
      // The sphere contains the point, but subtracting two squared distances in
      // the ray test can round the distance above the squared radius.
      const plane = new PlaneGeometry(2, 2, segments, segments);
      const source = indexed ? plane : plane.toNonIndexed();
      const matrix = new Matrix4();
      const mesh = buildRefineMesh(source, matrix);
      const preview = writeRefinedGeometry(source, matrix, mesh);
      const next = cloneRefineMesh(mesh, false);
      const v = mesh.weldOf[0];
      moveVertex(next, v, -offset, offset, 0);
      expect(
        patchRefinedVertices(preview, source, matrix, mesh, next, buildTopology(mesh), [v]),
      ).toBe(true);
      const object = new Mesh(preview);
      object.raycast = viewportPick;
      const sphere = preview.boundingSphere!;
      const corner = new Vector3(-offset, offset, 0);
      expect(sphere.containsPoint(corner)).toBe(true);
      const ray = new Raycaster(new Vector3(-offset, offset, height), new Vector3(0, 0, -1));
      ray.firstHitOnly = true;
      if (segments === 224) {
        expect(asPointerMove(() => ray.intersectObject(object))).toHaveLength(0);
        object.raycast = previewRaycast(pickRaycast, () => false);
        expect(ray.intersectObject(object)).toHaveLength(0);
        object.raycast = viewportPick;
      }
      const [hit] = ray.intersectObject(object);
      expect(hit?.point).toEqual(corner);
      expect(hit.object).toBe(object);
      ray.far = height / 2;
      expect(ray.intersectObject(object)).toHaveLength(0);
      expect(object.geometry).toBe(preview);
      expect(preview.boundingSphere).toBe(sphere);
    },
  );

  it.each([1, 224])('keeps an oblique hit at the corner of a %i-segment grid', (segments) => {
    const source = new PlaneGeometry(2, 2, segments, segments);
    source.attributes.position.setXYZ(0, -1.25, 1.25, 0);
    const identity = new Matrix4();
    const preview = writeRefinedGeometry(source, identity, buildRefineMesh(source, identity));
    const box = preview.boundingBox!.clone();
    const object = new Mesh(preview);
    object.raycast = viewportPick;
    const corner = new Vector3(-1.25, 1.25, 0);
    const camera = new PerspectiveCamera(35, 1, 1, 100);
    camera.position.set(-2.75, 3.75, 1);
    camera.lookAt(corner);
    camera.updateMatrixWorld();
    const caster = new Raycaster();
    caster.setFromCamera(new Vector2(), camera);
    const [hit] = caster.intersectObject(object);
    expect(hit?.faceIndex).toBe(0);
    expect(hit.point.distanceTo(corner)).toBeLessThan(1e-12);
    expect(preview.boundingBox).toEqual(box);
    caster.setFromCamera(new Vector2(-0.01, 0.01), camera);
    expect(caster.intersectObject(object)).toHaveLength(0);
  });

  it('leaves the shared bounds intact and restores the preview even when the pick throws', () => {
    const preview = new PlaneGeometry();
    preview.computeBoundingBox();
    preview.computeBoundingSphere();
    const original = preview.boundingSphere!.clone();
    const object = new Mesh(preview);
    object.raycast = previewRaycast(function (this: Mesh) {
      expect(preview.boundingSphere).toEqual(original);
      expect(this.geometry.boundingBox!.containsBox(preview.boundingBox!)).toBe(true);
      throw Error('Pick interrupted');
    });
    expect(() => new Raycaster().intersectObject(object)).toThrow('Pick interrupted');
    expect(object.geometry).toBe(preview);
    expect(preview.boundingSphere).toEqual(original);
  });

  it('stays right after a dab, an accepted cut and its undo', async () => {
    // Between the sizes indexed synchronously and in a worker, so the preview is given a tree.
    const geometry = softBox([2, 1.5, 1], 0.3, { step: 0.04 });
    geometry.boundsTree = new MeshBVH(geometry, { indirect: true });
    setup([boxPart({ geometry })], ['box']);
    await ready();
    expect(session().preview!.boundsTree).toBeDefined();

    // A dab moves the top face under the rays before the stroke ends.
    editor().setRefineMode('brush');
    editor().setRefineBrush({ kind: 'flatten', strength: 1 });
    editor().setRefineBrushRadius(0.6);
    editor().beginRefineStroke(top(-0.6, 0.2));
    editor().moveRefineStroke(top(0.4, -0.2));
    expectPickingMatches(session().preview!);
    editor().endRefineStroke();
    expectPickingMatches(session().preview!);

    // An accepted edge cuts the mesh, so the preview is new with more triangles.
    editor().setRefineMode('edge');
    const before = triangleCount(session().preview!);
    editor().addRefinePoint(crest(-1.6));
    editor().addRefinePoint(crest(1.6));
    editor().acceptRefine();
    const cut = session().preview!;
    expect(triangleCount(cut)).toBeGreaterThan(before);
    expectPickingMatches(cut);
    await vi.waitFor(() => expect(cut.boundsTree).toBeDefined());
    expectPickingMatches(cut);

    // Undo brings back the triangles from before the cut.
    editor().undoRefine();
    expect(triangleCount(session().preview!)).toBe(before);
    expectPickingMatches(session().preview!);
    // About 2.5 s alone; the default 5 s is too little when other suites load the machine.
  }, 30_000);
});

/** Stands in for the index worker, holding each build until `release` runs it. */
function holdIndexWorkers() {
  const held: (() => void)[] = [];
  class HeldWorker {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror = null;
    onmessageerror = null;
    postMessage({ positions, index, options }: BvhRequest) {
      held.push(() => {
        const geometry = new BufferGeometry();
        geometry.setAttribute('position', new BufferAttribute(positions, 3));
        if (index) geometry.setIndex(new BufferAttribute(index, 1));
        const bvh = MeshBVH.serialize(new MeshBVH(geometry, options), { cloneBuffers: false });
        this.onmessage?.({ data: { bvh: { ...bvh, index: null } } });
      });
    }
    terminate() {}
  }
  vi.stubGlobal('Worker', HeldWorker);
  return {
    held: () => held.length,
    release: () => held.splice(0).forEach((build) => build()),
  };
}

describe('picking a dense Refine preview right after a cut', () => {
  it('picks every triangle on a press or click until the new index arrives', async () => {
    // Dense enough that a preview's index is built in a worker.
    const geometry = softBox([2, 1.5, 1], 0.3, { step: 0.03 });
    expect(triangleCount(geometry)).toBeGreaterThan(workerIndexTriangles);
    geometry.boundsTree = new MeshBVH(geometry, { indirect: true });
    setup([boxPart({ geometry })], ['box']);
    await ready();
    expect(session().preview!.boundsTree).toBeDefined();
    expectPickingMatches(session().preview!);

    const workers = holdIndexWorkers();
    editor().setRefineMode('edge');
    editor().addRefinePoint(crest(-1.6));
    editor().addRefinePoint(crest(1.6));
    editor().acceptRefine();
    const cut = session().preview!;
    expect(triangleCount(cut)).toBeGreaterThan(triangleCount(geometry));
    await vi.waitFor(() => expect(workers.held()).toBe(1));
    expect(cut.boundsTree).toBeUndefined();

    // A press or a click tests every triangle; a pointer move finds nothing until the index is in.
    expectPickingMatches(cut);
    const ray = new Raycaster(new Vector3(0, 3, 0), new Vector3(0, -1, 0));
    const moving: Intersection[] = [];
    asPointerMove(() => viewportPick.call(new Mesh(cut), ray, moving));
    expect(moving).toEqual([]);

    workers.release();
    await vi.waitFor(() => expect(cut.boundsTree).toBeDefined());
    expectPickingMatches(cut);
    const indexed: Intersection[] = [];
    asPointerMove(() => viewportPick.call(new Mesh(cut), ray, indexed));
    expect(indexed).toHaveLength(1);
  }, 60_000);
});
