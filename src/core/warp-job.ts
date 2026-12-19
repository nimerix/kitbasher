import { idleWorker } from './idle-worker';
import {
  buildWarpModel,
  resizeWarpGrid,
  type WarpGridRequest,
  type WarpModel,
  type WarpModelInput,
} from './warp-model';

// A successful job transferred its result back. Keep at most one small
// simplifier heap for 15 seconds across density changes and re-lays.
const grids = idleWorker();

const cancelled = () => new DOMException('Warp cancelled', 'AbortError');

type GridChange = { previous: WarpModel; density: number };

/** A rebuild must leave every buffer in the live session intact, even on
 * cancellation. Clone only the fields consumed by simplification and binding. */
function gridRequest({ previous, density }: GridChange): WarpGridRequest {
  const { weldedCount, role, rest, triangles, adjacencyStart, adjacency } = previous.region;
  return {
    region: { weldedCount, role, rest, triangles, adjacencyStart, adjacency },
    restWorld: previous.restWorld,
    density,
  };
}

/** A new model transfers the input copies to the worker. A density change
 * returns only the new grid and binding, and shares the old rest geometry. */
export function buildWarpModelJob(
  input: WarpModelInput | GridChange,
  signal: AbortSignal,
): Promise<WarpModel> {
  if (signal.aborted) return Promise.reject(cancelled());
  if (typeof Worker === 'undefined') {
    const build =
      'previous' in input
        ? resizeWarpGrid(gridRequest(input)).then((grid) => ({ ...input.previous, ...grid }))
        : buildWarpModel(input);
    return build.then((model) => {
      if (signal.aborted) throw cancelled();
      return model;
    });
  }

  return new Promise<WarpModel>((resolve, reject) => {
    let worker: Worker | undefined;
    let settled = false;
    const finish = (error?: unknown, model?: WarpModel, heapBytes = Infinity) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', cancel);
      if (worker && model && heapBytes <= 32 * 1024 * 1024) grids.keep(worker);
      else worker?.terminate();
      if (model) resolve(model);
      else reject(error);
    };
    const cancel = () => finish(cancelled());
    signal.addEventListener('abort', cancel, { once: true });
    try {
      worker =
        grids.take() ??
        new Worker(new URL('./warp.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => {
        if (data.error) finish(new Error(data.error));
        else
          finish(
            undefined,
            'previous' in input ? { ...input.previous, ...data.model } : data.model,
            data.heapBytes,
          );
      };
      worker.onerror = (event) => finish(new Error(event.message || 'The warp worker stopped.'));
      worker.onmessageerror = () =>
        finish(new Error('The warp worker returned an unreadable result.'));
      if ('previous' in input) {
        worker.postMessage(gridRequest(input));
        return;
      }
      const transfer = new Set<ArrayBufferLike>([input.positions.buffer]);
      if (input.index) transfer.add(input.index.buffer);
      if (input.normals) transfer.add(input.normals.buffer);
      // Preserve all numeric face IDs, including invalid entries ignored by
      // the region builder, without serializing a large JS array elementwise.
      if (input.faces && input.faces.length >= 4096) {
        const faces = new Float64Array(input.faces);
        transfer.add(faces.buffer);
        worker.postMessage({ ...input, faces }, [...transfer] as ArrayBuffer[]);
      } else worker.postMessage(input, [...transfer] as ArrayBuffer[]);
    } catch (error) {
      finish(error);
    }
  });
}
