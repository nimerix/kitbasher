import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type { RootState } from '@react-three/fiber';
import {
  BackSide,
  Layers,
  Matrix4,
  Mesh,
  OrthographicCamera,
  Quaternion,
  ShaderMaterial,
  Sphere,
  Vector2,
  Vector3,
  WebGLRenderTarget,
} from 'three';
import type { DirectionalLight, MeshBasicMaterial, PlaneGeometry, PointLight } from 'three';
import { sceneBounds, triangleCount } from '../core/geometry';
import { sceneLighting, useEditor } from '../core/store';
import { useXR } from '../core/xr-session';
import { partMeshes } from '../xr/part-meshes';
import { GroundDepth } from './copy-depth';
import {
  denseTriangles,
  fitShadow,
  groundLayer,
  shadowSize,
  ShadowCasters,
} from './shadow-casters';
import type { Part, SceneLight } from '../core/types';

export interface SceneFrame {
  center: Vector3;
  radius: number;
}

/** The bounding sphere of the visible parts, which lights aim at and fit their shadows to. */
export function sceneFrame(parts: Part[]): SceneFrame {
  const sphere = sceneBounds(parts).getBoundingSphere(new Sphere());
  return { center: sphere.center, radius: Math.max(sphere.radius, 1e-3) };
}

export function useSceneFrame() {
  const parts = useEditor((s) => s.scene.parts);
  return useMemo(() => sceneFrame(parts), [parts]);
}

/** Editor overlays drawn only by the view camera, so ground shadows leave them out. */
export const overlayLayer = 1;
export const overlayLayers = new Layers();
overlayLayers.set(overlayLayer);

// About 0.2 mm on the sample assembly.
const shadowBias = -0.00066;

const eye = new Vector3();
const turned = new Quaternion();
const scale = new Vector3();
const headsetView = new Matrix4();

function readView({ camera, gl }: RootState) {
  if (gl.xr.isPresenting) {
    // Three copies this frame's eye pose to the regular camera later, inside render().
    headsetView.copy(gl.xr.getCamera().matrix);
    if (camera.parent) headsetView.premultiply(camera.parent.matrixWorld);
    headsetView.decompose(eye, turned, scale);
  } else {
    camera.updateWorldMatrix(true, false);
    camera.matrixWorld.decompose(eye, turned, scale);
  }
}

const DirectionalSceneLight = memo(function DirectionalSceneLight({
  light,
  casters,
}: {
  light: SceneLight;
  casters?: ShadowCasters;
}) {
  const ref = useRef<DirectionalLight>(null);
  const invalidate = useThree((s) => s.invalidate);
  const [x, y, z] = light.position;
  const direction = useMemo(() => new Vector3(x, y, z).normalize(), [x, y, z]);
  useLayoutEffect(() => {
    const current = ref.current!;
    // Brightness and color do not change the view from a light.
    current.shadow.needsUpdate = !!casters;
    if (!casters) {
      // Three keeps its depth target when castShadow changes on a mounted light.
      current.shadow.dispose();
      current.shadow.map = null;
      current.shadow.mapPass = null;
      current.target.position.set(0, 0, 0);
      current.target.updateMatrixWorld();
      current.position.copy(direction);
    }
    invalidate();
  }, [direction, light.camera, casters, invalidate]);
  useFrame((state) => {
    const current = ref.current!;
    if (light.camera) {
      readView(state);
      current.position.copy(direction).applyQuaternion(turned);
    } else if (casters?.beginRender(current, current.shadow.needsUpdate)) {
      fitShadow(current, direction, casters.center, casters.radius);
    } else if (casters?.translation) {
      // The depth image is unchanged in the light's frame. Move only its projection.
      current.position.add(casters.translation);
      current.target.position.add(casters.translation);
      current.updateMatrixWorld();
      current.target.updateMatrixWorld();
      current.shadow.updateMatrices(current);
    }
  });
  return (
    <directionalLight
      ref={ref}
      color={light.color}
      intensity={light.intensity}
      castShadow={!!casters}
      shadow-autoUpdate={false}
      shadow-mapSize={[shadowSize, shadowSize]}
      shadow-bias={shadowBias}
    />
  );
});

const PointSceneLight = memo(function PointSceneLight({ light }: { light: SceneLight }) {
  const ref = useRef<PointLight>(null);
  const invalidate = useThree((s) => s.invalidate);
  useLayoutEffect(() => {
    invalidate();
  }, [light, invalidate]);
  useFrame((state) => {
    const current = ref.current!;
    if (!light.camera && !state.gl.xr.isPresenting) {
      current.distance = light.range;
      return;
    }
    readView(state);
    // The shader measures range from the camera, which a headset places in a room of meters.
    current.distance = light.range / scale.x;
    if (light.camera) current.position.fromArray(light.position).applyQuaternion(turned).add(eye);
  });
  return (
    <pointLight
      ref={ref}
      position={light.camera ? undefined : light.position}
      color={light.color}
      intensity={light.intensity}
      distance={light.range}
      decay={0}
    />
  );
});

