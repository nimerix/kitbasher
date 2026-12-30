import {
  Component,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import type { ThreeEvent } from '@react-three/fiber';
import {
  Billboard,
  Edges,
  GizmoHelper,
  GizmoViewcube,
  Line,
  OrthographicCamera,
  PerspectiveCamera,
  ScreenSizer,
} from '@react-three/drei';
import { DoubleSide, Mesh, Object3D, Quaternion, Vector3 } from 'three';
import type { BufferAttribute, BufferGeometry, ShaderMaterial } from 'three';
import {
  batchMeshUploads,
  displayProxy,
  displayTarget,
  proxyThreshold,
  sourceRaycast,
  useDisplayPerformance,
  shouldDrawProxy,
} from '../core/display-performance';
import {
  Box,
  Boxes,
  Moon,
  Sun,
  ChevronDown,
  Focus,
  Grid2X2,
  Layers3,
  Maximize,
  ScanEye,
  ScanLine,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { selectionOutline } from './selection-outline';
import { StudioBackdrop, useDarkViewport } from './StudioBackdrop';
import { pickRaycast, prepareForPicking } from '../core/bvh';
import {
  partMatrix,
  quat,
  transformFromMatrix,
  triangleCount,
  vec,
  worldPoint,
} from '../core/geometry';
import {
  isWarpDragging,
  measureDistance,
  paintingWarpArea,
  paintingWarpRegion,
  paintingRefine,
  brushingRefine,
  sceneLighting,
  refitWarpTree,
  shownRefinePreview,
  useEditor,
} from '../core/store';
import { partIds } from '../core/part-tree';
import { useAssembly } from '../hooks/useAssembly';
import { useSnapOnPause } from '../hooks/useSnapOnPause';
import type { SnapDrag } from '../core/snap-move';
import { PrecisionDrag } from '../core/precision';
import {
  FreeTransformController,
  FreeTransformPrompt,
  useFreeTransformInput,
} from './FreeTransform';
import { CombinedTransform } from './CombinedTransform';
import { ManagedTransformControls } from './ManagedTransformControls';
import { WarpOverlay, shownWarpPreview } from './WarpOverlay';
import { restoreSculptPreview, SculptPointer } from './SculptPointer';
import { beginWarpStroke, endingWarpStroke, WarpStrokeController } from './WarpStroke';
import {
  beginRefinePaint,
  beginRefinePointer,
  endingRefinePointer,
  paintingRefineWithAnotherPointer,
  pressingRefineProposal,
  refineSurfaceAt,
  refineRegionAt,
  occludingRaycast,
  previewRaycast,
  RefinePointerController,
} from './RefinePointer';
import { transformSelection } from '../core/transform-selection';
import { referencePlanes, resolvePart } from '../core/references';
import type { Part, SurfacePoint, FitAnchor, SceneDocument, SceneLight } from '../core/types';
import { distinctColors, shownColor } from '../core/appearance';
import { updateLight } from '../core/lighting';
import { useShortcut, withShortcut } from '../core/preferences';
import { AnnotationLayer, ProjectionTracker, ViewProjection } from './Annotations';
import { IconButton, useDismiss } from './ui';
import { CameraNavigation, CameraRig } from './CameraNavigation';
import { SnapOverlay } from './SnapOverlay';
import { SnapPrompt } from './SnapControls';
import { PaintCursor, SurfacePaintOverlay } from './SurfacePainter';
import { displayedPosition, explodeFrame } from '../core/navigation';
import type { ExplodeFrame } from '../core/navigation';
import { useInspection } from '../hooks/useInspection';
import type { InspectionState } from '../hooks/useInspection';
import { InspectionToggle, InspectionControls, InspectionOverlay } from './InterferenceInspection';
import { hiddenByIsolation, nextIsolation } from '../core/isolation';
import { alignmentPartDisplay, hasAlignmentView, partDisplay } from '../core/alignment-visibility';
import { IsolationNotice, nearbyRaycast, useNearbySurfaces } from './Isolation';
import type { NearbySurfaces } from './Isolation';
import { startPreviews } from './PartPreview';
import { SceneLighting, overlayLayer, overlayLayers, useSceneFrame } from './SceneLighting';
import type { SceneFrame } from './SceneLighting';
import { DisplayMenu } from './DisplayMenu';
import { LightingPanel } from './LightingPanel';
import { HeadsetButton, HeadsetView } from './Headset';
import { useXR } from '../core/xr-session';
import { preparePartRendering } from './part-batches';
import { partMeshes } from '../xr/part-meshes';
import { casterLayers, motionSources, stablePartShadows, viewLayers } from './shadow-casters';

class ViewportBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(error: Error) {
    return { error: error.message };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Viewport:', error, info.componentStack);
  }
  render() {
    return this.state.error ? (
      <div className="viewport-error">
        <ScanLine size={32} />
        <h2>WebGL could not start</h2>
        <p>Enable hardware acceleration in your browser, then reload. Your saved scene is safe.</p>
        <code>{this.state.error}</code>
      </div>
    ) : (
      this.props.children
    );
  }
}

// Returning false also excludes descendants, including the selection outline.
const noRaycast = () => false;
// Loaded with the first Refine session, with the curve code it draws through.
const RefineOverlay = lazy(() =>
  import('./RefineOverlay').then(({ RefineOverlay }) => ({ default: RefineOverlay })),
);
const toolsPicking = [
  'align',
  'joint',
  'measure',
  'anchors',
  'pins',
  'snaps',
  'warp',
  'refine',
  'sculpt',
];
// A press on a gizmo handle also reaches whatever lies under it, but it is not a selection click.
let gizmoPressed = false;
const gizmoWasPressed = () => gizmoPressed;

// Subscribe to common display settings once. Selection and the actual
// preview geometry can still update one surface independently of the rest.
function useSurfaceView() {
  const settings = useEditor(
    useShallow((s) => ({
      tool: s.tool,
      partColors: s.view.partColors,
      wireframe: s.view.wireframe,
      explode: s.view.explode,
      inspecting: s.view.inspection.enabled && !hasAlignmentView(s.tool, s.operation),
      context: s.view.inspection.context,
      pivotPicking: s.pivotPicking,
      warping: s.tool === 'warp' ? s.warp?.partId : undefined,
      refining: s.tool === 'refine' ? s.refine?.partId : undefined,
    })),
  );
  const detail = useDisplayPerformance((s) => s.detail);
  const headset = useXR((s) => !!s.session);
  return useMemo(() => ({ ...settings, detail, headset }), [settings, detail, headset]);
}

interface SurfaceProps {
  view: ReturnType<typeof useSurfaceView>;
  ghost: boolean;
  nearby?: NearbySurfaces;
  distinct?: string;
  target: number;
  outline: ShaderMaterial;
}

// Pose changes only need to update the outer group. Keep picking, material
// and display detail mounted on the unchanged local-space mesh.
const PartMesh = memo(function PartMesh({
  part,
  frame,
  hidden,
  ...surface
}: SurfaceProps & { part: Part; frame?: ExplodeFrame; hidden: boolean }) {
  const { explode } = surface.view;
  const shown = part.visible && !hidden;
  const [brushHit, setBrushHit] = useState<SurfacePoint | null>(null);
  return (
    <>
      <group
        position={displayedPosition(part, explode, frame)}
        quaternion={part.quaternion}
        scale={part.scale}
        visible={shown}
      >
        <PartSurface
          {...surface}
          id={part.id}
          geometry={part.geometry}
          color={part.color}
          displayColor={part.displayColor}
          shown={shown}
          setBrushHit={setBrushHit}
        />
      </group>
      {shown && !surface.ghost && brushHit ? <PaintCursor part={part} hit={brushHit} /> : null}
    </>
  );
});

const PartSurface = memo(function PartSurface({
  id,
  geometry,
  color,
  displayColor,
  shown,
  ghost,
  nearby,
  distinct,
  target,
  outline,
  view,
  setBrushHit,
}: SurfaceProps &
  Pick<Part, 'id' | 'geometry' | 'color' | 'displayColor'> & {
    shown: boolean;
    setBrushHit: (point: SurfacePoint | null) => void;
  }) {
  const selected = useEditor((s) => partIds(s.selected).has(id));
  const {
    tool,
    inspecting,
    partColors,
    context,
    wireframe,
    explode,
    detail,
    headset,
    pivotPicking,
  } = view;
  const paint = shownColor({ geometry, color, displayColor }, partColors, distinct);
  const casts = !nearby && !ghost && (!inspecting || context);
  const vertexColors = !inspecting && !ghost && paint.vertexColors;
  const warpPreview = useEditor((s) => shownWarpPreview(s.warp, id));
  const refinePreview = useEditor((s) => shownRefinePreview(s.refine, id));
  // Lines and points drawn on the warped surface stay in front of it.
  const warping = view.warping === id;
  const refining = view.refining === id;
  const [proxy, setProxy] = useState<{ source: BufferGeometry; geometry: BufferGeometry } | null>(
    null,
  );
  useEffect(() => {
    // Queue picking first. The memory budget may admit only one job
    // at a time, and a display proxy alone cannot answer surface picks.
    if (shown) prepareForPicking(geometry);
  }, [geometry, shown]);
  useEffect(() => {
    if (!shown || detail === 'full' || triangleCount(geometry) < proxyThreshold) return;
    let current = true;
    void displayProxy(geometry, target).then((proxy) => {
      if (current && proxy) setProxy({ source: geometry, geometry: proxy });
    });
    return () => {
      current = false;
    };
  }, [geometry, shown, detail, target]);
  const precision =
    !!nearby ||
    inspecting ||
    wireframe ||
    (!headset && (pivotPicking || toolsPicking.includes(tool)));
  // Display proxies use the original face IDs. Warp keeps the same IDs on the preview; Refine's
  // preview face t is triangle t of its working surface.
  // A motion transition only needs to re-render parts that actually switch detail.
  const drawing = useDisplayPerformance(
    (s) =>
      refinePreview ??
      warpPreview ??
      (proxy?.source === geometry && shouldDrawProxy(s.detail, s.moving, headset, precision)
        ? proxy.geometry
        : geometry),
  );
  useLayoutEffect(() => {
    const mesh = partMeshes.get(id);
    if (!mesh) return;
    restoreSculptPreview(mesh);
    if (!headset && detail === 'auto' && mesh.geometry === proxy?.geometry)
      motionSources.set(mesh, geometry);
    else motionSources.delete(mesh);
  });
  const register = useCallback(
    (mesh: Mesh | null) => {
      if (mesh) partMeshes.set(id, mesh);
      else partMeshes.delete(id);
    },
    [id],
  );
  const toSurface = (event: ThreeEvent<PointerEvent | MouseEvent>): SurfacePoint => ({
    partId: id,
    point: (event.object as Mesh).worldToLocal(event.point.clone()).toArray(),
    normal: event.face?.normal.toArray() ?? [0, 1, 0],
  });
  const raycast = useMemo(() => {
    const pick = nearby ? nearbyRaycast(nearby.shows) : pickRaycast;
    // The store keeps the Refine preview's own picking tree current through every change.
    if (refinePreview) return previewRaycast(pick, nearby?.shows);
    const source = sourceRaycast(geometry, occludingRaycast(pick));
    if (!warpPreview) return source;
    let indexedVersion = -1;
    return function (this: Mesh, ...args: Parameters<Mesh['raycast']>) {
      if (isWarpDragging() || useEditor.getState().freeTransform) return;
      const version = (warpPreview.getAttribute('position') as BufferAttribute).version;
      // Every preview starts with the exact source positions. An edit
      // increments the version before the next pick, even after undo.
      if (version === 0) return source.apply(this, args);
      if (version !== indexedVersion && geometry.boundsTree) {
        refitWarpTree(geometry, warpPreview);
        indexedVersion = version;
      }
      pick.apply(this, args);
    };
  }, [nearby, geometry, warpPreview, refinePreview]);
  const onClick = (event: ThreeEvent<MouseEvent>) => {
    if (event.button !== 0 || event.delta > 5) return;
    event.stopPropagation();
    if (gizmoPressed) return;
    const state = useEditor.getState();
    if (state.navigationMode || state.temporaryOrbit || state.tool === 'sculpt') return;
    if (state.pivotPicking) {
      state.setPartPivot(toSurface(event));
      return;
    }
    if (state.tool === 'snaps') {
      state.pickSnap(toSurface(event));
      return;
    }
    if (state.tool === 'pins') {
      if (state.pinPicking) state.addPin(toSurface(event));
      else state.select(id);
      return;
    }
    if (state.tool === 'anchors') {
      if (state.anchorPicking) state.addFitAnchor(toSurface(event));
      else state.select(id);
      return;
    }
    const { warp } = state;
    if (state.tool === 'warp' && warp) {
      if (warp.stage !== 'warp' || event.faceIndex == null) return;
      if (explode) {
        state.notify('Reset the exploded view before adding control points.', 'info');
        return;
      }
      // Lines and areas are made by their strokes.
      if (state.warpAdd !== 'point') return;
      state.addWarpPoint(toSurface(event), event.faceIndex);
      return;
    }
    const { refine } = state;
    if (state.tool === 'refine' && refine) {
      if (
        refine.comparing ||
        refine.stage !== 'ready' ||
        refine.partId !== id ||
        event.faceIndex == null ||
        endingRefinePointer()
      )
        return;
      if (explode) {
        state.notify('Reset the exploded view before refining.', 'info');
        return;
      }
      if (refine.mode === 'edge')
        state.addRefinePoint({ triangle: event.faceIndex, position: event.point.toArray() });
      else if (refine.mode === 'region' && refine.surface.tool === 'pick')
        void state.fitRefineSurface(event.faceIndex);
      else if (refine.mode === 'detect') {
        // Proposals near the pointer are taken before this; here a click picks a region under it.
        const region = refineRegionAt(refine, event.faceIndex);
        const adding = event.shiftKey || event.metaKey || event.ctrlKey;
        if (!region) {
          // A click that paints where to look leaves the selection alone.
          const painting = refine.detect.where === 'painted';
          if (!adding && !painting && refine.selected.length) state.selectRefine([]);
        } else if (!adding) state.selectRefine([region.id]);
        else
          state.selectRefine(
            refine.selected.includes(region.id)
              ? refine.selected.filter((id) => id !== region.id)
              : [...refine.selected, region.id],
          );
      }
      return;
    }
    if (state.tool === 'align' && state.operation.mode === 'surface') return;
    if (['align', 'joint', 'measure', 'snaps'].includes(tool)) {
      if (explode) {
        state.notify('Reset the exploded view before picking surfaces.', 'info');
        return;
      }
      const mesh = event.object as Mesh;
      const point = mesh.worldToLocal(event.point.clone());
      const normal = event.face?.normal?.clone() ?? new Vector3(0, 1, 0);
      state.pick({ partId: id, point: point.toArray(), normal: normal.toArray() });
    } else {
      // A part in a group is chosen with its group, so the group moves as one.
      state.select(id, event.shiftKey || event.metaKey || event.ctrlKey, true);
    }
  };
  return (
    <mesh
      ref={register}
      name={`part:${id}`}
      geometry={drawing}
      // Raycasting ignores Object3D.visible, so a hidden part would still catch clicks.
      raycast={shown && !ghost ? raycast : noRaycast}
      dispose={null}
      // The shadow pass would draw the whole part, including what is cut away.
      castShadow={casts}
      layers={casts ? casterLayers : viewLayers}
      receiveShadow={!ghost}
      onContextMenu={(event) => {
        event.nativeEvent.preventDefault();
        const state = useEditor.getState();
        if (state.tool === 'sculpt') return;
        event.stopPropagation();
        if (!partIds(state.selected).has(id)) state.select(id, false, true);
        state.openContextMenu({
          x: event.nativeEvent.clientX,
          y: event.nativeEvent.clientY,
          partId: id,
          point: toSurface(event),
        });
      }}
      onClick={onClick}
      onPointerDown={(event) => {
        const state = useEditor.getState();
        if (
          event.button !== 0 ||
          event.shiftKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.faceIndex == null ||
          state.navigationMode ||
          state.temporaryOrbit ||
          state.pivotPicking
        )
          return;
        if (state.tool === 'snaps' && state.snapMode === 'area') {
          event.stopPropagation();
          state.paintSnapArea(toSurface(event), event.faceIndex, event.altKey, true);
        } else if (state.tool === 'align' && state.operation.mode === 'surface') {
          event.stopPropagation();
          state.paintSurface(toSurface(event), event.faceIndex, event.altKey, true);
        } else if (paintingWarpRegion(state)) {
          event.stopPropagation();
          state.paintWarpRegion(toSurface(event), event.faceIndex, event.altKey, true);
        } else if (paintingRefine(state) && state.refine?.partId === id) {
          // A press on a proposal in Detect selects it on release instead.
          if (pressingRefineProposal()) return;
          if (beginRefinePaint(event, id)) event.stopPropagation();
        } else if (beginWarpStroke(event, id) || beginRefinePointer(event, id))
          event.stopPropagation();
      }}
      onPointerMove={(event) => {
        const state = useEditor.getState();
        const snapArea = state.tool === 'snaps' && state.snapMode === 'area';
        const contact = state.tool === 'align' && state.operation.mode === 'surface';
        const refineBrush =
          state.refine?.partId === id && (paintingRefine(state) || brushingRefine(state));
        if (
          (!contact &&
            !snapArea &&
            !paintingWarpRegion(state) &&
            !paintingWarpArea(state) &&
            !refineBrush) ||
          state.navigationMode ||
          state.temporaryOrbit ||
          state.pivotPicking ||
          event.faceIndex == null
        )
          return;
        event.stopPropagation();
        // A Refine brush acts only where the part is the first thing under the pointer.
        if (
          refineBrush &&
          !refineSurfaceAt(id, event.nativeEvent.clientX, event.nativeEvent.clientY)
        ) {
          setBrushHit(null);
          return;
        }
        const point = toSurface(event);
        setBrushHit(point);
        if (!state.painting || !(event.buttons & 1)) return;
        if (contact) state.paintSurface(point, event.faceIndex, event.altKey);
        else if (snapArea) state.paintSnapArea(point, event.faceIndex, event.altKey);
        // Refine paint is sampled by its own gesture.
        else if (!refineBrush) state.paintWarpRegion(point, event.faceIndex, event.altKey);
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        const state = useEditor.getState();
        document.body.style.cursor =
          state.navigationMode || state.temporaryOrbit
            ? 'grab'
            : state.pivotPicking || toolsPicking.includes(state.tool)
              ? 'crosshair'
              : 'pointer';
      }}
      onPointerOut={() => {
        setBrushHit(null);
        document.body.style.cursor = 'auto';
      }}
    >
      <meshStandardMaterial
        // Three compiles vertex colors into the shader, so toggling them needs a new material.
        key={`${inspecting ? 'inspection' : ghost ? 'ghost' : nearby ? 'nearby' : 'solid'}:${vertexColors}`}
        // Both sides, because the facing surfaces of a cut-away part are seen from behind.
        onBeforeCompile={nearby?.compile ?? stablePartShadows}
        {...(nearby ? { side: DoubleSide } : {})}
        color={inspecting || ghost ? '#a4aab4' : paint.color}
        transparent={inspecting || ghost}
        opacity={ghost ? 0.18 : inspecting ? (context ? 0.12 : 0) : 1}
        depthWrite={!inspecting && !ghost}
        // The Warp grid's dark core and light casing are tuned to this surface response.
        roughness={warping ? 0.64 : 0.5}
        metalness={warping ? 0.2 : 0.16}
        vertexColors={vertexColors}
        wireframe={!inspecting && !ghost && wireframe}
        emissive={selected && !inspecting && !ghost ? '#c77c39' : '#000000'}
        emissiveIntensity={selected && !ghost ? (warping ? 0.12 : 0.035) : 0}
        // A constant, not slope-scaled, offset: a steep surface must still hide what it covers.
        polygonOffset={warping || refining}
        polygonOffsetUnits={warping || refining ? 1 : 0}
      />
      {selected &&
      shown &&
      !inspecting &&
      !ghost &&
      !wireframe &&
      !nearby &&
      !warpPreview &&
      !refinePreview &&
      tool !== 'sculpt' &&
      triangleCount(geometry) < proxyThreshold ? (
        // A shared material may have an earlier sort key than the solids.
        // Draw the hull after them so coplanar samples keep the surface color.
        // Pass both constructor arguments so a default material won't
        // interrupt a run of copies mounted with their outlines selected.
        <mesh renderOrder={1} args={[drawing, outline]} raycast={noRaycast} dispose={null} />
      ) : null}
    </mesh>
  );
});

function TransformGizmo() {
  const { resumeOnPause, cancelSnapPreview } = useSnapOnPause();
  const freeTransform = useEditor((s) => !!s.freeTransform);
  const selected = useEditor((s) => s.selected),
    tool = useEditor((s) => s.tool),
    scene = useAssembly(),
    view = useEditor((s) => s.view),
    isolated = useEditor((s) => s.isolated),
    nearbyParts = useEditor((s) => s.nearbyParts),
    navigationMode = useEditor((s) => (s.temporaryOrbit ? 'orbit' : s.navigationMode)),
    pivotPicking = useEditor((s) => s.pivotPicking);
  const proxy = useMemo(() => new Object3D(), []),
    dragging = useRef(false);
  const [dragVersion, setDragVersion] = useState(0);
  const [controlVersion, setControlVersion] = useState(0);
  const start = useRef<{
    motion: PrecisionDrag;
    snapDrag: SnapDrag;
    parts: Part[];
    baseline: Part[];
    checkpointed: boolean;
    settle?: () => void;
  } | null>(null);
  const invalidate = useThree((s) => s.invalidate);
  const getRoot = useThree((s) => s.get);
  const finishDrag = useCallback(() => {
    if (!dragging.current) return;
    cancelSnapPreview();
    dragging.current = false;
    // A drag keeps each frame short, so finish avoiding other parts now that it has ended.
    start.current?.settle?.();
    start.current = null;
    const cameraControls = getRoot().controls;
    if (cameraControls && 'enabled' in cameraControls) cameraControls.enabled = true;
    setDragVersion((version) => version + 1);
    invalidate();
  }, [getRoot, invalidate, cancelSnapPreview]);
  useEffect(() => {
    const cancel = () => {
      if (!dragging.current) return;
      finishDrag();
      setControlVersion((version) => version + 1);
    };
    // Drei's object-change event carries a pose but no keyboard modifiers.
    const modifiers = (event: PointerEvent) => {
      if (start.current) start.current.snapDrag.alt = event.altKey;
    };
    window.addEventListener('pointermove', modifiers, true);
    window.addEventListener('blur', cancel);
    window.addEventListener('pointercancel', cancel);
    return () => {
      window.removeEventListener('pointermove', modifiers, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('pointercancel', cancel);
    };
  }, [finishDrag]);
  const selection = useMemo(
    () =>
      transformSelection(
        {
          scene,
          selected,
          view,
          isolated,
          nearbyParts,
          navigationMode,
          pivotPicking,
          temporaryOrbit: false,
          tool,
          // These handles move parts only, never warp control points.
          warp: null,
        },
        tool,
      ),
    [scene, selected, view, isolated, nearbyParts, navigationMode, pivotPicking, tool],
  );
  const movable = selection.kind === 'parts' ? selection.parts : [];
  useLayoutEffect(() => {
    if (dragging.current || !movable.length) return;
    // Use visible geometry, never a scanner's possibly distant object origin.
    // Connected parts rotate and scale around their actual surface anchor.
    proxy.position.copy(selection.pivot);
    proxy.scale.set(1, 1, 1);
    proxy.quaternion.copy(selection.orientation);
    proxy.updateMatrixWorld(true);
    invalidate();
  }, [selection, proxy, invalidate, movable.length, dragVersion]);
  if (freeTransform || selection.blocked || !['translate', 'rotate', 'scale'].includes(tool))
    return null;
  const locks = selection.locks;
  return (
    <>
      <primitive object={proxy} />
      <ManagedTransformControls
        key={controlVersion}
        onFinishDrag={finishDrag}
        object={proxy}
        mode={tool as 'translate' | 'rotate' | 'scale'}
        space={selection.axes === 'world' ? 'world' : 'local'}
        size={0.85}
        showX={!locks?.[0]}
        showY={!locks?.[1]}
        showZ={!locks?.[2]}
        translationSnap={view.snap ? view.snapStep : null}
        rotationSnap={view.snap ? (view.rotationSnapStep * Math.PI) / 180 : null}
        scaleSnap={view.snap ? 0.1 : null}
        onMouseDown={() => {
          gizmoPressed = true;
          dragging.current = true;
          proxy.updateMatrixWorld(true);
          start.current = {
            motion: new PrecisionDrag(proxy.matrixWorld),
            snapDrag: { eye: getRoot().camera.getWorldDirection(new Vector3()).negate() },
            parts: movable,
            baseline: useEditor.getState().scene.parts,
            checkpointed: false,
          };
        }}
        onObjectChange={() => {
          if (!dragging.current || !start.current) return;
          proxy.updateMatrixWorld(true);
          const delta = start.current.motion.update(
            proxy.matrixWorld,
            useEditor.getState().precision ? 0.1 : 1,
          );
          if (!delta) return;
          const patches = start.current.parts.map((part): { id: string; patch: Partial<Part> } => ({
            id: part.id,
            patch:
              tool === 'translate'
                ? { position: vec(part.position).applyMatrix4(delta).toArray() }
                : transformFromMatrix(part, delta.clone().multiply(partMatrix(part))),
          }));
          // Mirrored parts legitimately have negative scale components.
          if (patches.some((p) => p.patch.scale?.some((v) => Math.abs(v) < 0.001))) return;
          // The first real change checkpoints the drag, so a press without motion
          // adds no undo step and keeps redo available.
          const drag = start.current;
          const apply = (settle: boolean) => {
            const before = useEditor.getState().scene;
            useEditor
              .getState()
              .transformMany(
                patches,
                !drag.checkpointed,
                tool === 'translate',
                settle,
                undefined,
                settle ? drag.baseline : undefined,
                false,
                drag.snapDrag,
              );
            if (useEditor.getState().scene !== before) drag.checkpointed = true;
          };
          apply(false);
          drag.settle = useEditor.getState().view.clip.enabled ? () => apply(true) : undefined;
          resumeOnPause(drag.snapDrag, () => {
            if (start.current === drag) apply(false);
          });
        }}
      />
    </>
  );
}

function AnchorHandle({ part, anchor }: { part: Part; anchor: FitAnchor }) {
  const proxy = useMemo(() => new Object3D(), []);
  const start = useRef<{
    scene: SceneDocument;
    motion: PrecisionDrag;
    origin: Vector3;
    checkpointed: boolean;
    settle?: () => void;
  } | null>(null);
  const [version, setVersion] = useState(0);
  const getRoot = useThree((s) => s.get),
    invalidate = useThree((s) => s.invalidate);
  const view = useEditor((s) => s.view);
  const finish = useCallback(() => {
    if (!start.current) return;
    start.current.settle?.();
    start.current = null;
    const controls = getRoot().controls;
    if (controls && 'enabled' in controls) controls.enabled = true;
    setVersion((v) => v + 1);
    invalidate();
  }, [getRoot, invalidate]);
  useEffect(() => {
    window.addEventListener('blur', finish);
    window.addEventListener('pointercancel', finish);
    return () => {
      window.removeEventListener('blur', finish);
      window.removeEventListener('pointercancel', finish);
    };
  }, [finish]);
  useLayoutEffect(() => {
    if (start.current) return;
    proxy.position.fromArray(anchor.target);
    proxy.quaternion.copy(view.space === 'local' ? quat(part.quaternion) : new Quaternion());
    proxy.updateMatrixWorld(true);
    invalidate();
  }, [anchor.target, part.quaternion, view.space, proxy, version, invalidate]);
  return (
    <>
      <primitive object={proxy} />
      <ManagedTransformControls
        key={version}
        object={proxy}
        mode="translate"
        space={view.space}
        size={0.7}
        translationSnap={view.snap ? view.snapStep : null}
        onFinishDrag={finish}
        onMouseDown={() => {
          gizmoPressed = true;
          proxy.updateMatrixWorld(true);
          start.current = {
            scene: useEditor.getState().scene,
            motion: new PrecisionDrag(proxy.matrixWorld),
            origin: proxy.position.clone(),
            checkpointed: false,
          };
        }}
        onObjectChange={() => {
          const drag = start.current;
          if (!drag) return;
          proxy.updateMatrixWorld(true);
          const state = useEditor.getState();
          const delta = drag.motion.update(proxy.matrixWorld, state.precision ? 0.1 : 1);
          if (!delta) return;
          const target = drag.origin.clone().applyMatrix4(delta).toArray();
          const apply = (gesture: 'drag' | 'settle') => {
            const before = useEditor.getState().scene;
            useEditor
              .getState()
              .moveFitAnchor(part.id, anchor.id, target, !drag.checkpointed, drag.scene, gesture);
            if (useEditor.getState().scene !== before) drag.checkpointed = true;
          };
          apply('drag');
          drag.settle = state.view.clip.enabled ? () => apply('settle') : undefined;
        }}
      />
    </>
  );
}

function PinOverlay() {
  const parts = useEditor((s) => s.scene.parts),
    selected = useEditor((s) => s.selected);
  const isolated = useEditor((s) => s.isolated),
    nearby = useEditor((s) => s.nearbyParts);
  const exploded = useEditor((s) => s.view.explode > 0);
  if (exploded) return null;
  return (
    <>
      {parts
        .filter(
          (p) =>
            partIds(selected).has(p.id) && p.visible && !hiddenByIsolation(isolated, nearby, p.id),
        )
        .flatMap((part) =>
          (part.pins ?? []).map((pin) => {
            const actual = vec(pin.point).applyMatrix4(partMatrix(part)),
              target = vec(pin.target);
            return actual.distanceToSquared(target) > 1e-12 ? (
              <Line
                key={`${part.id}:${pin.id}`}
                points={[actual, target]}
                color={pin.kind === 'hard' ? '#ffbd7a' : '#7ce1d1'}
                lineWidth={1.5 + pin.priority / 50}
                depthTest={false}
                raycast={noRaycast}
              />
            ) : null;
          }),
        )}
    </>
  );
}

function AnchorOverlay() {
  const tool = useEditor((s) => s.tool),
    parts = useEditor((s) => s.scene.parts);
  const selected = useEditor((s) => s.selected),
    active = useEditor((s) => s.activeAnchor);
  const picking = useEditor((s) => s.anchorPicking),
    explode = useEditor((s) => s.view.explode);
  const navigating = useEditor((s) => !!s.navigationMode || s.temporaryOrbit || s.pivotPicking);
  const part = parts.find((p) => p.id === selected[0]);
  const hidden = useEditor((s) => !!part && hiddenByIsolation(s.isolated, s.nearbyParts, part.id));
  if (tool !== 'anchors' || explode || !part?.visible || hidden) return null;
  const anchors = part.anchors ?? [];
  const current = anchors.find((a) => a.id === active) ?? anchors[0];
  // The markers and their number labels are drawn by the annotation layer.
  return (
    <>
      {anchors.map((anchor) => {
        const actual = vec(anchor.point).applyMatrix4(partMatrix(part));
        const target = vec(anchor.target);
        return actual.distanceToSquared(target) > 1e-12 ? (
          <Line
            key={anchor.id}
            points={[actual, target]}
            color={current?.id === anchor.id ? '#ffbd7a' : '#7ce1d1'}
            lineWidth={1.5}
            depthTest={false}
            raycast={noRaycast}
          />
        ) : null;
      })}
      {current && !part.locked && !picking && !navigating && (
        <AnchorHandle key={`${part.id}:${current.id}`} part={part} anchor={current} />
      )}
    </>
  );
}

const handleAccent = '#ed9b54',
  handleIdle = '#959aa3';
// Reposition a single segment. Changing drei's points array would recreate the
// geometry and dispose the line material at each step of a light drag.
const handleLine = [new Vector3(), new Vector3(0, 0, 1)];

/**
 * Where a world light's handle sits. Only a directional light's direction counts, so its handle
 * rides a sphere just outside the scene, where it stays in view.
 */
function lightHandlePosition(light: SceneLight, frame: SceneFrame, onSphere = true) {
  const position = vec(light.position);
  if (light.kind === 'point') return position;
  return (onSphere ? position.setLength(1.2 * frame.radius) : position).add(frame.center);
}

const LightMarker = memo(function LightMarker({
  light,
  dragging,
  frame,
  active,
}: {
  light: SceneLight;
  dragging: boolean;
  frame: SceneFrame;
  active: boolean;
}) {
  // While dragged, a directional handle follows the pointer off its sphere.
  const position = lightHandlePosition(light, frame, !dragging);
  const length = position.distanceTo(frame.center);
  const [hovered, setHovered] = useState(false);
  const hovering = useRef(false);
  useEffect(
    () => () => {
      if (hovering.current) document.body.style.cursor = 'auto';
    },
    [],
  );
  const opacity = light.enabled ? 1 : 0.35;
  const overlay = {
    transparent: true,
    opacity,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  };
  return (
    <>
      {light.kind === 'directional' ? (
        <Line
          points={handleLine}
          position={frame.center}
          quaternion={new Quaternion().setFromUnitVectors(
            handleLine[1],
            vec(light.position).normalize(),
          )}
          scale={length}
          dashScale={length}
          color={active ? handleAccent : handleIdle}
          lineWidth={1}
          dashed
          dashSize={frame.radius * 0.04}
          gapSize={frame.radius * 0.03}
          transparent
          opacity={0.6 * opacity}
          layers={overlayLayers}
          raycast={noRaycast}
        />
      ) : null}
      {/* Sized in pixels, so handles read the same at any scene scale or zoom. */}
      <ScreenSizer position={position}>
        <Billboard>
          <mesh layers={overlayLayers} renderOrder={1000} raycast={noRaycast}>
            <circleGeometry args={[4.5, 24]} />
            <meshBasicMaterial color={light.color} {...overlay} />
          </mesh>
          <mesh layers={overlayLayers} renderOrder={1000} raycast={noRaycast}>
            <ringGeometry args={[active ? 6.5 : 7, active ? 9.5 : 8.5, 32]} />
            <meshBasicMaterial
              color={active ? handleAccent : hovered ? '#e9eaec' : handleIdle}
              {...overlay}
            />
          </mesh>
          <mesh
            layers={overlayLayers}
            userData={{ lightHandle: true }}
            // Whatever a press on a handle ends on, it never selects or deselects parts.
            onPointerDown={(event) => {
              event.stopPropagation();
              gizmoPressed = true;
            }}
            onContextMenu={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              const state = useEditor.getState();
              if (event.button !== 0 || event.delta > 5) return;
              if (!state.navigationMode && !state.temporaryOrbit) state.setActiveLight(light.id);
            }}
            onPointerOver={(event) => {
              event.stopPropagation();
              hovering.current = true;
              setHovered(true);
              document.body.style.cursor = 'pointer';
            }}
            onPointerOut={() => {
              hovering.current = false;
              setHovered(false);
              document.body.style.cursor = 'auto';
            }}
          >
            {/* A single hit area avoids a gap along the circle fan's seam on rounded clicks. */}
            <planeGeometry args={[24, 24]} />
            <meshBasicMaterial visible={false} />
          </mesh>
        </Billboard>
      </ScreenSizer>
    </>
  );
});

function LightHandles() {
  const open = useEditor((s) => s.lightingPanel);
  return open ? <LightHandleLayer /> : null;
}

/** Markers for the world lights and a translate gizmo on the active one. */
function LightHandleLayer() {
  const lights = useEditor((s) => sceneLighting(s).lights).filter((light) => !light.camera),
    active = useEditor((s) => s.activeLight);
  // Other tools have their own gizmos or picks, which a light's gizmo would overlap.
  const movable = useEditor(
    (s) => s.tool === 'select' && !s.navigationMode && !s.temporaryOrbit && !s.pivotPicking,
  );
  const snap = useEditor((s) => (s.view.snap ? s.view.snapStep : null));
  const current = useSceneFrame();
  const camera = useThree((s) => s.camera),
    raycaster = useThree((s) => s.raycaster),
    setEvents = useThree((s) => s.setEvents),
    getRoot = useThree((s) => s.get),
    invalidate = useThree((s) => s.invalidate);
  const proxy = useMemo(() => new Object3D(), []);
  const start = useRef<{
    id: string;
    frame: SceneFrame;
    motion: PrecisionDrag;
    origin: Vector3;
    checkpointed: boolean;
  } | null>(null);
  // Handles keep the scene frame they started with, so a drag never chases its own handle.
  const [drag, setDrag] = useState<{ id: string; frame: SceneFrame; moved: boolean } | null>(null);
  const [version, setVersion] = useState(0);
  const frame = drag?.frame ?? current;
  const selected = lights.find((light) => light.id === active);
  useLayoutEffect(() => {
    camera.layers.enable(overlayLayer);
    raycaster.layers.enable(overlayLayer);
    invalidate();
    return () => {
      camera.layers.disable(overlayLayer);
      raycaster.layers.disable(overlayLayer);
      invalidate();
    };
  }, [camera, raycaster, invalidate]);
  useEffect(() => {
    // Handles draw over the parts, so they also take the click before anything behind them.
    const previous = getRoot().events.filter;
    setEvents({
      filter: (hits, state) => {
        const sorted = previous ? previous(hits, state) : hits;
        const handle = (hit: (typeof sorted)[number]) => !!hit.object.userData.lightHandle;
        if (!sorted.some(handle)) return sorted;
        // Overlays in their own scenes, such as the view cube, still come first.
        const inScene = (hit: (typeof sorted)[number]) => {
          let root = hit.object;
          while (root.parent) root = root.parent;
          return root === state.scene;
        };
        return [
          ...sorted.filter((hit) => !inScene(hit)),
          ...sorted.filter(handle),
          ...sorted.filter((hit) => inScene(hit) && !handle(hit)),
        ];
      },
    });
    return () => setEvents({ filter: previous });
  }, [getRoot, setEvents]);
  const finish = useCallback(() => {
    if (!start.current) return;
    start.current = null;
    setDrag(null);
    const controls = getRoot().controls;
    if (controls && 'enabled' in controls) controls.enabled = true;
    setVersion((v) => v + 1);
    invalidate();
  }, [getRoot, invalidate]);
  useEffect(() => {
    window.addEventListener('blur', finish);
    window.addEventListener('pointercancel', finish);
    return () => {
      window.removeEventListener('blur', finish);
      window.removeEventListener('pointercancel', finish);
    };
  }, [finish]);
  useLayoutEffect(() => {
    if (start.current || !selected) return;
    proxy.position.copy(lightHandlePosition(selected, frame));
    proxy.updateMatrixWorld(true);
    invalidate();
  }, [selected, frame, proxy, version, invalidate]);
  return (
    <>
      {lights.map((light) => (
        <LightMarker
          key={light.id}
          light={light}
          dragging={drag?.id === light.id && drag.moved}
          frame={frame}
          active={light.id === active}
        />
      ))}
      {selected && movable ? (
        <>
          <primitive object={proxy} />
          <ManagedTransformControls
            key={`${selected.id}:${version}`}
            object={proxy}
            mode="translate"
            space="world"
            size={0.7}
            translationSnap={snap}
            onFinishDrag={finish}
            onMouseDown={() => {
              gizmoPressed = true;
              proxy.updateMatrixWorld(true);
              start.current = {
                id: selected.id,
                frame,
                motion: new PrecisionDrag(proxy.matrixWorld),
                origin: proxy.position.clone(),
                checkpointed: false,
              };
              setDrag({ id: selected.id, frame, moved: false });
            }}
            onObjectChange={() => {
              const gesture = start.current;
              if (!gesture) return;
              proxy.updateMatrixWorld(true);
              const state = useEditor.getState();
              const delta = gesture.motion.update(proxy.matrixWorld, state.precision ? 0.1 : 1);
              if (!delta) return;
              const lighting = sceneLighting(state);
              const light = lighting.lights.find((l) => l.id === gesture.id);
              if (!light) return;
              const target = gesture.origin.clone().applyMatrix4(delta);
              if (light.kind === 'directional') {
                target.sub(gesture.frame.center);
                // A directional light needs a direction.
                if (target.length() < gesture.frame.radius * 1e-6) return;
              }
              const before = state.scene;
              // The first real change checkpoints the drag, like part and anchor drags.
              state.setLighting(
                updateLight(lighting, gesture.id, { position: target.toArray() }),
                !gesture.checkpointed,
              );
              if (gesture.checkpointed || useEditor.getState().scene === before) return;
              gesture.checkpointed = true;
              setDrag({ id: gesture.id, frame: gesture.frame, moved: true });
            }}
          />
        </>
      ) : null}
    </>
  );
}

/** Lines between picked points. The points and labels are drawn by the annotation layer. */
function AssemblyAnnotations() {
  const scene = useAssembly(),
    op = useEditor((s) => s.operation),
    tool = useEditor((s) => s.tool),
    isolated = useEditor((s) => s.isolated),
    nearbyParts = useEditor((s) => s.nearbyParts),
    explode = useEditor((s) => s.view.explode),
    measurement = useEditor((s) => s.measurement);
  const display = { tool, operation: op, isolated, nearbyParts };
  if (explode) return null;
  const measured =
    measurement.length === 2
      ? [resolvePart(scene, measurement[0].partId), resolvePart(scene, measurement[1].partId)]
      : null;
  return (
    <>
      {op.pairs.map((pair, i) => {
        const source = resolvePart(scene, pair.source.partId),
          target = resolvePart(scene, pair.target.partId);
        return source &&
          target &&
          partDisplay(display, source.id) !== 'hidden' &&
          partDisplay(display, target.id) !== 'hidden' ? (
          <Line
            key={i}
            points={[worldPoint(source, pair.source), worldPoint(target, pair.target)]}
            color="#dda165"
            dashed
            dashSize={1.2}
            gapSize={0.7}
            lineWidth={1.2}
            raycast={noRaycast}
          />
        ) : null;
      })}
      {measured?.[0] && measured[1] ? (
        <Line
          points={[
            worldPoint(measured[0], measurement[0]),
            worldPoint(measured[1], measurement[1]),
          ]}
          color="#a2cec4"
          lineWidth={1.5}
          raycast={noRaycast}
        />
      ) : null}
    </>
  );
}

function Scene({
  transformInput,
  inspection,
  projection,
  dark,
}: {
  dark: boolean;
  transformInput: ReturnType<typeof useFreeTransformInput>;
  inspection: InspectionState;
  projection: ViewProjection;
}) {
  const outline = useMemo(selectionOutline, []);
  useEffect(() => () => outline.dispose(), [outline]);
  // After shadow input tracking, before either the ground or main render uploads the mesh.
  useFrame(({ gl }) => {
    gl.getDrawingBufferSize(outline.uniforms.size.value);
    for (const mesh of partMeshes.values())
      if (mesh.visible && mesh.parent?.visible) batchMeshUploads(mesh.geometry);
  }, -1);
  useEffect(() => {
    const finish = (event: PointerEvent | FocusEvent) => {
      if ('pointerId' in event && paintingRefineWithAnotherPointer(event.pointerId)) return;
      useEditor.getState().endPaintStroke();
    };
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', finish);
    return () => {
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', finish);
    };
  }, []);
  const parts = useEditor((s) => s.scene.parts),
    view = useEditor((s) => s.view),
    operation = useEditor((s) => s.operation),
    tool = useEditor((s) => s.tool);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  useLayoutEffect(
    () => preparePartRendering(scene, camera, partMeshes, outline),
    [scene, camera, outline],
  );
  const refineSession = useEditor((s) => s.tool === 'refine' && s.refine?.stage === 'ready');
  const isolated = useEditor((s) => s.isolated);
  const focused = hasAlignmentView(tool, operation);
  const display = useSurfaceView();
  const { headset } = display;
  const nearby = useNearbySurfaces();
  const target = useMemo(
    () =>
      displayTarget(
        parts.filter((part) =>
          focused
            ? alignmentPartDisplay(tool, operation, part.id) !== 'hidden'
            : !isolated || partIds(isolated).has(part.id) || nearby?.ids.has(part.id),
        ),
        headset,
      ),
    [parts, isolated, nearby, headset, focused, tool, operation],
  );
  const exploding = view.explode > 0;
  const frame = useMemo(() => (exploding ? explodeFrame(parts) : undefined), [exploding, parts]);
  const distinct = useMemo(
    () => (view.partColors === 'distinct' ? distinctColors(parts) : undefined),
    [view.partColors, parts],
  );
  return (
    <>
      <StudioBackdrop dark={dark} />
      <PerspectiveCamera
        makeDefault={view.projection === 'perspective'}
        position={[150, 125, 200]}
        fov={35}
        near={0.1}
        far={50000}
      />
      <OrthographicCamera
        makeDefault={view.projection === 'orthographic'}
        position={[150, 125, 200]}
        zoom={5}
        near={0.1}
        far={50000}
      />
      <CameraRig />
      {parts.map((part) => {
        const alignmentDisplay = alignmentPartDisplay(tool, operation, part.id);
        const outside = !!isolated && !partIds(isolated).has(part.id);
        const surfaces =
          !focused && outside && nearby?.ids.has(part.id) ? nearby.surfaces : undefined;
        return (
          <PartMesh
            key={part.id}
            view={display}
            part={part}
            frame={frame}
            hidden={alignmentDisplay ? alignmentDisplay === 'hidden' : outside && !surfaces}
            ghost={alignmentDisplay === 'ghost'}
            nearby={surfaces}
            distinct={distinct?.get(part.id)}
            target={target}
            outline={outline}
          />
        );
      })}
      {referencePlanes
        .filter((p) => !focused && (view.planes.includes(p.id) || operation.targetId === p.id))
        .map((plane) => (
          <mesh
            key={plane.id}
            geometry={plane.geometry}
            onClick={(event) => {
              if (
                gizmoPressed ||
                useEditor.getState().navigationMode ||
                useEditor.getState().temporaryOrbit ||
                (tool === 'align' && useEditor.getState().operation.mode === 'surface') ||
                !['align', 'joint', 'measure'].includes(tool)
              )
                return;
              event.stopPropagation();
              if (event.button !== 0 || event.delta > 5) return;
              useEditor.getState().pick({
                partId: plane.id,
                point: event.point.toArray(),
                normal: event.face?.normal.toArray() ?? [0, 1, 0],
              });
            }}
          >
            <meshBasicMaterial
              color={plane.color}
              transparent
              opacity={operation.targetId === plane.id ? 0.12 : 0.045}
              depthWrite={false}
              side={DoubleSide}
            />
            <Edges color={plane.color} transparent opacity={0.4} />
          </mesh>
        ))}
      {focused ? null : <InspectionOverlay inspection={inspection} />}
      <SurfacePaintOverlay />
      <HeadsetView />
      {/* Handles and the view cube answer to the mouse, which a headset session does not have. */}
      {headset ? null : (
        <>
          <FreeTransformController controls={transformInput} />
          <TransformGizmo />
          {tool === 'transform' ? (
            <CombinedTransform
              onPress={() => {
                gizmoPressed = true;
              }}
            />
          ) : null}
          <AnchorOverlay />
          <WarpOverlay
            onPress={() => {
              gizmoPressed = true;
            }}
            pressed={() => gizmoPressed}
          />
          <WarpStrokeController pressed={gizmoWasPressed} />
          {refineSession ? (
            <Suspense fallback={null}>
              <RefineOverlay
                onPress={() => {
                  gizmoPressed = true;
                }}
              />
            </Suspense>
          ) : null}
          <RefinePointerController pressed={gizmoWasPressed} />
          {tool === 'sculpt' ? <SculptPointer /> : null}
          <PinOverlay />
          <SnapOverlay />
          <LightHandles />
          <AssemblyAnnotations />
          <GizmoHelper alignment="top-right" margin={[62, 66]}>
            <GizmoViewcube
              font="bold 21px Arial"
              color="#343942"
              textColor="#e6ebf3"
              hoverColor="#ff9a46"
              strokeColor="#e1e5ec"
              faces={['RIGHT', 'LEFT', 'TOP', 'BOTTOM', 'FRONT', 'BACK']}
            />
          </GizmoHelper>
          <ProjectionTracker projection={projection} />
        </>
      )}
      {/* Follow-camera lights must see the current step of a view cube turn. */}
      <SceneLighting />
    </>
  );
}

export function Viewport() {
  const transformInput = useFreeTransformInput();
  const [dark, toggleDark] = useDarkViewport();
  const freeTransform = useEditor((s) => !!s.freeTransform);
  const inspection = useInspection();
  const view = useEditor((s) => s.view),
    tool = useEditor((s) => s.tool),
    selected = useEditor((s) => s.selected),
    isolated = useEditor((s) => s.isolated),
    parts = useEditor((s) => s.scene.parts),
    op = useEditor((s) => s.operation),
    measurement = useEditor((s) => s.measurement),
    navigationMode = useEditor((s) => (s.temporaryOrbit ? 'orbit' : s.navigationMode)),
    pivotPicking = useEditor((s) => s.pivotPicking);
  const setView = useEditor((s) => s.setView),
    focus = useEditor((s) => s.focus);
  const [viewMenu, setViewMenu] = useState(false);
  const viewSelector = useRef<HTMLDivElement>(null);
  const projection = useMemo(() => new ViewProjection(), []);
  const keys = {
    projection: useShortcut('projection'),
    pivot: useShortcut('pivot'),
    hold: useShortcut('holdOrbit'),
    focus: useShortcut('focus'),
    frameAll: useShortcut('frameAll'),
    isolate: useShortcut('isolate'),
  };
  const orbitHint = `Middle${keys.hold ? ` / ${keys.hold}` : ''}: orbit`;
  const closeViewMenu = useCallback(() => setViewMenu(false), []);
  useDismiss(viewSelector, viewMenu, closeViewMenu);
  const picked = op.pairs.length;
  const distance = measurement.length === 2 ? measureDistance() : null;
  return (
    <main
      className={`viewport ${dark ? 'dark-viewport' : ''} ${freeTransform ? 'is-free-transform' : navigationMode ? `is-camera-tool is-${navigationMode}` : pivotPicking || ['align', 'joint', 'measure'].includes(tool) ? 'is-picking' : ''}`}
      aria-label="3D assembly viewport"
      tabIndex={0}
      onPointerDownCapture={() => {
        gizmoPressed = false;
      }}
    >
      <div className="viewport-top">
        <div className="view-selector" ref={viewSelector}>
          <button
            aria-haspopup="true"
            aria-expanded={viewMenu}
            onClick={() => setViewMenu(!viewMenu)}
          >
            <Box size={15} />
            {view.projection === 'perspective' ? 'Perspective' : 'Orthographic'}
            <ChevronDown size={12} />
          </button>
          {viewMenu ? (
            <div className="view-menu">
              {(['iso', 'front', 'right', 'top', 'back', 'left'] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => {
                    focus(v, true);
                    setViewMenu(false);
                  }}
                >
                  {v === 'iso' ? 'Isometric' : v[0].toUpperCase() + v.slice(1)}
                </button>
              ))}
              <button
                onClick={() => {
                  setView({
                    projection: view.projection === 'perspective' ? 'orthographic' : 'perspective',
                  });
                  setViewMenu(false);
                }}
              >
                {view.projection === 'perspective' ? 'Orthographic view' : 'Perspective view'}{' '}
                {keys.projection ? <kbd>{keys.projection}</kbd> : null}
              </button>
            </div>
          ) : null}
        </div>
        <DisplayMenu />
        <InspectionToggle inspection={inspection} />
        <HeadsetButton />
      </div>
      <ViewportBoundary>
        <Suspense fallback={<div className="viewport-loading">Preparing the workbench…</div>}>
          <Canvas
            resize={{ debounce: 0 }}
            shadows="percentage"
            dpr={[1, 2]}
            frameloop="demand"
            gl={{ antialias: true, preserveDrawingBuffer: true }}
            onCreated={({ raycaster }) => {
              raycaster.firstHitOnly = true;
              requestAnimationFrame(startPreviews);
            }}
            onPointerMissed={(event) => {
              const state = useEditor.getState();
              if (
                event.type !== 'click' ||
                event.button !== 0 ||
                gizmoPressed ||
                endingWarpStroke() ||
                endingRefinePointer() ||
                state.temporaryOrbit ||
                state.navigationMode ||
                state.pivotPicking ||
                tool === 'align' ||
                tool === 'joint' ||
                tool === 'measure' ||
                tool === 'snaps' ||
                tool === 'sculpt'
              )
                return;
              // While warping or refining, an empty click clears that tool's selection and keeps
              // the part.
              if (tool === 'refine' && state.refine) {
                if (state.refine.selected.length) state.selectRefine([]);
              } else if (tool !== 'warp' || !state.warp) state.select(null);
              else if (state.warp.selectedPoints.length) state.selectWarpPoints([]);
            }}
          >
            <Scene
              transformInput={transformInput}
              inspection={inspection}
              projection={projection}
              dark={dark}
            />
          </Canvas>
        </Suspense>
      </ViewportBoundary>
      <AnnotationLayer projection={projection} />
      <FreeTransformPrompt />
      <InspectionControls inspection={inspection} />
      {pivotPicking ? (
        <div className="pick-prompt">
          <span>Click a spot on a model to set its pivot</span>
          {keys.pivot ? <kbd>{keys.pivot}</kbd> : null}
          <button onClick={() => useEditor.getState().setPivotPicking(false)}>Cancel</button>
        </div>
      ) : !navigationMode && tool === 'snaps' ? (
        <SnapPrompt />
      ) : !navigationMode && tool === 'align' && op.mode === 'surface' ? (
        <div className="pick-prompt paint-prompt">
          <span>
            {op.activeSurface
              ? op.surfaceMethod === 'flush'
                ? `Paint across both sides of seam ${op.surfacePairs.findIndex((pair) => pair.id === op.activeSurface!.pairId) + 1} · add seams to protect other connections`
                : `Paint the ${op.activeSurface.side === 'source' ? 'moving' : 'target'} patch · pair ${op.surfacePairs.findIndex((pair) => pair.id === op.activeSurface!.pairId) + 1}`
              : 'Choose a patch to paint, add a pair, or fit'}
          </span>
          <small>{orbitHint} · Right: pan</small>
        </div>
      ) : !navigationMode && ['align', 'joint'].includes(tool) ? (
        <div className="pick-prompt">
          <span className={`pick-step ${!op.pending ? 'current' : ''}`}>1</span>
          <span>
            {op.pending
              ? 'Pick the matching target surface'
              : picked && op.mode !== 'multi'
                ? 'Pair ready. Apply in the inspector.'
                : op.mode === 'multi'
                  ? `Pick the source for pair ${picked + 1}`
                  : 'Pick a surface on the moving part'}
          </span>
          <small>{orbitHint}</small>
          <span className={`pick-step ${op.pending ? 'current' : ''}`}>2</span>
          {picked ? (
            <span className="pair-count">
              {picked} {picked === 1 ? 'pair' : 'pairs'}
            </span>
          ) : null}
        </div>
      ) : null}
      {!navigationMode && tool === 'measure' ? (
        <div className="pick-prompt">
          {distance !== null ? (
            <>
              <span className="measurement-value">
                {distance.toFixed(3)} <small>mm</small>
              </span>
              <span>Click to measure again</span>
            </>
          ) : (
            <span>Pick {measurement.length ? 'a second' : 'the first'} surface point</span>
          )}
        </div>
      ) : null}
      <div className="viewport-notices">
        {view.explode > 0 ? (
          <div className="exploded-notice">
            Exploded view <button onClick={() => setView({ explode: 0 })}>Reset</button>
          </div>
        ) : null}
        <IsolationNotice />
      </div>
      <CameraNavigation />
      <LightingPanel projection={projection} />
      <div className="viewport-bottom">
        <div className="explode-control">
          <button
            aria-pressed={view.explode > 0}
            aria-label="Explode assembly"
            className={view.explode ? 'active' : ''}
            disabled={view.inspection.enabled}
            title={
              view.inspection.enabled
                ? 'Close interference view to explode the assembly'
                : 'Explode assembly'
            }
            onClick={() => useEditor.getState().setView({ explode: view.explode ? 0 : 40 })}
          >
            <Boxes size={16} />
            <span>Explode</span>
          </button>
          <div className="explode-amount">
            <input
              aria-label="Exploded view amount"
              title={
                view.inspection.enabled
                  ? 'Close interference view to explode the assembly'
                  : 'Explode assembly'
              }
              disabled={view.inspection.enabled}
              type="range"
              min={0}
              max={100}
              value={view.explode}
              onChange={(e) => useEditor.getState().setView({ explode: Number(e.target.value) })}
            />
            <span>{view.explode}%</span>
          </div>
        </div>
        <div className="viewport-controls">
          <IconButton label="Dark viewport" active={dark} onClick={toggleDark}>
            {dark ? <Moon size={17} /> : <Sun size={17} />}
          </IconButton>
          <span className="tool-divider" />
          <IconButton
            label="Toggle grid"
            active={view.grid}
            onClick={() => setView({ grid: !view.grid })}
          >
            <Grid2X2 size={16} />
          </IconButton>
          <IconButton
            label="Toggle wireframe"
            active={view.wireframe}
            onClick={() => setView({ wireframe: !view.wireframe })}
          >
            <Layers3 size={16} />
          </IconButton>
          <IconButton
            label={withShortcut(
              isolated && !nextIsolation(parts, selected, isolated)
                ? 'Exit isolation'
                : 'Isolate selection',
              keys.isolate,
            )}
            active={!!isolated}
            onClick={() => useEditor.getState().toggleIsolation()}
          >
            <ScanEye size={16} />
          </IconButton>
          <span className="tool-divider" />
          <IconButton
            label="Zoom out"
            onClick={() => window.dispatchEvent(new CustomEvent('kitbasher:zoom', { detail: 0.8 }))}
          >
            <ZoomOut size={16} />
          </IconButton>
          <IconButton
            label="Zoom in"
            onClick={() =>
              window.dispatchEvent(new CustomEvent('kitbasher:zoom', { detail: 1.25 }))
            }
          >
            <ZoomIn size={16} />
          </IconButton>
          <IconButton label={withShortcut('Focus selection', keys.focus)} onClick={() => focus()}>
            <Focus size={17} />
          </IconButton>
          <IconButton
            label={withShortcut('Frame all', keys.frameAll)}
            onClick={() => focus(undefined, true)}
          >
            <Maximize size={16} />
          </IconButton>
        </div>
      </div>
    </main>
  );
}
