import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Brush,
  Crosshair,
  GitMerge,
  Grid3x3,
  Link2,
  LayoutGrid,
  Magnet,
  MousePointer2,
  Move,
  Move3D,
  Paintbrush,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pin,
  Plus,
  Rotate3D,
  Ruler,
  Scaling,
  ScanLine,
  Shield,
  ScissorsLineDashed,
  SlidersHorizontal,
  Sparkles,
  Spline,
} from 'lucide-react';
import { clipLimits } from '../core/clipping';
import { chooseTransformTool, executeEditorCommand, mergeBlockedReason } from '../core/commands';
import {
  primaryShortcutText,
  usePreferences,
  useShortcut,
  withShortcut,
} from '../core/preferences';
import { cutSource, useEditor, prepareRefine } from '../core/store';
import { moveSteps, rotationSteps } from './TransformAdjustments';
import { IconButton, NumericInput, useDismiss } from './ui';

const transforms = [
  ['select', 'Select', 'select', MousePointer2],
  ['translate', 'Move', 'move', Move3D],
  ['rotate', 'Rotate', 'rotate', Rotate3D],
  ['scale', 'Scale', 'scale', Scaling],
  ['transform', 'Transform', 'transform', Move],
] as const;

function TransformTools() {
  const tool = useEditor((s) => s.tool);
  const pivot = useEditor((s) => s.pivotPicking);
  const pivotKey = useShortcut('pivot');
  return (
    <div className="transform-tools" role="group" aria-label="Selection and transforms">
      {transforms.map(([id, label, key, Icon]) => (
        <IconButton
          key={id}
          label={withShortcut(label, primaryShortcutText(key))}
          active={tool === id && !pivot}
          onClick={() =>
            id === 'select' ? useEditor.getState().setTool(id) : chooseTransformTool(id)
          }
        >
          <Icon size={19} fill={id === 'select' ? 'currentColor' : 'none'} />
        </IconButton>
      ))}
      <span className="tool-divider" />
      <IconButton
        label={withShortcut('Pick pivot point', pivotKey)}
        active={pivot}
        onClick={() => useEditor.getState().setPivotPicking(!pivot)}
      >
        <Crosshair size={18} />
      </IconButton>
    </div>
  );
}

const operations = [
  ['align', 'Align', 'Align parts', 'align', ScanLine],
  ['paint', 'Contact paint', 'Paint contact surfaces', 'paint', Paintbrush],
  ['joint', 'Joint', 'Create joint', 'joint', Link2],
  ['snaps', 'Snap guides', 'Place snap points, lines, curves and painted areas', null, Spline],
  ['pins', 'Pin', 'Pin parts in space', null, Pin],
  ['anchors', 'Anchors', 'Rigid anchor fit', 'anchors', Crosshair],
  [
    'cutModel',
    'Cut',
    'Cut a model into pieces with optional alignment keys',
    null,
    ScissorsLineDashed,
  ],
  ['merge', 'Merge', 'Merge selected parts', null, GitMerge],
  ['warp', 'Warp', 'Warp a scanned surface', 'warp', Grid3x3],
  ['refine', 'Refine', 'Refine edges and surfaces on a scan', 'refine', Sparkles],
  ['sculpt', 'Sculpt', 'Sculpt', null, Brush],
] as const;

function OperationTools() {
  const tool = useEditor((s) => s.tool);
  const active = useEditor((s) =>
    s.tool === 'align' && s.operation.mode === 'surface' ? 'paint' : s.tool,
  );
  const canCut = useEditor((s) => !!cutSource(s));
  const mergeBlocked = useEditor(mergeBlockedReason);
  const measureKey = useShortcut('measure');
  const [more, setMore] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    if (container.current?.querySelector('.more-operations')?.contains(document.activeElement))
      trigger.current?.focus();
    setMore(false);
  }, []);
  useDismiss(container, more, close);
  const prepareTimer = useRef<number | undefined>(undefined);
  const cancelPreparation = useCallback(() => window.clearTimeout(prepareTimer.current), []);
  useEffect(() => cancelPreparation, [cancelPreparation]);
  const queuePreparation = () => {
    cancelPreparation();
    prepareTimer.current = window.setTimeout(prepareRefine, 80);
  };
  const extra = operations.slice(2);
  const current =
    extra.find(([id]) => id === active)?.[1] ?? (tool === 'measure' ? 'Measure' : null);
  const toolButton = ([id, label, hint, key, Icon]: (typeof operations)[number]) => {
    const shortcut = key ? primaryShortcutText(key) : '';
    return (
      <button
        key={id}
        className={`tool-button ${id}-tool ${active === id ? 'active' : ''}`}
        title={
          id === 'cutModel' && !canCut
            ? 'Cut model · Select one visible, unlocked part and finish pending edits'
            : id === 'merge' && mergeBlocked
              ? mergeBlocked
              : withShortcut(hint, shortcut)
        }
        onPointerEnter={id === 'refine' ? queuePreparation : undefined}
        onPointerLeave={id === 'refine' ? cancelPreparation : undefined}
        onFocus={id === 'refine' ? queuePreparation : undefined}
        onBlur={id === 'refine' ? cancelPreparation : undefined}
        aria-label={id === 'cutModel' ? 'Cut model' : undefined}
        aria-pressed={id === 'merge' || id === 'cutModel' ? undefined : active === id}
        disabled={id === 'cutModel' ? !canCut : id === 'merge' && !!mergeBlocked}
        onClick={() => {
          if (more) close();
          const editor = useEditor.getState();
          if (id === 'cutModel' || id === 'merge') executeEditorCommand(id);
          else if (id === 'paint') {
            editor.setTool('align');
            editor.setOperation({ mode: 'surface' });
          } else editor.setTool(id);
        }}
      >
        <Icon size={17} />
        <span>{label}</span>
        {shortcut ? <kbd>{shortcut}</kbd> : null}
      </button>
    );
  };
  return (
    <div
      className="operation-tools"
      ref={container}
      onBlur={(e) => {
        if (more && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setMore(false);
      }}
    >
      <button
        className="tool-button import-tool"
        title="Import parts"
        aria-label="Import parts"
        onClick={() => {
          setMore(false);
          useEditor.getState().setModal('import');
        }}
      >
        <Plus size={17} /> <span>Import</span>
      </button>
      <span className="tool-divider" />
      {operations.slice(0, 2).map(toolButton)}
      <button
        className="tool-button more-trigger"
        aria-expanded={more}
        aria-label={current ? `More tools, ${current} active` : 'More tools'}
        ref={trigger}
        onClick={() => setMore(!more)}
      >
        <LayoutGrid size={17} />
        <span>{current ?? 'Tools'}</span>
      </button>
      <div className="more-operations">
        {extra.map(toolButton)}
        <span className="tool-divider" />
        <IconButton
          label={withShortcut('Measure distance', measureKey)}
          active={tool === 'measure'}
          onClick={() => {
            if (more) close();
            useEditor.getState().setTool('measure');
          }}
        >
          <Ruler size={17} />
          <span>Measure</span>
        </IconButton>
      </div>
    </div>
  );
}

