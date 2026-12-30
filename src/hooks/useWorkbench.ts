import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { activeBrush } from '../core/editor-brush';
import { joinLiveSession } from '../core/live';
import {
  afterReleasedSculpt,
  committedScene,
  chosenRefinePoint,
  drawingRefineGuide,
  liveSession,
  useEditor,
  refineHoldsWork,
} from '../core/store';
import { readRecovery, saveRecovery } from '../core/recovery';
import { driveAutosave, useDrive } from '../core/drive-sync';
import { chooseTransformTool, executeEditorCommand, shortcutCommand } from '../core/commands';
import { isEditableTarget, keyboardContextMenu } from '../core/context-menu';
import { actionRepeats, keyName, matchKeyAction } from '../core/keybindings';
import { usePreferences } from '../core/preferences';
import { refineTargets } from '../components/refine-panel';

/** Key actions that choose a tool. */
export const keyTools = {
  select: 'select',
  align: 'align',
  joint: 'joint',
  anchors: 'anchors',
  warp: 'warp',
  refine: 'refine',
  measure: 'measure',
} as const;

/**
 * What Escape, Delete and Enter do in the Refine tool. Escape first stops waiting for picks (a new
 * plane, a line lock) and lets go of a chosen point; then it dismisses the guide being drawn in
 * Edge mode and lets go of (deselects, never dismisses) a crease guide waiting in Brush mode;
 * otherwise, unless the session holds work leaving would lose, it returns false and the tool is
 * left. Delete dismisses and Enter accepts the mode's
 * targets; Enter first finishes a spline being drawn. Without a ready session they do nothing,
 * and Delete never reaches the scene's parts.
 */
export function refineKey(
  state: ReturnType<typeof useEditor.getState>,
  action: 'cancel' | 'delete' | 'apply',
) {
  const refine = state.refine?.stage === 'ready' ? state.refine : null;
  if (refine?.surface.running) {
    if (action === 'cancel') state.cancelRefineSurface();
    return true;
  }
  const point = refine && chosenRefinePoint(refine);
  if (action === 'cancel') {
    if (refine?.picking) {
      state.cancelRefinePicking();
      return true;
    }
    if (point) {
      state.clearChosenRefinePoint();
      return true;
    }
    const guide = refine?.mode === 'edge' && drawingRefineGuide(refine);
    if (guide) state.dismissRefine([guide]);
    else if (refine?.mode === 'brush' && refineTargets(refine).length) state.selectRefine([]);
    // Leaving would discard the session; with work in it Escape stays (the status line says how
    // to leave), and only an empty or untouched session lets the tool go.
    else if (!refine || !refineHoldsWork(refine)) return false;
    return true;
  }
  if (!refine) return true;
  if (action === 'delete' && point) {
    state.removeChosenRefinePoint();
    return true;
  }
  if (action === 'apply' && refine.draggingHandle) return true;
  if (action === 'apply' && refine.drawing) {
    state.finishRefineGuide();
    return true;
  }
  const ids = refineTargets(refine).map((f) => f.id);
  if (ids.length) {
    if (action === 'apply') state.acceptRefine();
    else state.dismissRefine(ids);
  }
  return true;
}

export function useLiveSession() {
  useEffect(() => (liveSession ? joinLiveSession() : undefined), []);
}

// Run once at the workbench entry point. A fast read can supply the very first
// render. A slow read leaves the normal recovery overlay and revision guard in place.
export async function restoreLocalScene() {
  useEditor.setState({ busy: 'Restoring your local assembly…', recoveryStatus: 'saving' });
  try {
    const saved = await readRecovery();
    if (saved && useEditor.getState().revision === 0) {
      useEditor.getState().setScene(saved.scene, true, saved.driveFile);
      if (saved.driveSaved) driveAutosave.acceptOpenedScene();
      useEditor.getState().notify('Recovered your local assembly', 'info');
    }
    return true;
  } catch {
    useEditor.setState({ recoveryStatus: 'error' });
    return false;
  } finally {
    useEditor.getState().setBusy(null);
  }
}

