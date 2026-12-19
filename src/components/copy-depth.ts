import {
  DirectionalLight,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshDepthMaterial,
  Object3D,
  ShaderChunk,
  ShaderMaterial,
} from 'three';
import type { Camera, Frustum, Scene } from 'three';
import { groundLayer } from './shadow-casters';

/** The nearest surface seen from below determines opacity, independent of draw order. */
export class GroundDepth extends ShaderMaterial {
  constructor(copies = false) {
    super({
      vertexShader: `${copies ? 'attribute mat4 partView;' : ''}
        void main() {
          gl_Position = projectionMatrix * ${copies ? 'partView' : 'modelViewMatrix'} * vec4(position, 1.0);
        }`,
      fragmentShader: `void main() {
        gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0 - gl_FragCoord.z);
      }`,
    });
    // The ground pass overrides ordinary materials with the single-mesh version.
    this.allowOverride = !copies;
  }
}

export function copyDepthMaterial() {
  const depth = new MeshDepthMaterial();
  depth.onBeforeCompile = (shader) => {
    shader.vertexShader =
      'attribute mat4 partView;\n' +
      shader.vertexShader.replace(
        '#include <project_vertex>',
        ShaderChunk.project_vertex.replaceAll('modelViewMatrix', 'partView'),
      );
  };
  return depth;
}

// Workbench lights are direct children of the scene. Three uploads attributes
// once per render, so two lights redrawing in one render need individual draws.
export function singleShadow(scene: Scene) {
  let active: DirectionalLight | undefined;
  for (const light of scene.children) {
    if (!(light instanceof DirectionalLight) || !light.castShadow || !light.visible) continue;
    const { shadow } = light;
    if (!shadow.needsUpdate && !shadow.autoUpdate) continue;
    if (active || !shadow.camera.layers.isEnabled(groundLayer)) return;
    active = light;
  }
  // Use the same light-space matrices and frustum the shadow pass will use.
  if (active) active.shadow.updateMatrices(active);
  return active?.shadow;
}

/** Ground and direct shadows render separately and can share one transform buffer. */
export class DepthCopies extends Mesh<InstancedBufferGeometry, GroundDepth> {
  private readonly poses: InstancedBufferAttribute;

  constructor(capacity: number, floor: GroundDepth, shadow: MeshDepthMaterial) {
    super(new InstancedBufferGeometry(), floor);
    this.layers.set(groundLayer);
    this.frustumCulled = false;
    this.castShadow = true;
    this.customDepthMaterial = shadow;
    this.raycast = () => {};
    this.poses = new InstancedBufferAttribute(new Float32Array(capacity * 16), 16).setUsage(
      DynamicDrawUsage,
    );
    this.geometry.setAttribute('partView', this.poses);
  }

  fill(parts: Mesh[], camera: Camera, frustum: Frustum, ground: boolean) {
    const { geometry, poses } = this;
    const { geometry: source } = parts[0];
    geometry.index = source.index;
    geometry.drawRange = source.drawRange;
    geometry.boundingSphere = source.boundingSphere;
    geometry.attributes.position = source.attributes.position;
    let count = 0;
    for (const mesh of parts) {
      // Preserve individual shadow hooks. Otherwise, this draw replaces the
      // original in the ground camera or the light's camera, even off screen.
      if (
        !ground &&
        (!mesh.castShadow ||
          mesh.customDepthMaterial ||
          mesh.onBeforeShadow !== Object3D.prototype.onBeforeShadow ||
          mesh.onAfterShadow !== Object3D.prototype.onAfterShadow)
      )
        continue;
      mesh.layers.mask = 0;
      if (mesh.frustumCulled && !frustum.intersectsObject(mesh)) continue;
      mesh.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
      mesh.modelViewMatrix.toArray(poses.array, count++ * 16);
    }
    this.visible = count > 0;
    geometry.instanceCount = count;
    poses.needsUpdate = true;
  }

  dispose() {
    this.removeFromParent();
    this.geometry.index = null;
    this.geometry.deleteAttribute('position');
    this.geometry.dispose();
  }
}
