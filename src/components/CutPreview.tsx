import { useLayoutEffect, useState } from 'react';
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber';
import { Edges, Line } from '@react-three/drei';
import { Focus, Minus, Plus } from 'lucide-react';
import { DoubleSide, Plane, Vector3, type Box3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { keyOutline, type CutKeys, type cutFrame } from '../core/cut';
import type { CutPieces } from '../core/cut-job';
import type { Part } from '../core/types';
import { IconButton } from './ui';

type Frame = ReturnType<typeof cutFrame>;
export type CutView = 'both' | 'A' | 'B';

function Camera({
  size,
  bounds,
  view,
  frame,
  controls,
}: {
  size: number;
  bounds?: Box3;
  view: CutView | 'plane';
  frame: Frame;
  controls: { reset: number; zoom: number };
}) {
  const {
    camera,
    gl,
    invalidate,
    size: { width, height },
  } = useThree();
  // Keep the user's orbit while the cutting plane is tilted. In review, turn
  // toward the exposed face when the user chooses either piece on its own.
  const rotation = view === 'plane' ? null : frame.rotation;
  useLayoutEffect(() => {
    const eye = new Vector3(0.65, 0.55, 1);
    // A detached hand or foot can sit far from the center of the original
    // model. Frame the actual piece when inspecting it on its own.
    const target = bounds
      ? bounds.getCenter(new Vector3()).applyMatrix4(frame.centered)
      : new Vector3();
    camera.up.set(0, 1, 0);
    if (rotation) {
      if (view === 'both') {
        eye.set(0.5, -1, 0.55);
        camera.up.set(0, 0, 1);
      } else eye.set(0.25, -0.35, view === 'A' ? 1 : -1);
      eye.applyQuaternion(rotation);
      camera.up.applyQuaternion(rotation);
    }
    camera.position.copy(eye.normalize().multiplyScalar(size * 2)).add(target);
    camera.near = size * 0.001;
    camera.far = size * 5;
    camera.zoom = Math.min(width, height) / (size * (view === 'both' ? 1.4 : 1.04));
    camera.lookAt(target);
    camera.updateProjectionMatrix();
    const orbit = new OrbitControls(camera, gl.domElement);
    orbit.target.copy(target);
    orbit.update();
    const draw = () => invalidate();
    orbit.addEventListener('change', draw);
    orbit.zoomToCursor = true;
    invalidate();
    return () => {
      orbit.removeEventListener('change', draw);
      orbit.dispose();
    };
  }, [camera, gl, invalidate, width, height, view, rotation, size, bounds, controls.reset]);
  useLayoutEffect(() => {
    if (!controls.zoom) return;
    camera.zoom *= controls.zoom > 0 ? 1.25 : 0.8;
    camera.updateProjectionMatrix();
    invalidate();
  }, [camera, invalidate, controls.zoom]);
  return null;
}

// Show the actual mating outlines even when a socket floor and its rim
// have the same lighting. Their position follows the same frame as the solid.
function KeyRims({ keys, side }: { keys: CutKeys; side: number }) {
  const socket = side === (keys.reverse ? 0 : 1);
  const outline = keyOutline(keys, socket ? keys.clearance : 0);
  const z = (side ? -1 : 1) * ((socket ? 0 : keys.depth) + 0.002);
  const points = [...outline, outline[0]].map(([x, y]) => new Vector3(x, y, z));
  return keys.centers.map(([x, y], i) => (
    <Line key={i} position={[x, y, 0]} points={points} color="#362c24" lineWidth={1.4} />
  ));
}

const sideColors = ['#e69960', '#83b5d8'];

export function CutPreview({
  part,
  frame,
  offset,
  pieces,
  keys,
  gap,
  view,
  onPick,
}: {
  part: Part;
  frame: Frame;
  offset: number;
  pieces: CutPieces | null;
  keys: CutKeys;
  gap: number;
  view: CutView;
  onPick: (offset: number) => void;
}) {
  const [controls, setControls] = useState({ reset: 0, zoom: 0 });
  const { centered, normal, rotation, size } = frame;
  const bounds = pieces && view !== 'both' ? pieces[view === 'A' ? 0 : 1].boundingBox : null;
  const diameter =
    (bounds ?? part.geometry.boundingBox!)
      .getSize(new Vector3())
      .multiply(new Vector3(...part.scale))
      .length() || 1;
  const plane = new Plane(normal, -offset);
  const pick = (event: ThreeEvent<MouseEvent>) => {
    if (event.delta <= 3 && event.button === 0) onPick(event.point.dot(normal));
  };
  return (
    <div className="cut-preview" aria-label={pieces ? 'Cut pieces in 3D' : 'Cut plane in 3D'}>
      <Canvas
        resize={{ debounce: 0 }}
        orthographic
        frameloop="demand"
        dpr={[1, 2]}
        onCreated={({ gl }) => {
          gl.localClippingEnabled = true;
        }}
      >
        <Camera
          size={diameter}
          bounds={bounds ?? undefined}
          view={pieces ? view : 'plane'}
          frame={frame}
          controls={controls}
        />
        <hemisphereLight intensity={1.55} color="#fffaf5" groundColor="#acb9ca" />
        <directionalLight position={[4, 7, 5]} intensity={2.3} />
        <directionalLight position={[-4, -2, -6]} intensity={1.5} />
        {sideColors.map((color, index) => (
          <group
            key={index}
            visible={!pieces || view === 'both' || view === (index ? 'B' : 'A')}
            position={normal
              .clone()
              .multiplyScalar(
                pieces && view === 'both' ? diameter * gap * (index ? 0.25 : -0.25) : 0,
              )}
          >
            <mesh
              matrix={centered}
              matrixAutoUpdate={false}
              geometry={pieces ? pieces[index] : part.geometry}
              onClick={!pieces && !index ? pick : undefined}
            >
              <meshStandardMaterial
                color={color}
                roughness={0.7}
                clippingPlanes={pieces ? null : [index ? plane : plane.clone().negate()]}
              />
            </mesh>
            {pieces && keys.centers.length > 0 && (view !== 'both' || gap > 0) && (
              <group position={normal.clone().multiplyScalar(offset)} quaternion={rotation}>
                <KeyRims keys={keys} side={index} />
              </group>
            )}
          </group>
        ))}
        {!pieces && (
          <mesh position={normal.clone().multiplyScalar(offset)} quaternion={rotation}>
            <planeGeometry args={[size.x * 1.16, size.y * 1.16]} />
            <meshBasicMaterial
              color="#ffdbb0"
              transparent
              opacity={0.18}
              side={DoubleSide}
              depthWrite={false}
            />
            <Edges color="#ffd49d" />
          </mesh>
        )}
      </Canvas>
      <div className="cut-camera">
        <IconButton
          label="Zoom in on cut"
          onClick={() => setControls({ ...controls, zoom: Math.abs(controls.zoom) + 1 })}
        >
          <Plus size={15} />
        </IconButton>
        <IconButton
          label="Zoom out of cut"
          onClick={() => setControls({ ...controls, zoom: -Math.abs(controls.zoom) - 1 })}
        >
          <Minus size={15} />
        </IconButton>
        <IconButton
          label="Reset cut view"
          onClick={() => setControls({ reset: controls.reset + 1, zoom: 0 })}
        >
          <Focus size={15} />
        </IconButton>
      </div>
      <div className="cut-legend">
        {sideColors.map((color, i) => (
          <span key={i}>
            <i style={{ background: color }} />
            Piece {i ? 'B' : 'A'}
          </span>
        ))}
      </div>
      <div className="cut-caption">
        {pieces
          ? 'Drag to orbit · Scroll to zoom'
          : 'Click the model to move the plane · Drag to orbit'}
      </div>
    </div>
  );
}
