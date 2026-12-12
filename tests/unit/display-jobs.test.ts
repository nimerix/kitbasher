import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BoxGeometry, BufferAttribute, InterleavedBuffer, InterleavedBufferAttribute } from 'three';
import { snapshotGeometry } from '../../src/core/geometry-transfer';
import { releaseIdleMeshWorker } from '../../src/core/mesh-job';
import { batchMeshUploads, displayProxy } from '../../src/core/display-performance';
import { requestTaskCancellation, useActivity } from '../../src/core/activity';

beforeEach(() => useActivity.setState({ tasks: [], notifications: [] }));
afterEach(() => {
  releaseIdleMeshWorker();
  vi.unstubAllGlobals();
});

it('batches nearby GPU updates without dropping edits or uploading distant gaps', () => {
  const geometry = new BoxGeometry();
  const positions = new BufferAttribute(new Float32Array(20004), 3);
  geometry.setAttribute('position', positions);
  const interleaved = new InterleavedBuffer(new Float32Array(20004), 6);
  geometry.setAttribute('normal', new InterleavedBufferAttribute(interleaved, 3, 0));
  geometry.setAttribute('color', new InterleavedBufferAttribute(interleaved, 3, 3));
  for (const buffer of [positions, interleaved]) {
    buffer.addUpdateRange(15000, 30);
    buffer.addUpdateRange(3753, 147);
    buffer.addUpdateRange(0, 147);
    buffer.addUpdateRange(33, 3);
    buffer.addUpdateRange(14997, 6);
  }
  geometry.index!.addUpdateRange(24, 3);
  geometry.index!.addUpdateRange(0, 3);
  batchMeshUploads(geometry);
  for (const buffer of [positions, interleaved])
    expect(buffer.updateRanges).toEqual([
      { start: 0, count: 3900 },
      { start: 14997, count: 33 },
    ]);
  expect(geometry.index!.updateRanges).toEqual([{ start: 0, count: 27 }]);
  expect((geometry.getAttribute('uv') as BufferAttribute).updateRanges).toEqual([]);
});

it('tracks queued display work once, skips a cancelled queued mesh, and keeps source buffers intact', async () => {
  const workers: {
    terminate: ReturnType<typeof vi.fn>;
    postMessage: ReturnType<typeof vi.fn>;
    onmessage: null | ((event: { data: unknown }) => void);
  }[] = [];
  vi.stubGlobal(
    'Worker',
    class {
      terminate = vi.fn();
      postMessage = vi.fn();
      onmessage = null;
      constructor() {
        workers.push(this);
      }
    },
  );
  const source = new BoxGeometry(10, 10, 10, 100, 100, 100);
  const second = source.clone();
  const original = source.attributes.position.array.slice();
  const task = displayProxy(source);
  const firstId = useActivity.getState().tasks[0].id;
  expect(displayProxy(source)).toBe(task);
  const queued = displayProxy(second);
  expect(useActivity.getState().tasks).toHaveLength(2);
  requestTaskCancellation(useActivity.getState().tasks[0].id);
  await vi.waitFor(() => expect(workers).toHaveLength(1));
  workers[0].onmessage!({ data: { type: 'progress', detail: 'Reducing triangles' } });
  expect(useActivity.getState().tasks.find((item) => item.id === firstId)).toMatchObject({
    status: 'running',
    progress: null,
  });
  workers[0].onmessage!({ data: { geometry: snapshotGeometry(new BoxGeometry()), error: 0 } });
  const result = await task;
  expect(await queued).toBeNull();
  expect(workers).toHaveLength(1);
  expect(result).not.toBeNull();
  expect(
    useActivity
      .getState()
      .tasks.map((item) => item.status)
      .sort(),
  ).toEqual(['cancelled', 'completed']);
  expect(useActivity.getState().notifications).toHaveLength(0);
  expect(source.attributes.position.array).toEqual(original);
  const retry = displayProxy(second);
  expect(retry).not.toBe(queued);
  await vi.waitFor(() => expect(workers[0].postMessage).toHaveBeenCalledTimes(2));
  workers[0].onmessage!({ data: { geometry: snapshotGeometry(new BoxGeometry()), error: 0 } });
  expect(await retry).not.toBeNull();
  source.dispose();
  second.dispose();
});
