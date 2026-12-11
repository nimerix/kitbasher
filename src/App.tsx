import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Box, Import, LoaderCircle } from 'lucide-react';
import { activeBrush } from './core/editor-brush';
import { useEditor } from './core/store';
import { driveAutosave } from './core/drive-sync';
import { GoogleDriveDialog } from './components/GoogleDrive';
import { NotificationToasts } from './components/ActivityCenter';
import { isEditableTarget } from './core/context-menu';
import { EditorContextMenu } from './components/EditorContextMenu';
import { readSceneFile } from './core/scene-file';
import { useKeyboard, useLiveSession, useRecovery } from './hooks/useWorkbench';
import { PreferencesPanel } from './components/PreferencesPanel';
import { PartsPanel } from './components/PartsPanel';
import { Inspector } from './components/Inspector';
import { Dialogs, ReplaceSceneDialog } from './components/Dialogs';
import { Header } from './components/Header';
import { Toolbar } from './components/Toolbar';
import { StatusBar } from './components/StatusBar';
import type { SceneDocument } from './core/types';

const Viewport = lazy(() =>
  import('./components/Viewport').then((module) => ({ default: module.Viewport })),
);

function BusyOverlay() {
  const busy = useEditor((s) => s.busy);
  return busy ? (
    <div className="busy-overlay" role="status">
      <div>
        <LoaderCircle className="spin" size={18} />
        <span>{busy}</span>
      </div>
    </div>
  ) : null;
}

