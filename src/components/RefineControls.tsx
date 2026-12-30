import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Eye, LoaderCircle, TriangleAlert } from 'lucide-react';
import { isTaskActive, useActivity } from '../core/activity';
import {
  cleanDefaults,
  hardSurfaceDefaults,
  reconstructionDefaults,
} from '../core/refine-clean-settings';
import type { EdgeInput, EdgePosition, EdgeSolve } from '../core/refine-edge';
import type { RegionInput, RegionSolve, RegionShape, Treatment } from '../core/refine-region';
import type { SurfaceKind, SurfaceReach } from '../core/refine-surface';
import {
  canUpdateClean,
  cleanTitle,
  fittedPaint,
  guidePlacements,
  pendingExclusion,
  reconstructionAdded,
  reconstructionFits,
  reconstructionSpecks,
  refineDraftLimit,
  refineFailure,
  refinePickingPrompt,
  refineEdited,
  refinePointRemovable,
  refineSolved,
  surfaceFitTitle,
  useEditor,
  type RefineFeature,
  type RefineSession,
} from '../core/store';
import {
  acceptedPatchWarning,
  autoRule,
  cleanDepthMax,
  cleanSizeRange,
  draftSkippedHint,
  endLabels,
  endOption,
  extendsGuide,
  featureCounts,
  fitKey,
  fittedLabel,
  foldWarning,
  manualStart,
  manualStarts,
  piecesWarning,
  refineTargets,
  regionFitWarning,
  regionPatchSummary,
  shared,
  skippedWarning,
  targetKey,
  withEnd,
} from './refine-panel';
import { BrushSettings } from './BrushSettings';
import { useSliderEdit } from '../hooks/useSliderEdit';
import { LogRangeInput, NumericInput, RadioGroup, Section } from './ui';

const editor = () => useEditor.getState();

/** What the panel shows of the session: everything but the painted triangles. */
const panelView = (refine: RefineSession | null) =>
  refine && {
    failure: refineFailure(refine),
    partId: refine.partId,
    stage: refine.stage,
    model: refine.model,
    // A new draft means new solves to show, such as a fitted shape or an Auto end.
    draft: refine.draft,
    draftSkipped: refine.draftSkipped,
    mode: refine.mode,
    features: refine.features,
    selected: refine.selected,
    chosenPoint: refine.chosenPoint,
    planes: refine.planes,
    picking: refine.picking,
    edge: refine.edge,
    region: refine.region,
    surface: refine.surface,
    brush: refine.brush,
    detect: refine.detect,
    clean: refine.clean,
    comparing: refine.comparing,
    updateClean: canUpdateClean(refine),
    pendingExclusion: pendingExclusion(refine),
    folds: refine.folds.length,
    skipped: refine.skipped.length,
    edited: refineEdited(refine),
  };
type PanelView = NonNullable<ReturnType<typeof panelView>>;

/** The key of what the panel's settings write to now. */
function currentTarget() {
  const { refine } = editor();
  return refine ? targetKey(refine.mode, refineTargets(refine)) : '';
}

/** Whether a setting rendered for `target` may still write: the panel still edits that target. */
const ownedBy = (target: string) => () => currentTarget() === target;

/**
 * A slider with a number field. A percent setting holds 0 to `most` (1 unless set) and shows it as
 * a percentage; a setting with `range` is in mm on a logarithmic slider. Unless `live`, a drag sets its value once on release;
 * a live one gives `begin` to put the value back on Escape.
 */
function SliderSetting({
  label,
  value,
  mixed = false,
  range,
  most = 1,
  live = false,
  begin,
  owned,
  onSet,
}: {
  label: string;
  value: number;
  mixed?: boolean;
  range?: { min: number; max: number };
  most?: number;
  live?: boolean;
  begin?: () => () => void;
  owned: () => boolean;
  onSet: (value: number) => void;
}) {
  const slider = useSliderEdit({
    owned,
    onSet,
    live,
    begin,
    mixed,
    least: range ? range.min : 0,
  });
  const shown = slider.draft ?? value;
  const { hidden } = slider;
  return (
    <label
      className="warp-point-setting"
      ref={slider.row}
      onPointerDown={slider.onPointerDown}
      onKeyDown={slider.onKeyDown}
    >
      <span>{label}</span>
      {range ? (
        <LogRangeInput
          label={`${label} slider`}
          value={shown}
          min={range.min}
          max={range.max}
          mixed={hidden}
          onChange={slider.change}
        />
      ) : (
        <input
          type="range"
          className={hidden ? 'mixed' : undefined}
          aria-label={`${label} slider`}
          aria-valuetext={hidden ? 'Mixed' : undefined}
          min={0}
          max={Math.round(most * 100)}
          step={1}
          value={hidden ? 0 : Math.round(shown * 100)}
          onChange={(event) => slider.change(Number(event.target.value) / 100)}
        />
      )}
      <NumericInput
        label={label}
        value={range ? shown : Math.round(shown * 100)}
        mixed={hidden}
        min={range ? range.min : 0}
        max={range ? range.max : Math.round(most * 100)}
        step={range ? 0.01 : 1}
        onCommit={(next) => owned() && onSet(range ? next : next / 100)}
      />
      <small>{range ? 'mm' : '%'}</small>
    </label>
  );
}

const fieldRange = { min: 0, max: 100 };

