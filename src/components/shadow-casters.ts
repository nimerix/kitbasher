import { Box3, Layers, Matrix4, ShaderChunk, Vector3 } from 'three';
import type {
  BufferAttribute,
  BufferGeometry,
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

/** The full surface behind each temporary Auto mesh. Fast and tool previews stand alone. */
export const motionSources = new WeakMap<Mesh, BufferGeometry>();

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

export const denseTriangles = 300_000;
export const shadowSize = 2048;
const shadowExtent = 1.12;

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
  // A batched surface still casts the shadow of its individual meshes.
  view.layers.enable(groundLayer);
  const extent = shadowExtent * radius;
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
  proxy?: BufferGeometry;
  matrix: Matrix4;
  position: BufferAttribute | InterleavedBufferAttribute;
  version: number;
  index: BufferAttribute | null;
  indexVersion?: number;
  start: number;
  count: number;
  wireframe: boolean;
}

/** An affine transform may change only its last column, by the same amount on every part. */
function sameShift(before: Matrix4, after: Matrix4, offset: Vector3, first: boolean) {
  const a = before.elements,
    b = after.elements;
  for (let i = 0; i < 12; i++) if (a[i] !== b[i]) return false;
  axis.set(b[12] - a[12], b[13] - a[13], b[14] - a[14]);
  if (first) offset.copy(axis);
  return offset.distanceToSquared(axis) < 1e-18;
}

// Compare only the vertices the brush uploads, against their positions at the last
// shadow draw. A different footprint or a larger edit always renders immediately.
class BrushFootprint {
  private offsets = new Uint32Array(4096);
  private points = new Float32Array(this.offsets.length * 3);
  private count = 0;
  mesh?: Mesh;

  withinQuarterTexel(mesh: Mesh, radius: number) {
    const position = mesh.geometry.getAttribute('position');
    let reuse = this.mesh === mesh;
    this.mesh = undefined;
    if ('data' in position || position.itemSize !== 3 || position.normalized) return false;
    const { array, updateRanges } = position;
    if (
      !(array instanceof Float32Array) ||
      !updateRanges.length ||
      updateRanges.length > this.offsets.length
    )
      return false;

    const texel = (2 * shadowExtent * radius) / shadowSize;
    const limit = texel / (4 * mesh.matrixWorld.getMaxScaleOnAxis());
    let n = 0;
    for (const { start, count } of updateRanges) {
      const end = start + count;
      if (start % 3 || count % 3 || end > array.length || n + count / 3 > this.offsets.length)
        return false;
      for (let i = start; reuse && i < end; i += 3) {
        const j = 3 * n + i - start;
        const x = array[i] - this.points[j];
        const y = array[i + 1] - this.points[j + 1];
        const z = array[i + 2] - this.points[j + 2];
        reuse = this.offsets[j / 3] === i && x * x + y * y + z * z <= limit * limit;
      }
      n += count / 3;
    }
    if (!n) return false;
    this.mesh = mesh;
    if (reuse && n === this.count) return true;
    // Leave the reference untouched on reused frames so small movements add up.
    this.count = n;
    n = 0;
    for (const { start, count } of updateRanges) {
      for (let i = start; i < start + count; i += 3, n++) {
        this.offsets[n] = i;
        this.points[3 * n] = array[i];
        this.points[3 * n + 1] = array[i + 1];
        this.points[3 * n + 2] = array[i + 2];
      }
    }
    return false;
  }
}

/**
 * Observe what will actually cast a shadow this frame. The editor document alone misses
 * isolation, explosion, a headset grab and in-place Sculpt, Refine and Warp previews.
 * Reuse the snapshots and only refit bounds when a depth input changed.
 */
