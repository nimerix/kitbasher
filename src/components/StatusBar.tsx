import {
  BookOpen,
  CircleHelp,
  CheckCircle2,
  LoaderCircle,
  Mouse,
  MousePointer2,
  Hand,
  Settings2,
} from 'lucide-react';
import { executeEditorCommand } from '../core/commands';
import { useShortcut, withShortcut } from '../core/preferences';
import {
  selectedSnapKind,
  liveHost,
  refineHoldsWork,
  refineStatus,
  useEditor,
  type RefineMode,
} from '../core/store';
import { refineLeaveHint } from './refine-panel';
import { IconButton } from './ui';

/** The status hint for each Refine mode, naming the brush size keys as bound. */
function refineHints(
  mode: RefineMode | 'building' | 'pick' | 'seams' | 'exclude',
  smaller: string,
  larger: string,
) {
  switch (mode) {
    case 'building':
      return 'Preparing the surface…';
    case 'edge':
      return 'Use Clean for the whole scan or place an edge guide. Enter accepts, Esc dismisses.';
    case 'region':
      return 'Paint the area to treat. Alt erases.';
    case 'pick':
      return 'Click inside a surface to fit it. Use Manual to adjust the selection.';
    case 'seams':
      return 'Brush over a seam, then choose Fit across seams. Alt erases.';
    case 'brush':
      return `Drag across the surface.${smaller && larger ? ` ${smaller} and ${larger} change the brush size.` : ''}`;
    case 'detect':
      return 'Find edges and surfaces, then accept the proposals you want.';
    case 'clean':
      return 'Clean the whole part, or paint the area to clean. Undo steps back.';
    case 'exclude':
      return 'Paint to keep the scan. Alt erases. Feather sets the blend width.';
  }
}

function useStatusHint(orbitHint: string) {
  const snap = useEditor((s) => s.view.modelSnap && selectedSnapKind(s));
  const snapArea = useEditor((s) => s.tool === 'snaps' && s.snapMode === 'area');
  const freeMode = useEditor((s) => s.freeTransform?.mode);
  const pivotPicking = useEditor((s) => s.pivotPicking),
    surfacePainting = useEditor((s) => s.tool === 'align' && s.operation.mode === 'surface');
  const tool = useEditor((s) => s.tool),
    navigationMode = useEditor((s) => (s.temporaryOrbit ? 'orbit' : s.navigationMode)),
    indexing = useEditor((s) => s.indexingMeshes > 0),
    sculptBrush = useEditor((s) => s.sculpt?.settings.brush),
    warpStage = useEditor((s) => (s.tool === 'warp' ? s.warp?.stage : undefined)),
    warpAdd = useEditor((s) => s.warpAdd),
    refineMode = useEditor((s) =>
      s.tool === 'refine' && s.refine
        ? s.refine.stage === 'building'
          ? 'building'
          : s.refine.mode === 'region' && s.refine.surface.tool !== 'manual'
            ? s.refine.surface.tool
            : s.refine.mode === 'clean' && s.refine.clean.where === 'exclude'
              ? 'exclude'
              : s.refine.mode
        : undefined,
    ),
    // Escape keeps the tool while leaving would lose work, so the hint says how to leave.
    refineWork = useEditor(
      (s) => s.tool === 'refine' && s.refine?.stage === 'ready' && refineHoldsWork(s.refine),
    ),
    // The picks a Refine session waits for, or why its selected guide was refused.
    refineSaid = useEditor((s) =>
      s.tool === 'refine' && s.refine?.stage === 'ready' ? refineStatus(s.refine) : null,
    );
  const cancel = useShortcut('cancel'),
    pivot = useShortcut('pivot'),
    smaller = useShortcut('brushSmaller'),
    larger = useShortcut('brushLarger');
  const brushKeys = [smaller, larger].filter(Boolean).join(' / ');
  const sizing = brushKeys ? ` · ${brushKeys} brush size` : '';
  if (freeMode)
    return 'Move pointer · X / Y / Z to lock an axis · Enter or click to confirm · Esc or right-click to cancel';
  if (indexing)
    return refineMode && refineMode !== 'building'
      ? 'Preparing a dense mesh. Strokes, paint and handle drags wait. Single clicks still work.'
      : 'Preparing a dense mesh · It can be clicked when this finishes';
  if (navigationMode)
    return `${navigationMode === 'pan' ? 'Pan' : 'Orbit'} tool · Drag to navigate${cancel ? ` · ${cancel} to return` : ''}`;
  if (pivotPicking) {
    const cancelKeys = [pivot, cancel].filter(Boolean).join(' or ');
    return `Click a model surface to set its pivot${cancelKeys ? ` · ${cancelKeys} to cancel` : ''}`;
  }
  if (surfacePainting || snapArea)
    return `Drag to paint · Alt erases${sizing} · ${orbitHint} orbits`;
  if (refineMode)
    return (
      refineSaid ??
      refineHints(refineMode, smaller, larger) + (refineWork ? ` ${refineLeaveHint}` : '')
    );
  if (warpStage === 'warp') {
    if (warpAdd === 'line')
      return `Drag on the surface to draw a line · Esc discards it · ${orbitHint} orbits`;
    if (warpAdd === 'area')
      return `Drag to paint an area · Alt erases${sizing} · Esc discards it · ${orbitHint} orbits`;
    return 'Click the surface to add a control point · Drag a handle to warp · Shift for fine adjustment';
  }
  if (warpStage)
    return `Paint the area to warp, or choose Whole part · Alt erases · ${orbitHint} orbits`;
  switch (tool) {
    case 'sculpt':
      if (sculptBrush === 'heal') return `Click or drag to heal · Shift smooths${sizing}`;
      return sculptBrush === 'mask'
        ? `Paint to protect the surface · Alt erases · Shift softens${sizing}`
        : `Drag to sculpt · Shift smooths${sizing}`;
    case 'measure':
      return 'Measure the distance between two surface points';
    case 'align':
      return `Pick source → target · ${orbitHint} orbits`;
    case 'snaps':
      return 'Place a point on the moving part · Mark a target on another part · Use Move to snap';
    case 'pins':
      return 'Place hard or soft pins on the surface · Move or rotate to adjust the part';
    case 'anchors':
      return 'Add surface anchors · Drag a target to fit · Shift for fine adjustment';
    case 'joint':
      return 'Pick anchors to connect parts';
    case 'translate':
    case 'transform':
      if (snap)
        return snap === 'point'
          ? 'Snapped · Drag to pivot · Alt-drag to release'
          : `Snapped · Drag to slide on the ${snap} · Alt-drag to release`;
      return 'Hold Shift while dragging for 10× finer adjustment';
    case 'rotate':
    case 'scale':
      return 'Hold Shift while dragging for 10× finer adjustment';
    default:
      return 'Shift + click to select multiple';
  }
}

