import {
  DynamicDrawUsage,
  Frustum,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  REVISION,
  ShaderChunk,
} from 'three';
import type {
  BufferGeometry,
  Camera,
  Scene,
  ShaderMaterial,
  WebGLProgramParametersWithUniforms,
} from 'three';
import type { RenderItem } from 'three/src/renderers/webgl/WebGLRenderLists.js';
import { fitViewDepth } from '../core/navigation';
import { copyDepthMaterial, DepthCopies, GroundDepth, singleShadow } from './copy-depth';
import { casterLayers, groundLayer, stablePartShadows } from './shadow-casters';

const minimumCopies = 32;
type Solid = Mesh<BufferGeometry, MeshStandardMaterial>;

// The ordinary InstancedMesh shader rounds in a different order. Upload exactly
// the matrices Three would have sent for each draw, including the normal matrix.
function partMatrices(shader: WebGLProgramParametersWithUniforms) {
  stablePartShadows(shader);
  shader.vertexShader =
    'attribute mat4 partWorld; attribute mat4 partView; attribute mat3 partNormal;\n' +
    shader.vertexShader
      .replace(
        '#include <defaultnormal_vertex>',
        ShaderChunk.defaultnormal_vertex.replaceAll('normalMatrix', 'partNormal'),
      )
      .replace(
        '#include <project_vertex>',
        ShaderChunk.project_vertex.replaceAll('modelViewMatrix', 'partView'),
      )
      .replace(
        '#include <worldpos_vertex>',
        ShaderChunk.worldpos_vertex.replaceAll('modelMatrix', 'partWorld'),
      );
}

// Three r187 orders opaque draws by material ID. Keep each consecutive run in
// its original position relative to overlapping surfaces and the other tools.
function sortId(item: RenderItem) {
  if (item.object instanceof Copies) return item.object.first;
  if (item.object.parent instanceof Copies) return item.object.parent.outline.id;
  return item.material.id;
}
function opaqueOrder(a: RenderItem, b: RenderItem) {
  return (
    a.groupOrder - b.groupOrder ||
    a.renderOrder - b.renderOrder ||
    sortId(a) - sortId(b) ||
    a.materialVariant - b.materialVariant ||
    a.z - b.z ||
    a.id - b.id
  );
}

// Share the outline across all runs and keep one surface shader ready
// when the last run disappears. No source geometry or transforms survive.
function copyMaterials(outline: ShaderMaterial) {
  // The hull is a child with the same geometry, pose and culling as its
  // surface. Share the per-copy view matrix and the live viewport size.
  const ink = outline.clone();
  ink.uniforms = outline.uniforms;
  ink.vertexShader =
    'attribute mat4 partView;\n' + outline.vertexShader.replaceAll('modelViewMatrix', 'partView');
  return {
    surface: new MeshStandardMaterial(),
    ink,
    floor: new GroundDepth(true),
    depth: copyDepthMaterial(),
  };
}

class Copies extends Mesh<InstancedBufferGeometry, MeshStandardMaterial> {
  first = 0;
  depth?: DepthCopies;
  readonly transforms: InstancedInterleavedBuffer;

  private readonly hull: Mesh<InstancedBufferGeometry, ShaderMaterial>;

  constructor(
    readonly capacity: number,
    readonly outline: ShaderMaterial,
    private readonly materials: ReturnType<typeof copyMaterials>,
    first: boolean,
  ) {
    super(new InstancedBufferGeometry(), first ? materials.surface : new MeshStandardMaterial());
    this.raycast = () => {};
    this.frustumCulled = false;
    this.receiveShadow = true;
    this.visible = false;
    this.material.onBeforeCompile = partMatrices;
    this.hull = new Mesh(this.geometry, materials.ink);
    this.hull.renderOrder = 1;
    this.hull.frustumCulled = false;
    this.hull.raycast = this.raycast;
    this.add(this.hull);
    const buffer = new InstancedInterleavedBuffer(new Float32Array(capacity * 41), 41);
    this.transforms = buffer.setUsage(DynamicDrawUsage);
    this.geometry.setAttribute('partWorld', new InterleavedBufferAttribute(buffer, 16, 0));
    this.geometry.setAttribute('partView', new InterleavedBufferAttribute(buffer, 16, 16));
    this.geometry.setAttribute('partNormal', new InterleavedBufferAttribute(buffer, 9, 32));
  }

