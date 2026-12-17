import { Billboard, Line, ScreenSizer } from '@react-three/drei';
import { useMemo } from 'react';
import { partMatrix, vec } from '../core/geometry';
import { hiddenByIsolation } from '../core/isolation';
import { snapPath } from '../core/snapping';
import { useEditor } from '../core/store';
import type { Part, SnapGuide, Vec3 } from '../core/types';
import { useAssembly } from '../hooks/useAssembly';
import { PaintedPatch } from './SurfacePainter';

const idle = '#74ead9',
  selected = '#ffb568',
  engaged = '#9bff98',
  outline = '#142027';
const overlay = { depthTest: false, depthWrite: false, toneMapped: false, transparent: true };
const ignore = () => {};

function Marker({
  part,
  point,
  color,
  small = false,
  highlight = false,
}: {
  part: Part;
  point: Vec3;
  color: string;
  small?: boolean;
  highlight?: boolean;
}) {
  const radius = small ? 3 : 5;
  const layer = color === engaged ? 980 : 970;
  return (
    <ScreenSizer position={vec(point).applyMatrix4(partMatrix(part))}>
      <Billboard>
        <mesh renderOrder={layer} raycast={ignore}>
          <circleGeometry args={[radius + 1.5, 24]} />
          <meshBasicMaterial color={outline} {...overlay} />
        </mesh>
        <mesh renderOrder={layer + 1} raycast={ignore}>
          <circleGeometry args={[radius, 24]} />
          <meshBasicMaterial color={color} {...overlay} />
        </mesh>
        {highlight && (
          <mesh renderOrder={layer + 2} raycast={ignore}>
            <ringGeometry args={[radius + 3, radius + 5, 32]} />
            <meshBasicMaterial color={color} {...overlay} />
          </mesh>
        )}
      </Billboard>
    </ScreenSizer>
  );
}

function Guide({
  part,
  guide,
  color,
  active,
}: {
  part: Part;
  guide: SnapGuide;
  color: string;
  active: boolean;
}) {
  if (guide.kind === 'point')
    return <Marker part={part} point={guide.point} color={color} highlight={active} />;
  if (guide.kind === 'area')
    return (
      <PaintedPatch part={part} patch={{ partId: part.id, faces: guide.faces }} color={color} />
    );
  const path = snapPath(guide);
  return (
    <>
      <group position={part.position} quaternion={part.quaternion} scale={part.scale}>
        {[outline, color].map((stroke, i) => (
          <Line
            key={i}
            points={path}
            color={stroke}
            lineWidth={(active ? 3 : 2) + (i ? 0 : 2)}
            renderOrder={960 + i}
            raycast={ignore}
            {...overlay}
          />
        ))}
      </group>
      {guide.points.map((point, i) => (
        <Marker key={i} part={part} point={point} color={color} small />
      ))}
    </>
  );
}

export function SnapOverlay() {
  const { parts, joints } = useAssembly();
  const selectedIds = useEditor((s) => s.selected),
    active = useEditor((s) => s.activeSnap);
  const visible = useEditor(
    (s) =>
      !s.view.explode &&
      (s.tool === 'snaps' ||
        (s.view.modelSnap && ['translate', 'rotate', 'transform', 'scale'].includes(s.tool))),
  );
  const isolated = useEditor((s) => s.isolated),
    nearby = useEditor((s) => s.nearbyParts);
  const draft = useEditor((s) => s.snapDraft);
  const preview = useMemo<SnapGuide | null>(() => {
    if (!draft) return null;
    const { points } = draft;
    if (points.length === 1) return { kind: 'point', id: 'draft', point: points[0] };
    return points.length === 2
      ? { kind: 'line', id: 'draft', points: [points[0], points[1]] }
      : { kind: 'curve', id: 'draft', points };
  }, [draft]);
  if (!visible) return null;
  return parts.map((part) => {
    if (
      (!part.snaps?.length && draft?.partId !== part.id) ||
      !part.visible ||
      hiddenByIsolation(isolated, nearby, part.id)
    )
      return null;
    const chosen = selectedIds.includes(part.id);
    const connected = joints.find((j) => j.snap && j.keepConnected && j.childId === part.id);
    return (
      <group key={part.id}>
        {part.snaps?.map((guide) => (
          <Guide
            key={guide.id}
            part={part}
            guide={guide}
            color={chosen ? selected : idle}
            active={chosen && active === guide.id}
          />
        ))}
        {preview && draft?.partId === part.id && (
          <Guide part={part} guide={preview} color="#fff5d6" active />
        )}
        {connected && (
          <Marker part={part} point={connected.childAnchor} color={engaged} highlight />
        )}
      </group>
    );
  });
}