export class ShadowCasters {
  private previous: Caster[] = [];
  private brush?: BrushFootprint;
  private proxyMaps = new WeakSet<object>();
  private usingProxy = false;
  private proxyChanged = false;
  private invalidated = true;
  private offset = new Vector3();
  translation: Vector3 | null = null;
  readonly bounds = new Box3();
  private box = new Box3();
  readonly center = new Vector3();
  radius = 1;
  changed = true;
  deforming = false;
  deferred = false;
  triangles = 0;

  update(meshes: Iterable<Mesh>) {
    let length = 0;
    let moved = 0;
    let changed = this.invalidated;
    let deformed = 0;
    let edited: Mesh | undefined;
    this.invalidated = false;
    this.usingProxy = this.proxyChanged = false;
    for (const mesh of meshes) {
      if (!mesh.castShadow || !mesh.visible || !mesh.parent?.visible) continue;
      mesh.updateWorldMatrix(true, false);
      const source = motionSources.get(mesh);
      const geometry = source ?? mesh.geometry;
      const { index, drawRange } = geometry;
      const position = geometry.getAttribute('position');
      if (!position?.count || !drawRange.count || index?.count === 0) continue;
      const version = 'data' in position ? position.data.version : position.version;
      const wireframe = 'wireframe' in mesh.material && !!mesh.material.wireframe;
      const before = this.previous[length];
      const proxy = source ? mesh.geometry : undefined;
      if (proxy) this.usingProxy = true;
      if (before?.proxy && before.proxy !== proxy) this.proxyChanged = true;
      if (
        !before ||
        before.mesh !== mesh ||
        before.position !== position ||
        before.index !== index ||
        before.indexVersion !== index?.version ||
        before.start !== drawRange.start ||
        before.count !== drawRange.count ||
        before.wireframe !== wireframe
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
      } else {
        if (before.version !== version) {
          before.version = version;
          deformed++;
          edited = mesh;
        }
        if (!before.matrix.equals(mesh.matrixWorld)) {
          if (!sameShift(before.matrix, mesh.matrixWorld, this.offset, moved === 0)) changed = true;
          moved++;
          before.matrix.copy(mesh.matrixWorld);
        }
      }
      this.previous[length].proxy = proxy;
      length++;
    }
    changed ||= length !== this.previous.length;
    this.deforming = deformed > 0 && !moved && !changed && !this.proxyChanged;
    // The first frame without a matching edit must publish the exact final surface.
    const pending = this.deferred;
    this.deferred = false;
    if (
      this.deforming &&
      deformed === 1 &&
      edited &&
      !this.usingProxy &&
      this.triangles > denseTriangles
    ) {
      this.brush ??= new BrushFootprint();
      this.deferred = this.brush.withinQuarterTexel(edited, this.radius);
    } else if (this.brush) this.brush.mesh = undefined;
    if (this.deferred) {
      this.translation = null;
      this.changed = false;
      return;
    }
    changed ||= pending;
    this.translation = moved && moved === length && !changed && !deformed ? this.offset : null;
    this.changed = changed || deformed > 0 || moved > 0;
    if (!this.changed) return;
    if (this.translation) {
      this.bounds.translate(this.translation);
      this.center.add(this.translation);
      return;
    }
    this.previous.length = length;
    this.bounds.makeEmpty();
    this.triangles = 0;
    for (const { mesh, matrix, index, position } of this.previous) {
      this.triangles += (index?.count ?? position.count) / 3;
      const geometry = motionSources.get(mesh) ?? mesh.geometry;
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

  // Keep full-detail maps through a camera-only swap. When the original returns,
  // refresh only the lights or ground that actually rendered a temporary mesh.
  beginRender(owner: object, dirty = false) {
    const refit = this.changed && !this.translation;
    if (!dirty && !refit && !(this.proxyChanged && this.proxyMaps.has(owner))) return false;
    if (this.usingProxy) this.proxyMaps.add(owner);
    else this.proxyMaps.delete(owner);
    return true;
  }

  reset() {
    this.invalidated = true;
  }

  get empty() {
    return !this.previous.length;
  }
}
