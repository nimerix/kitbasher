import { Box3, Layers, Sphere } from 'three';
import type { BufferAttribute, InterleavedBufferAttribute, Matrix4, Mesh } from 'three';

// Leave layer 0 for normal viewing, 1 for handles and 1/2 for the XR eye cameras.
// Only solid parts are visible to the ground camera. In particular it sees no lights.
export const groundLayer = 3;
export const casterLayers = new Layers();
casterLayers.enable(groundLayer);
export const viewLayers = new Layers();

interface Caster {
  mesh: Mesh;
  matrix: Matrix4;
  position: BufferAttribute | InterleavedBufferAttribute;
  version: number;
  index: BufferAttribute | null;
  indexVersion?: number;
  start: number;
  count: number;
  wireframe: boolean;
}

/**
 * Observe what will actually cast a shadow this frame. The editor document alone misses
 * isolation, explosion, a headset grab and in-place Sculpt, Refine and Warp previews.
 * Reuse the snapshots and only refit bounds when a depth input changed.
 */
export class ShadowCasters {
  private previous: Caster[] = [];
  private bounds = new Box3();
  private box = new Box3();
  readonly frame = new Sphere(undefined, 1);
  changed = true;

  update(meshes: Iterable<Mesh>) {
    let length = 0;
    let changed = false;
    for (const mesh of meshes) {
      if (!mesh.castShadow || !mesh.visible || !mesh.parent?.visible) continue;
      mesh.updateWorldMatrix(true, false);
      const { geometry, material } = mesh;
      const { index, drawRange } = geometry;
      const position = geometry.getAttribute('position');
      const version = 'data' in position ? position.data.version : position.version;
      const wireframe = 'wireframe' in material && !!material.wireframe;
      const before = this.previous[length];
      if (
        !before ||
        before.mesh !== mesh ||
        before.position !== position ||
        before.version !== version ||
        before.index !== index ||
        before.indexVersion !== index?.version ||
        before.start !== drawRange.start ||
        before.count !== drawRange.count ||
        before.wireframe !== wireframe ||
        !before.matrix.equals(mesh.matrixWorld)
      ) {
        changed = true;
        this.previous[length] = {
          mesh,
          matrix: before ? before.matrix.copy(mesh.matrixWorld) : mesh.matrixWorld.clone(),
          position,
          version,
          index,
          indexVersion: index?.version,
          start: drawRange.start,
          count: drawRange.count,
          wireframe,
        };
      }
      length++;
    }
    this.changed = changed || length !== this.previous.length;
    if (!this.changed) return;
    this.previous.length = length;
    this.bounds.makeEmpty();
    for (const { mesh, matrix } of this.previous) {
      const geometry = mesh.geometry;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      this.bounds.union(this.box.copy(geometry.boundingBox!).applyMatrix4(matrix));
    }
    this.bounds.getBoundingSphere(this.frame);
    this.frame.radius = Math.max(this.frame.radius, 1e-3);
  }

  reset() {
    this.previous.length = 0;
  }

  get empty() {
    return !this.previous.length;
  }
}
