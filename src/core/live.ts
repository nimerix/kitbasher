import { gzipSync, strToU8 } from 'fflate';
import type { BufferGeometry } from 'three';
import { uid } from './geometry';
import { geometryBytes } from './history-budget';
import { appendGeometry, parseSceneDocument, rawGeometryLength, readMeshGroup } from './scene-file';
import {
  cancelQueuedSculptActions,
  committedScene,
  liveHost,
  restoreSculptAfterRefusal,
  stopSharedSculptHistory,
  useEditor,
  useSharedHistory,
  useSharedSculptQueueGuard,
} from './store';
import { useXR } from './xr-session';
import { matchesSculptTarget, sculptHistoryBytes, type SculptTarget } from './sculpt-session';
import {
  gzipEditLimit,
  gzipMeshLimit,
  keepUnchanged,
  mergeScenes,
  meshRequests,
  meshDownloads,
  sharedScene,
} from './sync';
import type { GeometryLayout, SceneDocument } from './types';

interface OrdinaryEdit {
  before: SceneDocument;
  scene: SceneDocument;
  checkpoint: boolean;
  replacementId?: string;
  /** The shared epoch the user opened this scene from. */
  replacementEpoch?: number;
}

interface SculptEdit {
  sculpt: SculptTarget;
  geometry: BufferGeometry;
}

type QueuedEdit = OrdinaryEdit | SculptEdit;

interface ActiveEdit {
  edit: QueuedEdit;
  epoch: number;
  sceneEpoch: number;
}

const replacementIdOf = (edit: QueuedEdit | null | undefined) =>
  edit && !('sculpt' in edit) ? edit.replacementId : undefined;

interface HistoryRequest {
  direction: 'undo' | 'redo';
  sculpt: number | null;
}

function applyQueuedEdit(scene: SceneDocument, edit: QueuedEdit): SceneDocument {
  if (!('sculpt' in edit))
    return edit.replacementId ? edit.scene : mergeScenes(edit.before, edit.scene, scene);
  const { sculpt, geometry } = edit;
  return {
    ...scene,
    parts: scene.parts.map((part) =>
      part.id === sculpt.partId && part.geometry.uuid === sculpt.source
        ? { ...part, geometry }
        : part,
    ),
  };
}

interface Message {
  version: number;
  epoch: number;
  gzipUploads?: boolean;
  gzipEdits?: boolean;
  meshGroups?: boolean;
  groupUploads?: boolean;
  replacementId?: string;
  scene: unknown;
  geometries: Record<string, GeometryLayout>;
  history: Record<string, [number, number]>;
}

// The other side of the scene: an agent's server, or a session with no agent in it.
const host = liveHost === 'people' ? 'The session' : 'The agent';
const other = liveHost === 'people' ? 'someone else' : 'the agent';

/** The server turned a request down. Retrying it would not help. */
class Refusal extends Error {}

const clientKey = 'kitbasher.live-client';

/** One id per tab, kept across reloads, so undo still finds this tab's own changes. */
function tabId() {
  try {
    const stored = sessionStorage.getItem(clientKey);
    if (stored) return stored;
    const id = uid();
    sessionStorage.setItem(clientKey, id);
    return id;
  } catch {
    return uid();
  }
}

// Bound the work before fetch. Streaming compression here can defer the
// request until after the next render. Count UTF-8 bytes as well as code units.
function compressedEdit(json: string) {
  if (json.length < 16 * 1024 || json.length > gzipEditLimit) return;
  const data = strToU8(json);
  if (data.length > gzipEditLimit) return;
  const compressed = gzipSync(data, { level: 1 });
  if (compressed.length < data.length) return compressed;
}

function post(path: string, value: unknown, gzip = false) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const json = JSON.stringify(value);
  const compressed = gzip ? compressedEdit(json) : undefined;
  if (compressed) headers['Content-Encoding'] = 'gzip';
  return fetch(path, { method: 'POST', headers, body: compressed ?? json });
}

const errorOf = async (response: Response) =>
  ((await response.json().catch(() => ({}))) as { error?: string }).error;

const firstStreamRetry = 300;
const maxStreamRetry = 5000;

/**
 * Edits the scene an MCP server holds, alongside the agent and any other tabs. Changes made here
 * show at once and are sent in the background; the server combines them with everyone else's.
 * Camera, selection, and tools stay in this tab. Meshes cross once each, by key.
 */