export function StatusBar() {
  const preferencesKey = useShortcut('preferences');
  const recovery = useEditor((s) => s.recoveryStatus);
  const live = useEditor((s) => s.liveStatus);
  const hold = useShortcut('holdOrbit');
  const orbitHint = `Middle${hold ? ` / ${hold}` : ''}`;
  const hint = useStatusHint(orbitHint);
  return (
    <footer className="statusbar">
      <div className="navigation-hints">
        <span>
          <MousePointer2 size={13} />
          Orbit <kbd>{orbitHint}</kbd>
        </span>
        <span>
          <Hand size={13} />
          Pan <kbd>Right drag</kbd>
        </span>
        <span>
          <Mouse size={13} /> Zoom <kbd>Scroll</kbd>
        </span>
        <span className="status-context" title={hint}>
          {hint}
        </span>
      </div>
      <div className="local-save-status">
        {live ? (
          <>
            <span className={`status-dot${live === 'connected' ? '' : ' warning'}`} />
            <span>
              {live === 'connected'
                ? `${liveHost === 'people' ? 'Shared session' : 'Shared with agent'} · Edits sync both ways`
                : live === 'connecting'
                  ? liveHost === 'people'
                    ? 'Joining the session…'
                    : 'Connecting to agent…'
                  : `${liveHost === 'people' ? 'Session ended' : 'Agent disconnected'} · Edits stay in this tab · Save scene to keep them`}
            </span>
          </>
        ) : (
          <>
            {recovery === 'saving' ? (
              <LoaderCircle size={11} className="spin" />
            ) : recovery === 'error' ? (
              <span className="status-dot warning" />
            ) : (
              <CheckCircle2 size={11} />
            )}
            <span>
              {recovery === 'saving'
                ? 'Saving locally…'
                : recovery === 'error'
                  ? 'Recovery unavailable · save a scene file'
                  : 'Saved locally'}
            </span>
          </>
        )}
        <span className="statusbar-divider" />
        <span className="unit-label">mm</span>
      </div>
      <div className="status-actions">
        <a
          className="icon-button"
          href="../docs/"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Documentation"
          title="Documentation"
        >
          <BookOpen size={17} />
        </a>
        <IconButton
          label="Help and keyboard shortcuts"
          onClick={() => useEditor.getState().setModal('help')}
        >
          <CircleHelp size={17} />
        </IconButton>
        <IconButton
          label={withShortcut('Preferences', preferencesKey)}
          onClick={() => executeEditorCommand('preferences')}
        >
          <Settings2 size={17} />
        </IconButton>
      </div>
    </footer>
  );
}
