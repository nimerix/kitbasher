import { expect, it, vi } from 'vitest';
import { idleWorker } from '../../src/core/idle-worker';

it('evicts a failed speculative load without interfering with the next job', () => {
  const pool = idleWorker();
  class Stub {
    onerror: ((event: Event) => void) | null = null;
    terminate = vi.fn();
  }
  vi.stubGlobal('Worker', Stub);
  try {
    const create = vi.fn(() => new Stub() as unknown as Worker);
    pool.prepare(create);
    pool.prepare(create);
    expect(create).toHaveBeenCalledOnce();
    const first = create.mock.results[0].value as Stub;
    const failed = first.onerror!;
    const event = new Event('error', { cancelable: true });
    failed(event);
    expect(event.defaultPrevented).toBe(true);
    expect(first.terminate).toHaveBeenCalledOnce();
    pool.prepare(create);
    failed(event);
    expect(pool.take()).toBe(create.mock.results[1].value);
    pool.prepare(() => {
      throw new Error('unavailable');
    });
    expect(pool.take()).toBeUndefined();
  } finally {
    pool.release();
    vi.unstubAllGlobals();
  }
});
