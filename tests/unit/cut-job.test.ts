import { afterEach, expect, it, vi } from 'vitest';
import { BoxGeometry, Matrix4 } from 'three';
import { requestTaskCancellation, useActivity } from '../../src/core/activity';
import { CutJob } from '../../src/core/cut-job';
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