function Exposure() {
  const exposure = useEditor((s) => sceneLighting(s).exposure);
  const gl = useThree((s) => s.gl),
    invalidate = useThree((s) => s.invalidate);
  useLayoutEffect(() => {
    gl.toneMappingExposure = exposure;
    invalidate();
  }, [gl, exposure, invalidate]);
  return null;
}

function Lights({ casters }: { casters?: ShadowCasters }) {
  const lights = useEditor((s) => sceneLighting(s).lights),
    ambient = useEditor((s) => sceneLighting(s).ambient),
    sky = useEditor((s) => sceneLighting(s).sky),
    ground = useEditor((s) => sceneLighting(s).ground),
    hemisphere = useEditor((s) => sceneLighting(s).hemisphere);
  return (
    <>
      <Exposure />
      <ambientLight intensity={ambient} />
      <hemisphereLight color={sky} groundColor={ground} intensity={hemisphere} />
      {lights.map((light) =>
        !light.enabled ? null : light.kind === 'directional' ? (
          <DirectionalSceneLight
            key={`${light.id}:directional`}
            light={light}
            casters={light.castShadow && !light.camera ? casters : undefined}
          />
        ) : (
          <PointSceneLight key={`${light.id}:point`} light={light} />
        ),
      )}
    </>
  );
}

const groundSize = 256;

/** The nearest surface seen from below determines opacity, independent of draw order. */
function groundResources(plane: PlaneGeometry) {
  const target = new WebGLRenderTarget(groundSize, groundSize);
  const blurred = new WebGLRenderTarget(groundSize, groundSize, {
    depthBuffer: false,
  });
  const camera = new OrthographicCamera();
  camera.layers.set(groundLayer);
  camera.rotation.x = Math.PI / 2;
  const depth = new GroundDepth();
  // Convolve the original nine-tap filters at 2.5 and 1 texel spacing. Each
  // bilinear lookup combines two adjacent weights, in one pass per axis.
  const blur = new ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      source: { value: target.texture },
      direction: { value: new Vector2() },
      coverage: { value: target.texture.repeat },
    },
    vertexShader: `uniform vec2 coverage;
      varying vec2 vUv;
      void main() {
        vec2 p = (uv * 2.0 - 1.0) * coverage;
        vUv = p * 0.5 + 0.5;
        gl_Position = vec4(p, 0.0, 1.0);
      }`,
    fragmentShader: `uniform sampler2D source;
      uniform vec2 direction;
      varying vec2 vUv;
      float pairAt(float distance) {
        vec2 d = direction * distance;
        return texture2D(source, vUv + d).a + texture2D(source, vUv - d).a;
      }
      void main() {
        float alpha = texture2D(source, vUv).a * 0.059468565
          + pairAt(1.48406045) * 0.122632338
          + pairAt(3.49180820) * 0.111269530
          + pairAt(5.49284860) * 0.091158178
          + pairAt(7.45654054) * 0.070111233
          + pairAt(9.40483931) * 0.044863170
          + pairAt(11.37413605) * 0.022948470
          + pairAt(13.35714286) * 0.007282800;
        gl_FragColor = vec4(0.0, 0.0, 0.0, alpha);
      }`,
  });
  const blurPlane = new Mesh(plane, blur);
  blurPlane.frustumCulled = false;
  blurPlane.layers.set(groundLayer);
  return {
    target,
    blurred,
    camera,
    depth,
    blur,
    blurPlane,
    lastDeformation: -Infinity,
    pending: false,
    dispose() {
      for (const resource of [target, blurred, depth, blur]) resource.dispose();
    },
  };
}

