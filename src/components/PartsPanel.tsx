import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent, ReactElement } from 'react';
import {
  Upload,
  Boxes,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Eye,
  EyeOff,
  Group,
  Link2,
  LockKeyhole,
  ListFilter,
  ListChecks,
  ScanEye,
  Search,
  Trash2,
  UnlockKeyhole,
  X,
} from 'lucide-react';
import { useEditor } from '../core/store';
import { useAssembly } from '../hooks/useAssembly';
import { referencePlanes } from '../core/references';
import { triangleCount } from '../core/geometry';
import { partIds, partTree, selectionRange, treeOrder } from '../core/part-tree';
import type { PartFilter, PartTreeEntry } from '../core/part-tree';
import type { Part } from '../core/types';
import { distinctColors, swatchBackground, swatchColors } from '../core/appearance';
import { PartPreview, previewLimit } from './PartPreview';
import { useShortcut } from '../core/preferences';
import { IconButton } from './ui';
import { ConstraintList } from './ConstraintList';

// The same icons can stay mounted when selection changes hundreds of rows.
const icons = {
  show: <Eye size={14} />,
  hide: <EyeOff size={14} />,
  locked: <LockKeyhole size={13} />,
  unlocked: <UnlockKeyhole size={13} />,
  joint: <Link2 className="part-joint-icon" size={11} />,
  isolated: <ScanEye className="part-isolated-icon" size={11} aria-label="Isolated" />,
};

// Keep row text and every button in the DOM for search and keyboard
// navigation. Only build the icons and thumbnail observers near the scroll
// position. Keep them once visited so scrolling back costs no extra work.
type Row = (decorate: boolean) => ReactElement;
const batchSize = 24;
type RowBatch = { items: Row[]; initial: boolean; primary: boolean };
function PartRows({ items, initial, primary }: RowBatch) {
  const ref = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(initial);
  useEffect(() => {
    if (ready) return;
    const group = ref.current!;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setReady(true);
      },
      { root: group.parentElement, rootMargin: '720px 0px' },
    );
    observer.observe(group);
    return () => observer.disconnect();
  }, [ready]);
  return (
    <div
      ref={ref}
      className={primary ? 'part-rows has-primary' : 'part-rows'}
      onFocusCapture={ready ? undefined : () => setReady(true)}
      style={{ '--rows': items.length } as CSSProperties}
    >
      {items.map((render) => render(ready))}
    </div>
  );
}

type PanelProps = { shown: boolean; onClose: () => void };
export function PartsPanel(props: PanelProps) {
  return <PartBrowser scene={useAssembly()} {...props} />;
}

// A pose change doesn't affect a row or its local-space thumbnail. Only
// compare values displayed here. Clicks read the current scene from the store.
function sameRow(a: Part, b: Part) {
  return (
    a === b ||
    (a.id === b.id &&
      a.name === b.name &&
      a.groupId === b.groupId &&
      a.visible === b.visible &&
      a.locked === b.locked &&
      a.geometry === b.geometry &&
      a.color === b.color &&
      a.displayColor === b.displayColor)
  );
}

type BrowserProps = PanelProps & { scene: ReturnType<typeof useAssembly> };
function unchanged(a: BrowserProps, b: BrowserProps) {
  const { scene: before } = a,
    { scene: after } = b;
  return (
    a.shown === b.shown &&
    a.onClose === b.onClose &&
    before.name === after.name &&
    before.groups === after.groups &&
    before.joints === after.joints &&
    before.constraints === after.constraints &&
    before.parts.length === after.parts.length &&
    before.parts.every((p, i) => sameRow(p, after.parts[i]))
  );
}

