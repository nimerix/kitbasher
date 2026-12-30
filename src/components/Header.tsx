import { useCallback, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  Box,
  BoxSelect,
  Check,
  ChevronDown,
  CircleHelp,
  ClipboardPaste,
  Cloud,
  Copy,
  FilePlus2,
  FolderOpen,
  Grid2X2,
  Group,
  Import,
  Link2,
  Maximize,
  Pencil,
  Radius,
  Redo2,
  Save,
  ScanEye,
  Scissors,
  Settings2,
  SunMedium,
  Undo2,
  Ungroup,
  X,
} from 'lucide-react';
import { site } from '../site/identity';
import { partColorModes } from '../core/appearance';
import {
  downloadCurrentScene,
  editorCommands,
  executeEditorCommand,
  undoAvailable,
  redoAvailable,
  type CommandId,
} from '../core/commands';
import { useDrive } from '../core/drive-sync';
import { usePreferences, useShortcut, withShortcut } from '../core/preferences';
import { liveSession, useEditor } from '../core/store';
import { ActivityCenter } from './ActivityCenter';
import { DriveButton } from './GoogleDrive';
import { WhatsNew } from './WhatsNew';
import { IconButton, Logo, useDismiss } from './ui';

export function Header({ openScene }: { openScene: () => void }) {
  const name = useEditor((s) => s.scene.name),
    driveFile = useEditor((s) => s.driveFile);
  const driveSavedRevision = useDrive((s) => s.savedRevision);
  const unsaved = useEditor(
    (s) => s.revision !== (s.driveFile ? driveSavedRevision : s.savedRevision),
  );
  const undoable = useEditor(undoAvailable),
    redoable = useEditor(redoAvailable);
  const undoKey = useShortcut('undo'),
    redoKey = useShortcut('redo');
  useEditor((state) => state.selected);
  useEditor((state) => state.scene.parts);
  useEditor((state) => state.isolated);
  useEditor((state) => state.view.isolation);
  useEditor((state) => state.clipboard);
  const busy = useEditor((state) => !!state.busy);
  useEditor((state) => state.paintHistory);
  usePreferences((state) => state.keybindings);
  const partColors = useEditor((state) => state.view.partColors);

  const [menu, setMenu] = useState<string | null>(null),
    [editing, setEditing] = useState(false),
    [draft, setDraft] = useState(name);
  const menus = useRef<HTMLElement>(null);
  const cancelRename = useRef(false);
  const closeMenu = useCallback(() => {
    const trigger = menus.current?.querySelector<HTMLButtonElement>('.app-menu > button.active');
    if (trigger?.parentElement?.contains(document.activeElement)) {
      const compact = menus.current?.querySelector<HTMLButtonElement>('.compact-menu');
      (compact?.offsetWidth ? compact : trigger).focus();
    }
    setMenu(null);
  }, []);
  useDismiss(menus, !!menu, closeMenu);
  const act = (action: () => void) => {
    action();
    setMenu(null);
  };
  const save = () => executeEditorCommand('save');
  const commands = editorCommands({ openScene });
  const rename = () => {
    setDraft(name);
    setEditing(true);
    setMenu(null);
  };
  const commandItem = (id: CommandId, Icon: typeof Copy) => (
    <button
      disabled={!commands[id].enabled}
      onClick={() => act(() => executeEditorCommand(id, { openScene }))}
    >
      <Icon size={14} />
      {commands[id].label}
      {commands[id].shortcut ? <kbd>{commands[id].shortcut}</kbd> : null}
    </button>
  );
  return (
    <header className="topbar">
      <div className="brand">
        <Logo /> {site.name}
      </div>
      <div className="header-divider" />
      <nav
        className="app-menus"
        aria-label="Editor menus"
        ref={menus}
        onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
            closeMenu();
        }}
      >
        <button
          className="compact-menu"
          aria-label="Editor menus"
          aria-expanded={!!menu}
          onClick={() => setMenu(menu ? null : 'File')}
        >
          <Logo small />
          <ChevronDown size={13} />
        </button>
        <div className="menu-list">
          {['File', 'Edit', 'View'].map((label) => (
            <div key={label} className="app-menu">
              <button
                className={menu === label ? 'active' : ''}
                aria-expanded={menu === label}
                onClick={() => setMenu(menu === label ? null : label)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    const trigger = event.currentTarget;
                    setMenu(label);
                    requestAnimationFrame(() =>
                      trigger.parentElement
                        ?.querySelector<HTMLButtonElement>('.dropdown-menu button:enabled')
                        ?.focus(),
                    );
                  }
                }}
              >
                {label}
              </button>
              {menu === label ? (
                <div
                  className="dropdown-menu"
                  onKeyDown={(event) => {
                    const buttons = Array.from(
                      event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'),
                    );
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                      event.preventDefault();
                      const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
                      buttons[
                        (i + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
                      ]?.focus();
                    }
                  }}
                >
                  {label === 'File' ? (
                    <>
                      {commandItem('new', FilePlus2)}
                      {commandItem('open', FolderOpen)}
                      {commandItem('import', Import)}
                      <hr />
                      <button onClick={rename}>
                        <Pencil size={14} />
                        Rename assembly
                      </button>
                      {commandItem('save', Save)}
                      {driveFile ? (
                        <button onClick={() => act(() => void downloadCurrentScene())}>
                          <ArrowDownToLine size={14} />
                          Download scene copy
                        </button>
                      ) : null}
                      {!liveSession ? (
                        <button
                          disabled={busy}
                          onClick={() => act(() => useDrive.setState({ dialogOpen: true }))}
                        >
                          <Cloud size={14} />
                          Google Drive…
                        </button>
                      ) : null}
                      {commandItem('export', ArrowDownToLine)}
                      <hr />
                      {commandItem('preferences', Settings2)}
                      {commandItem('help', CircleHelp)}
                    </>
                  ) : label === 'Edit' ? (
                    <>
                      {commandItem('undo', Undo2)}
                      {commandItem('redo', Redo2)}
                      <hr />
                      {commandItem('cut', Scissors)}
                      {commandItem('copy', Copy)}
                      {commandItem('paste', ClipboardPaste)}
                      {commandItem('duplicate', Copy)}
                      {commandItem('group', Group)}
                      {commandItem('ungroup', Ungroup)}
                      <hr />
                      {commandItem('rename', Pencil)}
                      {commandItem('delete', X)}
                      <hr />
                      {commandItem('selectAll', BoxSelect)}
                      {commandItem('deselect', X)}
                    </>
                  ) : (
                    <>
                      <button
                        onClick={() => act(() => useEditor.getState().focus(undefined, true))}
                      >
                        <Maximize size={14} />
                        Frame all
                      </button>
                      <button
                        onClick={() =>
                          act(() =>
                            useEditor.getState().setView({ grid: !useEditor.getState().view.grid }),
                          )
                        }
                      >
                        <Grid2X2 size={14} />
                        Toggle grid
                      </button>
                      <button
                        onClick={() =>
                          act(() =>
                            useEditor
                              .getState()
                              .setView({ joints: !useEditor.getState().view.joints }),
                          )
                        }
                      >
                        <Link2 size={14} />
                        Show joints
                      </button>
                      <button
                        onClick={() =>
                          act(() =>
                            useEditor
                              .getState()
                              .setView({ wireframe: !useEditor.getState().view.wireframe }),
                          )
                        }
                      >
                        <Box size={14} />
                        Wireframe
                      </button>
                      <hr />
                      <span className="dropdown-label" aria-hidden="true">
                        Part colors
                      </span>
                      {partColorModes.map((mode) => (
                        <button
                          key={mode.id}
                          aria-label={`${mode.label} part colors`}
                          aria-pressed={partColors === mode.id}
                          title={mode.description}
                          onClick={() =>
                            act(() => useEditor.getState().setView({ partColors: mode.id }))
                          }
                        >
                          {partColors === mode.id ? (
                            <Check size={14} className="dropdown-check" />
                          ) : (
                            <span className="dropdown-check" />
                          )}
                          {mode.label}
                        </button>
                      ))}
                      <button
                        onClick={() => act(() => useEditor.getState().setLightingPanel(true))}
                      >
                        <SunMedium size={14} />
                        Lighting…
                      </button>
                      <hr />
                      {commandItem('isolate', ScanEye)}
                      {commandItem('isolateNearby', Radius)}
                    </>
                  )}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      </nav>
      <div className="header-divider history-divider" />
      <div className="history-tools">
        <IconButton
          label={withShortcut('Undo', undoKey)}
          disabled={!undoable}
          onClick={() => executeEditorCommand('undo')}
        >
          <Undo2 size={15} />
        </IconButton>
        <IconButton
          label={withShortcut('Redo', redoKey)}
          disabled={!redoable}
          onClick={() => executeEditorCommand('redo')}
        >
          <Redo2 size={15} />
        </IconButton>
      </div>

      <div className="document-title">
        {editing ? (
          <input
            autoFocus
            onFocus={(event) => event.currentTarget.select()}
            value={draft}
            aria-label="Assembly name"
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => {
              if (!cancelRename.current) useEditor.getState().renameScene(draft);
              cancelRename.current = false;
              setEditing(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') cancelRename.current = true;
              if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
            }}
          />
        ) : (
          <button title="Rename assembly" onClick={rename}>
            <span>{name}</span>
            {unsaved ? (
              <span
                className="unsaved-dot"
                title={driveFile ? 'Changes not yet saved to Drive' : 'Changes since file download'}
              />
            ) : null}
            <Pencil size={12} />
          </button>
        )}
      </div>
      <div className="header-actions">
        <ActivityCenter />
        <WhatsNew />
        <div className="header-divider" />
        <DriveButton disabled={busy} />
        {!driveFile ? (
          <button
            className="button secondary save-button"
            title="Save scene"
            aria-label="Save scene"
            onClick={save}
          >
            <Save size={16} />
            <span>Save</span>
          </button>
        ) : null}
        <button
          className="button primary export-button"
          aria-label="Export"
          title="Export assembly"
          onClick={() => useEditor.getState().setModal('export')}
        >
          <ArrowDownToLine size={15} />
          <span>Export</span>
        </button>
      </div>
    </header>
  );
}
