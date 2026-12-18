/** Keep one worker's compiled code between edits. Each request still sends
 * its own snapshot. Callers keep only successful jobs. */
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
  return { keep, take, release, notify };
}