const PartBrowser = memo(function PartBrowser({ scene, shown, onClose }: BrowserProps) {
  const selected = useEditor((s) => s.selected),
    chosen = partIds(selected),
    isolated = useEditor((s) => (s.isolated ? partIds(s.isolated) : null)),
    view = useEditor((s) => s.view);
  const select = useEditor((s) => s.select),
    patchParts = useEditor((s) => s.patchParts),
    setView = useEditor((s) => s.setView);
  const [tab, setTab] = useState<'parts' | 'joints' | 'constraints'>('parts'),
    [query, setQuery] = useState(''),
    [expanded, setExpanded] = useState(true);
  const [filter, setFilter] = useState<PartFilter>('all');
  const searchKey = useShortcut('search');
  const search = useRef<HTMLInputElement>(null);
  const primaryRow = useRef<HTMLButtonElement>(null);
  const filtered = !!query || filter !== 'all';
  const tree = useMemo(() => partTree(scene, query, filter), [scene, query, filter]);
  const order = useMemo(() => treeOrder(tree), [tree]);
  const linked = useMemo(() => new Set(scene.joints.map((j) => j.childId)), [scene.joints]);
  const names = useMemo(
    () => (tab === 'joints' ? new Map(scene.parts.map((p) => [p.id, p.name])) : null),
    [tab, scene.parts],
  );
  const matchingJoints = scene.joints.filter((joint) =>
    joint.name.toLowerCase().includes(query.toLowerCase()),
  );
  const clearSearch = () => {
    setQuery('');
    search.current?.focus();
  };
  useEffect(() => {
    if (shown && tab === 'parts' && selected.length === 1)
      primaryRow.current?.scrollIntoView({ block: 'nearest' });
  }, [selected, tab, shown]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set()),
    [renaming, setRenaming] = useState<string | null>(null);
  const cancelRename = useRef(false);
  // Where Shift+click ranges from: the last part clicked here, or else the last one selected.
  const anchor = useRef<string | null>(null);
  const matches = filtered ? partIds(order) : null;
  const outside = matches ? selected.filter((id) => !matches.has(id)).length : 0;
  const folded =
    !expanded ||
    (collapsed.size > 0 &&
      scene.parts.some(
        (part) => part.groupId && collapsed.has(part.groupId) && chosen.has(part.id),
      ));
  const selectMatches = () => {
    if (!order.length) return;
    anchor.current = order[0];
    useEditor.getState().selectParts(order);
  };
  const revealSelection = () => {
    setQuery('');
    setFilter('all');
    setExpanded(true);
    const remaining = new Set(collapsed);
    for (const part of scene.parts) {
      if (part.groupId && chosen.has(part.id)) remaining.delete(part.groupId);
    }
    setCollapsed(remaining);
    // Wait for the selected row to mount. Revealing only changes the list.
    requestAnimationFrame(() => primaryRow.current?.focus());
  };
  /** Clicks a part, or a group with these parts. */
  const choose = (event: MouseEvent, ids: string[]) => {
    const state = useEditor.getState();
    if (event.shiftKey) {
      const from =
        anchor.current && state.selected.includes(anchor.current)
          ? anchor.current
          : state.selected.at(-1);
      anchor.current = from ?? ids[0];
      state.selectParts(selectionRange(order, from, ids));
      return;
    }
    anchor.current = ids[0];
    if (event.metaKey || event.ctrlKey) state.select(ids[0], true, ids.length > 1);
    else state.selectParts(ids);
  };
  const distinct = useMemo(
    () => (view.partColors === 'distinct' ? distinctColors(scene.parts) : undefined),
    [view.partColors, scene.parts],
  );
  const triangles = scene.parts.reduce((sum, p) => sum + triangleCount(p.geometry), 0);
  const partRow = (part: Part, inGroup: boolean, decorate: boolean) => {
    // On a row of a larger selection, the eye shows or hides the selection.
    const selectedRow = selected.length > 1 && chosen.has(part.id);
    return (
      <div
        key={`part:${part.id}`}
        data-part-id={part.id}
        className={`part-row ${inGroup ? 'in-group' : ''} ${chosen.has(part.id) ? 'selected' : ''} ${!part.visible ? 'muted' : ''} ${isolated && !isolated.has(part.id) ? 'outside-isolation' : ''}`}
      >
        <button
          className="part-select"
          ref={selected[0] === part.id ? primaryRow : undefined}
          aria-pressed={chosen.has(part.id)}
          onClick={(e) => choose(e, [part.id])}
          onDoubleClick={() => useEditor.getState().focus()}
          title={part.name}
        >
          <span className="tree-branch" />
          {decorate ? (
            <PartPreview part={part} mode={view.partColors} distinct={distinct?.get(part.id)} />
          ) : (
            <span className="part-preview" aria-hidden="true" />
          )}
          {part.displayColor ||
          view.partColors === 'distinct' ||
          triangleCount(part.geometry) > previewLimit ? (
            <span
              className="part-swatch"
              aria-hidden="true"
              style={{
                background: swatchBackground(
                  swatchColors(part, view.partColors, distinct?.get(part.id)),
                ),
              }}
            />
          ) : null}
          <span>{part.name}</span>
          {linked.has(part.id) ? icons.joint : null}
          {isolated?.has(part.id) ? icons.isolated : null}
        </button>
        <div className="part-actions">
          <button
            title={
              selectedRow
                ? `${part.visible ? 'Hide' : 'Show'} ${selected.length} selected parts`
                : part.visible
                  ? 'Hide part'
                  : 'Show part'
            }
            aria-label={`${part.visible ? 'Hide' : 'Show'} ${part.name}${selectedRow ? ` and ${selected.length - 1} more selected` : ''}`}
            onClick={() =>
              patchParts(selectedRow ? selected : [part.id], { visible: !part.visible })
            }
          >
            {decorate && (part.visible ? icons.show : icons.hide)}
          </button>
          <button
            title={part.locked ? 'Unlock part' : 'Lock part'}
            aria-label={`${part.locked ? 'Unlock' : 'Lock'} ${part.name}`}
            className={part.locked ? 'always-visible' : ''}
            onClick={() => patchParts([part.id], { locked: !part.locked })}
          >
            {decorate && (part.locked ? icons.locked : icons.unlocked)}
          </button>
        </div>
      </div>
    );
  };
  const groupRow = ({ group, parts, shown }: Extract<PartTreeEntry, { kind: 'group' }>) => {
    const ids = parts.map((part) => part.id);
    const partial = shown.length !== parts.length;
    const groupLabel = partial ? `all ${parts.length} parts in ${group.name}` : group.name;
    const whole = ids.every((id) => chosen.has(id));
    const open = !collapsed.has(group.id);
    const visible = parts.some((part) => part.visible);
    // Like a part's eye: on a group that is part of a larger selection, it acts on the selection.
    const others = whole ? selected.length - ids.length : 0;
    const rename = (name: string) => {
      if (!cancelRename.current) useEditor.getState().renameGroup(group.id, name);
      cancelRename.current = false;
      setRenaming(null);
    };
    return (
      <div
        key={`group:${group.id}`}
        data-group-id={group.id}
        className={`part-row group-row ${whole ? 'selected' : ''} ${!visible ? 'muted' : ''} ${isolated && !ids.some((id) => isolated.has(id)) ? 'outside-isolation' : ''}`}
        onContextMenu={() => {
          if (!whole) useEditor.getState().selectParts(ids);
        }}
      >
        <span className="tree-branch" />
        <button
          className="group-toggle"
          aria-label={`${open ? 'Collapse' : 'Expand'} ${group.name}`}
          aria-expanded={open}
          onClick={() =>
            setCollapsed((current) => {
              const next = new Set(current);
              if (open) next.add(group.id);
              else next.delete(group.id);
              return next;
            })
          }
        >
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
        {renaming === group.id ? (
          <input
            className="group-name-input"
            aria-label="Group name"
            defaultValue={group.name}
            autoFocus
            onFocus={(e) => e.target.select()}
            onBlur={(e) => rename(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') cancelRename.current = true;
              if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
            }}
          />
        ) : (
          <button
            className="part-select"
            aria-pressed={whole}
            aria-label={partial ? `Select ${groupLabel}` : undefined}
            aria-description={
              partial ? `${shown.length} of ${parts.length} parts match` : undefined
            }
            onClick={(e) => choose(e, ids)}
            onDoubleClick={() => setRenaming(group.id)}
            title={`${partial ? 'Select ' : ''}${groupLabel} · double-click to rename`}
          >
            <Group size={14} />
            <span>{group.name}</span>
            <span className="tree-count">
              {partial ? `${shown.length} of ${parts.length}` : parts.length}
            </span>
          </button>
        )}
        <div className="part-actions">
          <button
            title={`${visible ? 'Hide' : 'Show'} ${others ? `${selected.length} selected parts` : partial ? groupLabel : 'group'}`}
            aria-label={`${visible ? 'Hide' : 'Show'} ${groupLabel}${others ? ` and ${others} more selected` : ''}`}
            onClick={() => patchParts(others ? selected : ids, { visible: !visible })}
          >
            {visible ? <Eye size={14} /> : <EyeOff size={14} />}
          </button>
        </div>
      </div>
    );
  };
  const rows = () => {
    const items: Row[] = [];
    let primaryIndex = -1;
    const addPart = (part: Part, inGroup: boolean) => {
      if (part.id === selected[0]) primaryIndex = items.length;
      items.push((ready) => partRow(part, inGroup, ready));
    };
    for (const entry of tree) {
      if (entry.kind === 'part') addPart(entry.part, false);
      else {
        items.push(() => groupRow(entry));
        if (!collapsed.has(entry.group.id)) {
          for (const part of entry.shown) addPart(part, true);
        }
      }
    }
    const batches = [];
    for (let i = 0; i < items.length; i += batchSize) {
      batches.push(
        <PartRows
          key={i}
          items={items.slice(i, i + batchSize)}
          initial={i < 2 * batchSize}
          primary={primaryIndex >= i && primaryIndex < i + batchSize}
        />,
      );
    }
    return batches;
  };
  return (
    <aside className="parts-panel" aria-label="Scene parts">
      <div className="panel-tabs">
        {(['parts', 'joints', 'constraints'] as const).map((id) => (
          <button
            key={id}
            className={tab === id ? 'active' : ''}
            aria-pressed={tab === id}
            onClick={() => {
              if (tab !== id) {
                setTab(id);
                setQuery('');
              }
            }}
          >
            {id === 'parts' ? 'Parts' : id === 'joints' ? 'Joints' : 'Constraints'}
            <span>{scene[id]?.length ?? 0}</span>
          </button>
        ))}
        <IconButton
          label="Close parts panel"
          className="mobile-panel-close icon-button"
          onClick={onClose}
        >
          <X size={16} />
        </IconButton>
      </div>
      <div className="parts-search">
        <div>
          <Search size={15} />
          <input
            ref={search}
            aria-label="Search parts"
            placeholder={`Search ${tab}`}
            value={query}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Escape') clearSearch();
              if (event.key === 'Enter' && tab === 'parts') {
                event.preventDefault();
                if (order.length) {
                  if (event.shiftKey) selectMatches();
                  else select(order[0]);
                  search.current?.select();
                }
              }
            }}
            onChange={(event) => {
              setQuery(event.target.value);
              setExpanded(true);
              setCollapsed(new Set());
            }}
          />
          {query ? (
            <IconButton label="Clear search" onClick={clearSearch}>
              <X size={14} />
            </IconButton>
          ) : searchKey ? (
            <kbd>{searchKey}</kbd>
          ) : null}
        </div>
        {tab === 'parts' ? (
          <label className={`part-filter ${filter === 'all' ? '' : 'active'}`} title="Filter parts">
            <ListFilter size={17} />
            <select
              aria-label="Filter parts"
              value={filter}
              onChange={(event) => {
                setFilter(event.target.value as PartFilter);
                setExpanded(true);
                setCollapsed(new Set());
              }}
            >
              <option value="all">All parts</option>
              <option value="visible">Visible</option>
              <option value="hidden">Hidden</option>
              <option value="locked">Locked</option>
              <option value="unlocked">Unlocked</option>
            </select>
          </label>
        ) : null}
      </div>
      {tab === 'parts' && filtered ? (
        <div className="part-results">
          <button
            className="select-matches"
            title="Replace selection with matching parts (Shift+Enter in search)"
            aria-keyshortcuts="Shift+Enter"
            disabled={!order.length}
            onClick={selectMatches}
          >
            <ListChecks size={14} />
            Select {order.length} {order.length === 1 ? 'match' : 'matches'}
          </button>
          {filter !== 'all' ? (
            <button className="filter-clear" onClick={() => setFilter('all')}>
              {filter} parts <X size={12} />
            </button>
          ) : (
            <kbd>Shift+Enter</kbd>
          )}
        </div>
      ) : null}
      {tab === 'parts' && (filtered || (selected.length > 0 && folded)) ? (
        <div className="part-results">
          <span role="status">
            {outside ? `${outside} selected outside results` : `${selected.length} selected`}
          </span>
          <button
            className="reveal-selection"
            disabled={!selected.length}
            title="Clear filters and focus the first selected part"
            onClick={revealSelection}
          >
            Reveal selection
          </button>
        </div>
      ) : null}
      <div className="part-tree">
        {tab === 'parts' ? (
          <>
            <button
              className="tree-folder"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <Boxes size={16} />
              <span>{scene.name}</span>
            </button>
            {expanded ? rows() : null}
            {!tree.length ? (
              <div className="panel-empty">
                {scene.parts.length ? 'No matching parts' : 'No parts yet'}
              </div>
            ) : null}
          </>
        ) : tab === 'constraints' ? (
          <ConstraintList query={query} />
        ) : (
          <div className="joint-list">
            {matchingJoints.map((joint) => (
              <div
                className={`joint-tree-row ${chosen.has(joint.childId) ? 'active' : ''}`}
                key={joint.id}
              >
                <button onClick={() => select(joint.childId)}>
                  <CircleDot size={16} />
                  <span>
                    <strong>{joint.name}</strong>
                    <small>
                      {names?.get(joint.parentId)} → {names?.get(joint.childId)}
                      {joint.keepConnected === false ? ' · paused' : ''}
                    </small>
                  </span>
                </button>
                <IconButton
                  label={`Remove ${joint.name}`}
                  onClick={() => useEditor.getState().removeJoint(joint.id)}
                >
                  <Trash2 size={13} />
                </IconButton>
              </div>
            ))}
            {scene.joints.length && !matchingJoints.length ? (
              <div className="panel-empty">No matching joints</div>
            ) : null}
            {!scene.joints.length ? (
              <div className="panel-empty">
                <Link2 size={23} />
                <p>No joints yet</p>
                <span>Pick two surface points to connect your parts.</span>
                <button
                  className="button secondary"
                  onClick={() => useEditor.getState().setTool('joint')}
                >
                  Create a joint
                </button>
              </div>
            ) : null}
          </div>
        )}
      </div>
      <details className="reference-planes" open>
        <summary>
          <ChevronDown size={14} />
          Reference planes
        </summary>
        <div className="plane-buttons">
          {referencePlanes.map((plane, i) => (
            <button
              title={plane.name}
              aria-label={plane.name}
              aria-pressed={view.planes.includes(plane.id)}
              key={plane.id}
              className={`plane-row ${view.planes.includes(plane.id) ? 'active' : ''}`}
              onClick={() =>
                setView({
                  planes: view.planes.includes(plane.id)
                    ? view.planes.filter((id) => id !== plane.id)
                    : [...view.planes, plane.id],
                })
              }
            >
              <span className={`plane-symbol plane-${i}`} />
              <span>{plane.name.split(' · ')[1]}</span>
            </button>
          ))}
        </div>
      </details>
      <button className="import-zone" onClick={() => useEditor.getState().setModal('import')}>
        <Upload size={18} />
        <span>
          Import models<small>Drop files here or browse</small>
        </span>
      </button>
      <div className="scene-summary">
        <Boxes size={13} />
        <span>{scene.parts.length} parts</span>
        <span className="summary-dot" />
        <span>
          {new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(
            triangles,
          )}{' '}
          triangles
        </span>
      </div>
    </aside>
  );
}, unchanged);
