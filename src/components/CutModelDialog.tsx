import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, LoaderCircle, Plus, RotateCcw, Trash2 } from 'lucide-react';
import {
  cutFrame,
  defaultPlane,
  faceBounds,
  faceDistance,
  hasAssemblyLinks,
  suggestKey,
  type CutFace,
  type CutLayout,
  type CutOptions,
  type CutPlane,
  type CutSection,
} from '../core/cut';
import { CutJob, type CutPieces } from '../core/cut-job';
import { triangleCount } from '../core/geometry';
import { geometryKey } from '../core/geometry-transfer';
import { cutSource, useEditor } from '../core/store';
import type { Part } from '../core/types';
import { CutFaceEditor } from './CutFaceEditor';
import { CutPreview, type CutView } from './CutPreview';
import { IconButton, Modal, NumericInput, RadioGroup } from './ui';
import '../styles/cut.css';

const close = () => useEditor.getState().setModal(null);

function PlaneControls({
  plane,
  extent,
  change,
}: {
  plane: CutPlane;
  extent: number;
  change: (next: CutPlane) => void;
}) {
  return (
    <>
      <div className="cut-row">
        <h3>Cut plane</h3>
        <button className="cut-reset" onClick={() => change(defaultPlane)}>
          <RotateCcw size={13} />
          Reset
        </button>
      </div>
      <RadioGroup
        label="Cut axis"
        value={plane.axis}
        className="display-segmented"
        options={(['X', 'Y', 'Z'] as const).map((axis) => ({ id: axis, label: axis }))}
        onChange={(axis) => change({ ...defaultPlane, axis })}
      />
      <p>Start on a world axis. Offset moves the plane from the model’s center.</p>
      {(['offset', 'pitch', 'yaw'] as const).map((key) => {
        const offset = key === 'offset';
        const label = offset ? 'Offset' : key === 'pitch' ? 'Pitch' : 'Yaw';
        const max = offset ? Math.ceil(extent * 100) / 100 : 90;
        const step = offset ? 0.01 : 0.5;
        const update = (value: number) => change({ ...plane, [key]: value });
        return (
          <div className="cut-adjust" key={key}>
            <div className="cut-row">
              <span>{label}</span>
              <label className="cut-number">
                <NumericInput
                  label={`Cut ${key}`}
                  min={-max}
                  max={max}
                  step={step}
                  value={plane[key]}
                  onCommit={update}
                />
                {offset ? 'mm' : '°'}
              </label>
            </div>
            <input
              type="range"
              aria-label={`Adjust cut ${key}`}
              min={-max}
              max={max}
              step={step}
              value={plane[key]}
              onChange={(e) => update(Number(e.target.value))}
            />
          </div>
        );
      })}
      <p>Both sides will be closed. Add keys on the next step, or leave the faces flat.</p>
    </>
  );
}

