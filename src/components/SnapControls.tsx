import { CircleDot, Minus, Move3D, Paintbrush, Spline, Trash2, Unlink } from 'lucide-react';
import { useMemo } from 'react';
import { hiddenByIsolation } from '../core/isolation';
import { snapSources } from '../core/snap-move';
import { selectedSnapKind, useEditor } from '../core/store';
import type { Joint, Part, SnapGuide } from '../core/types';
import { BrushSettings } from './BrushSettings';
import { IconButton, NumericInput, Section, Switch } from './ui';

const modes = [
  ['point', 'Point', CircleDot],
  ['line', 'Line', Minus],
  ['curve', 'Curve', Spline],
  ['area', 'Paint area', Paintbrush],
] as const;

function SnapToggle() {
  const enabled = useEditor((s) => s.view.modelSnap);
  return (
    <div className="transform-setting-row">
      <span>Model snapping</span>
      <Switch
        label="Model snapping"
        checked={enabled}
        onChange={(modelSnap) => useEditor.getState().setView({ modelSnap })}
      />
    </div>
  );
}

function guideDescription(guide: SnapGuide) {
  switch (guide.kind) {
    case 'point':
      return 'Pivot';
    case 'line':
      return '2 ends';
    case 'curve':
      return `${guide.points.length} picks`;
    case 'area':
      return `${guide.faces.length.toLocaleString()} faces`;
  }
}

function moverHint(free: Part[], attached: Part[], targetId: string, joints: Joint[]) {
  if (free.length === 1)
    return `Choose ${free[0].name} above, click Move part, then drag its point here.`;
  if (free.length) return 'Choose a part marked (snap point) above, then click Move part.';
  if (!attached.length) return 'Place a point on a free, visible part to snap it here.';
  if (attached.length > 1)
    return 'Choose a part marked (snapped) above and click Move part. Use Release snap to switch guides.';
  const { id, name } = attached[0];
  if (joints.some((j) => j.childId === id && j.parentId === targetId))
    return `${name} is snapped here. Choose it above and click Move part to adjust it. Use Release snap to switch guides.`;
  return `Choose ${name} above, click Move part, then Release snap to move it here.`;
}

function GuideList({ part, readOnly }: { part: Part; readOnly: boolean }) {
  const active = useEditor((s) => s.activeSnap);
  const count = { point: 0, line: 0, curve: 0, area: 0 };
  return (
    <div className="anchor-list" aria-label="Part snap guides">
      {part.snaps?.map((guide) => {
        const name = `${guide.kind} ${++count[guide.kind]}`;
        return (
          <div className="anchor-row" key={guide.id}>
            <button
              className={active === guide.id ? 'active' : ''}
              aria-pressed={active === guide.id}
              onClick={() => useEditor.setState({ activeSnap: guide.id })}
            >
              <span>{name[0].toUpperCase() + name.slice(1)}</span>
              <span>{guideDescription(guide)}</span>
            </button>
            <IconButton
              label={`Remove ${name}`}
              disabled={readOnly}
              onClick={() => useEditor.getState().removeSnap(part.id, guide.id)}
            >
              <Trash2 size={13} />
            </IconButton>
          </div>
        );
      })}
    </div>
  );
}