// Keep the sample's softness at any scene scale. The textures themselves never resize.
const groundReference = 76;
function GroundShadow({ casters }: { casters: ShadowCasters }) {
  const surface = useRef<Mesh<PlaneGeometry, MeshBasicMaterial>>(null);
  const resources = useRef<ReturnType<typeof groundResources>>(null);
  useLayoutEffect(() => {
    const mesh = surface.current!;
    const kit = groundResources(mesh.geometry);
    resources.current = kit;
    mesh.material.map = kit.target.texture;
    mesh.material.needsUpdate = true;
    casters.reset();
    return () => {
      resources.current = null;
      mesh.material.map = null;
      kit.dispose();
    };
  }, [casters]);
  useFrame(({ gl, scene, clock, invalidate }) => {
    const kit = resources.current;
    if (!kit || (casters.deferred && !kit.pending)) return;
    const mesh = surface.current!;
    mesh.visible = !casters.empty;
    if (!mesh.visible) return;
    // Dense brush strokes can reuse the soft floor image for up to 50 ms,
    // independently of the sharper direct shadows. Always draw the final shape
    // on the first quiet frame, including when rendering on demand.
    const deforming = casters.deforming && casters.triangles > denseTriangles;
    if (deforming && clock.elapsedTime - kit.lastDeformation < 0.05) {
      kit.pending = true;
      invalidate();
      return;
    }
    kit.lastDeformation = deforming ? clock.elapsedTime : -Infinity;
    const shift = casters.translation;
    if (!casters.beginRender(mesh, kit.pending || !!shift?.y)) {
      if (shift) mesh.position.add(shift);
      return;
    }
    kit.pending = false;
    const { center, radius } = casters;
    const step = radius / groundReference;
    const size = 300 * step;
    const cell = size / groundSize;
    mesh.position.set(
      Math.round(center.x / cell) * cell,
      -0.1 * Math.min(step, 1),
      Math.round(center.z / cell) * cell,
    );
    const { camera, target, blurred, blurPlane, blur } = kit;
    // Only blend the occupied rectangle and the 14-texel reach of the blur, with a
    // texel on each side for filtering and snapping the center. Keep the same UVs.
    const { min, max } = casters.bounds;
    const width = Math.min(size, max.x - min.x + 32 * cell);
    const depth = Math.min(size, max.z - min.z + 32 * cell);
    mesh.scale.set(width, depth, 1);
    target.texture.repeat.set(width / size, depth / size);
    target.texture.offset.set((1 - width / size) / 2, (1 - depth / size) / 2);
    camera.position.copy(mesh.position);
    camera.left = camera.bottom = -size / 2;
    camera.right = camera.top = size / 2;
    camera.near = 0;
    camera.far = 160 * step;
    camera.updateProjectionMatrix();

    const background = scene.background,
      override = scene.overrideMaterial;
    const previous = gl.getRenderTarget();
    const face = gl.getActiveCubeFace(),
      level = gl.getActiveMipmapLevel();
    try {
      scene.background = null;
      scene.overrideMaterial = kit.depth;
      gl.setRenderTarget(target);
      gl.render(scene, camera);
      blur.uniforms.source.value = target.texture;
      blur.uniforms.direction.value.set(1 / groundSize, 0);
      gl.setRenderTarget(blurred);
      gl.render(blurPlane, camera);
      blur.uniforms.source.value = blurred.texture;
      blur.uniforms.direction.value.set(0, 1 / groundSize);
      gl.setRenderTarget(target);
      gl.render(blurPlane, camera);
    } finally {
      gl.setRenderTarget(previous, face, level);
      scene.overrideMaterial = override;
      scene.background = background;
    }
  });
  return (
    // Composite behind the transparent grid even when their centers swap camera depth.
    <mesh ref={surface} rotation-x={Math.PI / 2} name="ground-shadow" renderOrder={-1}>
      <planeGeometry />
      <meshBasicMaterial
        side={BackSide}
        transparent
        toneMapped={false}
        opacity={0.48}
        depthWrite={false}
      />
    </mesh>
  );
}

/** World shadows follow the casting parts, independently of camera motion and UI renders. */
export const SceneLighting = memo(function SceneLighting() {
  const headset = useXR((s) => !!s.session);
  const shadows = useEditor((s) => {
    if (!sceneLighting(s).shadows) return false;
    if (!headset) return true;
    let count = 0;
    for (const part of s.scene.parts) {
      if (part.visible) count += triangleCount(part.geometry);
      if (count > denseTriangles) return false;
    }
    return true;
  });
  const casters = useMemo(() => (shadows ? new ShadowCasters() : undefined), [shadows, headset]);
  const canvas = useThree((s) => s.gl.domElement);
  const invalidate = useThree((s) => s.invalidate);
  useLayoutEffect(() => {
    const restore = () => {
      casters?.reset();
      invalidate();
    };
    canvas.addEventListener('webglcontextrestored', restore);
    return () => canvas.removeEventListener('webglcontextrestored', restore);
  }, [canvas, casters, invalidate]);
  // After the headset places held parts, before the viewport combines upload ranges.
  useFrame(() => {
    casters?.update(partMeshes.values());
    // Flush a sub-texel stroke on the next frame even if input stops.
    if (casters?.deferred) invalidate();
  }, -2);
  return (
    <>
      <Lights casters={casters} />
      {casters && !headset ? <GroundShadow casters={casters} /> : null}
    </>
  );
});