export function joinLiveSession() {
  const client = tabId();
  let source: EventSource | null = null;
  let streamRetry: number | undefined;
  let streamRetryDelay = firstStreamRetry;
  const meshes = new Map<string, BufferGeometry>();
  /** Mesh keys the server already holds. */
  const known = new Set<string>();
  let gzipUploads = false;
  let groupUploads = false;
  let gzipEdits = false;
  const edits: QueuedEdit[] = [];
  const requests: HistoryRequest[] = [];
  /** The last scene the server sent. Unsent changes here are relative to it. */
  let confirmed: {
    version: number;
    epoch: number;
    replacementId?: string;
    scene: SceneDocument;
  } | null = null;
  let latest: Message | null = null;
  let streamGeneration = 0;
  let snapshotLoad: AbortController | null = null;
  let receiving = false;
  let pumping = false;
  let applyingRemote = false;
  let connected = false;
  let closed = false;
  let viewMoved = false;
  let dirtyEdit: OrdinaryEdit | null = null;
  let activeEdit: ActiveEdit | null = null;
  let activeSculptObserved = false;
  let acceptedSculpt: { edit: SculptEdit; version: number; epoch: number } | null = null;
  let acceptedReplacement: { edit: OrdinaryEdit; version: number } | null = null;
  let submittedReplacement: { id: string; epoch: number } | null = null;
  /** The version that holds this tab's last request. Nothing more is sent until it arrives. */
  let awaited = 0;
  let awaitedHistory: { version: number; sculpt: number | null } | null = null;

  const notify = (message: string, kind: 'error' | 'info' = 'error') =>
    useEditor.getState().notify(message, kind);

  const show = (scene: SceneDocument, replace = false) => {
    const state = useEditor.getState();
    const local = committedScene(state);
    const next = keepUnchanged(local, scene);
    if (!replace && next === local) return;
    applyingRemote = true;
    try {
      state.receiveScene(replace && next === state.scene ? { ...next } : next);
    } finally {
      applyingRemote = false;
    }
  };

  const unsentEdits = () => (dirtyEdit ? [...edits, dirtyEdit] : edits);

  const invalidateSnapshot = () => {
    streamGeneration++;
    latest = null;
    snapshotLoad?.abort();
  };

  useSharedSculptQueueGuard((geometry) => {
    if (!connected) return false;
    const queued = [activeEdit?.edit, acceptedSculpt?.edit, ...edits].flatMap((edit) =>
      edit && 'sculpt' in edit ? [edit.geometry] : [],
    );
    return queued.length < 40 && geometryBytes([...queued, geometry]) <= sculptHistoryBytes;
  });

  const unsubscribe = useEditor.subscribe((state, previous) => {
    const before = committedScene(previous);
    const scene = committedScene(state);
    if (applyingRemote || scene === before || !confirmed) return;
    const sculpt = state.sculpt;
    const step = sculpt?.past.at(-1);
    const target = sculpt && before.parts.find((part) => part.id === sculpt.partId);
    const changed = sculpt && scene.parts.find((part) => part.id === sculpt.partId);
    if (
      sculpt &&
      sculpt.revision !== previous.sculpt?.revision &&
      step &&
      target &&
      changed &&
      target.geometry !== changed.geometry &&
      step.before.geometry === target.geometry.uuid &&
      step.after.geometry === changed.geometry.uuid
    ) {
      // Keep each geometry stroke as a separate shared undo step, even during an upload.
      if (dirtyEdit) edits.push(dirtyEdit);
      dirtyEdit = null;
      edits.push({
        geometry: changed.geometry,
        sculpt: {
          partId: target.id,
          source: target.geometry.uuid,
          position: target.position,
          quaternion: target.quaternion,
          scale: target.scale,
        },
      });
    } else {
      const replace = state.sceneEpoch !== previous.sceneEpoch;
      if (replace) {
        edits.length = 0;
        requests.length = 0;
        dirtyEdit = null;
        acceptedSculpt = null;
        acceptedReplacement = null;
      }
      // Accumulate only ordinary edits, each relative to what this action actually changed.
      // In particular, an optimistic sculpt mesh in both scenes must not enter this batch.
      dirtyEdit = {
        before: dirtyEdit?.before ?? before,
        scene:
          dirtyEdit && dirtyEdit.scene !== before
            ? mergeScenes(before, scene, dirtyEdit.scene)
            : scene,
        checkpoint: replace || !!dirtyEdit?.checkpoint || state.past !== previous.past,
        replacementId: replace ? uid() : dirtyEdit?.replacementId,
        replacementEpoch: replace ? confirmed.epoch : dirtyEdit?.replacementEpoch,
      };
    }
    void pump();
  });

  const load = async (message: Message, signal: AbortSignal) => {
    const pending = Object.entries(message.geometries).filter(([key]) => !meshes.has(key));
    for (const batch of meshDownloads(pending, message.meshGroups)) {
      const results = await Promise.all(
        batch.map(async (group) => {
          const keys = group.map(({ key }) => encodeURIComponent(key)).join(',');
          const response = await fetch(`live/geometry/${keys}`, { signal }).catch(() => null);
          // The mesh may be temporarily unavailable or gone from the latest scene.
          if (!response || response.status === 404 || response.status >= 500) return false;
          if (!response.ok) throw new Error(`${host} did not send a mesh.`);
          const body = await response.blob().catch(() => null);
          if (!body || signal.aborted) return false;
          const decoded = await readMeshGroup(
            body,
            group.map(({ layout }) => layout),
          );
          if (signal.aborted) return false;
          for (const [i, geometry] of decoded.entries()) {
            const key = group[i].key;
            geometry.uuid = key;
            meshes.set(key, geometry);
          }
          return true;
        }),
      );
      if (results.includes(false)) return false;
    }
    return true;
  };

  const apply = (message: Message) => {
    const scene = parseSceneDocument(message.scene, 2, (key) => {
      const geometry = meshes.get(key as string);
      if (!geometry) throw new Error(`${host} sent a part without its mesh.`);
      return geometry;
    });
    for (const key of Object.keys(message.geometries)) known.add(key);
    gzipUploads = message.gzipUploads === true;
    groupUploads = message.groupUploads === true;
    gzipEdits = message.gzipEdits === true;
    const state = useEditor.getState();
    const local = committedScene(state);
    const first = !confirmed;
    const replaced = !!confirmed && message.epoch !== confirmed.epoch;
    const active =
      activeEdit &&
      activeEdit.sceneEpoch === state.sceneEpoch &&
      activeEdit.epoch === confirmed?.epoch
        ? activeEdit.edit
        : null;
    const acknowledgesReplacement = (edit: QueuedEdit | null | undefined) =>
      !!message.replacementId && replacementIdOf(edit) === message.replacementId;
    const acknowledgedRetry = edits.findIndex(acknowledgesReplacement);
    if (acknowledgedRetry >= 0) edits.splice(acknowledgedRetry, 1);
    const ownReplacement =
      acknowledgesReplacement(active) ||
      acknowledgesReplacement(acceptedReplacement?.edit) ||
      acknowledgedRetry >= 0;
    if (acceptedReplacement && message.version >= acceptedReplacement.version)
      acceptedReplacement = null;
    const unsent = unsentEdits();
    if (submittedReplacement && message.epoch !== submittedReplacement.epoch) {
      // A second Open in this tab can be queued while its previous Open is still being confirmed.
      if (message.replacementId === submittedReplacement.id) {
        for (const edit of unsent)
          if (
            !('sculpt' in edit) &&
            edit.replacementId &&
            edit.replacementEpoch === submittedReplacement.epoch
          )
            edit.replacementEpoch = message.epoch;
      }
      submittedReplacement = null;
    }
    if (!replaced && active && 'sculpt' in active) {
      const { sculpt, geometry } = active;
      if (
        scene.parts.some(
          (part) => part.id === sculpt.partId && part.geometry.uuid === geometry.uuid,
        )
      )
        activeSculptObserved = true;
    }
    if (
      acceptedSculpt &&
      (message.epoch !== acceptedSculpt.epoch || message.version >= acceptedSculpt.version)
    )
      acceptedSculpt = null;
    const replacing =
      !!acceptedReplacement ||
      unsent.some(
        (edit) =>
          !('sculpt' in edit) && edit.replacementId && edit.replacementEpoch === message.epoch,
      );
    const changedScene = !replacing && (first || (replaced && !ownReplacement));
    let next = scene;
    // Changes built on a replaced scene no longer apply, unless we will replace it ourselves.
    if (changedScene) {
      dirtyEdit = null;
      edits.length = 0;
      if (replaced) {
        // Pending history and editor actions belong to the previous scene.
        requests.length = 0;
        cancelQueuedSculptActions();
        if (useEditor.getState().sculpt) useEditor.setState({ tool: 'select', sculpt: null });
      }
    } else {
      const optimistic =
        acceptedSculpt?.edit ??
        acceptedReplacement?.edit ??
        (replaced || activeSculptObserved ? null : active);
      const pending = optimistic ? [optimistic, ...unsent] : unsent;
      next = pending.reduce(applyQueuedEdit, scene);
    }
    confirmed = {
      version: message.version,
      epoch: message.epoch,
      replacementId: message.replacementId,
      scene,
    };
    const [undo, redo] = message.history[client] ?? [0, 0];
    window.clearTimeout(streamRetry);
    streamRetry = undefined;
    if (ownReplacement || changedScene || !unsent.length) streamRetryDelay = firstStreamRetry;
    if (!connected) {
      connected = true;
      useSharedHistory(history);
    }
    useEditor.setState({ liveStatus: 'connected', sharedHistory: { undo, redo } });
    const before = new Set(local.parts.map((part) => part.id));
    show(next, changedScene && replaced);
    if (awaitedHistory && message.version >= awaitedHistory.version) {
      stopSharedSculptHistory(true, awaitedHistory.sculpt);
      awaitedHistory = null;
    }
    if (changedScene) useEditor.getState().settleWarp(true);
    const shown = useEditor.getState().scene;
    if (first) useEditor.getState().markSaved(useEditor.getState().revision);
    // Keep a growing model in view, until the person watching takes over the camera.
    const fresh = !shown.parts.some((part) => before.has(part.id));
    const grew = shown.parts.length > before.size;
    if (shown.parts.length && (fresh || (grew && !viewMoved)))
      useEditor.getState().focus(undefined, true);
    const used = new Set(shown.parts.map((part) => part.geometry.uuid));
    for (const key of meshes.keys())
      if (!used.has(key) && !(key in message.geometries)) meshes.delete(key);
  };

  const receive = async () => {
    if (receiving) return;
    receiving = true;
    try {
      while (latest && !closed) {
        const message = latest;
        latest = null;
        const generation = streamGeneration;
        const controller = new AbortController();
        snapshotLoad = controller;
        try {
          const loaded = await load(message, controller.signal);
          if (closed || generation !== streamGeneration) continue;
          if (loaded) apply(message);
          else if (!latest) refreshStream();
        } catch (error) {
          controller.abort();
          if (!closed && generation === streamGeneration)
            notify(`The shared scene stopped updating. ${(error as Error).message}`);
        } finally {
          snapshotLoad = null;
        }
      }
    } finally {
      receiving = false;
    }
    void pump();
  };

  const upload = async (group: { key: string; geometry: BufferGeometry }[]) => {
    const body: BlobPart[] = [];
    const keys = group.map(({ key }) => encodeURIComponent(key)).join(',');
    const layouts = group.map(({ geometry }) => appendGeometry(geometry, body, 0).layout);
    const layout = group.length === 1 ? layouts[0] : layouts;
    const headers: Record<string, string> = { 'X-Kitbasher-Layout': JSON.stringify(layout) };
    let data = new Blob(body);
    // Keep large scans on the streaming path without a second copy. A tab
    // connected to an older host can keep sending the original binary layout.
    if (
      gzipUploads &&
      data.size >= 4096 &&
      data.size <= gzipMeshLimit &&
      typeof CompressionStream !== 'undefined'
    ) {
      try {
        const stream = data.stream().pipeThrough(new CompressionStream('gzip'));
        const compressed = await new Response(stream).blob();
        if (compressed.size < data.size) {
          data = compressed;
          headers['Content-Encoding'] = 'gzip';
        }
      } catch {
        // A failed codec must not keep retrying the same edit. Send the raw bytes.
      }
    }
    const response = await fetch(`live/geometry/${keys}`, {
      method: 'POST',
      headers,
      body: data,
    });
    if (!response.ok) {
      const reason = (await errorOf(response)) ?? `${host} could not take a mesh.`;
      if (response.status >= 500) throw new Error(reason);
      throw new Refusal(reason);
    }
  };

  /** The server's scene stands. Later changes here were built on the refused one, so they go too. */
  const refused = (reason?: string, replacement = false) => {
    const { sculpt } = useEditor.getState();
    // Queued history requests refer to the discarded optimistic scene.
    requests.length = 0;
    cancelQueuedSculptActions(replacement ? 'all' : 'history');
    stopSharedSculptHistory(true);
    edits.length = 0;
    dirtyEdit = null;
    if (confirmed) {
      if (replacement && sculpt) useEditor.setState({ tool: 'select', sculpt: null });
      show(confirmed.scene, replacement);
      if (!replacement) restoreSculptAfterRefusal(confirmed.scene, sculpt);
    }
    notify(
      `Your last change was undone because it could not be combined with ${other}'s.${reason ? ` ${reason}` : ''}`,
    );
    useEditor.getState().settleWarp(false);
  };

  const lost = () => {
    if (closed || useEditor.getState().liveStatus === 'disconnected') return;
    connected = false;
    awaitedHistory = null;
    useSharedHistory(null);
    stopSharedSculptHistory();
    // While the agent is away, undo here covers only changes made in the meantime.
    useEditor.setState({ liveStatus: 'disconnected', sharedHistory: null, past: [], future: [] });
  };

  const refreshStream = () => {
    // The old stream may still have a snapshot from before the request was applied.
    source?.close();
    source = null;
    invalidateSnapshot();
    lost();
    window.clearTimeout(streamRetry);
    streamRetry = window.setTimeout(() => {
      streamRetry = undefined;
      openStream();
    }, streamRetryDelay);
    streamRetryDelay = Math.min(streamRetryDelay * 2, maxStreamRetry);
  };

  const sendEdit = async (edit: QueuedEdit) => {
    // Keep the submitted draft separate from any warp applied while this edit is in flight.
    const base = confirmed!;
    const sculpt = 'sculpt' in edit ? edit.sculpt : undefined;
    const checkpoint = 'sculpt' in edit || edit.checkpoint;
    const replacement = !('sculpt' in edit) && edit.replacementId ? edit : null;
    const replacementId = replacement?.replacementId;
    const epoch = replacement?.replacementEpoch ?? base.epoch;
    const sceneEpoch = useEditor.getState().sceneEpoch;
    const replacementObserved = () => !!replacementId && confirmed?.replacementId === replacementId;
    const stillApplies = () =>
      !closed &&
      useEditor.getState().sceneEpoch === sceneEpoch &&
      (confirmed?.epoch === base.epoch || replacementObserved());
    let uploadingMesh = false;
    const observed = () => activeSculptObserved || replacementObserved();
    const rejectEdit = (reason?: string) => {
      if (observed()) return;
      if (submittedReplacement?.id === replacementId && replacementId) submittedReplacement = null;
      if (stillApplies()) refused(reason, !!replacement);
    };
    const recoverEdit = () => {
      if (closed || observed() || confirmed?.epoch !== epoch) return;
      if (stillApplies()) {
        edits.unshift(edit);
        if (!sculpt) useEditor.getState().retryWarp();
      } else if (!replacementId || submittedReplacement?.id !== replacementId) return;
      if (replacement || sculpt || uploadingMesh) refreshStream();
      else lost();
    };
    activeEdit = { edit, epoch: base.epoch, sceneEpoch };
    activeSculptObserved = false;
    if (!sculpt) useEditor.getState().submitWarp();
    try {
      if (replacementObserved() || epoch !== base.epoch) return;
      if ('sculpt' in edit) {
        const target = base.scene.parts.find((part) => part.id === edit.sculpt.partId);
        // A request can succeed even when the connection drops before its response arrives.
        if (target?.geometry.uuid === edit.geometry.uuid) {
          streamRetryDelay = firstStreamRetry;
          return;
        }
        if (!matchesSculptTarget(target, edit.sculpt))
          throw new Refusal(
            'The sculpt target changed before the stroke reached the shared scene.',
          );
      }
      const scene = applyQueuedEdit(base.scene, edit);
      const pending = new Map<string, BufferGeometry>();
      for (const { geometry } of scene.parts)
        if (!known.has(geometry.uuid)) pending.set(geometry.uuid, geometry);
      const uploads = Array.from(pending, ([key, geometry]) => ({
        key,
        geometry,
        bytes: rawGeometryLength(geometry),
      }));
      for (const batch of meshRequests(uploads, groupUploads)) {
        if (!stillApplies()) return;
        uploadingMesh = true;
        // Wait for every upload in the batch before a retry can start. Only
        // acknowledged meshes can be skipped on the next attempt.
        const results = await Promise.allSettled(
          batch.map(async (group) => {
            await upload(group);
            for (const { key, geometry } of group) {
              known.add(key);
              meshes.set(key, geometry);
            }
          }),
        );
        for (const result of results) if (result.status === 'rejected') throw result.reason;
        uploadingMesh = false;
      }
      if (!stillApplies()) return;
      if (replacementId) submittedReplacement = { id: replacementId, epoch };
      const response = await post(
        'live/edit',
        {
          client,
          base: base.version,
          epoch,
          checkpoint,
          replace: !!replacementId,
          replacementId,
          sculpt,
          scene: sharedScene(scene),
        },
        gzipEdits,
      );
      if (response.ok) {
        awaited = ((await response.json()) as { version: number }).version;
        streamRetryDelay = firstStreamRetry;
        if (!stillApplies()) return;
        if (!('sculpt' in edit)) {
          if (replacementId && !replacementObserved() && confirmed && confirmed.version < awaited)
            acceptedReplacement = { edit, version: awaited };
          useEditor.getState().settleWarp(true, true);
        } else if (confirmed && confirmed.version >= awaited) {
          // The stream can skip the accepted mesh or show it before the HTTP response arrives.
          show(unsentEdits().reduce(applyQueuedEdit, confirmed.scene));
        } else if (!activeSculptObserved && confirmed?.epoch === base.epoch) {
          acceptedSculpt = { edit, version: awaited, epoch: base.epoch };
        }
      } else if ((replacement || sculpt) && response.status >= 500) recoverEdit();
      else rejectEdit(await errorOf(response));
    } catch (error) {
      if (error instanceof Refusal) rejectEdit(error.message);
      else recoverEdit();
    } finally {
      activeEdit = null;
    }
  };

  const sendHistory = async ({ direction, sculpt }: HistoryRequest) => {
    try {
      const response = await post(`live/${direction}`, { client });
      if (!response.ok) {
        stopSharedSculptHistory(false, sculpt);
        notify((await errorOf(response)) ?? `This could not be ${direction}ne.`);
        return;
      }
      const result = (await response.json()) as {
        version: number;
        changed: boolean;
        empty?: boolean;
      };
      awaited = result.version;
      if (sculpt && result.changed && awaited > confirmed!.version)
        awaitedHistory = { version: awaited, sculpt };
      else stopSharedSculptHistory(result.changed, sculpt);
      if (!result.changed && !result.empty)
        notify(
          `Nothing to ${direction}: ${other} has since changed everything that step touched.`,
          'info',
        );
    } catch {
      lost();
    }
  };

  const pump = async () => {
    if (pumping) return;
    pumping = true;
    try {
      while (!closed && connected && confirmed && awaited <= confirmed.version) {
        const edit = edits.shift() ?? dirtyEdit;
        if (edit) {
          if (edit === dirtyEdit) dirtyEdit = null;
          await sendEdit(edit);
        } else if (requests.length) await sendHistory(requests.shift()!);
        else break;
      }
    } finally {
      pumping = false;
    }
  };

  const history = {
    undo: () => {
      requests.push({
        direction: 'undo',
        sculpt: useEditor.getState().sculpt?.pending?.id ?? null,
      });
      void pump();
    },
    redo: () => {
      requests.push({
        direction: 'redo',
        sculpt: useEditor.getState().sculpt?.pending?.id ?? null,
      });
      void pump();
    },
  };

  const markViewMoved = () => {
    viewMoved = true;
  };
  window.addEventListener('pointerdown', markViewMoved, { capture: true, once: true });
  window.addEventListener('wheel', markViewMoved, { capture: true, once: true, passive: true });

  function openStream() {
    const stream = new EventSource('live/events');
    source = stream;
    stream.addEventListener('scene', (event) => {
      if (closed || source !== stream) return;
      latest = JSON.parse((event as MessageEvent<string>).data);
      void receive();
    });
    // Sent only to tabs on the computer that holds the scene: how another device joins it.
    stream.addEventListener('share', (event) => {
      if (!closed && source === stream)
        useXR.setState({ sharing: JSON.parse((event as MessageEvent<string>).data) });
    });
    // A native retry leaves the stream CONNECTING. A terminal error needs a new EventSource.
    stream.onerror = () => {
      if (closed || source !== stream) return;
      if (stream.readyState === EventSource.CLOSED) {
        refreshStream();
        return;
      }
      invalidateSnapshot();
      lost();
    };
  }
  openStream();
  useEditor.setState({ liveStatus: 'connecting' });

  return () => {
    closed = true;
    window.clearTimeout(streamRetry);
    source?.close();
    invalidateSnapshot();
    unsubscribe();
    useSharedSculptQueueGuard(null);
    useSharedHistory(null);
    stopSharedSculptHistory();
    useEditor.setState({ liveStatus: null });
    window.removeEventListener('pointerdown', markViewMoved, { capture: true });
    window.removeEventListener('wheel', markViewMoved, { capture: true });
  };
}