function TransformOptions() {
  const tool = useEditor((s) => s.tool);
  const view = useEditor((s) => s.view);
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    if (container.current?.contains(document.activeElement)) trigger.current?.focus();
    setOpen(false);
  }, []);
  useDismiss(container, open, close);
  return (
    <div className="transform-options" ref={container}>
      <button
        className="icon-button options-trigger"
        ref={trigger}
        aria-label="Transform settings"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <SlidersHorizontal size={17} />
      </button>
      <div className="toolbar-right">
        <button
          className={`snap-toggle ${view.snap ? 'active' : ''}`}
          aria-label="Steps"
          title="Move, rotate and scale in fixed increments"
          aria-pressed={view.snap}
          onClick={() => useEditor.getState().setView({ snap: !view.snap })}
        >
          <Magnet size={15} />
          <span>Steps</span>
        </button>
        {view.snap && tool === 'scale' ? (
          <span className="scale-snap-step">10%</span>
        ) : view.snap ? (
          <select
            className="snap-step"
            aria-label={tool === 'rotate' ? 'Step angle' : 'Step distance'}
            value={tool === 'rotate' ? view.rotationSnapStep : view.snapStep}
            onChange={(e) =>
              useEditor
                .getState()
                .setView(
                  tool === 'rotate'
                    ? { rotationSnapStep: Number(e.target.value) }
                    : { snapStep: Number(e.target.value) },
                )
            }
          >
            {[
              ...new Set([
                ...(tool === 'rotate' ? rotationSteps : moveSteps),
                tool === 'rotate' ? view.rotationSnapStep : view.snapStep,
              ]),
            ]
              .sort((a, b) => a - b)
              .map((step) => (
                <option key={step} value={step}>
                  {step}
                  {tool === 'rotate' ? '°' : ' mm'}
                </option>
              ))}
          </select>
        ) : null}
        <span className="tool-divider" />
        <button
          className={`clip-toggle ${view.clip.enabled ? 'active' : ''}`}
          title="Keep parts from passing through each other. Moves slide along other parts, and fits stop at their surfaces."
          aria-label="Avoid clipping"
          aria-pressed={view.clip.enabled}
          onClick={() =>
            useEditor.getState().setView({ clip: { ...view.clip, enabled: !view.clip.enabled } })
          }
        >
          <Shield size={15} />
          <span>No clip</span>
        </button>
        {view.clip.enabled ? (
          <label
            className="clip-overlap"
            title="How far parts may sink into each other, for seating imperfect scans"
          >
            <NumericInput
              label="Allowed overlap"
              value={view.clip.overlap}
              min={clipLimits.min}
              max={clipLimits.max}
              step={0.05}
              onCommit={(overlap) =>
                useEditor.getState().setView({ clip: { ...view.clip, overlap } })
              }
            />
            <small>mm</small>
          </label>
        ) : null}
        <span className="tool-divider" />
        <select
          className="space-button"
          aria-label="Preferred transform axes"
          title="Axes for handles and steps. Connected joints use joint axes; groups use world axes."
          value={view.space}
          onChange={(e) =>
            useEditor.getState().setView({ space: e.target.value as 'world' | 'local' })
          }
        >
          <option value="world">World</option>
          <option value="local">Local</option>
        </select>
      </div>
    </div>
  );
}

export function Toolbar({
  left,
  right,
  toggleLeft,
  toggleRight,
}: {
  left: boolean;
  right: boolean;
  toggleLeft: () => void;
  toggleRight: () => void;
}) {
  usePreferences((s) => s.keybindings);
  return (
    <div className="toolbar" role="toolbar" aria-label="Assembly tools">
      <IconButton label={left ? 'Hide parts panel' : 'Show parts panel'} onClick={toggleLeft}>
        {left ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
      </IconButton>
      <TransformTools />
      <OperationTools />
      <TransformOptions />
      <IconButton label={right ? 'Hide inspector' : 'Show inspector'} onClick={toggleRight}>
        {right ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}
      </IconButton>
    </div>
  );
}
