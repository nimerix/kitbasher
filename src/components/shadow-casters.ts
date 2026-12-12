import { Box3, Layers, Matrix4, ShaderChunk, Vector3 } from 'three';
import type {
  BufferAttribute,
  InterleavedBufferAttribute,
  DirectionalLight,
  Mesh,
  WebGLProgramParametersWithUniforms,
} from 'three';

// Leave layer 0 for normal viewing, 1 for handles and 1/2 for the XR eye cameras.
// Only solid parts are visible to the ground camera. In particular it sees no lights.
export const groundLayer = 3;
export const casterLayers = new Layers();
casterLayers.enable(groundLayer);
export const viewLayers = new Layers();

// Three normally rotates the PCF kernel using screen-space noise. Keep all five filtered
// samples but fix their angle, so the same surface point always sees the same shadow.
const fixedKernel = ShaderChunk.shadowmap_pars_fragment.replace(
  'interleavedGradientNoise( gl_FragCoord.xy )',
  '0.0',
);

export function stablePartShadows(shader: WebGLProgramParametersWithUniforms) {
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <shadowmap_pars_fragment>',
    fixedKernel,
  );
}

const basis = new Matrix4();
const origin = new Vector3();
const axis = new Vector3();

/** A stationary surface keeps the same shadow texels as another part moves the bounds. */
export function fitShadow(
  light: DirectionalLight,
  direction: Vector3,
  center: Vector3,
  radius: number,
) {
  const view = light.shadow.camera;
  const extent = 1.12 * radius;
  const texel = (2 * extent) / light.shadow.mapSize.x;
  const target = light.target.position.copy(center);
  basis.lookAt(direction, origin, view.up);
  for (let i = 0; i < 2; i++) {
    axis.setFromMatrixColumn(basis, i);
    const value = center.dot(axis);
    target.addScaledVector(axis, Math.round(value / texel) * texel - value);
  }
  light.target.updateMatrixWorld();
  light.position.copy(target).addScaledVector(direction, 3 * radius);
  view.left = view.bottom = -extent;
  view.right = view.top = extent;
  view.near = radius;
  view.far = 5 * radius;
  view.updateProjectionMatrix();
  light.shadow.needsUpdate = true;
}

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
  readonly bounds = new Box3();
  private box = new Box3();
  readonly center = new Vector3();
  radius = 1;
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
    this.bounds.getCenter(this.center);
    const radius = Math.max(this.bounds.getSize(axis).length() / 2, 1e-3);
    // Eight sizes per doubling, with a little overlap to avoid oscillating near a boundary.
    // Even the largest radius in a band fits inside the 12% margin of the shadow camera.
    if (radius < 0.94 * this.radius || radius > 1.06 * this.radius) {
      this.radius = 2 ** (Math.round(8 * Math.log2(radius)) / 8);
    }
  }

  reset() {
    this.previous.length = 0;
  }

  get empty() {
    return !this.previous.length;
  }
}
