import { memo, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import {
  BackSide,
  Layers,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  Quaternion,
  ShaderMaterial,
  Sphere,
  UniformsUtils,
  Vector3,
  WebGLRenderTarget,
} from 'three';
import type { DirectionalLight, PointLight } from 'three';
import { HorizontalBlurShader } from 'three/addons/shaders/HorizontalBlurShader.js';
import { VerticalBlurShader } from 'three/addons/shaders/VerticalBlurShader.js';
import { sceneBounds, triangleCount } from '../core/geometry';
import { sceneLighting, useEditor } from '../core/store';
import { useXR } from '../core/xr-session';
import { partMeshes } from '../xr/part-meshes';
import { groundLayer, ShadowCasters } from './shadow-casters';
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

// In scene radii. Directional lights sit inside their shadow camera's depth range, and on the
// sample scene the shadow texels and the 0.2 mm bias match the editor's original fixed rig.
const lightDistance = 3;
const shadowExtent = 1.45;
const shadowNear = 1;
const shadowFar = 5;
const shadowBias = -0.00066;

// A headset draws the scene twice each frame and has a phone's graphics, so past this many
// triangles it goes without the extra pass that shadows need.
const headsetShadowTriangles = 300_000;

const scratch = new Vector3();
const turned = new Quaternion();

function DirectionalSceneLight({ light, casters }: { light: SceneLight; casters?: ShadowCasters }) {
  const ref = useRef<DirectionalLight>(null);
  const invalidate = useThree((s) => s.invalidate);
  const [x, y, z] = light.position;
  const direction = useMemo(() => new Vector3(x, y, z).normalize(), [x, y, z]);
  useLayoutEffect(() => {
    const current = ref.current!;
    // Brightness and color do not change the view from a light.
    current.shadow.needsUpdate = !!casters;
    if (!casters) {
      current.target.position.set(0, 0, 0);
      current.target.updateMatrixWorld();
      current.position.copy(direction);
    }
    invalidate();
  }, [direction, light.camera, casters, invalidate]);
  useFrame(({ camera }) => {
    const current = ref.current!;
    if (light.camera) {
      // In a headset the camera sits in the room, which is itself turned within the scene.
      current.position.copy(direction).applyQuaternion(camera.getWorldQuaternion(turned));
    } else if (casters && (casters.changed || current.shadow.needsUpdate)) {
      const { center, radius } = casters.frame;
      current.target.position.copy(center);
      current.target.updateMatrixWorld();
      current.position.copy(center).addScaledVector(direction, lightDistance * radius);
      const view = current.shadow.camera;
      view.left = view.bottom = -shadowExtent * radius;
      view.right = view.top = shadowExtent * radius;
      view.near = shadowNear * radius;
      view.far = shadowFar * radius;
      view.updateProjectionMatrix();
      current.shadow.needsUpdate = true;
    }
  });
  return (
    <directionalLight
      ref={ref}
      color={light.color}
      intensity={light.intensity}
      castShadow={!!casters}
      shadow-autoUpdate={false}
      shadow-mapSize={[2048, 2048]}
      shadow-bias={shadowBias}
    />
  );
}

function PointSceneLight({ light }: { light: SceneLight }) {
  const ref = useRef<PointLight>(null);
  const invalidate = useThree((s) => s.invalidate);
  useLayoutEffect(() => {
    invalidate();
  }, [light, invalidate]);
  useFrame(({ camera }) => {
    if (!ref.current) return;
    // The shader measures range from the camera, which a headset places in a room of meters.
    ref.current.distance = light.range / camera.getWorldScale(scratch).x;
    if (!light.camera) return;
    camera.updateMatrixWorld();
    // Not the camera's matrix, which in a headset also carries the scale of the room.
    ref.current.position
      .fromArray(light.position)
      .applyQuaternion(camera.getWorldQuaternion(turned))
      .add(camera.getWorldPosition(scratch));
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
}

function Lights({ casters }: { casters?: ShadowCasters }) {
  const lighting = useEditor(sceneLighting);
  const gl = useThree((s) => s.gl),
    invalidate = useThree((s) => s.invalidate);
  useLayoutEffect(() => {
    gl.toneMappingExposure = lighting.exposure;
    invalidate();
  }, [gl, lighting.exposure, invalidate]);
  return (
    <>
      <ambientLight intensity={lighting.ambient} />
      <hemisphereLight
        color={lighting.sky}
        groundColor={lighting.ground}
        intensity={lighting.hemisphere}
      />
      {lighting.lights.map((light) =>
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

const blurMaterial = (shader: typeof HorizontalBlurShader | typeof VerticalBlurShader) => {
  const material = new ShaderMaterial({
    ...shader,
    uniforms: UniformsUtils.clone(shader.uniforms),
  });
  material.depthTest = false;
  return material;
};

/** The nearest surface seen from below determines opacity, independent of draw order. */
function groundResources() {
  const target = new WebGLRenderTarget(256, 256);
  const blurred = new WebGLRenderTarget(256, 256, { depthBuffer: false });
  const camera = new OrthographicCamera();
  camera.layers.set(groundLayer);
  camera.rotation.x = Math.PI / 2;
  const depth = new ShaderMaterial({
    vertexShader: `void main() {
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
    fragmentShader: `void main() {
      gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0 - gl_FragCoord.z);
    }`,
  });
  const plane = new PlaneGeometry(1, 1).rotateX(Math.PI / 2);
  const horizontal = blurMaterial(HorizontalBlurShader);
  const vertical = blurMaterial(VerticalBlurShader);
  const blurPlane = new Mesh(plane, horizontal);
  blurPlane.layers.set(groundLayer);
  return {
    target,
    blurred,
    camera,
    depth,
    plane,
    horizontal,
    vertical,
    blurPlane,
    dispose() {
      for (const resource of [target, blurred, depth, plane, horizontal, vertical])
        resource.dispose();
    },
  };
}

// Keep the sample's softness at any scene scale. The textures themselves never resize.
const groundReference = 80;
function GroundShadow({ casters }: { casters: ShadowCasters }) {
  const surface = useRef<Mesh>(null);
  const kit = useMemo(groundResources, []);
  useEffect(() => () => kit.dispose(), [kit]);
  useFrame(({ gl, scene }) => {
    const mesh = surface.current!;
    mesh.visible = !casters.empty;
    if (!mesh.visible || !casters.changed) return;
    const { center, radius } = casters.frame;
    const step = 2 ** Math.round(Math.log2(radius / groundReference));
    const size = 300 * step;
    const cell = size / 256;
    mesh.position.set(
      Math.round(center.x / cell) * cell,
      -0.1 * Math.min(step, 1),
      Math.round(center.z / cell) * cell,
    );
    mesh.scale.setScalar(size);
    const { camera, target, blurred, blurPlane, horizontal, vertical } = kit;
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
      blurPlane.position.copy(mesh.position);
      blurPlane.position.y += camera.far / 2;
      blurPlane.scale.setScalar(size);
      horizontal.uniforms.tDiffuse.value = target.texture;
      vertical.uniforms.tDiffuse.value = blurred.texture;
      for (const amount of [2.5, 1]) {
        horizontal.uniforms.h.value = vertical.uniforms.v.value = amount / 256;
        blurPlane.material = horizontal;
        gl.setRenderTarget(blurred);
        gl.render(blurPlane, camera);
        blurPlane.material = vertical;
        gl.setRenderTarget(target);
        gl.render(blurPlane, camera);
      }
    } finally {
      gl.setRenderTarget(previous, face, level);
      scene.overrideMaterial = override;
      scene.background = background;
    }
  });
  return (
    <mesh ref={surface} geometry={kit.plane} name="ground-shadow">
      <meshBasicMaterial
        side={BackSide}
        transparent
        toneMapped={false}
        map={kit.target.texture}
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
      if (count > headsetShadowTriangles) return false;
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
  // After the headset places held parts, before the lights and the ground camera.
  useFrame(() => casters?.update(partMeshes.values()), -1);
  return (
    <>
      <Lights casters={casters} />
      {casters && !headset ? <GroundShadow casters={casters} /> : null}
    </>
  );
});
