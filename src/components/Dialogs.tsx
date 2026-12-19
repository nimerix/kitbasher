import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowRight,
  Box,
  CheckCircle2,
  ChevronRight,
  EyeOff,
  FileBox,
  FileJson,
  FolderOpen,
  Layers3,
  Link2,
  LoaderCircle,
  MousePointer2,
  Package,
  Plus,
  ScanLine,
  ScanEye,
  Settings2,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import { useEditor } from '../core/store';
import { downloadCurrentScene, saveCurrentScene, selectionCounts } from '../core/commands';
import { driveAutosave } from '../core/drive-sync';
import { partIds } from '../core/part-tree';
import type { Part, SceneDocument } from '../core/types';
import { bindingsFor, formatBindings } from '../core/keybindings';
import type { KeyActionId } from '../core/keybindings';
import { usePreferences } from '../core/preferences';
import {
  arrangeForPrint,
  download,
  downloadScene,
  export3mfAsync,
  exportBlenderPackage,
  exportGlb,
  exportScopes,
  exportStl,
  exportStlArchiveAsync,
  importModels,
  modelDimensions,
  printSpacing,
  safeFilename,
} from '../core/files';
import type { ImportOptions } from '../core/files';
import { mergeParts } from '../core/merge';
import { createSample } from '../core/sample';
import { sceneSubset } from '../core/scene-file';
import { Modal } from './ui';
import { MeshProcessingDialog } from './MeshProcessingDialog';

// Keep the cutter out of startup and show it as soon as its module arrives.
// Suspense held this loading modal for about 300 ms on first use.
let loadedCutDialog: typeof import('./CutModelDialog').CutModelDialog | undefined;

function CutModelDialog() {
  const [Dialog, setDialog] = useState(() => loadedCutDialog);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (Dialog) return;
    let active = true;
    import('./CutModelDialog').then(
      (module) => {
        loadedCutDialog = module.CutModelDialog;
        if (active) setDialog(() => module.CutModelDialog);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [Dialog]);
  if (Dialog) return <Dialog />;
  return (
    <Modal title="Cut model" onClose={() => useEditor.getState().setModal(null)}>
      {failed ? (
        <p role="alert">Could not load the cut preview. Close this dialog and try again.</p>
      ) : (
        'Loading preview…'
      )}
    </Modal>
  );
}

export type ExportFormat = 'glb' | '3mf' | 'stl' | 'kitbash' | 'blender';
type ExportScope = keyof ReturnType<typeof exportScopes>;

const ExportReview = memo(function ExportReview({
  parts,
  scope,
  isolated,
}: {
  parts: Part[];
  scope: ExportScope;
  isolated: string[] | null;
}) {
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (open) list.current?.scrollIntoView({ block: 'nearest' });
  }, [open, scope]);
  const { hidden } = selectionCounts(parts);
  const ids = isolated && partIds(isolated);
  const outside = ids ? parts.filter((part) => !ids.has(part.id)).length : 0;
  if (!parts.length)
    return (
      <p className="export-empty" role="status">
        {scope === 'isolated' ? 'No visible parts in isolation.' : 'No parts to export.'}
      </p>
    );
  return (
    <div className="export-review">
      <button aria-expanded={open} aria-controls="export-parts" onClick={() => setOpen(!open)}>
        <ChevronRight size={14} />
        Review {parts.length} {parts.length === 1 ? 'part' : 'parts'}
        {hidden > 0 ? (
          <span className="export-hidden">
            <EyeOff size={13} /> {hidden} hidden
          </span>
        ) : null}
      </button>
      <ul
        id="export-parts"
        ref={list}
        key={scope}
        aria-label="Included parts"
        hidden={!open}
        tabIndex={0}
      >
        {open
          ? parts.map((part) => (
              <li key={part.id}>
                <span>{part.name}</span>
                {!part.visible ? <span className="export-hidden">Hidden</span> : null}
              </li>
            ))
          : null}
      </ul>
      {scope === 'isolated' || outside > 0 ? (
        <p className="export-isolation">
          <ScanEye size={14} />
          {scope === 'isolated'
            ? 'Only visible isolated parts. Nearby surfaces are excluded.'
            : `${outside} ${outside === 1 ? 'part' : 'parts'} outside isolation`}
        </p>
      ) : null}
    </div>
  );
});