function KeyControls({
  face,
  sections,
  keys,
  active,
  select,
  change,
  warn,
}: {
  face: CutFace;
  sections: CutSection[];
  keys: CutOptions;
  active: number;
  select: (index: number) => void;
  change: (patch: Partial<CutOptions>) => void;
  warn: (error: string) => void;
}) {
  const { centers } = keys;
  const point = centers[active];
  const add = () => {
    const { center, space } = suggestKey(face, keys);
    if (space <= 0) return warn('Click a clear area on the cut face to place a key.');
    change({ centers: [...centers, center] });
    select(centers.length);
  };
  return (
    <>
      {sections.length > 0 && (
        <>
          <label className="cut-row">
            Cut through
            <select
              aria-label="Cut through"
              value={keys.section ?? ''}
              onChange={(e) =>
                change({ section: e.target.value === '' ? undefined : Number(e.target.value) })
              }
            >
              <option value="">All sections</option>
              {sections.map(({ side }, i) => (
                <option key={i} value={i}>
                  Section {i + 1} · {side ? 'B' : 'A'}
                </option>
              ))}
            </select>
          </label>
          <p>
            {keys.section === undefined
              ? 'Choose a single section to detach just that piece.'
              : 'Only the highlighted section will be cut. Dimmed areas stay connected.'}
          </p>
        </>
      )}
      <div className="cut-row">
        <h3>Alignment keys</h3>
        <button className="button secondary" onClick={add}>
          <Plus size={14} />
          Add key
        </button>
      </div>
      {point ? (
        <>
          <div className="cut-row">
            <select
              value={active}
              aria-label="Selected key"
              onChange={(e) => select(Number(e.target.value))}
            >
              {centers.map((_, i) => (
                <option key={i} value={i}>
                  Key {i + 1} of {centers.length}
                </option>
              ))}
            </select>
            <IconButton
              label="Remove key"
              onClick={() => {
                change({ centers: centers.filter((_, i) => i !== active) });
                select(Math.max(0, active - 1));
              }}
            >
              <Trash2 size={15} />
            </IconButton>
          </div>
          <div className="cut-pair">
            {(['X', 'Y'] as const).map((label, i) => (
              <label key={label} className="cut-number">
                {label}
                <NumericInput
                  label={`Key ${label}`}
                  value={point[i]}
                  step={0.1}
                  onCommit={(value) =>
                    change({
                      centers: centers.map((p, n) =>
                        n !== active ? p : i ? [p[0], value] : [value, p[1]],
                      ),
                    })
                  }
                />
                mm
              </label>
            ))}
          </div>
        </>
      ) : (
        <p>Click the cut face or choose Add key. Leave it empty for a plain cut.</p>
      )}
      <hr />
      <RadioGroup
        className="display-segmented cut-pair"
        label="Key shape"
        value={keys.profile}
        options={[
          { id: 'D', label: 'D-shaped' },
          { id: 'round', label: 'Round' },
        ]}
        onChange={(profile) => change({ profile })}
      />
      <p>
        {keys.profile === 'D'
          ? 'The flat edge keeps the pieces from twisting.'
          : 'Use two round keys to prevent rotation.'}
      </p>
      {(['diameter', 'depth', 'clearance'] as const).map((field, i) => {
        const label = ['Diameter', 'Depth', 'Clearance'][i];
        return (
          <label key={field} className="cut-row">
            {label}
            <span className="cut-number">
              <NumericInput
                label={field === 'clearance' ? 'Clearance per side' : `Key ${field}`}
                value={keys[field]}
                step={i === 2 ? 0.05 : 0.1}
                min={i === 2 ? 0 : 0.01}
                onCommit={(value) => change({ [field]: value })}
              />
              mm
            </span>
          </label>
        );
      })}
      <p>Clearance adds space on each side and at the end of every socket.</p>
      <label className="mesh-check">
        <input
          type="checkbox"
          checked={keys.reverse}
          onChange={(e) => change({ reverse: e.target.checked })}
        />
        Put keys on piece B
      </label>
    </>
  );
}

