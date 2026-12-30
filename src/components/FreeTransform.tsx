import { useEffect, useLayoutEffect, useRef } from 'react';
import { Vector3 } from 'three';
import { useThree } from '@react-three/fiber';
import { Check, MousePointer2, X } from 'lucide-react';
import { useSnapOnPause } from '../hooks/useSnapOnPause';
import { FreeTransformMotion } from '../core/free-transform';
import { matchKeyAction } from '../core/keybindings';
import { usePreferences } from '../core/preferences';
import { transformSelection } from '../core/transform-selection';
import { selectedSnapKind, useEditor } from '../core/store';

interface TransformInput {
  pointer: { x: number; y: number } | null;
  suppress: number | null;
  fine: string | null;
  motion?: {
    id: string;
    canvas: HTMLCanvasElement;
    selection: ReturnType<typeof transformSelection>;
    move: (event: PointerEvent) => void;
    apply: () => void;
  };
}

/** Placement can start before the renderer mounts. Own its keys and confirm click immediately. */
export function useFreeTransformInput() {
  const controls = useRef<TransformInput>({ pointer: null, suppress: null, fine: null });
  useLayoutEffect(() => {
    const input = controls.current;
    const move = (event: PointerEvent) => {
      input.motion?.move(event);
      input.pointer = { x: event.clientX, y: event.clientY };
    };
    const swallow = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const down = (event: PointerEvent) => {
      input.suppress = null;
      const session = useEditor.getState().freeTransform;
      if (!session) return;
      if (event.target instanceof Element && event.target.closest('[data-free-transform-control]'))
        return;
      const canvas = input.motion?.canvas ?? document.querySelector('.viewport canvas');
      if (event.target !== canvas) {
        useEditor.getState().finishFreeTransform(false);
        return;
      }
      swallow(event);
      input.suppress = event.button;
      if (event.button === 0 || event.button === 2)
        useEditor.getState().finishFreeTransform(event.button === 0);
    };
    const end = (event: MouseEvent) => {
      if (event.type === 'contextmenu' && useEditor.getState().freeTransform) return swallow(event);
      if (event.button !== input.suppress) return;
      if (event.type === 'click' || event.type === 'auxclick') {
        // Keyboard and scripted clicks have no click count. They can even arrive
        // while the placement button is still held. WebKit may change IDs on tap.
        if (event.detail === 0) return;
        input.suppress = null;
      }
      swallow(event);
    };
    const key = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const state = useEditor.getState(),
        current = state.freeTransform;
      if (!current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // The Shift that started placement is not a fine modifier.
      if (event.key === 'Shift') {
        input.fine = current.id;
        return;
      }
      if (event.repeat) return;
      const action = matchKeyAction(event, usePreferences.getState().keybindings, [
        'cancel',
        'apply',
      ]);
      if (event.key === 'Escape' || action === 'cancel') state.finishFreeTransform(false);
      else if (event.key === 'Enter' || action === 'apply') state.finishFreeTransform(true);
      else if (!event.metaKey && !event.ctrlKey && !event.altKey) {
        const axis = (['x', 'y', 'z'] as const).indexOf(event.key.toLowerCase() as 'x' | 'y' | 'z');
        if (axis < 0) return;
        const motion = input.motion?.id === current.id ? input.motion : undefined;
        const selection = motion?.selection ?? transformSelection(state, current.mode);
        if (current.mode === 'rotate' && selection.locks?.[axis]) {
          state.notify('That joint axis is locked. Free it in Connections first.', 'info');
          return;
        }
        if (current.mode === 'translate' && selection.parts.length === 1)
          current.snapDrag.reprojectFrom = selection.parts[0].position;
        useEditor.setState({
          freeTransform: { ...current, axis: current.axis === axis ? null : (axis as 0 | 1 | 2) },
        });
        motion?.apply();
      }
    };
    const up = (event: KeyboardEvent) => {
      if (event.key === 'Shift') input.fine = null;
    };
    const cancel = () => {
      // A resize can interrupt a preview or follow a confirmed press. The latter
      // still owns its release until the click arrives or a new press starts.
      const state = useEditor.getState();
      if (state.freeTransform) state.finishFreeTransform(false);
    };
    const visibility = () => {
      if (document.hidden) cancel();
    };
    window.addEventListener('pointermove', move, true);
    // Let the window record mouse use before we swallow the placement click.
    document.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', end, true);
    window.addEventListener('click', end, true);
    window.addEventListener('auxclick', end, true);
    window.addEventListener('contextmenu', end, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', cancel);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('resize', cancel);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('pointermove', move, true);
      document.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', end, true);
      window.removeEventListener('click', end, true);
      window.removeEventListener('auxclick', end, true);
      window.removeEventListener('contextmenu', end, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('resize', cancel);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  return controls;
}

export function FreeTransformController({
  controls,
}: {
  controls: ReturnType<typeof useFreeTransformInput>;
}) {
  const { camera, gl, invalidate, get } = useThree();
  const { resumeOnPause, cancelSnapPreview } = useSnapOnPause();
  const sessionId = useEditor((s) => s.freeTransform?.id);

  useEffect(() => {
    const input = controls.current;
    const start = useEditor.getState();
    const session = start.freeTransform;
    // At startup the workbench replaces the canvas camera before this effect runs.
    // Binding to the old camera would immediately cancel the first keyboard move.
    if (!sessionId || session?.id !== sessionId || camera !== get().camera) return;
    const selection = transformSelection(start, session.mode);
    const rect = gl.domElement.getBoundingClientRect();
    const motion = new FreeTransformMotion(camera, selection.pivot, rect.width, rect.height);
    session.snapDrag.eye = camera.getWorldDirection(new Vector3()).negate();
    let previous = input.pointer;
    const inside = (point: { x: number; y: number }) =>
      point.x >= rect.left &&
      point.x <= rect.right &&
      point.y >= rect.top &&
      point.y <= rect.bottom;
    if (previous && !inside(previous)) previous = null;
    const apply = () => {
      const state = useEditor.getState(),
        current = state.freeTransform;
      if (current?.id !== sessionId) return;
      const step = session.mode === 'translate' ? state.view.snapStep : state.view.rotationSnapStep;
      state.previewFreeTransform(
        motion.patches(
          selection.parts,
          selection.pivot,
          selection.orientation,
          session.mode,
          current.axis,
          state.view.snap ? step : null,
        ),
      );
      resumeOnPause(session.snapDrag, () => {
        const state = useEditor.getState();
        if (state.freeTransform?.id !== sessionId) return;
        state.previewFreeTransform(state.freeTransform.patches);
        invalidate();
      });
      invalidate();
    };
    const move = (event: PointerEvent) => {
      const current = { x: event.clientX, y: event.clientY };
      if (previous && inside(previous) && inside(current)) {
        session.snapDrag.alt = event.altKey;
        motion.move(current.x - previous.x, current.y - previous.y, input.fine === sessionId);
        apply();
      }
      previous = current;
    };
    input.motion = { id: sessionId, canvas: gl.domElement, selection, move, apply };
    return () => {
      cancelSnapPreview();
      input.motion = undefined;
      const state = useEditor.getState();
      if (state.freeTransform?.id === sessionId) state.finishFreeTransform(false);
      invalidate();
    };
  }, [
    controls,
    sessionId,
    camera,
    gl.domElement,
    get,
    invalidate,
    resumeOnPause,
    cancelSnapPreview,
  ]);
  return null;
}

export function FreeTransformPrompt() {
  const session = useEditor((s) => s.freeTransform);
  const selected = useEditor((s) => s.selected);
  const view = useEditor((s) => s.view);
  const kind = useEditor(selectedSnapKind);
  const snapped = session?.mode === 'translate' && kind;
  if (!session) return null;
  const selection = transformSelection(
    { ...useEditor.getState(), scene: session.baseline, selected, view },
    session.mode,
  );
  return (
    <div className="free-transform-prompt" data-free-transform-control>
      <div role="status">
        <MousePointer2 size={15} aria-hidden="true" />
        <strong>
          {snapped
            ? kind === 'point'
              ? 'Pivot on point'
              : `Slide on ${kind}`
            : session.mode === 'translate'
              ? 'Free move'
              : 'Free rotation'}
        </strong>
        <span>
          {session.axis === null
            ? session.mode === 'translate'
              ? 'View plane'
              : 'Trackball'
            : `${selection.axes} ${['X', 'Y', 'Z'][session.axis]} axis`}
        </span>
      </div>
      <p>
        {snapped
          ? 'Hold Alt and move to release · Shift for finer movement'
          : 'Move the pointer · X / Y / Z: axis · Shift: fine'}
      </p>
      <div className="free-transform-actions">
        <button onClick={() => useEditor.getState().finishFreeTransform(true)}>
          <Check size={13} aria-hidden="true" /> Confirm <kbd>Enter / click</kbd>
        </button>
        <button onClick={() => useEditor.getState().finishFreeTransform(false)}>
          <X size={13} aria-hidden="true" /> Cancel <kbd>Esc / right-click</kbd>
        </button>
      </div>
    </div>
  );
}