export function SnapControls() {
  const scene = useEditor((s) => s.scene),
    isolated = useEditor((s) => s.isolated),
    nearbyParts = useEditor((s) => s.nearbyParts),
    selected = useEditor((s) => s.selected);
  const mode = useEditor((s) => s.snapMode),
    draft = useEditor((s) => s.snapDraft);
  const { modelSnap, snapToSurface, snapRange, explode } = useEditor((s) => s.view);
  const { parts } = scene;
  const part = parts.find((p) => p.id === selected[0]);
  const count = part?.snaps?.length ?? 0;
  const hidden = part && (!part.visible || hiddenByIsolation(isolated, nearbyParts, part.id));
  const readOnly = explode > 0 || !!part?.locked || !!hidden;
  const hasPoint = part?.snaps?.some((guide) => guide.kind === 'point');
  const targetId = count && !hasPoint && !hidden ? part?.id : undefined;
  const { free: sources, attached } = useMemo(
    () => snapSources({ scene, isolated, nearbyParts }, targetId),
    [scene, isolated, nearbyParts, targetId],
  );
  const movers = new Set(sources);
  const releasable = new Set(targetId && !sources.length ? attached : []);
  return (
    <>
      <Section title="Place guides">
        <div className="transform-mode-buttons" role="group" aria-label="Guide type">
          {modes.map(([id, label, Icon]) => (
            <button
              key={id}
              aria-pressed={mode === id}
              onClick={() => useEditor.getState().setSnapMode(id)}
            >
              <Icon size={15} />
              {label}
            </button>
          ))}
        </div>
        <p className="anchor-help">
          {mode === 'point'
            ? 'Click the moving part to add a point. Mark a target, then choose the moving part under Part guides.'
            : mode === 'line'
              ? 'Pick two ends on one part. A snapped point can slide between them.'
              : mode === 'curve'
                ? 'Pick at least three points on one part, then finish the curve. A snapped point follows the curve.'
                : 'Brush over the target faces. A snapped point can slide inside the painted area. Hold Alt to erase.'}
        </p>
        {mode === 'area' && <BrushSettings />}
        {draft && (
          <div className="pin-actions">
            <button
              className="button secondary"
              onClick={() => useEditor.getState().undoSnapPick()}
            >
              Undo pick
            </button>
            <button
              className="button secondary"
              onClick={() => useEditor.setState({ snapDraft: null })}
            >
              Cancel
            </button>
          </div>
        )}
        {mode === 'curve' && (
          <button
            className="button primary full-width"
            disabled={!draft || draft.points.length < 3}
            onClick={() => useEditor.getState().finishSnapCurve()}
          >
            Finish curve
          </button>
        )}
      </Section>
      <Section title="Snapping">
        <SnapToggle />
        <div className="transform-setting-row">
          <span>Capture distance</span>
          <div className="transform-step-input">
            <NumericInput
              label="Capture distance"
              value={snapRange}
              min={0.01}
              step={0.1}
              onCommit={(snapRange) => useEditor.getState().setView({ snapRange })}
            />
            <span>mm</span>
          </div>
        </div>
        <div className="transform-setting-row">
          <span>Snap to surface</span>
          <Switch
            label="Snap to surface"
            checked={snapToSurface}
            onChange={(snapToSurface) => useEditor.getState().setView({ snapToSurface })}
          />
        </div>
        <p className="anchor-help">
          Also snap to any visible part’s surface. Marked guides take priority.
        </p>
      </Section>
      <Section title="Part guides" action={<span className="tiny-count">{count}</span>}>
        <label className="anchor-part-label">
          Part
          <select
            aria-label="Snap guide part"
            value={part?.id ?? ''}
            onChange={(e) => useEditor.getState().select(e.target.value || null)}
          >
            <option value="">Choose a part</option>
            {parts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.locked
                  ? ' (locked)'
                  : movers.has(p)
                    ? ' (snap point)'
                    : releasable.has(p)
                      ? ' (snapped)'
                      : ''}
              </option>
            ))}
          </select>
        </label>
        {readOnly ? (
          <p className="anchor-help">
            {explode > 0
              ? 'Reset Explode to edit snap guides.'
              : hidden
                ? 'Show this part to use its guides.'
                : 'Unlock this part to edit its guides. It can still receive a snap.'}
          </p>
        ) : hasPoint ? (
          <button
            className="button secondary full-width"
            disabled={!!draft}
            onClick={() => useEditor.getState().setTool('translate')}
          >
            <Move3D size={14} />
            Move part
          </button>
        ) : null}
        {targetId && !draft && !explode && (
          <p className="anchor-help" role="status">
            {!modelSnap && 'Turn on Model snapping. '}
            {moverHint(sources, attached, targetId, scene.joints)}
          </p>
        )}
        {part && count ? (
          <GuideList part={part} readOnly={readOnly} />
        ) : (
          <p className="anchor-help">No guides on this part.</p>
        )}
      </Section>
    </>
  );
}

export function SnapPrompt() {
  const mode = useEditor((s) => s.snapMode),
    count = useEditor((s) => s.snapDraft?.points.length ?? 0);
  const exploded = useEditor((s) => s.view.explode > 0);
  return (
    <div className="pick-prompt paint-prompt" role="status">
      <span>
        {exploded
          ? 'Reset Explode to place guides'
          : mode === 'point'
            ? 'Click a surface to place a snap point'
            : mode === 'line'
              ? count
                ? 'Pick the other end on the same part'
                : 'Pick the start of the snap line'
              : mode === 'curve'
                ? count
                  ? `${count} picked · Click to extend the curve`
                  : 'Pick the start of the snap curve'
                : 'Paint a snap area · Alt erases'}
      </span>
      {mode === 'curve' && count >= 3 && (
        <button onClick={() => useEditor.getState().finishSnapCurve()}>Finish</button>
      )}
      {count > 0 && (
        <button onClick={() => useEditor.setState({ snapDraft: null })}>Cancel picks</button>
      )}
    </div>
  );
}

export function SnapConnection({ joint, parent }: { joint?: Joint; parent?: Part }) {
  const enabled = useEditor((s) => s.view.modelSnap);
  const kind = useEditor(selectedSnapKind);
  return (
    <div className="snap-connection">
      <SnapToggle />
      {kind && joint ? (
        <>
          <div className="connection-name">
            <span className="connection-dot" />
            <span>
              Snapped to {parent?.name} · {kind}
            </span>
          </div>
          <p className="anchor-help" role="status">
            {!enabled
              ? 'Move to release the snap.'
              : kind === 'point'
                ? 'Drag to pivot or use Rotate. Release the snap to edit Position or move by step. Alt-drag to pull free.'
                : 'Move to slide along the target. Rotate to pivot. Alt-drag to release.'}
          </p>
          <button
            className="button secondary full-width"
            onClick={() => useEditor.getState().removeJoint(joint.id)}
          >
            <Unlink size={14} />
            Release snap
          </button>
        </>
      ) : (
        <p className="anchor-help">
          {joint
            ? 'Remove the parent joint to snap to another part.'
            : 'Use Move to bring a point near a target. Alt-drag bypasses snapping.'}
        </p>
      )}
    </div>
  );
}