export function useRecovery(opening: Promise<boolean> | null) {
  const scene = useEditor(committedScene),
    revision = useEditor((s) => s.revision),
    driveFile = useEditor((s) => s.driveFile);
  const driveSavedRevision = useDrive((s) => s.savedRevision);
  const ready = useRef(false);
  const lastSave = useRef(0);
  const saveLocalScene = useCallback(async () => {
    // Overlapping callers await the same queue. A later write can replace
    // the first even if the user has since reverted to the original binding.
    const attempt = ++lastSave.current;
    const state = useEditor.getState();
    const scene = committedScene(state);
    const { revision, driveFile } = state;
    const driveSavedRevision = useDrive.getState().savedRevision;
    let recoveryStatus: 'saved' | 'error';
    try {
      await saveRecovery(scene, driveFile, !!driveFile && revision === driveSavedRevision);
      recoveryStatus = 'saved';
    } catch {
      recoveryStatus = 'error';
    }
    if (attempt !== lastSave.current) return;
    const current = useEditor.getState();
    if (
      committedScene(current) === scene &&
      current.revision === revision &&
      current.driveFile === driveFile &&
      useDrive.getState().savedRevision === driveSavedRevision
    )
      useEditor.setState({ recoveryStatus });
  }, []);

  useEffect(() => {
    // Shared sessions never touch local autosaves. Don't overwrite unreadable
    // data on startup either. A subsequent edit can still try saving again.
    if (!opening) return;
    let active = true;
    opening
      .then((readable) => {
        if (!active) return;
        ready.current = true;
        if (readable) return saveLocalScene();
      })
      .catch(() => {
        if (active) useEditor.setState({ recoveryStatus: 'error' });
      });
    return () => {
      active = false;
      ready.current = false;
      lastSave.current++;
    };
  }, [opening, saveLocalScene]);
  useEffect(() => {
    if (!ready.current) return;
    useEditor.setState({ recoveryStatus: 'saving' });
    const timeout = window.setTimeout(saveLocalScene, 850);
    return () => clearTimeout(timeout);
  }, [scene, revision, driveFile, driveSavedRevision, saveLocalScene]);
  useEffect(() => {
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (useEditor.getState().recoveryStatus !== 'saved') {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, []);
}

export function useKeyboard(openScene: () => void, searchParts: () => void) {
  // Reattaching listeners must not lose a held key or how a control received focus.
  const focusedByKeyboard = useRef(false);
  const orbitKey = useRef<string | null>(null);
  // The canvas can already be visible when passive effects run.
  useLayoutEffect(() => {
    // :focus-visible cannot tell these apart, because browsers set it on any key press.
    const onPointerDown = () => {
      focusedByKeyboard.current = false;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Tab') focusedByKeyboard.current = true;
      if (event.defaultPrevented || event.isComposing) return;
      const target = event.target instanceof HTMLElement ? event.target : document.body;
      const state = useEditor.getState();
      if (state.modal || target.closest('[role=dialog]')) return;
      // The viewport owns modal placement keys, including confirm/cancel and axis locks.
      if (state.freeTransform) return;
      const command = shortcutCommand(event);
      const editable = isEditableTarget(target);
      if (command && (!editable || command === 'save' || command === 'open')) {
        event.preventDefault();
        if (event.repeat) return;
        if (editable) target.blur();
        executeEditorCommand(command, { openScene, searchParts });
        return;
      }
      if (editable) return;
      if (event.key === 'Shift') useEditor.setState({ precision: true });
      // A control reached by keyboard keeps its native Space and Enter activation. Mouse
      // clicks also leave focus on buttons, and those must not capture the tool shortcuts.
      const nativeActivation =
        focusedByKeyboard.current &&
        !!target.closest('button, a[href], summary, [role="button"], [role="switch"]');
      const action = command ? null : matchKeyAction(event, usePreferences.getState().keybindings);
      const inMenu = !!target.closest('[role=menu]');
      if (action === 'holdOrbit' && !nativeActivation && !inMenu) {
        event.preventDefault();
        state.endPaintStroke();
        const held = event.code || keyName(event.key);
        orbitKey.current = held;
        const orbit = () => {
          if (orbitKey.current === held) useEditor.setState({ temporaryOrbit: true });
        };
        if (!afterReleasedSculpt(orbit)) orbit();
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'contextmenu' || (key === 'f10' && event.shiftKey)) {
        event.preventDefault();
        state.openContextMenu(keyboardContextMenu(target, !!activeBrush(state)));
        return;
      }
      if (!action || inMenu) return;
      // Auto-repeat would flicker toggles such as P, O, H, and 5. Only brush sizing repeats.
      if (event.repeat && !actionRepeats(action)) return;
      const transformTools = {
        move: 'translate',
        rotate: 'rotate',
        scale: 'scale',
        transform: 'transform',
      } as const;
      if (action in transformTools) {
        event.preventDefault();
        chooseTransformTool(transformTools[action as keyof typeof transformTools]);
        return;
      }
      if (action in keyTools) {
        event.preventDefault();
        state.setTool(keyTools[action as keyof typeof keyTools]);
        return;
      }
      switch (action) {
        case 'freeMove':
        case 'freeRotate':
          event.preventDefault();
          state.beginFreeTransform(action === 'freeMove' ? 'translate' : 'rotate');
          return;
        case 'pivot':
          event.preventDefault();
          state.setPivotPicking(!state.pivotPicking);
          return;
        case 'paint':
          event.preventDefault();
          state.setTool('align');
          state.setOperation({ mode: 'surface' });
          return;
        case 'brushSmaller':
        case 'brushLarger': {
          const brush = activeBrush(state);
          if (!brush) return;
          event.preventDefault();
          brush.resize(state, action === 'brushSmaller' ? 0.8 : 1.25);
          return;
        }
        case 'orbitTool':
        case 'panTool': {
          event.preventDefault();
          const mode = action === 'orbitTool' ? 'orbit' : 'pan';
          state.setNavigationMode(state.navigationMode === mode ? null : mode);
          return;
        }
        case 'centerOrbit':
          event.preventDefault();
          state.centerOrbit();
          return;
        case 'orbitSelection':
          event.preventDefault();
          state.setView({ orbitSelection: !state.view.orbitSelection });
          return;
        case 'focus':
          event.preventDefault();
          state.focus();
          return;
        case 'frameAll':
          event.preventDefault();
          state.focus(undefined, true);
          return;
        case 'isolate':
          event.preventDefault();
          state.toggleIsolation();
          return;
        case 'isolateNearby':
          event.preventDefault();
          state.toggleNearby();
          return;
        case 'cancel': {
          if (state.pivotPicking) {
            state.setPivotPicking(false);
            return;
          }
          if (state.navigationMode) {
            state.setNavigationMode(null);
            return;
          }
          if (state.tool === 'snaps' && state.snapDraft) {
            useEditor.setState({ snapDraft: null });
            return;
          }
          if (state.tool === 'sculpt') {
            if (!afterReleasedSculpt(() => {})) state.cancelSculptStroke();
            return;
          }
          // Otherwise Escape leaves the tool, as it does for Warp.
          if (state.tool === 'refine' && refineKey(state, 'cancel')) return;
          const wasSelecting = state.tool === 'select';
          state.setTool('select');
          state.resetPicks();
          if (wasSelecting) state.select(null);
          return;
        }
        case 'delete':
          event.preventDefault();
          if (state.tool === 'snaps') {
            if (state.snapDraft) state.undoSnapPick();
            else if (state.activeSnap && state.selected[0])
              state.removeSnap(state.selected[0], state.activeSnap);
            return;
          }
          if (state.tool === 'warp' && state.warp) {
            if (state.warp.stage === 'warp') state.removeWarpPoints();
          } else if (state.tool === 'refine') refineKey(state, 'delete');
          else executeEditorCommand('delete');
          return;
        case 'apply':
          if (nativeActivation) return;
          if (state.tool === 'snaps') {
            event.preventDefault();
            state.finishSnapCurve();
            return;
          }
          if (state.tool === 'refine') {
            event.preventDefault();
            refineKey(state, 'apply');
            return;
          }
          if (!['align', 'joint'].includes(state.tool)) return;
          event.preventDefault();
          if (state.tool === 'joint') state.createJoint();
          else state.applyAlignment();
          return;
        case 'viewFront':
          state.focus('front', true);
          return;
        case 'viewRight':
          state.focus('right', true);
          return;
        case 'viewTop':
          state.focus('top', true);
          return;
        case 'projection':
          state.setView({
            projection: state.view.projection === 'perspective' ? 'orthographic' : 'perspective',
          });
          return;
      }
    };
    const up = (event: KeyboardEvent) => {
      if (event.key === 'Shift') useEditor.setState({ precision: false });
      if (orbitKey.current !== null && (event.code || keyName(event.key)) === orbitKey.current) {
        event.preventDefault();
        orbitKey.current = null;
        useEditor.setState({ temporaryOrbit: false });
      }
    };
    const blur = () => {
      orbitKey.current = null;
      useEditor.setState({ temporaryOrbit: false, precision: false });
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    window.addEventListener('pointercancel', blur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
      window.removeEventListener('pointercancel', blur);
    };
  }, [openScene, searchParts]);
}
