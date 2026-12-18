import { useCallback, useEffect, useRef } from 'react';
import type { SnapDrag } from '../core/snap-move';
import { useEditor } from '../core/store';

interface PendingPreview {
  timer: number;
  frame?: number;
}

/** Let an interrupted snap catch up at the usual drag budget. Release still checks full detail. */
export function useSnapOnPause() {
  const pending = useRef<PendingPreview | null>(null);
  const cancelSnapPreview = useCallback(() => {
    const work = pending.current;
    if (!work) return;
    window.clearTimeout(work.timer);
    if (work.frame !== undefined) cancelAnimationFrame(work.frame);
    pending.current = null;
  }, []);
  useEffect(() => cancelSnapPreview, [cancelSnapPreview]);

  const resumeOnPause = useCallback(
    (drag: SnapDrag, preview: () => void) => {
      cancelSnapPreview();
      let { approach } = drag;
      if (approach?.status !== 'pending') return;
      let { scene } = useEditor.getState();
      const resume = () => {
        const state = useEditor.getState();
        if (pending.current !== work || drag.approach !== approach || state.scene !== scene) return;
        if (drag.alt || !state.view.clip.enabled || !state.view.modelSnap) return;
        preview();
        // Only an advancing, unobstructed approach can still be pending.
        const next = useEditor.getState().scene;
        if (drag.approach?.status !== 'pending' || next === scene) return;
        approach = drag.approach;
        scene = next;
        work.frame = requestAnimationFrame(resume);
      };
      const work: PendingPreview = { timer: window.setTimeout(resume, 180) };
      pending.current = work;
    },
    [cancelSnapPreview],
  );
  return { resumeOnPause, cancelSnapPreview };
}