  fill(parts: Solid[], camera: Camera, frustum: Frustum, hidden: Solid[], hulls: Mesh[]) {
    const { material, geometry, transforms } = this;
    const { geometry: source, material: paint } = parts[0];
    this.first = paint.id;
    material.color.copy(paint.color);
    material.emissive.copy(paint.emissive);
    material.emissiveIntensity = paint.emissiveIntensity;
    material.roughness = paint.roughness;
    material.metalness = paint.metalness;
    if (material.vertexColors !== paint.vertexColors) {
      material.vertexColors = paint.vertexColors;
      material.needsUpdate = true;
    }
    geometry.index = source.index;
    geometry.drawRange = source.drawRange;
    geometry.boundingSphere = source.boundingSphere;
    geometry.attributes.position = source.attributes.position;
    geometry.attributes.normal = source.attributes.normal;
    if (paint.vertexColors) geometry.attributes.color = source.attributes.color;
    else geometry.deleteAttribute('color');
    this.hull.visible =
      parts[0].children.length > 0 &&
      parts.every((part) => {
        const hull = part.children[0] as Mesh | undefined;
        return hull?.visible && hull.material === this.outline && hull.geometry === source;
      });
    let count = 0;
    for (const mesh of parts) {
      // Keep original casters available until the shadow pass is prepared.
      mesh.layers.set(groundLayer);
      hidden.push(mesh);
      if (this.hull.visible) {
        mesh.children[0].visible = false;
        hulls.push(mesh.children[0] as Mesh);
      }
      if (mesh.frustumCulled && !frustum.intersectsObject(mesh)) continue;
      const offset = count++ * 41;
      mesh.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
      mesh.normalMatrix.getNormalMatrix(mesh.modelViewMatrix);
      mesh.matrixWorld.toArray(transforms.array, offset);
      mesh.modelViewMatrix.toArray(transforms.array, offset + 16);
      mesh.normalMatrix.toArray(transforms.array, offset + 32);
    }
    this.visible = count > 0;
    geometry.instanceCount = count;
    transforms.needsUpdate = true;
  }

  dispose() {
    this.removeFromParent();
    this.depth?.dispose();
    // These attributes belong to the source, including its GPU buffers.
    this.geometry.index = null;
    for (const key of ['position', 'normal', 'color']) this.geometry.deleteAttribute(key);
    this.geometry.dispose();
    if (this.material !== this.materials.surface) this.material.dispose();
  }
}

function solid(mesh: Mesh, scene: Scene): mesh is Solid {
  const m = mesh.material;
  return (
    mesh.visible &&
    mesh.parent?.visible === true &&
    mesh.parent.parent === scene &&
    mesh.layers.mask === casterLayers.mask &&
    mesh.layers !== casterLayers &&
    mesh.geometry.attributes.normal !== undefined &&
    !mesh.morphTargetInfluences &&
    m instanceof MeshStandardMaterial &&
    m.visible &&
    !m.transparent &&
    !m.wireframe &&
    m.onBeforeCompile === stablePartShadows &&
    !m.polygonOffset &&
    mesh.matrixWorld.determinantAffine() > 0
  );
}

function consecutive(left: Solid, right: Solid) {
  const a = left.material,
    b = right.material;
  // Mounting a Mesh also allocates a default material before its actual one.
  return (
    left.geometry === right.geometry &&
    b.id > a.id &&
    b.id <= a.id + 2 &&
    a.color.equals(b.color) &&
    a.emissive.equals(b.emissive) &&
    a.emissiveIntensity === b.emissiveIntensity &&
    a.vertexColors === b.vertexColors &&
    left.children.length === right.children.length
  );
}

