import { useEffect, useMemo } from 'react';
import { DoubleSide, MeshBasicMaterial, Quaternion, Vector3 } from 'three';
import { activeBrush } from '../core/editor-brush';
import {
  brushingRefine,
  paintingRefine,
  paintingWarpArea,
  paintingWarpRegion,
  useEditor,
} from '../core/store';
import { useAssembly } from '../hooks/useAssembly';
import { contactColors, patchGeometry } from '../core/surfaces';
import { worldNormal, worldPoint } from '../core/geometry';
import { editorAlignment } from '../core/alignment';
import { partDisplay } from '../core/alignment-visibility';
import type { Part, SurfacePatch, SurfacePoint } from '../core/types';
import { pointAccent } from './WarpStroke';

export const warpRegionColor = '#80cbc4';
export const seamColor = '#ffb331';

/** The patch's S/T label is drawn by the annotation layer. */
export function PaintedPatch({
  part,
  patch,
  color,
}: {
  part: Part;
  patch: SurfacePatch;
  color: string;
}) {
  const geometry = useMemo(
    () => patchGeometry(part.geometry, patch.faces),
    [part.geometry, patch.faces],
  );
  useEffect(() => () => geometry.dispose(), [geometry]);
  const display = useEditor((s) => partDisplay(s, part.id));
  if (!part.visible || display === 'hidden' || !patch.faces.length) return null;
  return (
    <group position={part.position} quaternion={part.quaternion} scale={part.scale}>
      <mesh geometry={geometry} raycast={() => {}} renderOrder={5}>
        <meshBasicMaterial
          color={color}
          side={DoubleSide}
          transparent
          opacity={display === 'ghost' ? 0.12 : 0.65}
          depthWrite={false}
          polygonOffset
          polygonOffsetFactor={-3}
          polygonOffsetUnits={-3}
        />
      </mesh>
    </group>
  );
}

export function SurfacePaintOverlay() {
  const pairs = useEditor((s) => s.operation.surfacePairs),
    parts = useEditor((s) => s.scene.parts),
    visible = useEditor(
      (s) => s.tool === 'align' && s.operation.mode === 'surface' && !s.view.explode,
    );
  if (!visible) return null;
  return (
    <>
      <FlushPreview />
      {pairs.flatMap((pair, index) =>
        (['source', 'target'] as const).map((side) => {
          const patch = pair[side],
            part = parts.find((part) => part.id === patch?.partId);
          return patch && part ? (
            <PaintedPatch
              key={`${pair.id}-${side}`}
              part={part}
              patch={patch}
              color={contactColors[index % contactColors.length]}
            />
          ) : null;
        }),
      )}
    </>
  );
}

function FlushPreview() {
  const isolated = useEditor((s) => s.isolated),
    nearbyParts = useEditor((s) => s.nearbyParts),
    tool = useEditor((s) => s.tool);
  const material = useMemo(
    () =>
      new MeshBasicMaterial({
        color: '#63e5ec',
        transparent: true,
        opacity: 0.3,
        depthWrite: false,
        side: DoubleSide,
      }),
    [],
  );
  useEffect(() => () => material.dispose(), [material]);
  const scene = useAssembly(),
    operation = useEditor((state) => state.operation),
    painting = useEditor((state) => state.painting),
    clip = useEditor((state) => state.view.clip);
  const parts = useMemo(() => {
    if (painting || operation.surfaceMethod !== 'flush') return [];
    try {
      const originalParts = new Map(scene.parts.map((part) => [part.id, part]));
      return editorAlignment(scene, operation, clip).parts.filter((part) => {
        const original = originalParts.get(part.id)!;
        return (
          part.visible &&
          partDisplay({ tool, operation, isolated, nearbyParts }, part.id) === 'solid' &&
          (part.position.some((value, i) => Math.abs(value - original.position[i]) > 1e-6) ||
            part.quaternion.some((value, i) => Math.abs(value - original.quaternion[i]) > 1e-6))
        );
      });
    } catch {
      return [];
    }
  }, [scene, operation, painting, clip, tool, isolated, nearbyParts]);
  return (
    <>
      {parts.map((part) => (
        <mesh
          key={part.id}
          name={`flush-preview:${part.id}`}
          geometry={part.geometry}
          material={material}
          position={part.position}
          quaternion={part.quaternion}
          scale={part.scale}
          raycast={() => {}}
          renderOrder={4}
          dispose={null}
        />
      ))}
    </>
  );
}

export function PaintCursor({ part, hit }: { part: Part; hit: SurfacePoint | null }) {
  const radius = useEditor((s) => activeBrush(s)?.radius(s) ?? 0),
    erase = useEditor((s) => s.brushErase),
    op = useEditor((s) => s.operation),
    tool = useEditor((s) => s.tool),
    navigationMode = useEditor((s) => (s.temporaryOrbit ? 'orbit' : s.navigationMode)),
    pivotPicking = useEditor((s) => s.pivotPicking);
  const snapArea = useEditor((s) => s.tool === 'snaps' && s.snapMode === 'area');
  const warpRegion = useEditor((s) => paintingWarpRegion(s) && s.warp!.partId === part.id);
  const warpArea = useEditor((s) => paintingWarpArea(s) && s.warp!.partId === part.id);
  const refinePaint = useEditor((s) => paintingRefine(s) && s.refine!.partId === part.id);
  const markingSeams = useEditor(
    (s) => s.refine?.mode === 'region' && s.refine.surface.tool === 'seams',
  );
  const refineBrush = useEditor((s) => brushingRefine(s) && s.refine!.partId === part.id);
  const contact = tool === 'align' && op.mode === 'surface' && !!op.activeSurface;
  if (
    !hit ||
    (!contact && !snapArea && !warpRegion && !warpArea && !refinePaint && !refineBrush) ||
    navigationMode ||
    pivotPicking
  )
    return null;
  const index = op.surfacePairs.findIndex((pair) => pair.id === op.activeSurface?.pairId);
  const normal = worldNormal(part, hit),
    position = worldPoint(part, hit).addScaledVector(normal, 0.03);
  const rotation = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), normal);
  return (
    <group position={position} quaternion={rotation}>
      <mesh raycast={() => {}} renderOrder={20}>
        <ringGeometry args={[radius, radius + Math.max(radius * 0.025, 0.035), 64]} />
        <meshBasicMaterial
          color={
            warpArea || refineBrush
              ? pointAccent
              : erase
                ? '#f18c8c'
                : refinePaint && markingSeams
                  ? seamColor
                  : snapArea || warpRegion || refinePaint
                    ? warpRegionColor
                    : contactColors[index % contactColors.length]
          }
          side={DoubleSide}
          depthTest={false}
          transparent
          opacity={0.9}
        />
      </mesh>
    </group>
  );
}