function CutDialog({ part, epoch }: { part: Part; epoch: number }) {
  const [plane, setPlane] = useState(defaultPlane);
  const [layout, setLayout] = useState<CutLayout | null>(null);
  const [keys, setKeys] = useState<CutOptions>({
    centers: [],
    profile: 'D',
    diameter: 3,
    depth: 3,
    clearance: 0.15,
    reverse: false,
  });
  const [active, setActive] = useState(0);
  const [pieces, setPieces] = useState<CutPieces | null>(null);
  const [keep, setKeep] = useState(false);
  const [view, setView] = useState<CutView>('both');
  const [gap, setGap] = useState(0.65);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const stage = useRef<HTMLDivElement>(null);
  const job = useRef<CutJob | null>(null);
  const owned = useRef<{ pieces: CutPieces; source: string } | null>(null);
  const frame = useMemo(() => cutFrame(part, plane), [part, plane]);
  const linked = useEditor((state) => hasAssemblyLinks(state.scene, part));
  const stale = useEditor((state) => state.sceneEpoch !== epoch || cutSource(state) !== part);
  const busy = !!progress;
  const section = keys.section === undefined ? undefined : layout?.sections[keys.section];
  const face = section?.face ?? layout?.face;
  const misplaced = useMemo(
    () =>
      section ? keys.centers.findIndex(([x, y]) => faceDistance(section.face, x, y) <= 0) : -1,
    [section, keys.centers],
  );
  const step = pieces ? 2 : face ? 1 : 0;
  const release = () => {
    owned.current?.pieces.forEach((g) => g.dispose());
    owned.current = null;
  };
  useEffect(() => {
    const current = (job.current ??= new CutJob(part.geometry, frame.localToCut.toArray()));
    const timer = setTimeout(() => current.prepare(), 0);
    return () => {
      clearTimeout(timer);
      current.dispose();
      job.current = null;
      release();
    };
  }, [part.geometry]);
  const updatePlane = (next: CutPlane) => {
    if (busy) return;
    const limit = cutFrame(part, next).size.z / 2;
    setPlane({ ...next, offset: Math.max(-limit, Math.min(limit, next.offset)) });
    setError('');
  };
  const updateKeys = (patch: Partial<CutOptions>) => {
    release();
    setKeys((prev) => ({ ...prev, ...patch }));
    setError('');
  };
  const back = () => {
    stage.current?.focus({ preventScroll: true });
    setError('');
    if (pieces) {
      // Back can lead straight to Review without an edit. Retain one small
      // preview until the first change to keys, section or plane.
      if (triangleCount(pieces[0]) + triangleCount(pieces[1]) > 500_000) release();
      setPieces(null);
    } else {
      setLayout(null);
      updateKeys({ section: undefined });
    }
  };
  const prepareNext = () => {
    if (busy || stale || misplaced >= 0) return;
    if (!step) job.current?.preparePlane(frame.localToCut.toArray());
    else if (step === 1 && !owned.current) job.current?.preparePreview(keys);
  };
  const advance = async () => {
    if (busy || stale) return;
    if (pieces) {
      const state = useEditor.getState();
      if (state.applyModelCut(part, pieces, keep || linked, epoch)) {
        owned.current = null;
        state.notify('Cut applied. Both pieces are selected.');
      } else setError('The model changed. Close the dialog and select it again.');
      return;
    }
    // The primary button is disabled during work. Keep keyboard focus inside
    // the modal so Escape and Tab still work throughout a cut or a retry.
    stage.current?.focus({ preventScroll: true });
    setError('');
    const source = geometryKey(part.geometry);
    if (face && owned.current?.source === source) {
      setPieces(owned.current.pieces);
      setView('both');
      return;
    }
    release();
    setProgress('Preparing cut…');
    const matrix = frame.localToCut.toArray();
    const current = (job.current ??= new CutJob(part.geometry, matrix));
    current.setPlane(matrix);
    try {
      const result = await current.run(setProgress, face ? keys : undefined);
      if (job.current !== current) {
        if ('pieces' in result) result.pieces.forEach((g) => g.dispose());
        return;
      }
      if ('face' in result) {
        setLayout(result);
        if (!keys.centers.length) {
          const { width, height } = faceBounds(result.face);
          const diameter = Math.max(0.5, Math.min(4, Math.round(Math.min(width, height) * 2) / 10));
          const depth = Math.max(
            0.2,
            Math.min(diameter, Math.floor((frame.size.z / 2 - plane.offset) * 5) / 10),
          );
          updateKeys({ diameter, depth });
        }
      } else {
        owned.current = { pieces: result.pieces, source };
        setPieces(result.pieces);
        setView('both');
      }
    } catch (failure) {
      if (job.current === current && (failure as Error).name !== 'AbortError')
        setError((failure as Error).message);
    } finally {
      if (job.current === current) setProgress('');
    }
  };
  return (
    <Modal
      title="Cut model"
      subtitle={`${part.name} · ${triangleCount(part.geometry).toLocaleString()} triangles`}
      wide
      onClose={close}
    >
      <ol className="cut-steps">
        {['Cut plane', 'Alignment keys', 'Review'].map((label, i) => (
          <li key={label} aria-current={step === i ? 'step' : undefined}>
            <b>{step > i ? <Check size={12} /> : i + 1}</b>
            {label}
          </li>
        ))}
      </ol>
      <div className="cut-layout">
        <div className="cut-stage" ref={stage} tabIndex={-1}>
          {layout && face && !pieces ? (
            <CutFaceEditor
              key={keys.section ?? 'all'}
              face={face}
              overall={layout.face}
              keys={keys}
              active={active}
              onSelect={setActive}
              onChange={(centers) => updateKeys({ centers })}
              disabled={busy || stale}
            />
          ) : (
            <CutPreview
              part={part}
              frame={frame}
              offset={plane.offset}
              pieces={pieces}
              keys={keys}
              gap={gap}
              view={view}
              onPick={(offset) => updatePlane({ ...plane, offset })}
            />
          )}
          {busy && (
            <div className="cut-progress" role="status">
              <LoaderCircle className="spin" size={18} />
              {progress}
            </div>
          )}
        </div>
        <fieldset key={step} className="cut-settings" disabled={busy || stale}>
          {pieces ? (
            <>
              <h3>Inspect the fit</h3>
              <RadioGroup
                className="display-segmented"
                label="Preview pieces"
                value={view}
                options={[
                  { id: 'both', label: 'Both' },
                  { id: 'A', label: 'Piece A' },
                  { id: 'B', label: 'Piece B' },
                ]}
                onChange={setView}
              />
              <label className="cut-adjust">
                <span className="cut-row">
                  Separate pieces <span>{gap ? Math.round(gap * 100) + '%' : 'Together'}</span>
                </span>
                <input
                  type="range"
                  aria-label="Separate pieces"
                  min={0}
                  max={1}
                  step={0.01}
                  disabled={view !== 'both'}
                  value={gap}
                  onChange={(e) => setGap(Number(e.target.value))}
                />
              </label>
              <p>
                The gap and colors are for inspection. Both pieces stay in place when you apply the
                cut.
              </p>
              <hr />
              {keys.centers.length ? (
                <>
                  <h3>
                    {keys.centers.length} {keys.profile === 'D' ? 'D-shaped' : 'round'}{' '}
                    {keys.centers.length === 1 ? 'key' : 'keys'}
                  </h3>
                  <p>
                    {keys.diameter} mm wide × {keys.depth} mm deep on piece{' '}
                    {keys.reverse ? 'B' : 'A'}. The{' '}
                    {keys.centers.length === 1 ? 'socket has' : 'sockets have'} {keys.clearance} mm
                    clearance per side and at the tip.
                  </p>
                </>
              ) : (
                <h3>Flat cut without keys</h3>
              )}
              <label className="mesh-check">
                <input
                  type="checkbox"
                  checked={keep || linked}
                  disabled={linked}
                  onChange={(e) => setKeep(e.target.checked)}
                />
                Keep hidden original
              </label>
              {linked && <p>The original keeps its assembly links.</p>}
              <p>
                In Export, choose Selected parts for the two pieces.
                {keep || linked ? ' All parts includes the hidden original.' : ''}
              </p>
            </>
          ) : layout && face ? (
            <KeyControls
              face={face}
              sections={layout.sections}
              keys={keys}
              active={active}
              select={setActive}
              change={updateKeys}
              warn={setError}
            />
          ) : (
            <PlaneControls plane={plane} extent={frame.size.z / 2} change={updatePlane} />
          )}
        </fieldset>
      </div>
      {(stale || error || misplaced >= 0) && (
        <p className="form-error" role="alert">
          {stale
            ? 'The original model changed. Close this dialog and select it again.'
            : error || `Move key ${misplaced + 1} onto the selected section or remove it.`}
        </p>
      )}
      <div className="modal-footer cut-footer">
        <button className="button secondary" onClick={close}>
          {busy ? 'Cancel cut' : 'Cancel'}
        </button>
        {face && (
          <button className="button secondary" onClick={back} disabled={busy}>
            <ArrowLeft size={14} />
            Back
          </button>
        )}
        <button
          className="button primary"
          onPointerEnter={prepareNext}
          onFocus={prepareNext}
          onClick={advance}
          disabled={busy || stale || misplaced >= 0}
        >
          {['Set plane', 'Preview cut', 'Apply cut'][step]}
          {pieces ? <Check size={15} /> : <ArrowRight size={15} />}
        </button>
      </div>
    </Modal>
  );
}

export function CutModelDialog() {
  const [input] = useState(() => {
    const state = useEditor.getState();
    return { part: cutSource(state), epoch: state.sceneEpoch };
  });
  return input.part ? (
    <CutDialog part={input.part} epoch={input.epoch} />
  ) : (
    <Modal title="Cut model" onClose={close}>
      <p>Select one visible, unlocked part to cut.</p>
    </Modal>
  );
}