export default function App() {
  const [left, setLeft] = useState(() => window.innerWidth > 760),
    [right, setRight] = useState(() => window.innerWidth > 1020),
    [dragging, setDragging] = useState(false),
    [importFiles, setImportFiles] = useState<File[]>([]),
    [pendingScene, setPendingScene] = useState<{ scene: SceneDocument; id: number } | null>(null);
  const openRequestId = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null),
    dragDepth = useRef(0);
  const tool = useEditor((s) => s.tool),
    view = useEditor((s) => s.view),
    modal = useEditor((s) => s.modal);
  const openScene = useCallback(() => fileInput.current?.click(), []);
  const searchParts = useCallback(() => {
    if (window.innerWidth <= 1020) setRight(false);
    setLeft(true);
    requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>('.panel-tabs button')?.click();
      const search = document.querySelector<HTMLInputElement>('[aria-label="Search parts"]');
      search?.focus();
      search?.select();
    });
  }, []);
  const contextGesture = useRef({
    x: 0,
    y: 0,
    moved: false,
    active: false,
    pending: null as { target: Element; event: MouseEvent } | null,
  });
  useRecovery();
  useEffect(() => driveAutosave.start(), []);
  useLiveSession();
  useKeyboard(openScene, searchParts);
  useEffect(() => {
    // Keep press-time context menus out of the DOM until we know this is a click.
    // Replaying on the original target preserves mesh raycasting and brush menus.
    const move = (event: PointerEvent) => {
      const gesture = contextGesture.current;
      if (!gesture.active) return;
      if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 5) {
        gesture.moved = true;
        gesture.pending = null;
      }
    };
    const up = (event: PointerEvent) => {
      const gesture = contextGesture.current;
      if (!gesture.active) return;
      move(event);
      gesture.active = false;
      const pending = gesture.pending;
      gesture.pending = null;
      if (!gesture.moved && pending?.target.isConnected) {
        pending.target.dispatchEvent(new MouseEvent('contextmenu', pending.event));
      }
    };
    const cancel = () => {
      contextGesture.current.active = false;
      contextGesture.current.moved = true;
      contextGesture.current.pending = null;
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('blur', cancel);
    };
  }, []);
  useEffect(() => {
    if (['align', 'joint', 'anchors', 'pins', 'warp', 'refine', 'sculpt'].includes(tool)) {
      if (window.innerWidth <= 1020) setLeft(false);
      setRight(true);
    }
  }, [tool]);
  useEffect(() => {
    // Dropped files belong to one import dialog, not to the next one opened from a menu.
    if (modal !== 'import') setImportFiles([]);
  }, [modal]);
  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 760px)');
    const tablet = window.matchMedia('(max-width: 1020px)');
    const layout = () => {
      setLeft(!narrow.matches);
      setRight(!tablet.matches);
    };
    narrow.addEventListener('change', layout);
    tablet.addEventListener('change', layout);
    return () => {
      narrow.removeEventListener('change', layout);
      tablet.removeEventListener('change', layout);
    };
  }, []);
  const acceptFiles = async (files: File[]) => {
    const editor = useEditor.getState();
    if (!files.length || editor.busy) return;
    if (files.length === 1 && files[0].name.toLowerCase().endsWith('.kitbash')) {
      editor.setBusy('Opening scene…');
      try {
        const scene = await readSceneFile(files[0], (fraction) =>
          editor.setBusy(`Opening scene… ${Math.round(fraction * 100)}%`),
        );
        setPendingScene({ scene, id: ++openRequestId.current });
      } catch (error) {
        editor.notify((error as Error).message, 'error');
      } finally {
        editor.setBusy(null);
      }
    } else {
      setImportFiles(files);
      useEditor.getState().setModal('import');
    }
  };
  return (
    <div
      className={`workbench ${left ? 'show-parts' : ''} ${right ? 'show-inspector' : ''}`}
      onPointerDownCapture={(event) => {
        contextGesture.current = {
          x: event.clientX,
          y: event.clientY,
          moved: false,
          active: event.button === 2 || (event.button === 0 && event.ctrlKey),
          pending: null,
        };
      }}
      onPointerMoveCapture={(event) => {
        const gesture = contextGesture.current;
        if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 5)
          gesture.moved = true;
      }}
      onContextMenuCapture={(event) => {
        const gesture = contextGesture.current;
        if (gesture.active && event.target instanceof Element && !isEditableTarget(event.target)) {
          event.preventDefault();
          event.stopPropagation();
          if (!gesture.moved) {
            gesture.pending = { target: event.target, event: event.nativeEvent };
          }
          return;
        }
        if ((event.button === 2 || event.ctrlKey) && contextGesture.current.moved) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        const state = useEditor.getState();
        if (event.target instanceof HTMLCanvasElement && activeBrush(state)) {
          event.preventDefault();
          event.stopPropagation();
          state.openContextMenu({ x: event.clientX, y: event.clientY, kind: 'brush' });
        }
      }}
      onContextMenu={(event) => {
        const target = event.target;
        if (
          event.defaultPrevented ||
          isEditableTarget(target) ||
          useEditor.getState().modal ||
          !(target instanceof Element) ||
          target.closest('[role="dialog"]')
        )
          return;
        event.preventDefault();
        const partId = target.closest<HTMLElement>('[data-part-id]')?.dataset.partId;
        const state = useEditor.getState();
        state.openContextMenu({
          x: event.clientX,
          y: event.clientY,
          kind: target.closest('.viewport') && activeBrush(state) ? 'brush' : undefined,
          ...(partId ? { partId } : {}),
        });
      }}
      onDragEnter={(e) => {
        e.preventDefault();
        if (e.dataTransfer.types.includes('Files')) {
          dragDepth.current++;
          setDragging(true);
        }
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={(e) => {
        e.preventDefault();
        dragDepth.current--;
        if (dragDepth.current <= 0) {
          dragDepth.current = 0;
          setDragging(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        dragDepth.current = 0;
        void acceptFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <input
        ref={fileInput}
        className="sr-only"
        type="file"
        accept=".kitbash"
        aria-label="Open Kitbasher scene"
        onChange={(e) => {
          void acceptFiles(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      <Header openScene={openScene} />
      <Toolbar
        left={left}
        right={right}
        toggleLeft={() => {
          setLeft(!left);
          if (window.innerWidth <= 1020) setRight(false);
        }}
        toggleRight={() => {
          setRight(!right);
          if (window.innerWidth <= 1020) setLeft(false);
        }}
      />
      <div className="workspace">
        <PartsPanel onClose={() => setLeft(false)} />
        <div className="canvas-area">
          <Suspense
            fallback={
              <div className="viewport-loading">
                <LoaderCircle className="spin" size={22} />
                Opening your workbench…
              </div>
            }
          >
            <Viewport />
          </Suspense>
          <div className="explode-control">
            <button
              className={view.explode ? 'active' : ''}
              disabled={view.inspection.enabled}
              title={
                view.inspection.enabled
                  ? 'Close interference view to explode the assembly'
                  : 'Explode assembly'
              }
              onClick={() => useEditor.getState().setView({ explode: view.explode ? 0 : 40 })}
            >
              <Box size={13} />
              <span>Explode</span>
            </button>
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
        <Inspector onClose={() => setRight(false)} />
        <PreferencesPanel />
      </div>
      <StatusBar />
      <BusyOverlay />
      <NotificationToasts />
      <Dialogs
        key={modal === 'import' ? importFiles.map((f) => f.name).join('|') : 'dialogs'}
        importFiles={importFiles}
      />
      <GoogleDriveDialog />
      {pendingScene ? (
        <ReplaceSceneDialog
          key={pendingScene.id}
          scene={pendingScene.scene}
          onClose={() => setPendingScene(null)}
        />
      ) : null}
      <EditorContextMenu openScene={openScene} searchParts={searchParts} />
      {dragging ? (
        <div className="global-drop-overlay">
          <Import size={42} />
          <h2>Drop your parts here.</h2>
          <p>Models import together. Kitbasher scenes open as a workspace.</p>
        </div>
      ) : null}
    </div>
  );
}
