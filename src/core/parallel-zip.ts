import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { idleWorker } from './idle-worker';

const mib = 2 ** 20;
const slots = Array.from(
  { length: Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)) },
  idleWorker,
);

class PackedEntry extends ZipPassThrough {
  compression = 8;
  readonly blocks: Uint8Array<ArrayBuffer>[][] = [];

  // fflate computes CRC and size incrementally as the blocks are dispatched
  // in order. Hold output until the compressed blocks arrive in arbitrary order.
  protected process() {}

  finish() {
    const chunks = this.blocks.flat();
    chunks.forEach((chunk, i) => this.ondata(null, chunk, i === chunks.length - 1));
  }
}

export async function parallelZip(files: Record<string, Uint8Array>, level: 1 | 2 | 6) {
  const jobs: { entry: PackedEntry; index: number; bytes: Uint8Array; last: boolean }[] = [];
  const chunks: Uint8Array[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(chunk);
  });
  const entries: PackedEntry[] = [];
  for (const [name, bytes] of Object.entries(files)) {
    if (bytes.length < 128 * 1024) {
      const small = new ZipDeflate(name, { level });
      zip.add(small);
      small.push(bytes, true);
      continue;
    }
    const entry = new PackedEntry(name);
    zip.add(entry);
    entries.push(entry);
    const slice = Math.min(2 * mib, Math.max(512 * 1024, Math.ceil(bytes.length / slots.length)));
    for (let start = 0, index = 0; start < bytes.length; start += slice, index++) {
      const end = Math.min(start + slice, bytes.length);
      jobs.push({ entry, index, bytes: bytes.subarray(start, end), last: end === bytes.length });
    }
  }
  let next = 0;
  const pool: Worker[] = [];
  try {
    // A browser can reject a worker partway through creating the pool. Finish
    // acquisition before dispatching any blocks or advancing the entry CRCs.
    for (const slot of slots.slice(0, jobs.length)) {
      const worker =
        slot.take() ??
        new Worker(new URL('./deflate.worker.ts', import.meta.url), { type: 'module' });
      pool.push(worker);
    }
    await Promise.all(
      pool.map(async (worker) => {
        while (next < jobs.length) {
          const job = jobs[next++];
          const bytes = job.bytes.slice();
          job.entry.blocks[job.index] = await new Promise<Uint8Array<ArrayBuffer>[]>(
            (resolve, reject) => {
              worker.onmessage = (event) => resolve(event.data);
              worker.onerror = worker.onmessageerror = reject;
              worker.postMessage({ bytes, last: job.last, level }, [bytes.buffer]);
              job.entry.push(job.bytes, job.last);
            },
          );
        }
      }),
    );
    pool.forEach((worker, i) => slots[i].keep(worker));
  } catch (error) {
    next = jobs.length;
    for (const worker of pool) {
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
    }
    throw error;
  }
  for (const entry of entries) entry.finish();
  zip.end();
  const output = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    output.set(chunk, at);
    at += chunk.length;
  }
  return output;
}
