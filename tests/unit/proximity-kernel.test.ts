import { BoxGeometry, Matrix4, SphereGeometry } from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { bakeProximityField, fieldLimits } from '../../src/core/proximity';
import { bakeProximityInWorker, releaseIdlePreview } from '../../src/core/proximity-job';

afterEach(() => {
  releaseIdlePreview();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('keeps every field byte and yield point on the portable and compiled sweeps', () => {
  const box = new BoxGeometry(10, 18, 3);
  const ball = new SphereGeometry(3, 36, 24);
  const bake = () => {
    const task = bakeProximityField(
      [
        { geometry: box, matrix: new Matrix4().makeRotationX(0.43) },
        { geometry: box, matrix: new Matrix4().makeTranslation(0, 0, 7) },
        { geometry: ball, matrix: new Matrix4().makeScale(-2, 0.5, 1) },
      ],
      2,
      { nodes: 120_000, axis: 128 },
    );
    let steps = 0;
    for (;;) {
      const next = task.next();
      if (next.done) return { data: next.value!.data, steps };
      steps++;
    }
  };
  const compiled = bake();
  expect(compiled.data.length).toBeGreaterThan(32_768);
  vi.stubGlobal('WebAssembly', undefined);
  const portable = bake();
  expect(compiled.steps).toBe(portable.steps);
  expect(Buffer.compare(compiled.data, portable.data)).toBe(0);
});

it('reuses only successful small previews and drops idle, aborted and failed workers', async () => {
  const workers: PreviewWorker[] = [];
  class PreviewWorker {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    postMessage = vi.fn();
    terminate = vi.fn();
    constructor() {
      workers.push(this);
    }
    reply(error?: string) {
      this.onmessage!({ data: { backend: 'cpu', field: null, error } });
    }
  }
  vi.useFakeTimers();
  vi.stubGlobal('Worker', PreviewWorker);
  const sources = [{ geometry: new BoxGeometry(), matrix: new Matrix4() }];
  const run = (controller = new AbortController(), nodes = fieldLimits.nodes) =>
    bakeProximityInWorker(sources, 2, { ...fieldLimits, nodes }, controller.signal);
  // WorkQueue defers admission and then schedules the job as a promise.
  const start = () => vi.advanceTimersByTimeAsync(0);
  const one = run();
  await start();
  const [worker] = workers;
  worker.reply();
  await one;
  expect(worker.onmessage).toBeNull();
  const controller = new AbortController();
  const two = run(controller);
  await start();
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
  controller.abort();
  await expect(two).rejects.toMatchObject({ name: 'AbortError' });
  expect(worker.terminate).toHaveBeenCalledOnce();
  const failure = run();
  await start();
  workers[1].reply('unavailable');
  await expect(failure).rejects.toThrow('unavailable');
  expect(workers[1].terminate).toHaveBeenCalledOnce();
  const large = run(undefined, fieldLimits.nodes * 2);
  await start();
  workers[2].reply();
  await large;
  expect(workers[2].terminate).toHaveBeenCalledOnce();
  const last = run();
  await start();
  workers[3].reply();
  await last;
  vi.advanceTimersByTime(15_000);
  expect(workers[3].terminate).toHaveBeenCalledOnce();
});
