/** Keep one worker's compiled code between edits. Each request still sends
 * its own snapshot. Failed and cancelled jobs do not return to this slot. */
export function idleWorker() {
  let idle: { worker: Worker; timer: ReturnType<typeof setTimeout> } | undefined;
  function take() {
    if (!idle) return;
    const { worker, timer } = idle;
    idle = undefined;
    clearTimeout(timer);
    return worker;
  }
  function release() {
    take()?.terminate();
  }
  if (typeof window !== 'undefined') window.addEventListener('pagehide', release);
  function keep(worker: Worker) {
    release();
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    idle = { worker, timer: setTimeout(release, 15_000) };
  }
  /** One-way control messages do not extend the idle timeout. */
  function notify(message: unknown) {
    try {
      idle?.worker.postMessage(message);
    } catch {
      release();
    }
  }
  /** Load code ahead of a job, without sending a snapshot. A failed
   * speculative load must not leave a dead worker for the next request. */
  function prepare(create: () => Worker) {
    if (idle || typeof Worker === 'undefined') return;
    try {
      const worker = create();
      keep(worker);
      const failed = (event: Event) => {
        if (idle?.worker === worker) {
          event.preventDefault();
          release();
        }
      };
      worker.onerror = worker.onmessageerror = failed;
    } catch {
      // A real job handles creation errors.
    }
  }
  return { keep, take, release, notify, prepare };
}
