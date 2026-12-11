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
import { liveHost, refineHoldsWork, refineStatus, useEditor, type RefineMode } from '../core/store';
import { refineLeaveHint } from './refine-panel';
import { IconButton } from './ui';

/** The status hint for each Refine mode, naming the brush size keys as bound. */
function refineHints(mode: RefineMode | 'building', smaller: string, larger: string) {
  switch (mode) {
    case 'building':
      return 'Preparing the surface…';
    case 'edge':
      return 'Click along a rounded edge to place a guide. Enter accepts, Esc dismisses.';
    case 'region':
      return 'Paint the area to treat. Alt erases.';
    case 'brush':
      return `Drag across the surface.${smaller && larger ? ` ${smaller} and ${larger} change the brush size.` : ''}`;
    case 'detect':
      return 'Find edges and surfaces, then accept the proposals you want.';
    case 'clean':
      return 'Clean the whole part, or paint the area to clean. Undo steps back.';
  }
}

export function StatusBar() {
  const preferencesKey = useShortcut('preferences');
  const freeMode = useEditor((s) => s.freeTransform?.mode);
  const pivotPicking = useEditor((s) => s.pivotPicking),
    surfacePainting = useEditor((s) => s.tool === 'align' && s.operation.mode === 'surface');
  const recovery = useEditor((s) => s.recoveryStatus),
    tool = useEditor((s) => s.tool),
    navigationMode = useEditor((s) => (s.temporaryOrbit ? 'orbit' : s.navigationMode)),
    indexing = useEditor((s) => s.indexingMeshes > 0),
    live = useEditor((s) => s.liveStatus),
    warpStage = useEditor((s) => (s.tool === 'warp' ? s.warp?.stage : undefined)),
    warpAdd = useEditor((s) => s.warpAdd),
    refineMode = useEditor((s) =>
      s.tool === 'refine' && s.refine
        ? s.refine.stage === 'building'
          ? 'building'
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
  const hold = useShortcut('holdOrbit'),
    cancel = useShortcut('cancel'),
    pivot = useShortcut('pivot'),
    smaller = useShortcut('brushSmaller'),
    larger = useShortcut('brushLarger');
  const orbitHint = `Middle${hold ? ` / ${hold}` : ''}`;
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
        <span className="status-context">
          {freeMode
            ? 'Move pointer · X / Y / Z: axis · Enter / click: confirm · Esc / right-click: cancel'
            : indexing
              ? refineMode && refineMode !== 'building'
                ? 'Preparing a dense mesh. Strokes, paint and handle drags wait. Single clicks still work.'
                : 'Preparing a dense mesh · It can be clicked when this finishes'
              : navigationMode
                ? `${navigationMode === 'pan' ? 'Pan' : 'Orbit'} tool · Drag to navigate${cancel ? ` · ${cancel} to return` : ''}`
                : pivotPicking
                  ? `Click a model surface to set its pivot${[pivot, cancel].some(Boolean) ? ` · ${[pivot, cancel].filter(Boolean).join(' or ')} to cancel` : ''}`
                  : surfacePainting
                    ? `Drag to paint · Alt erases${smaller || larger ? ` · ${[smaller, larger].filter(Boolean).join(' / ')} brush size` : ''} · ${orbitHint} orbits`
                    : refineMode
                      ? `${refineSaid ?? refineHints(refineMode, smaller, larger)}${refineWork && !refineSaid ? ` ${refineLeaveHint}` : ''}`
                      : warpStage === 'warp'
                        ? warpAdd === 'line'
                          ? `Drag on the surface to draw a line · Esc discards it · ${orbitHint} orbits`
                          : warpAdd === 'area'
                            ? `Drag to paint an area${smaller || larger ? ` · ${[smaller, larger].filter(Boolean).join(' / ')} brush size` : ''} · Esc discards it · ${orbitHint} orbits`
                            : 'Click the surface to add a control point · Drag a handle to warp · Shift for fine adjustment'
                        : warpStage
                          ? `Paint the area to warp, or choose Whole part · Alt erases · ${orbitHint} orbits`
                          : tool === 'align'
                            ? `Pick source → target · ${orbitHint} orbits`
                            : tool === 'pins'
                              ? 'Place hard or soft pins on the surface · Move or rotate to adjust the part'
                              : tool === 'anchors'
                                ? 'Add surface anchors · Drag a target to fit · Shift for fine adjustment'
                                : tool === 'joint'
                                  ? 'Pick anchors to connect parts'
                                  : ['translate', 'rotate', 'scale', 'transform'].includes(tool)
                                    ? 'Hold Shift while dragging for 10× finer adjustment'
                                    : 'Shift + click to select multiple'}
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
          href="./docs/"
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
