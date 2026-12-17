import type { BufferGeometry, Matrix4Tuple } from 'three';
import { cancelTask, completeTask, failTask, startTask, updateTask } from './activity';
import { binaryGeometry, triangleCount } from './geometry';
import { restoreGeometry, type GeometrySnapshot } from './geometry-transfer';
import type { CutFace, CutKeys } from './cut';
import type { BinaryGeometry } from './types';

export interface CutRequest {
  source?: { mesh: BinaryGeometry; localToCut: Matrix4Tuple };
  keys?: CutKeys;
}

export type CutPieces = readonly [BufferGeometry, BufferGeometry];

type Reply =
  | { detail: string }
  | { error: string }
  | { face: CutFace }
  | { pieces: [GeometrySnapshot, GeometrySnapshot] };

/** One dialog owns the worker. Send the source once without transferring the
 * scene buffers, then only send key settings until the cut plane changes. */
export class CutJob {
  private worker?: Worker;
  private cancel?: () => void;

  constructor(
    private readonly geometry: BufferGeometry,
    private readonly localToCut: Matrix4Tuple,
  ) {}

  private terminate() {
    this.worker?.terminate();
    this.worker = undefined;
  }

  dispose() {
    if (this.cancel) this.cancel();
    else this.terminate();
  }

  run(progress: (text: string) => void, keys?: CutKeys) {
    return new Promise<{ face: CutFace } | { pieces: CutPieces }>((resolve, reject) => {
      if (this.cancel) return reject(new Error('A cut is already in progress.'));
      const cancel = () => {
        this.cancel = undefined;
        this.terminate();
        cancelTask(task, 'Cut cancelled. Original model retained.');
        reject(new DOMException('Cut cancelled', 'AbortError'));
      };
      this.cancel = cancel;
      const task = startTask({
        title: keys ? 'Preview cut' : 'Prepare cut face',
        cancel,
        notify: false,
      });
      const fail = (error: Error, retry = false) => {
        if (this.cancel !== cancel) return;
        this.cancel = undefined;
        if (!retry) this.terminate();
        failTask(task, error.message);
        reject(error);
      };
      try {
        if (triangleCount(this.geometry) > 10_000_000)
          throw new Error(
            'Cut model supports up to 10 million triangles. Reduce the mesh before cutting.',
          );
        const request: CutRequest = { keys };
        if (!this.worker) {
          this.worker = new Worker(new URL('./cut.worker.ts', import.meta.url), { type: 'module' });
          const { positions, indices, colors } = binaryGeometry(this.geometry);
          request.source = { mesh: { positions, indices, colors }, localToCut: this.localToCut };
        }
        const worker = this.worker;
        worker.onerror = (event) =>
          fail(new Error(event.message || 'The cut worker stopped. Try a smaller mesh.'));
        worker.onmessageerror = () =>
          fail(new Error('The cut worker returned an unreadable result.'));
        worker.onmessage = ({ data }: MessageEvent<Reply>) => {
          if (this.cancel !== cancel) return;
          if ('detail' in data) {
            progress(data.detail);
            updateTask(task, { detail: data.detail });
            return;
          }
          if ('error' in data) return fail(new Error(data.error), !request.source);
          try {
            if ('face' in data) resolve({ face: data.face });
            else
              resolve({
                pieces: [restoreGeometry(data.pieces[0]), restoreGeometry(data.pieces[1])],
              });
            this.cancel = undefined;
            completeTask(task, 'face' in data ? 'Cut face ready.' : 'Pieces ready to review.');
          } catch (error) {
            fail(error as Error);
          }
        };
        worker.postMessage(request);
      } catch (error) {
        fail(error as Error);
      }
    });
  }
}