/** A switch on its own row, marked Mixed when the targets disagree; a click sets them all. */
function SwitchRow({
  title,
  label,
  checked,
  mixed,
  disabled,
  onChange,
}: {
  title: string;
  label: string;
  checked: boolean;
  mixed: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const mixedId = useId();
  // The ui Switch's markup. A switch has no mixed state, so a mixed one is a tri-state checkbox
  // (aria-checked="mixed") with the same look, also described by the visible Mixed.
  const on = checked && !mixed;
  return (
    <div className="appearance-row">
      <span>{title}</span>
      <span className="refine-switch">
        {mixed ? <small id={mixedId}>Mixed</small> : null}
        <button
          type="button"
          role={mixed ? 'checkbox' : 'switch'}
          aria-label={label}
          aria-checked={mixed ? 'mixed' : on}
          aria-describedby={mixed ? mixedId : undefined}
          disabled={disabled}
          className={`toggle ${on ? 'on' : ''}`}
          onClick={() => onChange(!on)}
        >
          <span />
        </button>
      </span>
    </div>
  );
}

/**
 * A switch that hands a setting to the solver (null), and the setting itself once it is off. It
 * is on when every target is automatic and no edit is pending. Turning it off runs `seed`, which
 * can defer the edit or write the starting values and say whether any were held to the range.
 */
function AutoSetting({
  label,
  autoValue,
  values,
  pending = false,
  waiting = false,
  seed,
  onSet,
  children,
}: {
  label: string;
  autoValue?: string;
  values: readonly (number | null)[];
  /** Show an empty manual field while keeping the automatic values until the first edit. */
  pending?: boolean;
  /** Wait for a preview before seeding from its resolved settings. */
  waiting?: boolean;
  seed: () => boolean;
  onSet: (value: number | null) => void;
  children: (value: number, mixed: boolean, set: (value: number) => void) => ReactNode;
}) {
  const [adjusted, setAdjusted] = useState(false);
  const auto = !pending && values.every((v) => v === null);
  const value = values.find((v) => v !== null) ?? 0;
  const mixed = pending || values.some((v) => v !== values[0]);
  const set = (value: number) => {
    setAdjusted(false);
    onSet(value);
  };
  return (
    <>
      <SwitchRow
        title={`Automatic ${label.toLowerCase()}${auto && autoValue ? ' · ' + autoValue : ''}`}
        label={`Choose ${label.toLowerCase()} automatically`}
        checked={auto}
        mixed={!auto && !pending && values.includes(null)}
        disabled={auto && waiting}
        onChange={(on) => {
          setAdjusted(false);
          if (on) onSet(null);
          else setAdjusted(seed());
        }}
      />
      {auto ? null : children(value, mixed, set)}
      {!auto && adjusted ? (
        <p className="anchor-help" role="status">
          Adjusted to the nearest allowed value.
        </p>
      ) : null}
    </>
  );
}

/** A number field in mm on one row. */
function MillimetreField({
  label,
  value,
  mixed,
  owned,
  onSet,
}: {
  label: string;
  value: number;
  mixed: boolean;
  owned: () => boolean;
  onSet: (value: number) => void;
}) {
  return (
    <label className="brush-radius">
      <span>{label}</span>
      <NumericInput
        label={label}
        value={value}
        mixed={mixed}
        min={fieldRange.min}
        max={fieldRange.max}
        step={0.01}
        onCommit={(next) => owned() && onSet(next)}
      />
      <small>mm</small>
    </label>
  );
}

/** A number field in degrees on one row. */
function DegreeField({
  label,
  value,
  mixed,
  owned,
  onSet,
}: {
  label: string;
  value: number;
  mixed: boolean;
  owned: () => boolean;
  onSet: (value: number) => void;
}) {
  return (
    <label className="brush-radius">
      <span>{label}</span>
      <NumericInput
        label={label}
        value={value}
        mixed={mixed}
        min={angleRange.min}
        max={angleRange.max}
        step={1}
        onCommit={(next) => owned() && onSet(next)}
      />
      <small>°</small>
    </label>
  );
}

/** A labelled choice of a few options; none is chosen when the targets differ. */
function Choice<T extends string>({
  label,
  value,
  options,
  wide,
  onChange,
}: {
  label: string;
  value: T | null;
  options: { id: T; label: string }[];
  wide?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <div className={wide ? 'refine-choice refine-fit' : 'refine-choice'}>
      <span>{label}</span>
      <RadioGroup
        label={label}
        className={`display-segmented ${options.length === 2 ? 'refine-pair' : ''}`}
        value={value}
        options={options}
        onChange={onChange}
      />
    </div>
  );
}

/** Dismiss and Accept for the mode's selected pending features. */
function FeatureActions({ targets }: { targets: RefineFeature[] }) {
  const ids = targets.map((f) => f.id);
  const waiting = useEditor((s) => !!(s.refine?.draftStatus || s.refine?.draggingHandle));
  return (
    <div className="warp-gap-row">
      <button
        className="button secondary"
        disabled={!ids.length}
        onClick={() => editor().dismissRefine(ids)}
      >
        Dismiss
      </button>
      <button
        className="button primary"
        disabled={!ids.length || waiting}
        onClick={() => editor().acceptRefine()}
      >
        Accept
      </button>
    </div>
  );
}

/** A setting of the targets, or of the next feature when there are none. */
function settingOf<I, T>(inputs: readonly I[], pick: (input: I) => T, fallback: T) {
  return inputs.length ? shared(inputs.map(pick), fallback) : { value: fallback, mixed: false };
}

const endChoices = ['auto', 'taper', 'hold'] as const;

interface ModeProps {
  view: PanelView;
  targets: RefineFeature[];
  owned: () => boolean;
}

function EdgeControls({ view, targets, owned }: ModeProps) {
  const inputs = targets.map((f) => f.feature.input as EdgeInput);
  const widths = inputs.length ? inputs.map((i) => i.width) : [view.edge.width];
  const strength = settingOf(inputs, (i) => i.strength, view.edge.strength);
  const ends = ([0, 1] as const).map((k) =>
    settingOf(inputs, (i) => i.ends?.[k] ?? null, view.edge.ends[k]),
  );
  const closed = inputs.length > 0 && inputs.every((i) => i.closed);
  const position = settingOf(inputs, (i) => i.position ?? 'along', view.edge.position);
  const fits = inputs.length ? inputs.map((i) => i.fit ?? null) : [view.edge.fit];
  const path = settingOf(inputs, (i) => !!i.path, view.edge.path);
  const placement = (['exact', 'scan'] as const).find((key) => {
    const preset = guidePlacements[key];
    return (
      !position.mixed &&
      position.value === preset.position &&
      !path.mixed &&
      path.value === preset.path &&
      fits.every((fit) => fit === preset.fit)
    );
  });
  const walls = inputs.length ? inputs.map((i) => i.wallAngle ?? null) : [view.edge.wallAngle];
  const planed = inputs.filter((i) => i.plane);
  const usePlane = settingOf(planed, (i) => i.usePlane !== false, view.edge.usePlane);
  const solveOf = (f: RefineFeature) => refineSolved(editor().refine!, f) as EdgeSolve | null;
  const solve = targets.length === 1 ? solveOf(targets[0]) : null;
  // Each target keeps its own other end.
  const setEnd = (index: 0 | 1, choice: (typeof endChoices)[number]) => {
    const end = choice === 'auto' ? null : choice;
    if (!targets.length)
      return editor().setRefineEdge({ ends: withEnd(view.edge.ends, index, end) });
    const each = Object.fromEntries(
      targets.map((f, i) => [f.id, { ends: withEnd(inputs[i].ends, index, end) }]),
    );
    editor().setRefineEdge({}, each);
  };
  const seedWidths = () => {
    const rule = autoRule('width', view.model!);
    if (!targets.length) {
      const start = manualStart(rule, widthRange);
      editor().setRefineEdge({ width: start.value });
      return start.adjusted;
    }
    const { each, adjusted } = manualStarts(
      targets.map((f) => ({ id: f.id, start: solveOf(f)?.width ?? rule })),
      widthRange,
    );
    editor().setRefineEdge(
      {},
      Object.fromEntries(Object.entries(each).map(([id, width]) => [id, { width }])),
    );
    return adjusted;
  };
  // A live Strength edit puts back each target's own value on Escape.
  const beginStrength = () => {
    if (!targets.length) {
      // Straight back into the default: the setter would write to whatever is selected by then.
      const saved = view.edge.strength;
      return () => editor().restoreRefineDefaults({ edge: { strength: saved } });
    }
    // Each target as it was, edited mark included, so a cancelled edit leaves no trace.
    const ids = new Set(targets.map((f) => f.id));
    const saved = editor()
      .refine!.features.filter((f) => ids.has(f.id))
      .map(({ id, feature, edited }) => ({ id, feature, edited }));
    return () => editor().restoreRefineFeatures(saved);
  };
  const planeIds = inputs.length
    ? shared(
        inputs.map((i) => i.plane?.id ?? 'none'),
        'none',
      )
    : { value: view.edge.plane ?? 'none', mixed: false };
  const choosePlane = (choice: string) => {
    if (choice === 'points' || choice === 'face')
      return editor().startRefinePicking({
        kind: 'plane',
        from: choice,
        points: [],
        lock: targets.length === 1 ? targets[0].id : null,
      });
    editor().setRefinePlane(choice === 'none' ? null : choice);
  };
  return (
    <>
      <Picking view={view} />
      <Choice
        label="Placement"
        value={placement ?? null}
        options={[
          { id: 'exact', label: 'Exact path' },
          { id: 'scan', label: 'Fit to scan' },
        ]}
        onChange={(choice) => editor().setRefineEdge(guidePlacements[choice])}
      />
      <p className="anchor-help">
        {placement === 'scan'
          ? 'Trace the rounded edge. Refine fits a corner where the two sides meet.'
          : 'Place the corner yourself, or use Fit to scan to trace a rounded edge.'}
      </p>
      <div className="refine-choice">
        <span>Plane</span>
        <select
          aria-label="Plane"
          value={planeIds.mixed ? 'mixed' : planeIds.value}
          onChange={(event) => choosePlane(event.target.value)}
        >
          {planeIds.mixed ? (
            <option value="mixed" disabled>
              Mixed
            </option>
          ) : null}
          <option value="none">None</option>
          {view.planes.map((plane) => (
            <option key={plane.id} value={plane.id}>
              {plane.name}
            </option>
          ))}
          <option value="points">New plane from 3 points</option>
          <option value="face">New plane from a face</option>
        </select>
      </div>
      <Choice
        label="Guide"
        value={view.edge.kind}
        options={[
          { id: 'line', label: 'Line' },
          { id: 'arc', label: 'Arc' },
          { id: 'spline', label: 'Spline' },
        ]}
        onChange={(kind) => editor().setRefineEdge({ kind })}
      />
      <AutoSetting
        label="Width"
        values={widths}
        seed={seedWidths}
        onSet={(width) => editor().setRefineEdge({ width })}
      >
        {(width, mixed, set) => (
          <SliderSetting
            label="Width"
            value={width}
            mixed={mixed}
            range={widthRange}
            owned={owned}
            onSet={set}
          />
        )}
      </AutoSetting>
      <SliderSetting
        label="Strength"
        value={strength.value}
        mixed={strength.mixed}
        live
        begin={beginStrength}
        owned={owned}
        onSet={(strength) => editor().setRefineEdge({ strength })}
      />
      <p className="anchor-help">
        How loosely the edge follows the guide's line, arc or spline, from no change to fully on it.
      </p>
      <Choice
        label="Position"
        value={position.mixed ? null : position.value}
        options={positionChoices}
        onChange={(position) => editor().setRefineEdge({ position })}
      />
      <p className="anchor-help">Where the guide lies on the rounded edge of the scan.</p>
      <AutoSetting
        label="Fit"
        values={fits}
        seed={() => {
          editor().setRefineEdge({ fit: 0 });
          return false;
        }}
        onSet={(fit) => editor().setRefineEdge({ fit })}
      >
        {(fit, mixed, set) => (
          <MillimetreField label="Fit" value={fit} mixed={mixed} owned={owned} onSet={set} />
        )}
      </AutoSetting>
      <p className="anchor-help">
        How far the edge may move off the guide to fit the scan. Automatic reaches as far as the
        rounding.
      </p>
      <SwitchRow
        title="Use guide path"
        label="Use guide path"
        checked={path.value}
        mixed={path.mixed}
        onChange={(path) => editor().setRefineEdge({ path })}
      />
      {planed.length ? (
        <SwitchRow
          title="Use guide plane"
          label="Use guide plane"
          checked={usePlane.value}
          mixed={usePlane.mixed}
          onChange={(usePlane) => editor().setRefineEdge({ usePlane })}
        />
      ) : null}
      <AutoSetting
        label="Wall angle"
        values={walls}
        seed={() => {
          editor().setRefineEdge({ wallAngle: 90 });
          return false;
        }}
        onSet={(wallAngle) => editor().setRefineEdge({ wallAngle })}
      >
        {(angle, mixed, set) => (
          <DegreeField label="Wall angle" value={angle} mixed={mixed} owned={owned} onSet={set} />
        )}
      </AutoSetting>
      <Choice
        label="Joints"
        value={view.edge.joint}
        options={[
          { id: 'sharp', label: 'Sharp' },
          { id: 'smooth', label: 'Smooth' },
        ]}
        onChange={(joint) => editor().setRefineEdge({ joint })}
      />
      {extendsGuide(view) ? (
        <p className="anchor-help" role="status">
          Applies to the next segment.
        </p>
      ) : null}
      {closed ? null : (
        <div className="refine-choice">
          <span>Ends</span>
          <div className="refine-ends">
            {(['Start', 'End'] as const).map((label, index) => (
              <label key={label}>
                <span>{label}</span>
                <select
                  aria-label={`${label} of the guide`}
                  value={ends[index].mixed ? 'mixed' : (ends[index].value ?? 'auto')}
                  onChange={(event) =>
                    setEnd(index as 0 | 1, event.target.value as (typeof endChoices)[number])
                  }
                >
                  {ends[index].mixed ? (
                    <option value="mixed" disabled>
                      Mixed
                    </option>
                  ) : null}
                  {endChoices.map((choice) => (
                    <option key={choice} value={choice}>
                      {choice === 'auto' ? endOption(solve?.ends[index]) : endLabels[choice]}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </div>
      )}
      <RemovePoint view={view} />
      <FeatureActions targets={targets} />
    </>
  );
}

/** What the session waits for while it waits for picks, with a way out. */
function Picking({ view }: Pick<ModeProps, 'view'>) {
  const picking = view.picking;
  if (!picking) return null;
  return (
    <div className="refine-picking">
      <p className="anchor-help" role="status">
        {refinePickingPrompt(picking)}
      </p>
      <button
        type="button"
        className="button secondary full-width"
        onClick={() => editor().cancelRefinePicking()}
      >
        Cancel
      </button>
    </div>
  );
}

/** Removes the chosen guide point, when the guide stays complete without it. */
function RemovePoint({ view }: Pick<ModeProps, 'view'>) {
  return (
    <button
      type="button"
      className="button secondary full-width"
      disabled={!refinePointRemovable(view)}
      onClick={() => editor().removeChosenRefinePoint()}
    >
      Remove point
    </button>
  );
}

const widthRange = { min: 0.1, max: 5 };
const angleRange = { min: 10, max: 170 };
const positionChoices: { id: EdgePosition; label: string }[] = [
  { id: 'corner', label: 'Corner' },
  { id: 'top', label: 'Top' },
  { id: 'bottom', label: 'Bottom' },
  { id: 'along', label: 'Along' },
];
const reachRange = { min: 0.3, max: 5 };

const shapes: { id: RegionShape; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'cylinder', label: 'Cylinder' },
  { id: 'cone', label: 'Cone' },
  { id: 'sphere', label: 'Sphere' },
  { id: 'sweep', label: 'Sweep' },
];

/** Paint and Erase, the brush radius, and how much is painted. Session undo takes paint back. */
function PaintControls({ exclude = false }: { exclude?: boolean }) {
  const painted = useEditor((s) => s.refine?.triangles.length ?? 0);
  const show = useEditor((s) =>
    s.refine && fittedPaint(s.refine) ? s.refine.clean.showPaint : undefined,
  );
  return (
    <>
      <BrushSettings />
      {show !== undefined && painted > 0 ? (
        <SwitchRow
          title={`Show paint · ${painted.toLocaleString()} ${painted === 1 ? 'triangle' : 'triangles'}`}
          label="Show paint"
          checked={show}
          mixed={false}
          onChange={(showPaint) => editor().setRefineClean({ showPaint })}
        />
      ) : (
        <p className="anchor-help" role="status">
          {painted
            ? `${painted.toLocaleString()} ${painted === 1 ? 'triangle' : 'triangles'} ${exclude ? 'excluded' : 'painted'}.`
            : exclude
              ? 'Nothing excluded. The whole part will be fitted.'
              : 'Nothing painted yet.'}
        </p>
      )}
      {exclude && painted > 0 && (
        <button
          type="button"
          className="button secondary full-width refine-spaced"
          onClick={() => editor().clearRefineExclusions()}
        >
          Clear exclusions
        </button>
      )}
    </>
  );
}

function SurfaceColors({ view }: Pick<ModeProps, 'view'>) {
  return (
    <SwitchRow
      title="Surface colors"
      label="Surface colors"
      checked={view.surface.colors}
      mixed={false}
      onChange={(colors) => editor().setRefineSurface({ colors })}
    />
  );
}

function SurfaceFit({
  value,
  onChange,
}: {
  value: SurfaceReach;
  onChange: (value: SurfaceReach) => void;
}) {
  return (
    <div className="refine-choice refine-fit">
      <span>Surface fit</span>
      <RadioGroup
        label="Surface fit"
        className="display-segmented"
        value={value}
        options={[
          { id: 'standard', label: 'Standard', title: 'Follow the measured scan noise' },
          { id: 'wide', label: 'Wider', title: 'Allow more variation across a surface' },
          {
            id: 'aggressive',
            label: 'Aggressive',
            title: 'Bridge larger seams. Check nearby details before accepting.',
          },
        ]}
        onChange={onChange}
      />
    </div>
  );
}

function SeamBrush({ busy, reviewing }: { busy: boolean; reviewing: boolean }) {
  const marked = useEditor((s) => !!s.refine?.seams.length);
  return (
    <>
      <p className="anchor-help">Brush along the seam, covering both sides. Hold Alt to erase.</p>
      <BrushSettings />
      {reviewing ? (
        <button
          className="button secondary full-width refine-spaced"
          onClick={() => editor().editRefineSeams()}
        >
          Edit marks
        </button>
      ) : null}
      {!reviewing || marked ? (
        <div className="warp-gap-row">
          <button
            className="button secondary"
            disabled={!marked}
            onClick={() => editor().clearRefineSeams()}
          >
            Clear marks
          </button>
          <button
            className="button primary"
            disabled={!marked || busy}
            onClick={() => void editor().fitRefineSurface()}
          >
            Fit across seams
          </button>
        </div>
      ) : null}
    </>
  );
}

const detectTitle = 'Finding edges and surfaces';

function FitProgress({ detecting = false }: { detecting?: boolean }) {
  const title = detecting ? detectTitle : surfaceFitTitle;
  const progress = useActivity(
    (s) => s.tasks.find((task) => task.title === title && isTaskActive(task))?.progress,
  );
  return (
    <>
      <div className="job-inline-progress" role="status">
        <p>
          {title}
          {progress != null ? ` · ${Math.round(progress * 100)}%` : ''}
        </p>
        <progress
          aria-label={detecting ? 'Detection progress' : 'Surface fit progress'}
          max={1}
          value={progress ?? undefined}
        />
      </div>
      <button
        className="button secondary full-width refine-spaced"
        onClick={() => (detecting ? editor().cancelRefineDetect() : editor().cancelRefineSurface())}
      >
        {detecting ? 'Cancel' : 'Cancel fit'}
      </button>
    </>
  );
}

function RegionSelection({ view, targets }: Pick<ModeProps, 'view' | 'targets'>) {
  const painted = useEditor((s) => (s.refine?.triangles.length ?? 0) > 0);
  const { tool, running, kind, pickFit, seamFit } = view.surface;
  const marking = tool === 'seams';
  const mapped = view.features.some((f) => f.state === 'pending' && f.feature.type === 'region');
  const reviewing = targets.some(
    (f) => f.feature.type === 'region' && f.feature.input.seams?.length,
  );
  return (
    <>
      <Choice
        label="Selection"
        value={tool}
        options={[
          { id: 'manual', label: 'Manual' },
          { id: 'pick', label: 'Pick' },
          { id: 'seams', label: 'Seams' },
        ]}
        onChange={(tool) => editor().setRefineSurface({ tool })}
      />
      {view.detect.running ? (
        <FitProgress detecting />
      ) : mapped ? (
        <SurfaceColors view={view} />
      ) : tool !== 'manual' && !running ? (
        <button
          className="button secondary full-width"
          disabled={view.clean.running}
          onClick={() => void editor().detectRefine('surface-map')}
        >
          Find surfaces on part
        </button>
      ) : null}
      {tool === 'manual' ? (
        <>
          <PaintControls />
          {targets.length === 1 ? (
            <div className="warp-gap-row">
              <button
                className="button secondary"
                disabled={!painted}
                onClick={() => editor().adjustRefineRegion('add')}
              >
                Add paint
              </button>
              <button
                className="button secondary"
                disabled={!painted}
                onClick={() => editor().adjustRefineRegion('subtract')}
              >
                Subtract paint
              </button>
            </div>
          ) : null}
          <button
            className="button secondary full-width refine-spaced"
            disabled={!painted}
            onClick={() => editor().makeRefineRegion()}
          >
            Make region
          </button>
        </>
      ) : running ? (
        <FitProgress />
      ) : (
        <>
          <label className="brush-radius">
            <span>Look for</span>
            <select
              aria-label="Look for"
              value={kind}
              onChange={(event) =>
                editor().setRefineSurface({ kind: event.target.value as SurfaceKind })
              }
            >
              <option value="auto">Auto</option>
              <option value="plane">Plane</option>
              <option value="cylinder">Cylinder</option>
              <option value="sphere">Sphere</option>
              <option value="cone">Cone</option>
            </select>
          </label>
          <SurfaceFit
            value={marking ? seamFit : pickFit}
            onChange={(fit) =>
              editor().setRefineSurface(marking ? { seamFit: fit } : { pickFit: fit })
            }
          />
          {marking ? (
            <SeamBrush busy={view.detect.running || view.clean.running} reviewing={reviewing} />
          ) : (
            <p className="anchor-help">Click inside a feature to preview its fitted surface.</p>
          )}
        </>
      )}
    </>
  );
}

const regionLabels = { detail: 'Offset', blend: 'Blend', scale: 'Reach' } as const;
type RegionSetting = keyof typeof regionLabels;

/** Region and Detect can both accept a selection. Report the same fit in both,
 * excluding edge proposals and any cached solves from an earlier selection. */
function RegionReview(props: ModeProps) {
  const { view, targets } = props;
  const building = useEditor((s) => s.refine?.draftStatus === 'building');
  const solves =
    view.draft && !building && !view.draftSkipped
      ? targets
          .filter((f) => f.feature.type === 'region')
          .map((f) => refineSolved(editor().refine!, f) as RegionSolve | null)
      : [];
  const summary = regionPatchSummary(solves);
  const warning = regionFitWarning(summary);
  return (
    <>
      {warning ? (
        <p className="warp-warning" role="status">
          <TriangleAlert size={13} aria-hidden="true" />
          {warning}
        </p>
      ) : null}
      {view.mode === 'detect' ? (
        <DetectControls {...props} />
      ) : (
        <RegionControls {...props} solves={solves} mixed={summary.mixed} building={building} />
      )}
    </>
  );
}

function RegionControls({
  view,
  targets,
  owned,
  solves,
  mixed,
  building,
}: ModeProps & {
  solves: (RegionSolve | null)[];
  mixed: Record<RegionSetting, boolean>;
  building: boolean;
}) {
  const [pending, setPending] = useState<Partial<Record<RegionSetting, boolean>>>();
  const undo = useEditor((s) => s.refine?.undo);
  // The panel is keyed by target IDs. Editing one setting replaces the features
  // and rebuilds the draft, but should leave the other pending fields open.
  useEffect(() => setPending(undefined), [view.model, view.selected, undo]);
  const inputs = targets.map((f) => f.feature.input as RegionInput);
  const manual = view.surface.tool === 'manual';
  const selection = <RegionSelection view={view} targets={targets} />;
  if (view.surface.running || (!manual && !targets.length)) return selection;
  const defaults = view.region;
  const treatment = settingOf(inputs, (i) => i.treatment, defaults.treatment);
  const shape = settingOf(inputs, (i) => i.shape, defaults.shape);
  const strength = settingOf(inputs, (i) => i.strength, defaults.strength);
  const keepDetail = settingOf(inputs, (i) => i.keepDetail, defaults.keepDetail);
  const nearSeams = settingOf(inputs, (i) => !!i.nearSeams, true);
  const solve = solves.length === 1 ? solves[0] : null;
  const model = view.model!;
  const set = (options: Partial<RefineSession['region']>) => editor().setRefineRegion(options);
  const autoSetting = (setting: RegionSetting) => {
    const label = regionLabels[setting];
    const noun = setting === 'blend' ? 'width' : label.toLowerCase();
    const range = setting === 'scale' ? reachRange : fieldRange;
    const values = (inputs.length ? inputs : [defaults]).map((i) => i[setting] ?? null);
    const editing = !!pending?.[setting] && values.every((v) => v === null);
    const defer = () => {
      setPending((prev) => ({ ...prev, [setting]: true }));
      return false;
    };
    const seed = () => {
      if (!targets.length) {
        const start = manualStart(autoRule(setting, model), range);
        set({ [setting]: start.value });
        return start.adjusted;
      }
      // A clamped value can change a fit. The model's default can even introduce
      // a new fit where the selected region has none. Wait for an explicit edit.
      if (!solves.length || mixed[setting]) return defer();
      const each: Record<string, Partial<RefineSession['region']>> = {};
      for (const [index, target] of targets.entries()) {
        const value = solves[index]?.resolved[0]?.[setting];
        if (value == null || manualStart(value, range).adjusted) return defer();
        each[target.id] = { [setting]: value };
      }
      if (!editor().setRefineRegion({}, each, setting === 'detail')) return defer();
      return false;
    };
    return (
      <>
        <AutoSetting
          label={label}
          values={values}
          waiting={!!targets.length && building}
          pending={editing}
          seed={seed}
          onSet={(value) => {
            if (editing) {
              setPending((prev) => ({ ...prev, [setting]: false }));
              if (value === null) return;
            }
            set({ [setting]: value });
          }}
        >
          {(value, mixed, onSet) => {
            const props = { label, value, mixed, owned, onSet };
            return setting === 'scale' ? (
              <SliderSetting {...props} range={range} />
            ) : (
              <MillimetreField {...props} />
            );
          }}
        </AutoSetting>
        {editing ? (
          <p className="anchor-help" role="status">
            Each patch keeps its current {noun} until you choose a value for all selected patches.
          </p>
        ) : null}
      </>
    );
  };
  const smooth = !treatment.mixed && treatment.value === 'smooth';
  const fitted = !shape.mixed && shape.value === 'auto' ? fittedLabel(solve?.fitted ?? null) : null;
  return (
    <>
      {selection}
      {!manual ? (
        <p className="refine-fit-summary" role="status">
          {inputs.length === 1
            ? `${inputs[0].triangles.length.toLocaleString()} triangles selected`
            : `${inputs.length} surfaces selected`}
        </p>
      ) : null}
      {inputs.length && inputs.every((input) => input.seams?.length) ? (
        <SwitchRow
          title="Only near strokes"
          label="Only near strokes"
          checked={nearSeams.value}
          mixed={nearSeams.mixed}
          onChange={(nearSeams) => set({ nearSeams })}
        />
      ) : null}
      {!manual ? <FeatureActions targets={targets} /> : null}
      <Choice<Treatment>
        label="Treatment"
        value={treatment.mixed ? null : treatment.value}
        options={[
          { id: 'smooth', label: 'Smooth' },
          { id: 'flatten', label: 'Flatten' },
          { id: 'shape', label: 'Shape' },
        ]}
        onChange={(treatment) => set({ treatment })}
      />
      {!treatment.mixed && treatment.value === 'shape' ? (
        <>
          <label className="brush-radius">
            <span>Shape</span>
            <select
              aria-label="Shape"
              value={shape.mixed ? 'mixed' : shape.value}
              onChange={(event) => set({ shape: event.target.value as RegionShape })}
            >
              {shape.mixed ? (
                <option value="mixed" disabled>
                  Mixed
                </option>
              ) : null}
              {shapes.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {fitted ? (
            <p className="anchor-help" role="status">
              {fitted}
            </p>
          ) : null}
        </>
      ) : null}
      <SliderSetting
        label="Strength"
        value={strength.value}
        mixed={strength.mixed}
        owned={owned}
        onSet={(strength) => set({ strength })}
      />
      <SwitchRow
        title="Keep detail"
        label="Keep detail"
        checked={keepDetail.value}
        mixed={keepDetail.mixed}
        onChange={(keepDetail) => set({ keepDetail })}
      />
      {keepDetail.value && !keepDetail.mixed ? (
        <>
          {autoSetting('detail')}
          <p className="anchor-help">
            How far a feature must deviate from the surface, raised or recessed, to be preserved.
          </p>
        </>
      ) : null}
      {autoSetting('blend')}
      {smooth ? (
        <>
          {autoSetting('scale')}
          <p className="anchor-help">The longest ripple Smooth removes.</p>
        </>
      ) : null}
      {manual ? <FeatureActions targets={targets} /> : null}
    </>
  );
}

function BrushControls({ view, targets, owned }: ModeProps) {
  return (
    <>
      <Choice
        label="Brush"
        value={view.brush.kind}
        options={[
          { id: 'crease', label: 'Crease' },
          { id: 'flatten', label: 'Flatten' },
          { id: 'smooth', label: 'Smooth' },
        ]}
        onChange={(kind) => editor().setRefineBrush({ kind })}
      />
      <BrushSettings />
      <SliderSetting
        label="Strength"
        value={view.brush.strength}
        live
        begin={() => {
          const saved = view.brush.strength;
          return () => editor().setRefineBrush({ strength: saved });
        }}
        owned={owned}
        onSet={(strength) => editor().setRefineBrush({ strength })}
      />
      {targets.length ? <FeatureActions targets={targets} /> : null}
    </>
  );
}

function DetectControls({ view, targets, owned }: ModeProps) {
  const waiting = useEditor((s) => !!(s.refine?.draftStatus || s.refine?.draggingHandle));
  const { detect, features } = view;
  const painted = useEditor((s) => (s.refine?.triangles.length ?? 0) > 0);
  const pending = useMemo(() => features.filter((f) => f.state === 'pending'), [features]);
  const ids = targets.map((f) => f.id);
  const index = ids.length === 1 ? pending.findIndex((f) => f.id === ids[0]) : -1;
  const review = (direction: 1 | -1) => {
    const next =
      index < 0
        ? direction === 1
          ? 0
          : pending.length - 1
        : (index + direction + pending.length) % pending.length;
    editor().selectRefine([pending[next].id]);
  };
  return (
    <>
      <fieldset className="refine-settings" disabled={detect.running}>
        <Choice
          label="Find"
          value={detect.kind}
          options={[
            { id: 'both', label: 'Both' },
            { id: 'edge', label: 'Edges' },
            { id: 'region', label: 'Surfaces' },
          ]}
          onChange={(kind) => editor().setRefineDetect({ kind })}
        />
        <Choice
          label="Look in"
          value={detect.where}
          options={[
            { id: 'part', label: 'Whole part' },
            { id: 'painted', label: 'Painted area' },
          ]}
          onChange={(where) => editor().setRefineDetect({ where })}
        />
        {detect.where === 'painted' ? <PaintControls /> : null}
        {detect.kind !== 'edge' ? (
          <>
            <SurfaceFit
              value={detect.surfaceFit}
              onChange={(surfaceFit) => editor().setRefineDetect({ surfaceFit })}
            />
            <p className="anchor-help">
              Wider fits can join surfaces across seams. Check nearby details before accepting.
            </p>
          </>
        ) : null}
        <SliderSetting
          label="Sensitivity"
          value={detect.sensitivity}
          live
          begin={() => {
            const saved = detect.sensitivity;
            return () => editor().setRefineDetect({ sensitivity: saved });
          }}
          owned={owned}
          onSet={(sensitivity) => editor().setRefineDetect({ sensitivity })}
        />
        <label className="brush-radius">
          <span>Minimum length</span>
          <NumericInput
            label="Minimum length"
            value={detect.minLength}
            min={0}
            max={100}
            step={0.1}
            onCommit={(minLength) => editor().setRefineDetect({ minLength })}
          />
          <small>mm</small>
        </label>
      </fieldset>
      {detect.running ? (
        <FitProgress detecting />
      ) : (
        <button
          className="button primary full-width refine-spaced"
          disabled={
            view.clean.running || view.surface.running || (detect.where === 'painted' && !painted)
          }
          onClick={() => void editor().detectRefine()}
        >
          {detect.kind === 'edge'
            ? 'Find edges'
            : detect.kind === 'region'
              ? 'Find surfaces'
              : 'Find edges and surfaces'}
        </button>
      )}
      {pending.some((f) => f.feature.type === 'region') ? (
        <>
          <SurfaceColors view={view} />
          <button
            className="button secondary full-width refine-spaced"
            disabled={detect.running}
            onClick={() => {
              editor().setRefineMode('region');
              editor().setRefineSurface({ tool: 'seams', colors: true });
            }}
          >
            Edit seams
          </button>
        </>
      ) : null}
      {pending.length ? (
        <>
          <div className="refine-review">
            <button
              className="button secondary"
              aria-label="Previous proposal"
              onClick={() => review(-1)}
            >
              Previous
            </button>
            <span role="status">
              {index < 0 ? `${ids.length} selected` : `${index + 1} of ${pending.length}`}
            </span>
            <button
              className="button secondary"
              aria-label="Next proposal"
              onClick={() => review(1)}
            >
              Next
            </button>
          </div>
          <button
            className="button secondary full-width refine-spaced"
            onClick={() => editor().selectRefine(pending.map((f) => f.id))}
          >
            Select all proposed
          </button>
          {view.chosenPoint ? <RemovePoint view={view} /> : null}
          <div className="warp-gap-row">
            <button
              className="button secondary"
              disabled={!ids.length}
              onClick={() => editor().dismissRefine(ids)}
            >
              Dismiss selected
            </button>
            <button
              className="button primary"
              disabled={!ids.length || waiting}
              onClick={() => editor().acceptRefine()}
            >
              Accept selected
            </button>
          </div>
        </>
      ) : null}
    </>
  );
}

function CleanControls({ view, owned }: ModeProps) {
  const { clean } = view;
  const { reconstruction } = clean;
  const localRepair =
    clean.where === 'painted' &&
    reconstruction?.heal &&
    reconstruction.strength > 0 &&
    !reconstruction.outside;
  const [lastFit, rememberFit] = useState(reconstructionDefaults);
  const model = view.model!;
  const fits = reconstruction && reconstructionFits(model);
  const added = reconstruction && reconstructionAdded(model);
  const legend = useMemo(() => fits && fitKey.filter(({ id }) => fits.includes(id)), [fits]);
  const set = (options: Partial<Omit<RefineSession['clean'], 'running'>>) =>
    editor().setRefineClean(options);
  const autoSize = manualStart(autoRule('size', model), cleanSizeRange);
  return (
    <>
      <fieldset className="refine-settings" disabled={clean.running}>
        <Choice
          label="Method"
          value={reconstruction ? 'reconstruct' : 'filters'}
          options={[
            { id: 'filters', label: 'Filters' },
            { id: 'reconstruct', label: 'Reconstruct' },
          ]}
          onChange={(method) => {
            if (reconstruction) rememberFit(reconstruction);
            set({ reconstruction: method === 'reconstruct' ? lastFit : undefined });
          }}
        />
        <p className="anchor-help">
          {clean.where === 'exclude'
            ? 'Paint what should stay as scanned. Hold Alt to erase. The orange fade shows where the repair blends in.'
            : localRepair
              ? 'Replace the seam using the surface around your stroke.'
              : reconstruction
                ? 'Fit curves, rims and sockets. Lower Fit strength to keep more of the scan.'
                : 'Try Hard surface for panels or Reconstruct to recover smooth curves from a scan.'}
        </p>
        {fits ? (
          <SwitchRow
            title="Fit colors"
            label="Fit colors"
            checked={clean.showFits}
            mixed={false}
            onChange={(showFits) => set({ showFits })}
          />
        ) : null}
        {clean.showFits && legend && (
          <ul className="refine-fit-key" aria-label="Fitted surfaces">
            {legend.map(({ id, name, color }) => (
              <li key={id}>
                <span style={{ backgroundColor: color }} />
                {name}
              </li>
            ))}
          </ul>
        )}
        <Choice
          label="Area"
          value={clean.where}
          wide={!!reconstruction}
          options={[
            { id: 'part', label: 'Whole part' },
            { id: 'painted', label: 'Painted area' },
            ...(reconstruction ? [{ id: 'exclude' as const, label: 'Exclude' }] : []),
          ]}
          onChange={(where) => set({ where })}
        />
        {clean.where !== 'part' ? <PaintControls exclude={clean.where === 'exclude'} /> : null}
        {reconstruction ? (
          <>
            {clean.where === 'exclude' ? (
              <SliderSetting
                label="Feather"
                range={cleanSizeRange}
                value={reconstruction.feather}
                owned={owned}
                onSet={(feather) => set({ reconstruction: { ...reconstruction, feather } })}
              />
            ) : null}
            <SliderSetting
              label="Fit strength"
              value={reconstruction.strength}
              owned={owned}
              onSet={(strength) => set({ reconstruction: { ...reconstruction, strength } })}
            />
            {clean.where === 'painted' ? (
              <>
                <SliderSetting
                  label="Outside paint"
                  value={reconstruction.outside}
                  owned={owned}
                  onSet={(outside) => set({ reconstruction: { ...reconstruction, outside } })}
                />
                <p className="anchor-help">
                  Fit strength applies inside the paint. Keep Outside paint at zero to leave the
                  rest untouched.
                </p>
                {reconstruction.strength > 0 ? (
                  <>
                    <SwitchRow
                      title="Rebuild under paint"
                      label="Rebuild under paint"
                      checked={reconstruction.heal}
                      mixed={false}
                      onChange={(heal) => set({ reconstruction: { ...reconstruction, heal } })}
                    />
                    <p className="anchor-help">
                      Paint a narrow strip covering both sides of a seam. Rebuilding can erase
                      detail inside the stroke.
                    </p>
                  </>
                ) : null}
              </>
            ) : null}
            {!localRepair ? (
              <>
                <SliderSetting
                  label="Fine detail"
                  value={reconstruction.detail}
                  owned={owned}
                  onSet={(detail) => set({ reconstruction: { ...reconstruction, detail } })}
                />
                <SwitchRow
                  title="Bridge seams"
                  label="Bridge seams"
                  checked={reconstruction.bridge}
                  mixed={false}
                  onChange={(bridge) => set({ reconstruction: { ...reconstruction, bridge } })}
                />
                <p className="anchor-help">Continue matching curves across scan seams.</p>
                {clean.where !== 'painted' && reconstruction.detail > 0 ? (
                  <>
                    <SwitchRow
                      title="Subdivide ribs"
                      label="Subdivide ribs"
                      checked={reconstruction.subdivide}
                      mixed={false}
                      onChange={(subdivide) =>
                        set({ reconstruction: { ...reconstruction, subdivide } })
                      }
                    />
                    {reconstruction.subdivide || added ? (
                      <p className="anchor-help">
                        {added
                          ? `${added.toLocaleString()} extra triangles on fitted ribs in this preview.`
                          : 'Add triangles where a curved cable has fine, repeated ribs.'}
                      </p>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : null}
          </>
        ) : (
          <>
            <div className="warp-gap-row">
              <button
                type="button"
                className="button secondary"
                onClick={() => set(hardSurfaceDefaults)}
              >
                Hard surface
              </button>
              <button
                type="button"
                className="button secondary"
                aria-label="Reset clean settings"
                onClick={() => set(cleanDefaults)}
              >
                Reset
              </button>
            </div>
            <SliderSetting
              label="Smooth"
              value={clean.smooth}
              owned={owned}
              onSet={(smooth) => set({ smooth })}
            />
            <SliderSetting
              label="Sharpen"
              value={clean.sharpen}
              owned={owned}
              onSet={(sharpen) => set({ sharpen })}
            />
            <SliderSetting
              label="Polish"
              value={clean.polish ?? 0}
              owned={owned}
              onSet={(polish) => set({ polish })}
            />
            <SliderSetting
              label="Depth"
              value={clean.depth}
              most={cleanDepthMax}
              owned={owned}
              onSet={(depth) => set({ depth })}
            />
            <SliderSetting
              label="Square"
              value={clean.square}
              owned={owned}
              onSet={(square) => set({ square })}
            />
            <AutoSetting
              label="Size"
              values={[clean.size]}
              autoValue={`${autoSize.value.toFixed(2)} mm`}
              seed={() => {
                set({ size: autoSize.value });
                return autoSize.adjusted;
              }}
              onSet={(size) => set({ size })}
            >
              {(size, mixed, setSize) => (
                <SliderSetting
                  label="Size"
                  value={size}
                  mixed={mixed}
                  range={cleanSizeRange}
                  owned={owned}
                  onSet={setSize}
                />
              )}
            </AutoSetting>
            <p className="anchor-help">Match Size to the width of the softened detail.</p>
          </>
        )}
        <SwitchRow
          title="Repair folds"
          label="Repair folds"
          checked={!!clean.repairFolds}
          mixed={false}
          onChange={(repairFolds) => set({ repairFolds })}
        />
        {clean.repairFolds ? (
          <p className="anchor-help">
            {reconstruction
              ? 'Straighten folded slivers and untangle small crossings.'
              : 'Untangle small patches where the scan crosses itself.'}
          </p>
        ) : null}
      </fieldset>
      {reconstruction ? (
        view.updateClean ? (
          <p className="anchor-help">
            Updates use the surface from before the fit, with your current paint.
          </p>
        ) : null
      ) : (
        <CleanActions view={view} />
      )}
    </>
  );
}

function CleanActions({ view }: { view: PanelView }) {
  const { clean } = view;
  const { reconstruction } = clean;
  const title = cleanTitle(clean);
  const painted = useEditor((s) => (s.refine?.triangles.length ?? 0) > 0);
  const task = useActivity((s) =>
    s.tasks.find((task) => task.title === title && isTaskActive(task)),
  );
  const idle =
    !clean.repairFolds &&
    (reconstruction
      ? !reconstruction.strength && (clean.where !== 'painted' || !reconstruction.outside)
      : !clean.smooth && !clean.sharpen && !clean.polish && !clean.depth && !clean.square);
  const disabled =
    view.detect.running || view.surface.running || idle || (clean.where === 'painted' && !painted);
  return (
    <>
      {clean.running ? (
        <>
          <div className="job-inline-progress" role="status">
            <p>
              {title}
              {task?.progress != null ? ` · ${Math.round(task.progress * 100)}%` : ''}
            </p>
            <progress aria-label="Clean progress" max={1} value={task?.progress ?? undefined} />
          </div>
          <button
            className="button secondary full-width refine-spaced"
            onClick={() => editor().cancelRefineClean()}
          >
            {reconstruction ? 'Stop reconstruction' : 'Cancel'}
          </button>
        </>
      ) : reconstruction ? (
        <button
          className="button primary full-width"
          disabled={disabled || view.comparing}
          onClick={() => void editor().cleanRefine(view.updateClean ? 'update' : 'add')}
        >
          {view.updateClean ? 'Update reconstruction' : 'Reconstruct surface'}
        </button>
      ) : view.updateClean ? (
        <>
          <div className="warp-gap-row">
            <button
              className="button secondary"
              disabled={disabled}
              onClick={() => void editor().cleanRefine()}
            >
              Clean again
            </button>
            <button
              className="button primary"
              disabled={disabled}
              onClick={() => void editor().cleanRefine('update')}
            >
              Update clean
            </button>
          </div>
          <p className="anchor-help">
            Update clean replaces the last pass. Clean again adds another.
          </p>
        </>
      ) : (
        <button
          className="button primary full-width refine-spaced"
          disabled={disabled}
          onClick={() => void editor().cleanRefine()}
        >
          Clean surface
        </button>
      )}
    </>
  );
}

/** Temporarily display the unedited part, even if a cut changed the preview's topology. */
function CompareOriginal({ view }: { view: PanelView }) {
  const release = () => editor().compareRefine(false);
  useEffect(() => {
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('blur', release);
      release();
    };
  }, []);
  return (
    <button
      type="button"
      className="button secondary refine-compare"
      disabled={!view.edited && !view.draft}
      aria-pressed={view.comparing}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        editor().compareRefine(true);
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onBlur={release}
      onKeyDown={(event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        event.stopPropagation();
        editor().compareRefine(true);
      }}
      onKeyUp={(event) => {
        if (event.key === ' ' || event.key === 'Enter') release();
      }}
    >
      <Eye size={14} aria-hidden="true" /> Hold for original
    </button>
  );
}

/** Ends the session without a notice and leaves the tool. */
function cancel() {
  const state = editor();
  state.cancelRefine();
  state.setTool('select');
}

const modeTitles = {
  edge: 'Edge',
  region: 'Region',
  brush: 'Brush',
  detect: 'Detect',
  clean: 'Clean',
} as const;

export function RefineControls() {
  const view = useEditor(useShallow((s) => panelView(s.refine)));
  // This choice belongs only to the preview whose specks the user reviewed.
  const [omit, setOmit] = useState<ReturnType<typeof reconstructionSpecks>>();
  const specks =
    view?.mode === 'clean' &&
    view.clean.reconstruction &&
    view.clean.where !== 'painted' &&
    !view.pendingExclusion &&
    view.model
      ? reconstructionSpecks(view.model)
      : undefined;
  const part = useEditor(
    useShallow((s) => {
      const part = s.refine && s.scene.parts.find((p) => p.id === s.refine!.partId);
      return { name: part?.name, locked: !!part?.locked };
    }),
  );
  const features = view?.features;
  const counts = useMemo(() => (features ? featureCounts(features) : ''), [features]);
  const unfitted = useMemo(() => (features ? acceptedPatchWarning(features) : null), [features]);
  const mode = view?.mode;
  const selected = view?.selected;
  const targets = useMemo(
    () => (mode && features && selected ? refineTargets({ mode, features, selected }) : []),
    [mode, features, selected],
  );
  if (!view)
    return (
      <Section title="Refine">
        <p className="anchor-help">
          Restore sharp edges and clean surfaces on a scanned part. Select one visible, unlocked
          part to start.
        </p>
        <button className="button primary full-width" onClick={() => editor().startRefine()}>
          Start refine
        </button>
      </Section>
    );
  const building = view.stage === 'building';
  const target = targetKey(view.mode, targets);
  const props: ModeProps = { view, targets, owned: ownedBy(target) };
  return (
    <div className="warp-controls refine-controls">
      <div className="refine-options">
        <Section title="Mode">
          <p className="anchor-help">
            Refining <strong>{part.name}</strong>.
          </p>
          {building ? (
            <p className="warp-building" role="status">
              <LoaderCircle size={13} className="spin" aria-hidden="true" />
              Preparing the surface…
            </p>
          ) : (
            <RadioGroup
              label="Refine mode"
              className="display-segmented refine-modes"
              value={view.mode}
              options={[
                { id: 'edge', label: 'Edge' },
                { id: 'region', label: 'Region' },
                { id: 'brush', label: 'Brush' },
                { id: 'detect', label: 'Detect' },
                { id: 'clean', label: 'Clean' },
              ]}
              onChange={(mode) => editor().setRefineMode(mode)}
            />
          )}
        </Section>
        {building ? null : (
          <Section title={modeTitles[view.mode]}>
            {view.draftSkipped && targets.length > refineDraftLimit ? (
              <p className="anchor-help" role="status">
                {draftSkippedHint(refineDraftLimit)}
              </p>
            ) : null}
            {/* Keyed by target, so an edit under way is dropped when the target changes. */}
            {view.mode === 'edge' ? (
              <EdgeControls key={target} {...props} />
            ) : view.mode === 'region' || view.mode === 'detect' ? (
              <RegionReview key={target} {...props} />
            ) : view.mode === 'brush' ? (
              <BrushControls key={target} {...props} />
            ) : (
              <CleanControls key={target} {...props} />
            )}
            {specks && !view.clean.running ? (
              <>
                <SwitchRow
                  title="Remove specks on apply"
                  label="Remove specks on apply"
                  checked={omit === specks}
                  mixed={false}
                  onChange={(checked) => setOmit(checked ? specks : undefined)}
                />
                <p className="anchor-help">
                  {specks.count === 1 ? '1 detached speck' : `${specks.count} detached specks`} up
                  to 0.15 mm
                  {' · '}
                  {specks.triangles.length === 1
                    ? '1 triangle'
                    : `${specks.triangles.length} triangles`}
                  .
                </p>
              </>
            ) : null}
          </Section>
        )}
        <p className="anchor-help refine-counts" role="status">
          {view.comparing
            ? 'Showing the original surface'
            : view.pendingExclusion
              ? view.updateClean
                ? 'Update reconstruction to use the current exclusions.'
                : 'Reconstruct the surface to use the current exclusions.'
              : view.mode === 'clean' && !view.features.length
                ? view.edited
                  ? 'Apply saves the current surface to the part.'
                  : view.clean.reconstruction
                    ? 'Preview the fit, then Apply to keep it.'
                    : 'Clean surface previews the result before Apply.'
                : counts}
          {view.failure && <span className="refine-refusal">{view.failure}</span>}
        </p>
        {unfitted ? (
          <p className="warp-warning" role="status">
            <TriangleAlert size={13} aria-hidden="true" />
            {unfitted}
          </p>
        ) : null}
        {view.folds ? (
          <p className="warp-warning" role="status">
            <TriangleAlert size={13} aria-hidden="true" />
            {foldWarning(view.folds)}
          </p>
        ) : null}
        {view.skipped ? (
          <p className="warp-warning" role="status">
            <TriangleAlert size={13} aria-hidden="true" />
            {skippedWarning(view.skipped)}
          </p>
        ) : null}
        {view.features.map((feature) =>
          feature.state === 'accepted' && feature.pieces && feature.pieces > 1 ? (
            <p className="warp-warning" role="status" key={feature.id}>
              <TriangleAlert size={13} aria-hidden="true" />
              {piecesWarning(feature.pieces)}
            </p>
          ) : null,
        )}
      </div>
      <div className="warp-actions">
        {!building && view.mode === 'clean' && view.clean.reconstruction && (
          <div className="refine-reconstruct-actions">
            <CleanActions view={view} />
          </div>
        )}
        {building ? null : <CompareOriginal view={view} />}
        <button className="button secondary" onClick={cancel}>
          Cancel
        </button>
        <button
          className="button primary"
          disabled={
            building ||
            !view.edited ||
            view.pendingExclusion ||
            part.locked ||
            view.comparing ||
            view.clean.running ||
            view.surface.running ||
            view.detect.running
          }
          title={
            part.locked
              ? `Unlock ${part.name} to apply the refinement.`
              : view.pendingExclusion
                ? 'Update the fit to use the current exclusions.'
                : view.edited
                  ? undefined
                  : 'Accept a feature, make a stroke or clean the surface first.'
          }
          onClick={() => editor().applyRefine(omit === specks ? specks : undefined)}
        >
          Apply
        </button>
      </div>
    </div>
  );
}