function ExportDialog() {
  const scene = useEditor((s) => s.scene),
    selected = useEditor((s) => s.selected),
    isolated = useEditor((s) => s.isolated),
    notify = useEditor((s) => s.notify);
  const [format, setFormat] = useState<ExportFormat>('glb'),
    [separate, setSeparate] = useState(false),
    [arrange, setArrange] = useState(false),
    [scope, setScope] = useState<ExportScope>('all'),
    [name, setName] = useState(scene.name),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  // Load the default codec while the user chooses a format and filename.
  // The export action reports a load failure if the module is unavailable.
  useEffect(() => {
    void import('../core/glb').catch(() => {});
  }, []);
  const scopes = useMemo(
    () => exportScopes(scene.parts, selected, isolated),
    [scene.parts, selected, isolated],
  );
  const selection = scopes[scope];
  const layout = useMemo(
    () => (format === '3mf' && arrange && selection.length > 1 ? arrangeForPrint(selection) : null),
    [format, arrange, selection],
  );
  const parts = layout?.parts ?? selection;
  const dimensions = useMemo(() => layout?.dimensions ?? modelDimensions(parts), [layout, parts]);
  const archive = format === 'stl' && parts.length > 1 && separate;
  const options: {
    id: ExportFormat;
    name: string;
    ext: string;
    description: string;
    summary: string;
    icon: typeof Box;
  }[] = [
    {
      id: 'glb',
      name: 'Blender / glTF',
      ext: '.glb',
      description: 'Separate objects, names, colors & transforms',
      summary: 'Meters in GLB · real-world size in Blender',
      icon: Box,
    },
    {
      id: 'blender',
      name: 'Blender with joints',
      ext: '.zip',
      description: 'GLB + Blender script that creates a .blend file',
      summary: 'Joint anchors & axis locks included',
      icon: Link2,
    },
    {
      id: '3mf',
      name: 'Multipart model',
      ext: '.3mf',
      description: 'Separate parts, placement & millimeter scale',
      summary: layout
        ? 'Width × depth × height in millimeters'
        : 'Millimeters · independent mesh objects',
      icon: Package,
    },
    {
      id: 'stl',
      name: 'Print-ready geometry',
      ext: archive ? '.zip' : '.stl',
      description: 'A single binary STL or one STL per part',
      summary: 'Millimeters · Y-up converted to Z-up',
      icon: Layers3,
    },
    {
      id: 'kitbash',
      name: 'Kitbasher scene',
      ext: '.kitbash',
      description: 'Editable parts, joints, colors & source metadata',
      summary:
        scope === 'all'
          ? 'Complete assembly data included'
          : 'Keeps connections between included parts',
      icon: FileJson,
    },
  ];
  const option = options.find((o) => o.id === format)!;
  const close = () => {
    if (!busy) useEditor.getState().setModal(null);
  };
  const doExport = async () => {
    setBusy(true);
    setError('');
    try {
      const filename = safeFilename(name),
        document = sceneSubset(scene, parts);
      if (format === 'glb')
        await download(await exportGlb(document, parts), `${filename}.glb`, 'model/gltf-binary');
      if (format === 'blender')
        await download(
          await exportBlenderPackage(document, parts),
          `${filename}-blender.zip`,
          'application/zip',
        );
      if (format === '3mf')
        await download(await export3mfAsync(document, parts), `${filename}.3mf`, 'model/3mf');
      if (archive)
        await download(await exportStlArchiveAsync(parts), `${filename}.zip`, 'application/zip');
      else if (format === 'stl') await download(exportStl(parts), `${filename}.stl`, 'model/stl');
      if (format === 'kitbash') await downloadScene(document, name);
      notify(`Exported ${parts.length} ${parts.length === 1 ? 'part' : 'parts'} · ${option.ext}`);
      useEditor.getState().setModal(null);
    } catch (error) {
      // 3MF is XML text, so a dense assembly can exceed the browser's string limit.
      setError(
        error instanceof RangeError
          ? 'This assembly is too large for this format. Export it as STL or a Kitbasher scene.'
          : (error as Error).message,
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Export assembly" onClose={close} wide>
      <div className="export-layout">
        <div className="export-formats">
          <div className="field-label">File format</div>
          {options.map((option) => (
            <button
              key={option.id}
              aria-pressed={format === option.id}
              disabled={busy}
              className={`export-format ${format === option.id ? 'active' : ''}`}
              onClick={() => setFormat(option.id)}
            >
              <option.icon size={20} strokeWidth={1.4} />
              <span>
                <strong>{option.name}</strong>
                <small>{option.description}</small>
              </span>
              <span className="format-extension">{option.ext}</span>
              {format === option.id ? (
                <CheckCircle2 size={16} />
              ) : (
                <span className="format-radio" />
              )}
            </button>
          ))}
        </div>
        <div className="export-settings">
          <label className="form-field">
            <span>File name</span>
            <input
              value={name}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
              aria-label="Export file name"
            />
          </label>
          <label className="form-field">
            <span>Include</span>
            <select
              aria-label="Export scope"
              value={scope}
              disabled={busy}
              onChange={(e) => setScope(e.target.value as ExportScope)}
            >
              <option value="all">All parts ({scopes.all.length})</option>
              <option value="visible">Visible parts ({scopes.visible.length})</option>
              <option value="selected" disabled={!scopes.selected.length}>
                Selected parts ({scopes.selected.length})
              </option>
              {isolated || scope === 'isolated' ? (
                <option value="isolated">Isolated parts ({scopes.isolated.length})</option>
              ) : null}
            </select>
          </label>
          <ExportReview parts={parts} scope={scope} isolated={isolated} />
          {(format === 'stl' || format === '3mf') && parts.length > 1 && (
            <label className="mesh-check export-separate">
              <input
                type="checkbox"
                disabled={busy}
                checked={format === '3mf' ? arrange : separate}
                onChange={(e) => (format === '3mf' ? setArrange : setSeparate)(e.target.checked)}
              />
              {format === '3mf' ? 'Space parts apart for printing' : 'One STL per part (ZIP)'}
            </label>
          )}
          {parts.length > 0 ? (
            <div className="export-summary">
              <Package size={22} strokeWidth={1.4} />
              <span>
                {dimensions
                  .toArray()
                  .map((n) => n.toFixed(1))
                  .join(' × ')}{' '}
                mm
              </span>
              <small>{option.summary}</small>
            </div>
          ) : null}
          <p className="export-note">
            <ShieldCheck size={13} />
            Exports are downloaded to your device.
          </p>
        </div>
        {format === 'stl' ? (
          <div className="dialog-info">
            <InfoIcon />
            <span>
              {archive
                ? 'Each STL keeps its part’s position and scale. Unzip the files to arrange them in your slicer.'
                : 'STL stores triangles only. Use Boolean union first if you need a continuous solid. Meshes are not automatically made watertight.'}
            </span>
          </div>
        ) : null}
        {format === '3mf' ? (
          <div className="dialog-info">
            <InfoIcon />
            <span>
              {layout
                ? `Parts keep their orientation, with at least ${printSpacing} mm between them. Check bed size and supports in your slicer. The scene stays assembled.`
                : '3MF keeps the assembled positions. Arrange parts in your slicer to print them separately. Use .kitbash or the Blender package for joints and material colors.'}
            </span>
          </div>
        ) : null}
      </div>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="modal-footer">
        <button className="button secondary" disabled={busy} onClick={close}>
          Cancel
        </button>
        <button
          className="button primary"
          disabled={busy || !parts.length || !name.trim()}
          onClick={doExport}
        >
          {busy ? <LoaderCircle className="spin" size={15} /> : <ArrowDownToLine size={15} />}{' '}
          {busy ? 'Preparing file…' : 'Export assembly'}
        </button>
      </div>
    </Modal>
  );
}

function InfoIcon() {
  return <ShieldCheck size={16} />;
}

export function ImportDialog({ initialFiles = [] }: { initialFiles?: File[] }) {
  const [files, setFiles] = useState<File[]>(initialFiles),
    [options, setOptions] = useState<ImportOptions>({ units: 'auto', up: 'auto', center: true }),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const close = () => {
    if (!busy) useEditor.getState().setModal(null);
  };
  const doImport = async () => {
    setBusy(true);
    setError('');
    const { setBusy: setStatus } = useEditor.getState();
    try {
      const parts = await importModels(files, options, setStatus);
      const state = useEditor.getState();
      state.addParts(parts);
      state.setModal(null);
      state.notify(`Imported ${parts.length} ${parts.length === 1 ? 'part' : 'parts'}`);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setStatus(null);
      setBusy(false);
    }
  };
  return (
    <Modal title="Import parts" onClose={close}>
      <input
        ref={input}
        type="file"
        multiple
        accept=".stl,.obj,.glb,.gltf,.3mf"
        className="sr-only"
        aria-label="Choose model files"
        onChange={(e) => {
          setFiles(Array.from(e.target.files ?? []));
          setError('');
          // Otherwise choosing a file again after removing it fires no change event.
          e.target.value = '';
        }}
      />
      <button
        className="file-drop-area"
        onClick={() => input.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setFiles(Array.from(e.dataTransfer.files));
          setError('');
        }}
      >
        <div className="drop-area-icon">
          <Upload size={25} strokeWidth={1.3} />
        </div>
        <strong>
          {files.length
            ? `${files.length} ${files.length === 1 ? 'file' : 'files'} selected`
            : 'Drop your models here'}
        </strong>
        <span>
          {files.length ? 'Click to choose different files' : 'or click to browse your files'}
        </span>
        <small>STL · OBJ · GLB · embedded GLTF · 3MF</small>
      </button>
      {files.length ? (
        <div className="import-file-list">
          {files.map((file, i) => (
            <div key={`${file.name}-${i}`}>
              <FileBox size={15} />
              <span>{file.name}</span>
              <small>{(file.size / 1024 / 1024).toFixed(1)} MB</small>
              <button
                aria-label={`Remove ${file.name}`}
                onClick={() => setFiles(files.filter((_, n) => n !== i))}
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <div className="import-options">
        <label className="form-field">
          <span>Source units</span>
          <select
            value={options.units}
            onChange={(e) =>
              setOptions({ ...options, units: e.target.value as ImportOptions['units'] })
            }
          >
            <option value="auto">Automatic by format</option>
            <option value="mm">Millimeters</option>
            <option value="cm">Centimeters</option>
            <option value="m">Meters</option>
            <option value="in">Inches</option>
          </select>
        </label>
        <label className="form-field">
          <span>Up axis</span>
          <select
            value={options.up}
            onChange={(e) => setOptions({ ...options, up: e.target.value as ImportOptions['up'] })}
          >
            <option value="auto">Automatic by format</option>
            <option value="z">Z up (STL / CAD)</option>
            <option value="y">Y up (glTF)</option>
          </select>
        </label>
      </div>
      <label className="checkbox-field">
        <input
          type="checkbox"
          checked={options.center}
          onChange={(e) => setOptions({ ...options, center: e.target.checked })}
        />
        <span>Center the imported assembly on the ground plane</span>
      </label>
      <p className="field-help">
        Relative placement is preserved. Auto uses meters / Y up for glTF and millimeters / Z up for
        STL, OBJ, and 3MF. For textured assets, use a self-contained GLB.
      </p>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="modal-footer">
        <button className="button secondary" onClick={close} disabled={busy}>
          Cancel
        </button>
        <button className="button primary" disabled={!files.length || busy} onClick={doImport}>
          {busy ? <LoaderCircle className="spin" size={15} /> : <Plus size={15} />}{' '}
          {busy ? 'Reading geometry…' : 'Import parts'}
        </button>
      </div>
    </Modal>
  );
}

function MergeDialog() {
  const scene = useEditor((s) => s.scene),
    selected = useEditor((s) => s.selected),
    parts = useMemo(() => {
      const ids = new Set(selected);
      return scene.parts.filter((p) => ids.has(p.id));
    }, [scene.parts, selected]);
  const [mode, setMode] = useState<'combine' | 'union'>('combine'),
    [name, setName] = useState('Merged assembly'),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [progress, setProgress] = useState<{ detail: string; progress: number | null } | null>(
    null,
  );
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const close = () => {
    pending.current?.abort();
    useEditor.getState().setModal(null);
  };
  const doMerge = async () => {
    setBusy(true);
    setError('');
    setProgress({ detail: `Preparing ${parts.length} parts`, progress: null });
    const controller = new AbortController();
    pending.current = controller;
    const epoch = useEditor.getState().sceneEpoch;
    try {
      const part = await mergeParts(parts, mode, name, {
        signal: controller.signal,
        onProgress: setProgress,
      });
      if (controller.signal.aborted) {
        part.geometry.dispose();
        return;
      }
      const state = useEditor.getState();
      if (
        state.sceneEpoch !== epoch ||
        parts.some(
          (input) => state.scene.parts.find((current) => current.id === input.id) !== input,
        )
      ) {
        part.geometry.dispose();
        throw new Error(
          'The source parts changed while merging. Review the selection and try again.',
        );
      }
      state.replaceWithMerged(
        part,
        parts.map((p) => p.id),
      );
      state.setModal(null);
      state.notify(
        `${parts.length} parts ${mode === 'union' ? 'united' : 'combined'} into one mesh`,
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(
          (error as Error).name === 'AbortError'
            ? 'Merge cancelled. Original parts retained.'
            : (error as Error).message,
        );
        setProgress(null);
        setBusy(false);
      }
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  };
  return (
    <Modal
      title="Merge parts"
      subtitle={`${parts.length} selected parts → one mesh object`}
      onClose={close}
    >
      <div className="merge-illustration">
        <div>
          <Box size={28} />
          <Box size={28} />
          <Box size={28} />
        </div>
        <ChevronRight size={20} />
        <div className="merged-cube">
          <Box size={45} strokeWidth={1.3} />
        </div>
      </div>
      <label className="form-field">
        <span>Merged part name</span>
        <input value={name} disabled={busy} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="merge-options">
        <button
          className={mode === 'combine' ? 'active' : ''}
          disabled={busy}
          onClick={() => setMode('combine')}
        >
          <Layers3 size={22} />
          <span>
            <strong>Combine meshes</strong>
            <small>
              One object. Keeps all original triangles. Fast and reliable for scanned parts.
            </small>
          </span>
          {mode === 'combine' ? <CheckCircle2 size={17} /> : null}
        </button>
        <button
          className={mode === 'union' ? 'active' : ''}
          disabled={busy}
          onClick={() => setMode('union')}
        >
          <Package size={22} />
          <span>
            <strong>Boolean union</strong>
            <small>Fuses overlapping volumes. Requires closed, manifold meshes.</small>
          </span>
          {mode === 'union' ? <CheckCircle2 size={17} /> : null}
        </button>
      </div>
      <div className="dialog-info">
        <ShieldCheck size={16} />
        <span>
          This replaces the selected parts and their joints. You can undo it. Save a scene copy to
          keep the original assembly.
        </span>
      </div>
      {parts.some((p) => p.locked) ? (
        <p className="form-error">Unlock the selected parts before merging.</p>
      ) : null}
      {busy && progress ? (
        <div className="job-inline-progress" role="status" aria-live="polite">
          <p>{progress.detail}</p>
          <progress aria-label="Merge progress" max={1} value={progress.progress ?? undefined} />
          {progress.progress !== null ? (
            <span> {Math.round(progress.progress * 100)}% of stage</span>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="modal-footer">
        <button className="button secondary" onClick={close}>
          {busy ? 'Cancel operation' : 'Cancel'}
        </button>
        <button
          className="button primary"
          disabled={parts.length < 2 || busy || parts.some((p) => p.locked) || !name.trim()}
          onClick={doMerge}
        >
          {busy ? <LoaderCircle className="spin" size={15} /> : <Layers3 size={15} />}{' '}
          {busy ? 'Merging geometry…' : 'Merge parts'}
        </button>
      </div>
    </Modal>
  );
}

function RenameDialog() {
  const part = useEditor((state) =>
    state.scene.parts.find((part) => part.id === state.selected[0]),
  );
  const [name, setName] = useState(part?.name ?? '');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const close = () => useEditor.getState().setModal(null);
  return (
    <Modal title="Rename component" onClose={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!part || !name.trim()) return;
          useEditor.getState().patchParts([part.id], { name: name.trim() });
          close();
        }}
      >
        <div className="modal-body">
          <label className="form-field">
            Component name
            <input
              ref={input}
              aria-label="Component name"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        </div>
        <div className="modal-footer">
          <button type="button" className="button secondary" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={!part || !name.trim()}>
            Rename component
          </button>
        </div>
      </form>
    </Modal>
  );
}

function HelpDialog() {
  const overrides = usePreferences((state) => state.keybindings);
  const key = (id: KeyActionId) => formatBindings(bindingsFor(id, overrides)) || '—';
  const keys = (...ids: KeyActionId[]) => ids.map(key).join(' / ');
  const controls = [
    ['Orbit tool', `${key('orbitTool')} · left drag or direction buttons`],
    ['Pan tool', `${key('panTool')} · left drag or direction buttons`],
    ['Orbit while picking / painting', `Middle drag / hold ${key('holdOrbit')} + drag`],
    ['Fine move / rotate / scale', 'Hold Shift while dragging · 10× finer'],
    ['Pan', 'Right drag or Shift + left drag'],
    ['Zoom', 'Scroll / pinch · tune in Preferences'],
    ['Select multiple', 'Ctrl / ⌘ + click · Shift + click in the viewport'],
    ['Select a range of parts', 'Shift + click in Parts'],
    ['Select all components', key('selectAll')],
    ['Deselect all', keys('deselect', 'cancel')],
    ['Copy / Cut / Paste components', keys('copy', 'cut', 'paste')],
    ['Rename component', key('rename')],
    ['Find a component', key('search')],
    ['Select all matches', 'Shift + Enter in Parts search'],
    ['Context menu', 'Right-click / Shift + F10'],
    ['Center orbit on selection', `${key('centerOrbit')} (keeps zoom)`],
    ['Orbit selection by default', key('orbitSelection')],
    ['Focus selection', `${key('focus')} (frames selection)`],
    ['Frame all parts', key('frameAll')],
    ['Isolate selection / with nearby surfaces', keys('isolate', 'isolateNearby')],
    ['Move / Rotate / Scale', keys('move', 'rotate', 'scale')],
    ['Paint contact surfaces', `${key('paint')} · drag to paint`],
    ['Paint brush size / Erase', `${key('brushSmaller')} and ${key('brushLarger')} / hold Alt`],
    ['Rigid anchor fit', `${key('anchors')} · add surface anchors, then drag a target`],
    ['Warp a scanned surface', `${key('warp')} · lay a grid, then move control points`],
    ['Refine a scanned surface', `${key('refine')} · guide edges, treat regions, then Apply`],
    ['Pick pivot on model', `${key('pivot')} · click a surface`],
    ['Align / Joint / Measure', keys('align', 'joint', 'measure')],
    ['Front / Right / Top', keys('viewFront', 'viewRight', 'viewTop')],
    ['Perspective / orthographic view', key('projection')],
    ['Undo / Redo', keys('undo', 'redo')],
    ['Save / Open', keys('save', 'open')],
    ['New assembly / Import', keys('new', 'import')],
    ['Export', key('export')],
    ['Duplicate', key('duplicate')],
    ['Group / Ungroup', keys('group', 'ungroup')],
    ['Delete unlocked parts', key('delete')],
    ['Finish / Cancel tool', keys('apply', 'cancel')],
    ['Exit camera tool', `${key('cancel')} (keeps picked pairs)`],
    ['Preferences', key('preferences')],
  ];
  return (
    <Modal
      title="Help and keyboard shortcuts"
      onClose={() => useEditor.getState().setModal(null)}
      wide
    >
      <a
        className="button secondary help-docs-link"
        href="../docs/"
        target="_blank"
        rel="noopener noreferrer"
      >
        Open the illustrated documentation <ArrowRight size={14} />
      </a>
      <div className="help-layout">
        <div>
          <h3>
            <MousePointer2 size={16} />
            Navigation & shortcuts
            <button
              className="help-customize"
              onClick={() => {
                useEditor.getState().setModal(null);
                usePreferences.getState().openPanel('keyboard');
              }}
            >
              <Settings2 size={12} />
              Customize
            </button>
          </h3>
          <div className="shortcut-list">
            {controls.map(([name, key]) => (
              <div key={name}>
                <span>{name}</span>
                <kbd>{key}</kbd>
              </div>
            ))}
          </div>
        </div>
        <div>
          <h3>
            <ScanLine size={16} />
            Getting a precise fit
          </h3>
          <ol className="help-steps">
            <li>
              Select the moving part, then choose <strong>Align</strong>.
            </li>
            <li>Pick a method and a target part or reference plane.</li>
            <li>
              Click matching source and target surfaces. Plane alignment uses the face normals.
            </li>
            <li>For a 3+ point fit, add at least three pairs spread across a surface.</li>
            <li>
              For contact painting, paint a moving patch, then its matching target patch. Finish at
              least three pairs and choose Fit contact surfaces. Middle-drag or hold Space to orbit,
              or right-drag to pan, without losing your patches.
            </li>
            <li>
              Paint stays on one connected surface. Enable Stay on seed plane to limit both face
              angle and distance from your first hit. Use a separate pair for each disconnected
              patch.
            </li>
            <li>
              For coarse placement, choose Mate planes, Parallel, Perpendicular, or Angle with one
              or more painted pairs. Keep constraint active saves the relationship; edit, suppress,
              or delete it in the Constraints tab. Plane mates allow sliding and twisting; angle
              constraints leave translation free.
            </li>
            <li>
              Press P and click a spot to set a saved pivot for orbit, rotation, and scale.
              Connected joints keep their own rotation anchors.
            </li>
            <li>
              Apply, then create a <strong>Joint</strong> to lock anchors together. Leave selected
              rotation axes free for hinges.
            </li>
          </ol>
          <h3>
            <FolderOpen size={16} />
            Saving & exporting
          </h3>
          <p>
            Save a <strong>.kitbash</strong> scene for editable geometry and joints. Changes also
            recover automatically in this browser.
          </p>
          <p>
            <strong>GLB</strong> opens in Blender with separate named parts. The Blender package
            includes a script to recreate joint anchors and save a native <strong>.blend</strong>.{' '}
            <strong>3MF</strong> keeps multipart geometry at millimeter scale.
          </p>
          <p className="help-limitation">
            Geometry and vertex colors are preserved on import. Textures, rigging, and animation are
            not retained. Boolean union needs repaired, closed scan meshes.
          </p>
        </div>
      </div>
      <footer className="site-footer">
        <span>© 2026 Michael Pearce</span>
        <nav aria-label="Project links">
          <a href="../docs/" target="_blank" rel="noopener noreferrer">
            Documentation
          </a>
          <a href="../privacy.html" target="_blank" rel="noopener noreferrer">
            Privacy Policy
          </a>
          <a href="https://github.com/nimerix/kitbasher" target="_blank" rel="noopener noreferrer">
            GitHub
          </a>
          <a
            href="https://github.com/nimerix/kitbasher/issues"
            target="_blank"
            rel="noopener noreferrer"
          >
            Report an issue
          </a>
          <a
            href="https://github.com/nimerix/kitbasher/blob/main/LICENSE"
            target="_blank"
            rel="noopener noreferrer"
          >
            MIT License
          </a>
        </nav>
      </footer>
    </Modal>
  );
}

type SceneTarget = SceneDocument | 'empty' | 'sample';

export function ReplaceSceneDialog({
  scene,
  onClose,
}: {
  scene?: SceneDocument;
  onClose: () => void;
}) {
  const busy = useEditor((state) => state.busy);
  const [checking, setChecking] = useState(false);
  const [discard, setDiscard] = useState<{ target: SceneTarget; epoch: number } | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const dismissed = useRef(false);

  useEffect(() => {
    dismissed.current = false;
    return () => {
      dismissed.current = true;
    };
  }, []);
  useEffect(() => {
    if (discard) cancelButton.current?.focus();
  }, [discard]);

  const replace = (target: SceneTarget) => {
    const state = useEditor.getState();
    const next =
      target === 'empty'
        ? { name: 'Untitled assembly', parts: [], joints: [] }
        : target === 'sample'
          ? createSample()
          : target;
    state.setScene(next);
    if (scene) state.notify('Scene opened');
    onClose();
  };
  const requestReplace = async (target: SceneTarget) => {
    const epoch = useEditor.getState().sceneEpoch;
    setChecking(true);
    try {
      const saved = await driveAutosave.flush();
      if (dismissed.current || useEditor.getState().sceneEpoch !== epoch) return;
      if (saved) replace(target);
      else setDiscard({ target, epoch });
    } finally {
      setChecking(false);
    }
  };
  const close = () => {
    dismissed.current = true;
    onClose();
  };

  return (
    <Modal
      title={scene ? `Open ${scene.name}?` : 'New assembly'}
      subtitle={
        checking
          ? 'Saving the current scene to Drive…'
          : discard
            ? undefined
            : scene
              ? 'This replaces the current workbench. Save a scene copy if you want to keep it.'
              : 'Save a copy if you want to keep your current assembly.'
      }
      onClose={close}
    >
      {discard ? (
        <p role="alert" className="drive-open-confirmation">
          Changes to the current scene that haven’t been saved to Drive will be discarded.
        </p>
      ) : scene ? (
        <div className="open-scene-summary">
          <FolderOpen size={29} />
          <div>
            <strong>
              {scene.parts.length} parts · {scene.joints.length} joints
            </strong>
            <p>All geometry, placement, and joint constraints will be restored.</p>
          </div>
        </div>
      ) : (
        <div className="new-options">
          <button disabled={checking} onClick={() => void requestReplace('empty')}>
            <Plus size={25} />
            <strong>Empty assembly</strong>
            <span>A clean space for your own parts.</span>
            <ArrowRight size={17} />
          </button>
          <button disabled={checking} onClick={() => void requestReplace('sample')}>
            <Box size={25} />
            <strong>Scout · MK.04</strong>
            <span>Explore the editable sample assembly.</span>
            <ArrowRight size={17} />
          </button>
        </div>
      )}
      <div className="modal-footer">
        {discard || !scene ? (
          <button ref={cancelButton} className="button secondary" onClick={close}>
            Cancel
          </button>
        ) : null}
        <button
          className="button secondary"
          disabled={checking || !!busy}
          onClick={discard ? downloadCurrentScene : saveCurrentScene}
        >
          {!scene || discard ? <ArrowDownToLine size={14} /> : null}
          {discard ? 'Download scene copy' : 'Save current scene'}
        </button>
        {discard ? (
          <button
            className="button primary"
            disabled={!!busy}
            onClick={() => {
              if (useEditor.getState().sceneEpoch === discard.epoch) replace(discard.target);
              else onClose();
            }}
          >
            {scene ? 'Discard and open scene' : 'Discard and start new'}
          </button>
        ) : scene ? (
          <button
            className="button primary"
            disabled={checking}
            onClick={() => void requestReplace(scene)}
          >
            Open scene
            <ArrowRight size={14} />
          </button>
        ) : null}
      </div>
    </Modal>
  );
}

export function Dialogs({ importFiles }: { importFiles: File[] }) {
  const modal = useEditor((s) => s.modal);
  if (modal === 'export') return <ExportDialog />;
  if (modal === 'import') return <ImportDialog initialFiles={importFiles} />;
  if (modal === 'merge') return <MergeDialog />;
  if (modal === 'cutModel') return <CutModelDialog />;
  if (modal === 'mesh') return <MeshProcessingDialog />;
  if (modal === 'help') return <HelpDialog />;
  if (modal === 'new')
    return <ReplaceSceneDialog onClose={() => useEditor.getState().setModal(null)} />;
  if (modal === 'rename') return <RenameDialog />;
  return null;
}
