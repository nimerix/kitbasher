import type { BufferGeometry } from 'three';
import { liveSession } from './store';
import { processMeshLocally } from './local-mesh';
import { binaryGeometry, triangleCount } from './geometry';
import { geometryKey, restoreGeometry } from './geometry-transfer';
import type { MeshProcessOptions } from './mesh-processing';
import { cancelTask, completeTask, failTask, startTask, updateTask } from './activity';

interface MeshJobActivity {
  /** A queued owner can supply its task and retain responsibility for its final state. */
  taskId?: string;
  title?: string;
  notify?: boolean;
  onTask?: (id: string) => void;
}

// Retain at most one idle worker, for at most 30 seconds. Large jobs release their
// WASM heaps immediately; source disposal also evicts the worker's prepared copy.
let idle: { worker: Worker; key: string; release: () => void; claim: () => void } | undefined;
export function releaseIdleMeshWorker() {
  idle?.release();
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', releaseIdleMeshWorker);

function keepWorker(worker: Worker, source: BufferGeometry, key: string) {
  idle?.release();
  const entry = {
    worker,
    key,
    release: () => {
      entry.claim();
      worker.terminate();
    },
    claim: () => {
      clearTimeout(timer);
      source.removeEventListener('dispose', entry.release);
      if (idle === entry) idle = undefined;
    },
  };
  const timer = setTimeout(entry.release, 30_000);
  source.addEventListener('dispose', entry.release);
  idle = entry;
}

// Cache only immutable code across worker lifetimes. Never retain the
// worker heap, user geometry or a running operation in this cache.
let compiled: WebAssembly.Module | undefined;
function postMeshJob(worker: Worker, request: object) {
  if (compiled) {
    try {
      worker.postMessage({ ...request, module: compiled });
      return;
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== 'DataCloneError') throw error;
      compiled = undefined;
    }
  }
  worker.postMessage(request);
}

const createWorker = () =>
  new Worker(new URL('./mesh-processing.worker.ts', import.meta.url), { type: 'module' });

/** Share the same idle slot as a completed reduction. Only start validation
 * and welding for a bounded input while the user chooses settings. */
export function prepareMeshWorker(source: BufferGeometry) {
  if (liveSession) return;
  let worker: Worker | undefined;
  try {
    if (triangleCount(source) > 500_000) return;
    const key = geometryKey(source);
    if (idle?.key === key) return;
    // Structured cloning sends entire buffers, including bytes outside a view.
    let bytes = source.index?.array.buffer.byteLength ?? 0;
    for (const name of ['position', 'normal', 'color']) {
      const attribute = source.getAttribute(name);
      if (!attribute) continue;
      if (
        'data' in attribute ||
        !(attribute.array instanceof Float32Array) ||
        attribute.itemSize !== 3
      )
        return;
      bytes += attribute.array.buffer.byteLength;
    }
    if (bytes > 32 * 1024 * 1024) return;
    const mesh = binaryGeometry(source);
    const previous = idle;
    previous?.claim();
    worker = previous?.worker ?? createWorker();
    worker.onmessage = null;
    worker.onerror = worker.onmessageerror = () => {
      if (idle?.worker === worker) idle?.release();
    };
    postMeshJob(worker, { mesh, key, retain: true });
    keepWorker(worker, source, key);
  } catch {
    worker?.terminate();
  }
}

/** Never transfer the scene's buffers: exports, undo and picking continue to own them. */
export function processMeshInWorker(
  geometry: BufferGeometry,
  options: MeshProcessOptions,
  signal?: AbortSignal,
  activity: MeshJobActivity = {},
) {
  return new Promise<{ geometry: BufferGeometry; error: number | null }>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Cancelled', 'AbortError'));
    let worker: Worker | undefined;
    const localController = new AbortController();
    let settled = false;
    let taskId: string;
    const key = geometryKey(geometry);
    let reusable = false;
    let disposed = false;
    const dispose = () => {
      disposed = true;
    };
    geometry.addEventListener('dispose', dispose);
    const owned = !activity.taskId;
    const finish = (success = false) => {
      if (settled) return false;
      settled = true;
      signal?.removeEventListener('abort', cancel);
      localController.abort();
      geometry.removeEventListener('dispose', dispose);
      if (success && reusable && !disposed && worker) {
        keepWorker(worker, geometry, key);
      } else worker?.terminate();
      return true;
    };
    const cancel = () => {
      if (!finish()) return;
      if (owned) cancelTask(taskId, 'Mesh processing cancelled.');
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    const fail = (error: unknown) => {
      if (!finish()) return;
      const failure = error instanceof Error ? error : new Error(String(error));
      if (owned) failTask(taskId, failure.message);
      reject(failure);
    };
    taskId =
      activity.taskId ??
      startTask({
        title: activity.title ?? (options.mode === 'decimate' ? 'Reduce mesh' : 'Remesh surface'),
        detail: 'Preparing mesh data',
        progress: null,
        cancel,
        notify: activity.notify,
      });
    updateTask(taskId, { status: 'running', detail: 'Preparing mesh data', progress: null });
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      activity.onTask?.(taskId);
      if (settled) return;
      const startWorker = () => {
        if (settled) return;
        const previous = idle;
        const reuse = previous?.key === key;
        if (previous) {
          previous.claim();
          worker = previous.worker;
        } else worker = createWorker();
        worker.onmessage = ({ data }) => {
          if (settled) return;
          if (data.type === 'progress') {
            updateTask(taskId, { detail: data.detail, progress: null });
            return;
          }
          try {
            if (data.errorMessage) throw new Error(data.errorMessage);
            const result = { geometry: restoreGeometry(data.geometry), error: data.error };
            if (data.module) compiled = data.module;
            finish(true);
            if (owned) completeTask(taskId, 'Mesh ready to review and apply.');
            resolve(result);
          } catch (error) {
            fail(error);
          }
        };
        worker.onerror = (event) => fail(new Error(event.message || 'Mesh processing failed.'));
        worker.onmessageerror = () =>
          fail(new Error('The mesh worker returned an unreadable result.'));
        const mesh = reuse ? undefined : binaryGeometry(geometry);
        const size = mesh
          ? Object.values(mesh).reduce((sum, array) => sum + (array?.byteLength ?? 0), 0)
          : 0;
        reusable = size <= 128 * 1024 * 1024;
        postMeshJob(worker, { mesh, key, retain: reusable, options });
      };
      if (liveSession) {
        void processMeshLocally(geometry, options, localController.signal)
          .then((result) => {
            if (settled) {
              result?.geometry.dispose();
              return;
            }
            if (!result) return startWorker();
            finish(true);
            if (owned) completeTask(taskId, 'Mesh ready to review and apply.');
            resolve(result);
          })
          .catch(fail);
      } else startWorker();
    } catch (error) {
      fail(error);
    }
  });
}