/** Batch the desktop view and its shadows, between matrix updates and projection. */
export function preparePartRendering(
  scene: Scene,
  camera: Camera,
  parts: Map<string, Mesh>,
  outline: ShaderMaterial,
) {
  const before = scene.onBeforeRender,
    after = scene.onAfterRender;
  const frustum = new Frustum(),
    clip = new Matrix4();
  const hulls: Mesh[] = [];
  const batches: Copies[] = [],
    run: Solid[] = [],
    hidden: Solid[] = [];
  let used = 0;
  let materials: ReturnType<typeof copyMaterials> | undefined;
  function flush(eye: Camera, shadow: ReturnType<typeof singleShadow>) {
    const ground = eye !== camera;
    if (run.length >= minimumCopies) {
      materials ??= copyMaterials(outline);
      let batch = batches[used];
      if (!batch || batch.capacity < run.length) {
        batch?.dispose();
        batches[used] = batch = new Copies(
          2 ** Math.ceil(Math.log2(run.length)),
          outline,
          materials,
          used === 0,
        );
        scene.add(batch);
      }
      used++;
      if (ground) {
        for (const mesh of run) hidden.push(mesh);
      } else batch.fill(run, camera, frustum, hidden, hulls);
      if (ground || shadow) {
        if (!batch.depth) {
          batch.depth = new DepthCopies(batch.capacity, materials.floor, materials.depth);
          scene.add(batch.depth);
        }
        if (shadow) batch.depth.fill(run, shadow.camera, shadow.getFrustum(), false);
        else batch.depth.fill(run, eye, frustum, true);
      } else if (
        batch.depth &&
        batch.depth.geometry.attributes.position !== run[0].geometry.attributes.position
      ) {
        // A different assembly can reuse this slot with shadows disabled.
        batch.depth.dispose();
        batch.depth = undefined;
      }
    }
    run.length = 0;
  }

  scene.onBeforeRender = function (...args) {
    before.apply(this, args);
    const [renderer, , eye] = args;
    if (renderer.xr.isPresenting) return;
    if (eye !== camera) {
      if (!(scene.overrideMaterial instanceof GroundDepth) || eye.layers.mask !== 1 << groundLayer)
        return;
    } else {
      if (
        scene.overrideMaterial ||
        camera.layers.isEnabled(groundLayer) ||
        !camera.layers.isEnabled(0)
      )
        return;
      // WebGLRenderer has just updated the camera and every visible part. Fit
      // the near plane before it builds the frustum, without another tree walk.
      if (camera instanceof PerspectiveCamera) fitViewDepth(camera, parts.values(), true);
    }
    if (REVISION !== '187' || (parts.size < minimumCopies && !batches.length)) return;
    frustum.setFromProjectionMatrix(
      clip.multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse),
      eye.coordinateSystem,
      eye.reversedDepth,
    );
    const shadow = eye === camera ? singleShadow(scene) : undefined;
    for (const mesh of parts.values()) {
      if (!solid(mesh, scene)) {
        flush(eye, shadow);
        continue;
      }
      if (run.length && !consecutive(run[run.length - 1], mesh)) flush(eye, shadow);
      run.push(mesh);
    }
    flush(eye, shadow);
    while (batches.length > used) batches.pop()!.dispose();
    if (used && eye === camera) renderer.setOpaqueSort(opaqueOrder);
  };
  scene.onAfterRender = function (...args) {
    if (used) {
      if (args[2] === camera) args[0].setOpaqueSort(null);
      for (const mesh of hidden) mesh.layers.mask = casterLayers.mask;
      for (const batch of batches) {
        batch.visible = false;
        if (batch.depth) batch.depth.visible = false;
      }
      for (const hull of hulls) hull.visible = true;
      hidden.length = hulls.length = used = 0;
    }
    after.apply(this, args);
  };
  return () => {
    scene.onBeforeRender = before;
    scene.onAfterRender = after;
    for (const batch of batches) batch.dispose();
    materials?.depth.dispose();
    materials?.floor.dispose();
    materials?.ink.dispose();
    materials?.surface.dispose();
  };
}
