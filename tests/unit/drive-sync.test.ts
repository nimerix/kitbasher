import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DriveAutosave, driveAutosave, openDriveScene, useDrive } from '../../src/core/drive-sync';
import { DriveError } from '../../src/core/google-auth';
import { useEditor } from '../../src/core/store';
import { googleDrive, type DriveFile } from '../../src/core/google-drive';
import { useActivity } from '../../src/core/activity';
import { createSample } from '../../src/core/sample';

const file = { id: 'cloud-1', name: 'Assembly.kitbash', version: '2' };
const save = vi.fn();
const rename = vi.fn();
const md5Checksum = 'a'.repeat(32);
let sync: DriveAutosave;
let stop: () => void;
const edit = (name: string) => useEditor.getState().renameScene(name);
const bound = () => useEditor.setState({ driveFile: { id: file.id, version: '1' } });
const deferred = () => {
  let resolve!: (file: DriveFile) => void;
  const promise = new Promise<DriveFile>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('navigator', { onLine: true });
  save.mockReset().mockResolvedValue(file);
  rename.mockReset().mockImplementation(async (name: string) => ({
    ...file,
    name: `${name}.kitbash`,
    version: '3',
    md5Checksum,
  }));
  useActivity.setState({ tasks: [], notifications: [] });
  useEditor.getState().setScene({ name: 'Assembly', parts: [], joints: [] });
  useDrive.setState({
    connected: true,
    status: 'idle',
    savedRevision: -1,
    message: null,
    dialogOpen: false,
    openingScene: false,
    conflict: null,
  });
  sync = new DriveAutosave({ save, rename });
  stop = sync.start();
});
afterEach(() => {
  stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Opening a Drive scene', () => {
  it('finishes a pending save without pausing autosave when the open was cancelled', async () => {
    const upload = deferred();
    vi.spyOn(driveAutosave, 'flush').mockImplementation(async () => {
      await upload.promise;
      return true;
    });
    const pause = vi.spyOn(driveAutosave, 'whilePaused');
    const open = vi.spyOn(googleDrive, 'open');
    const controller = new AbortController();
    const pending = openDriveScene(file.id, false, controller.signal);
    controller.abort();
    upload.resolve(file);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(pause).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('checks for cancellation again after waiting for the Drive writer', async () => {
    const controller = new AbortController();
    const open = vi.spyOn(googleDrive, 'open');
    const pending = openDriveScene(file.id, true, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(open).not.toHaveBeenCalled();
    expect(useEditor.getState().busy).toBeNull();
  });

  it('does not start a download if the confirmed local revision changed while waiting', async () => {
    const open = vi.spyOn(googleDrive, 'open').mockResolvedValue({
      scene: { name: 'Remote', parts: [], joints: [] },
      file,
    });
    const pending = openDriveScene(file.id, true);
    edit('More local edits');
    await expect(pending).rejects.toThrow('workbench changed');
    expect(open).not.toHaveBeenCalled();
    expect(useEditor.getState().scene.name).toBe('More local edits');
  });

  it.each(['dismiss', 'unbind', 'edit'])(
    'ignores a download that completes after %s even when the client ignores cancellation',
    async (action) => {
      bound();
      const download = deferred();
      const controller = new AbortController();
      let started!: () => void;
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      const open = vi.spyOn(googleDrive, 'open').mockImplementation(async () => {
        started();
        return { scene: { name: 'Remote', parts: [], joints: [] }, file: await download.promise };
      });
      const pending = openDriveScene(file.id, true, controller.signal);
      await ready;
      expect(useDrive.getState().openingScene).toBe(true);
      expect(useEditor.getState().busy).toBeTruthy();
      expect(open).toHaveBeenCalledWith(file.id, controller.signal);
      if (action === 'unbind') useEditor.setState({ driveFile: null });
      if (action === 'edit') edit('Keep this revision');
      const { scene, sceneEpoch, driveFile } = useEditor.getState();
      if (action === 'dismiss') {
        controller.abort();
        const cancelled = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        await vi.advanceTimersByTimeAsync(0);
        const busy = useEditor.getState().busy;
        download.resolve(file);
        await cancelled;
        expect(busy).toBeNull();
      } else {
        download.resolve(file);
        await expect(pending).rejects.toThrow('workbench changed');
      }
      expect(useEditor.getState()).toMatchObject({ scene, sceneEpoch, driveFile, busy: null });
      expect(useDrive.getState().openingScene).toBe(false);
    },
  );
});

describe('Drive autosave coordination', () => {
  it('saves committed poses during free placement and uploads the preview only after confirmation', async () => {
    useEditor.getState().setScene(createSample());
    useEditor.getState().select('torso');
    useEditor.getState().setView({ clip: { enabled: false, overlap: 0.1 } });
    bound();
    const initialY = useEditor.getState().scene.parts.find((p) => p.id === 'torso')!.position[1];
    useEditor.getState().beginFreeTransform('translate');
    useEditor
      .getState()
      .previewFreeTransform([{ id: 'torso', patch: { position: [0, initialY + 10, 0] } }]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(
      save.mock.calls[0][0].parts.find((p: { id: string }) => p.id === 'torso').position[1],
    ).toBe(initialY);
    useEditor.getState().finishFreeTransform(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(1);
    useEditor.getState().beginFreeTransform('translate');
    useEditor
      .getState()
      .previewFreeTransform([{ id: 'torso', patch: { position: [0, initialY + 20, 0] } }]);
    useEditor.getState().finishFreeTransform(true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(save).toHaveBeenCalledTimes(2);
    expect(
      save.mock.calls[1][0].parts.find((p: { id: string }) => p.id === 'torso').position[1],
    ).toBe(initialY + 20);
  });

  it('coalesces rapid edits and saves only the newest revision', async () => {
    bound();
    edit('First');
    await vi.advanceTimersByTimeAsync(800);
    edit('Latest');
    await vi.advanceTimersByTimeAsync(1500);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].name).toBe('Latest');
    expect(useDrive.getState().savedRevision).toBe(useEditor.getState().revision);
    expect(useEditor.getState().driveFile).toEqual({ id: file.id, version: '2' });
  });

  it('makes progress during continuous editing instead of postponing forever', async () => {
    bound();
    for (let i = 0; i < 8; i++) {
      edit(`Edit ${i}`);
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('serializes uploads and does not mark newer edits as saved by an older acknowledgement', async () => {
    const first = deferred();
    save.mockReturnValueOnce(first.promise);
    bound();
    await vi.advanceTimersByTimeAsync(1500);
    const firstRevision = useEditor.getState().revision;
    edit('During upload');
    await vi.advanceTimersByTimeAsync(4000);
    expect(save).toHaveBeenCalledTimes(1);
    first.resolve(file);
    await vi.advanceTimersByTimeAsync(0);
    expect(useDrive.getState().savedRevision).toBe(firstRevision);
    expect(useDrive.getState().status).toBe('pending');
    await vi.advanceTimersByTimeAsync(1500);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0].name).toBe('During upload');
    expect(save.mock.calls[1][1].version).toBe('2');
    expect(useDrive.getState().savedRevision).toBe(useEditor.getState().revision);
  });

  it('aborts an old scene and ignores its late acknowledgement after replacement', async () => {
    const old = deferred();
    save.mockReturnValueOnce(old.promise);
    bound();
    await vi.advanceTimersByTimeAsync(1500);
    useEditor.getState().setScene({ name: 'New scene', parts: [], joints: [] });
    expect((save.mock.calls[0][2] as AbortSignal).aborted).toBe(true);
    old.resolve(file);
    await vi.advanceTimersByTimeAsync(10000);
    expect(useEditor.getState().driveFile).toBeNull();
    expect(useDrive.getState().status).toBe('idle');
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('keeps edits pending offline and sends the latest state when the connection returns', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    bound();
    edit('Offline change');
    await vi.advanceTimersByTimeAsync(10000);
    expect(useDrive.getState().status).toBe('offline');
    expect(save).not.toHaveBeenCalled();
    vi.stubGlobal('navigator', { onLine: true });
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(save.mock.calls[0][0].name).toBe('Offline change');
    expect(useDrive.getState().status).toBe('saved');
  });

  it('retries transient failures with the same upload identity and latest scene', async () => {
    save.mockRejectedValueOnce(new DriveError('Network', 'retryable'));
    bound();
    await vi.advanceTimersByTimeAsync(1500);
    const pendingId = save.mock.calls[0][1].pendingWriteId;
    edit('Edited while retrying');
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][1].pendingWriteId).toBe(pendingId);
    expect(save.mock.calls[1][0].name).toBe('Edited while retrying');
    expect(useDrive.getState().status).toBe('saved');
  });

  it('reuses the first upload ID on retry and gives a rename a fresh ID without crypto.randomUUID', async () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    save
      .mockRejectedValueOnce(new DriveError('Network', 'retryable'))
      .mockResolvedValueOnce({ ...file, md5Checksum });
    useEditor.setState({ driveFile: { id: file.id, version: null } });
    await vi.advanceTimersByTimeAsync(1500);
    const uploadId = useEditor.getState().driveFile?.pendingWriteId;
    expect(uploadId).toBeTruthy();
    expect(save.mock.calls[0][1]).toEqual({ id: file.id, version: null, pendingWriteId: uploadId });
    await vi.advanceTimersByTimeAsync(2000);
    expect(save.mock.calls[1][1].pendingWriteId).toBe(uploadId);
    expect(useEditor.getState().driveFile).toEqual({ id: file.id, version: '2', md5Checksum });

    edit('Renamed');
    await vi.advanceTimersByTimeAsync(1500);
    expect(save).toHaveBeenCalledTimes(2);
    expect(rename).toHaveBeenCalledTimes(1);
    const renameId = rename.mock.calls[0][1].pendingWriteId;
    expect(renameId).toBeTruthy();
    expect(renameId).not.toBe(uploadId);
    expect(useEditor.getState().driveFile).toEqual({ id: file.id, version: '3', md5Checksum });
    expect(useDrive.getState()).toMatchObject({
      status: 'saved',
      savedRevision: useEditor.getState().revision,
    });
  });

  it('keeps an active retry and its acknowledgement when a discard and open is cancelled', async () => {
    const retry = deferred();
    save
      .mockRejectedValueOnce(new DriveError('Network', 'retryable'))
      .mockReturnValueOnce(retry.promise);
    bound();
    expect(await sync.flush()).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(2);
    const writer = save.mock.calls[1][2] as AbortSignal;
    const read = vi.fn(async () => {
      throw new DOMException('Cancelled', 'AbortError');
    });
    const opening = sync.whilePaused(read);
    expect(read).not.toHaveBeenCalled();
    retry.resolve(file);
    await expect(opening).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(30000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(writer.aborted).toBe(false);
    expect(useDrive.getState().savedRevision).toBe(useEditor.getState().revision);
    expect(useEditor.getState().driveFile).toEqual({ id: file.id, version: '2' });
  });

  it('lets a fresh save and open wait for the same writer after dismissal', async () => {
    const upload = deferred();
    save.mockReturnValueOnce(upload.promise);
    bound();
    await vi.advanceTimersByTimeAsync(1500);
    const writer = save.mock.calls[0][2] as AbortSignal;
    vi.spyOn(driveAutosave, 'whilePaused').mockImplementation(sync.whilePaused.bind(sync));
    const read = vi.spyOn(googleDrive, 'open');
    const controller = new AbortController();
    const dismissed = openDriveScene('other-file', true, controller.signal);
    controller.abort();
    const cancelled = expect(dismissed).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(0);
    // Neither action should get "busy" or prompt to discard while the writer is still saving.
    const manualSave = sync.flush();
    const retry = vi.fn(async () => true);
    const next = sync.whilePaused(retry);
    const resumed = Promise.allSettled([manualSave, next]);
    expect(retry).not.toHaveBeenCalled();
    upload.resolve(file);
    await cancelled;
    expect(await resumed).toEqual([
      { status: 'fulfilled', value: true },
      { status: 'fulfilled', value: true },
    ]);
    expect(read).not.toHaveBeenCalled();
    expect(writer.aborted).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('waits for explicit reconnect after authorization expires', async () => {
    save.mockRejectedValueOnce(new DriveError('Reconnect', 'auth'));
    bound();
    await vi.advanceTimersByTimeAsync(1500);
    edit('Still editing');
    await vi.advanceTimersByTimeAsync(60000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(useDrive.getState()).toMatchObject({ status: 'reconnect', connected: false });
    expect(await sync.flush()).toBe(false);
    sync.connected();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('does not postpone retry backoff while the user keeps editing', async () => {
    save.mockRejectedValueOnce(new DriveError('Network', 'retryable'));
    bound();
    await vi.advanceTimersByTimeAsync(1500);
    for (let i = 0; i < 4; i++) {
      edit(`Retry edit ${i}`);
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0].name).toBe('Retry edit 3');
  });

  it('keeps a clean scene saved when reconnecting after a file-list authorization error', async () => {
    bound();
    sync.acceptOpenedScene();
    useDrive.setState({ connected: false, status: 'reconnect' });
    sync.connected();
    await vi.advanceTimersByTimeAsync(10000);
    expect(useDrive.getState().status).toBe('saved');
    expect(save).not.toHaveBeenCalled();
  });

  it('stops on conflicts and refuses scene replacement until resolved', async () => {
    save.mockRejectedValueOnce(new DriveError('Changed elsewhere', 'conflict'));
    bound();
    await vi.advanceTimersByTimeAsync(1500);
    edit('Local changes');
    await vi.advanceTimersByTimeAsync(60000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(useDrive.getState().status).toBe('conflict');
    expect(await sync.flush()).toBe(false);
  });

  it('flushes pending changes immediately and warns on unload only while unsynced', async () => {
    bound();
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(await sync.flush()).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    const savedEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(savedEvent);
    expect(savedEvent.defaultPrevented).toBe(false);
  });

  it('does not rewrite an opened scene until it is edited', async () => {
    bound();
    sync.acceptOpenedScene();
    await vi.advanceTimersByTimeAsync(10000);
    expect(save).not.toHaveBeenCalled();
    edit('Renamed');
    await vi.advanceTimersByTimeAsync(1500);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('renames the Drive file without uploading when only the name changed', async () => {
    save.mockResolvedValueOnce({ ...file, md5Checksum });
    bound();
    await vi.advanceTimersByTimeAsync(1500);
    expect(save).toHaveBeenCalledTimes(1);
    edit('Renamed');
    await vi.advanceTimersByTimeAsync(1500);
    expect(save).toHaveBeenCalledTimes(1);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(rename.mock.calls[0][0]).toBe('Renamed');
    expect(rename.mock.calls[0][1]).toMatchObject({ id: file.id, md5Checksum });
    expect(useDrive.getState()).toMatchObject({
      status: 'saved',
      savedRevision: useEditor.getState().revision,
    });
    expect(useEditor.getState().driveFile).toEqual({ id: file.id, version: '3', md5Checksum });
    edit('Renamed again');
    await vi.advanceTimersByTimeAsync(1500);
    expect(rename).toHaveBeenCalledTimes(2);
    useEditor.getState().setLighting({ ...useEditor.getState().defaultLighting, exposure: 0.5 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0].name).toBe('Renamed again');
  });

  it('renames an opened scene without uploading it', async () => {
    useEditor.setState({ driveFile: { id: file.id, version: '1', md5Checksum } });
    sync.acceptOpenedScene();
    edit('Renamed');
    await vi.advanceTimersByTimeAsync(1500);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });

  it('uploads the whole scene when the bound Drive content is not the one it uploaded', async () => {
    save.mockResolvedValue({ ...file, md5Checksum });
    bound();
    await vi.advanceTimersByTimeAsync(1500);
    // An overwrite after a conflict binds the other version, which needs this scene's content.
    useEditor.setState({ driveFile: { id: file.id, version: '9', md5Checksum: 'b'.repeat(32) } });
    edit('Renamed');
    await vi.advanceTimersByTimeAsync(1500);
    expect(rename).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('shows queued and measured upload progress without routine completion notifications', async () => {
    const upload = deferred();
    save.mockReturnValueOnce(upload.promise);
    bound();
    expect(useActivity.getState().tasks[0].status).toBe('queued');
    await vi.advanceTimersByTimeAsync(1500);
    expect(useActivity.getState().tasks[0]).toMatchObject({ status: 'running', progress: null });
    save.mock.calls[0][3](0.4);
    expect(useActivity.getState().tasks[0]).toMatchObject({ status: 'running', progress: 0.4 });
    upload.resolve(file);
    await vi.advanceTimersByTimeAsync(0);
    expect(useActivity.getState().tasks[0]).toMatchObject({ status: 'completed', progress: 1 });
    expect(useActivity.getState().notifications).toHaveLength(0);
  });

  it('immediately closes activity when a scene changes and ignores stale upload progress', async () => {
    const upload = deferred();
    save.mockReturnValueOnce(upload.promise);
    bound();
    await vi.advanceTimersByTimeAsync(1500);
    const oldId = useActivity.getState().tasks[0].id;
    useEditor.getState().setScene({ name: 'New scene', parts: [], joints: [] });
    expect(useActivity.getState().tasks[0]).toMatchObject({ id: oldId, status: 'cancelled' });
    save.mock.calls[0][3](0.8);
    upload.resolve(file);
    await vi.advanceTimersByTimeAsync(0);
    expect(useActivity.getState().tasks[0]).toMatchObject({ id: oldId, status: 'cancelled' });
    expect(useActivity.getState().notifications).toHaveLength(0);
  });

  it('retains a failed attempt and tracks its queued retry separately', async () => {
    save.mockRejectedValueOnce(new DriveError('Network', 'retryable'));
    bound();
    await vi.advanceTimersByTimeAsync(1500);
    const tasks = useActivity.getState().tasks;
    expect(tasks.map((task) => task.status)).toEqual(['queued', 'failed']);
    expect(useActivity.getState().notifications[0].message).toContain('Autosave will retry');
    await vi.advanceTimersByTimeAsync(2000);
    expect(useActivity.getState().tasks.map((task) => task.status)).toEqual([
      'completed',
      'failed',
    ]);
  });
});
