import { afterEach, expect, it, vi } from 'vitest';
import { BoxGeometry, BufferAttribute, Matrix4 } from 'three';
import { requestTaskCancellation, useActivity } from '../../src/core/activity';
import { CutJob, releaseIdleCutWorker } from '../../src/core/cut-job';
import type { CutKeys } from '../../src/core/cut';
import { snapshotGeometry } from '../../src/core/geometry-transfer';

class WorkerStub {
  postMessage = vi.fn();
  terminate = vi.fn();
  onmessage!: (e: { data: unknown }) => void;
  onerror!: (e: { message: string }) => void;
}

const keys: CutKeys = {
  centers: [[0, 0]],
  profile: 'round',
  diameter: 2,
  depth: 2,
  clearance: 0.2,
  reverse: false,
};
const setup = () => {
  const workers: WorkerStub[] = [];
  vi.stubGlobal(
    'Worker',
    class extends WorkerStub {
      constructor() {
        super();
        workers.push(this);
      }
    },
  );
  const geometry = new BoxGeometry(10, 10, 10);
  return { geometry, workers, job: new CutJob(geometry, new Matrix4().toArray()) };
};
afterEach(() => {
  releaseIdleCutWorker();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useActivity.setState({ tasks: [], notifications: [] });
});

it('only clones source geometry once and lets a failed socket be repositioned', async () => {
  const { workers, job, geometry } = setup();
  const progress = vi.fn();
  const first = job.run(progress);
  const worker = workers[0];
  expect(worker.postMessage.mock.calls[0]).toHaveLength(1);
  expect(worker.postMessage.mock.calls[0][0].source.mesh.positions).toBe(
    geometry.attributes.position.array,
  );
  worker.onmessage({ data: { detail: 'Cutting' } });
  expect(progress).toHaveBeenCalledWith('Cutting');
  const face = [
    [
      [0, 0],
      [1, 0],
      [0, 1],
    ],
  ];
  worker.onmessage({ data: { face, sections: [{ side: 0, face }] } });
  await expect(first).resolves.toEqual({ face, sections: [{ side: 0, face }] });
  const retry = job.run(progress, keys);
  worker.onmessage({ data: { error: 'Out of bounds' } });
  await expect(retry).rejects.toThrow('Out of bounds');
  const next = job.run(progress, { ...keys, depth: 1 });
  expect(worker.postMessage.mock.calls[2][0]).toEqual({ keys: { ...keys, depth: 1 } });
  worker.onmessage({
    data: { pieces: [snapshotGeometry(new BoxGeometry()), snapshotGeometry(new BoxGeometry())] },
  });
  const result = await next;
  expect('pieces' in result && result.pieces.length).toBe(2);
  expect(workers).toHaveLength(1);
  expect(worker.terminate).not.toHaveBeenCalled();
  job.dispose();
  expect(worker.postMessage).toHaveBeenLastCalledWith({ release: true });
  expect(worker.terminate).not.toHaveBeenCalled();
  releaseIdleCutWorker();
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it('cancels in-flight cuts, ignores late messages and releases failed workers', async () => {
  const { workers, job } = setup();
  const progress = vi.fn();
  const first = job.run(progress);
  const id = useActivity.getState().tasks[0].id;
  requestTaskCancellation(id);
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  const next = job.run(progress);
  workers[0].onmessage({ data: { detail: 'Too late' } });
  workers[0].onerror({ message: 'Too late' });
  expect(progress).not.toHaveBeenCalled();
  expect(useActivity.getState().tasks.find((item) => item.id === id)?.status).toBe('cancelled');
  workers[1].onerror({ message: 'Worker failed' });
  await expect(next).rejects.toThrow('Worker failed');
  expect(workers[1].terminate).toHaveBeenCalledOnce();
  const last = job.run(progress);
  job.dispose();
  await expect(last).rejects.toMatchObject({ name: 'AbortError' });
  expect(workers[2].terminate).toHaveBeenCalledOnce();
});

it('reuses only the validated source after changing a plane, including a missed cut', async () => {
  const { workers, job, geometry } = setup();
  const progress = vi.fn();
  const set = job.run(progress);
  const worker = workers[0];
  const result = {
    face: [
      [
        [0, 0],
        [1, 0],
        [0, 1],
      ],
    ],
    sections: [],
  };
  worker.onmessage({ data: result });
  await set;
  const matrix = new Matrix4().makeTranslation(0, 0, 300).toArray();
  job.setPlane(matrix);
  const missed = job.run(progress);
  expect(worker.postMessage.mock.calls[1][0]).toEqual({ keys: undefined, localToCut: matrix });
  worker.onmessage({ data: { error: 'Outside' } });
  await expect(missed).rejects.toThrow('Outside');
  job.setPlane(new Matrix4().toArray());
  const retry = job.run(progress);
  expect(worker.postMessage.mock.calls[2][0]).toEqual({
    keys: undefined,
    localToCut: new Matrix4().toArray(),
  });
  worker.onmessage({ data: result });
  await retry;
  expect(workers).toHaveLength(1);
  geometry.attributes.position.needsUpdate = true;
  const edited = job.run(progress);
  expect(workers).toHaveLength(2);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(workers[1].postMessage.mock.calls[0][0].source.retain).toBe(true);
  workers[1].onmessage({ data: result });
  await edited;
  job.dispose();
});

it('releases large solids before recutting them', async () => {
  const { workers, job, geometry } = setup();
  geometry.setIndex(new BufferAttribute(new Uint32Array(500_001 * 3), 1));
  const layout = { face: [], sections: [] };
  const first = job.run(vi.fn());
  expect(workers[0].postMessage.mock.calls[0][0].source.retain).toBe(false);
  workers[0].onmessage({ data: layout });
  await first;
  job.setPlane(new Matrix4().makeTranslation(0, 0, 2).toArray());
  const second = job.run(vi.fn());
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  workers[1].onmessage({ data: layout });
  await second;
  job.dispose();
});

it('shares preparation with an immediate click and cancels a preloaded worker on close', async () => {
  const { workers, job } = setup();
  job.prepare();
  job.prepare();
  expect(workers).toHaveLength(1);
  expect(workers[0].postMessage.mock.calls[0][0].localToCut).toBeUndefined();
  expect(workers[0].postMessage.mock.calls[0][0].source.retain).toBe(true);
  expect(useActivity.getState().tasks).toHaveLength(0);
  const chosen = new Matrix4().makeTranslation(0, 0, 1).toArray();
  job.setPlane(chosen);
  const request = job.run(vi.fn());
  expect(workers[0].postMessage.mock.calls[1][0]).toEqual({ localToCut: chosen, keys: undefined });
  workers[0].onmessage({ data: { error: 'Invalid solid', discard: true } });
  await expect(request).rejects.toThrow('Invalid solid');
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  job.prepare();
  expect(workers).toHaveLength(2);
  job.dispose();
  expect(workers[1].terminate).toHaveBeenCalledOnce();
});

it('clears the previous cut before loading another model and expires the idle worker', async () => {
  vi.useFakeTimers();
  const { workers, job } = setup();
  const layout = {
    face: [
      [
        [0, 0],
        [5, 0],
        [0, 5],
      ],
    ],
    sections: [],
  };
  const done = job.run(() => {});
  const worker = workers[0];
  worker.onmessage({ data: layout });
  await done;
  job.dispose();
  job.dispose();
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
  expect(worker.postMessage).toHaveBeenLastCalledWith({ release: true });
  expect(worker.onmessage).toBeNull();

  const geometry = new BoxGeometry(1, 2, 3);
  const next = new CutJob(geometry, new Matrix4().toArray());
  const run = next.run(() => {});
  expect(workers).toHaveLength(1);
  expect(worker.postMessage.mock.calls[2][0].source.mesh.positions).toBe(
    geometry.attributes.position.array,
  );
  vi.advanceTimersByTime(16_000);
  expect(worker.terminate).not.toHaveBeenCalled();
  worker.onmessage({ data: layout });
  await run;
  next.dispose();
  vi.advanceTimersByTime(15_000);
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it('terminates the worker if the completed job cannot release the model', async () => {
  const { workers, job } = setup();
  const run = job.run(() => {});
  const worker = workers[0];
  worker.onmessage({
    data: {
      face: [
        [
          [0, 0],
          [5, 0],
          [0, 5],
        ],
      ],
      sections: [],
    },
  });
  await run;
  worker.postMessage.mockImplementationOnce(() => {
    throw Error('worker stopped');
  });
  job.dispose();
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it('prepares the tentative plane without a task and confirms the latest matrix', async () => {
  const { workers, job } = setup();
  const original = new Matrix4().toArray();
  const changed = new Matrix4().makeTranslation(0, 0, 1).toArray();
  job.preparePlane(original);
  expect(workers).toHaveLength(0);
  job.prepare();
  job.preparePlane(original);
  const worker = workers[0];
  expect(worker.postMessage).toHaveBeenLastCalledWith({ preparePlane: original });
  expect(useActivity.getState().tasks).toHaveLength(0);
  job.setPlane(changed);
  const run = job.run(vi.fn());
  job.preparePlane(original);
  expect(worker.postMessage).toHaveBeenLastCalledWith({ localToCut: changed, keys: undefined });
  worker.onmessage({
    data: {
      face: [
        [
          [0, 0],
          [5, 0],
          [0, 5],
        ],
      ],
      sections: [],
    },
  });
  await run;
  job.preparePlane(original);
  expect(worker.postMessage).toHaveBeenCalledTimes(3);
  job.dispose();
});

it('only prepares small previews after a plane is ready and waits for confirmation', async () => {
  const { workers, job, geometry } = setup();
  job.preparePreview(keys);
  expect(workers).toHaveLength(0);
  const layout = job.run(vi.fn());
  const worker = workers[0];
  job.preparePreview(keys);
  expect(worker.postMessage).toHaveBeenCalledOnce();
  worker.onmessage({ data: { face: [], sections: [] } });
  await layout;
  const tasks = useActivity.getState().tasks;
  job.preparePreview({ ...keys, centers: Array(17).fill([0, 0]) });
  expect(worker.postMessage).toHaveBeenCalledOnce();
  job.preparePreview(keys);
  expect(worker.postMessage).toHaveBeenLastCalledWith({ preparePreview: keys });
  expect(useActivity.getState().tasks).toBe(tasks);
  const edit = { ...keys, depth: 1 };
  const pending = job.run(vi.fn(), edit);
  job.preparePreview(keys);
  expect(worker.postMessage).toHaveBeenLastCalledWith({ keys: edit });
  worker.onmessage({ data: { pieces: [snapshotGeometry(geometry), snapshotGeometry(geometry)] } });
  await pending;
  geometry.setIndex(new BufferAttribute(new Uint32Array(100_001 * 3), 1));
  job.preparePreview(keys);
  expect(worker.postMessage).toHaveBeenCalledTimes(3);
  job.dispose();
});

it('skips oversized backing stores on opening and copies only the requested view for cutting', async () => {
  const { workers, job, geometry } = setup();
  const backing = new ArrayBuffer(33 * 1024 * 1024);
  const original = geometry.getAttribute('position').array;
  const view = new Float32Array(backing, 128, original.length);
  view.set(original);
  geometry.setAttribute('position', new BufferAttribute(view, 3));
  job.prepare();
  expect(workers).toHaveLength(0);
  const first = job.run(vi.fn());
  const { mesh } = workers[0].postMessage.mock.calls[0][0].source;
  expect(mesh.positions).toEqual(view);
  expect(mesh.positions.buffer.byteLength).toBe(view.byteLength);
  expect(mesh.normals).toBeUndefined();
  workers[0].onmessage({ data: { face: [], sections: [] } });
  await first;
  job.dispose();
});
