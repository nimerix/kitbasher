import type { BufferGeometry, Matrix4Tuple } from 'three';
import { cancelTask, completeTask, failTask, startTask, updateTask } from './activity';
import { triangleCount } from './geometry';
import {
  canPrepareMesh,
  prepareBytes,
  prepareTriangles,
  workerMesh,
  workerMeshBytes,
} from './worker-mesh';
import { geometryKey, restoreGeometry, type GeometrySnapshot } from './geometry-transfer';
import { idleWorker } from './idle-worker';
import { canPrepareCut, type CutLayout, type CutOptions } from './cut';
import type { BinaryGeometry } from './types';

const cutters = idleWorker();
export const releaseIdleCutWorker = cutters.release;

export interface CutRequest {
  release?: true;
  preparePlane?: Matrix4Tuple;
  preparePreview?: CutOptions;
  source?: { mesh: BinaryGeometry; retain: boolean };
  localToCut?: Matrix4Tuple;
  keys?: CutOptions;
}

export type CutPieces = readonly [BufferGeometry, BufferGeometry];

type Reply =
  | { detail: string }
  | { error: string; discard?: boolean }
  | CutLayout
  | { pieces: [GeometrySnapshot, GeometrySnapshot] };

/** One dialog owns the worker. Send the source once without transferring the
 * scene buffers. A large solid is released after the first transform. */
export class CutJob {
  private worker?: Worker;
  private cancel?: () => void;
  private stamp?: string;
  private retain = false;
  private appliedPlane?: Matrix4Tuple;

  constructor(
    private readonly geometry: BufferGeometry,
    private localToCut: Matrix4Tuple,
  ) {}

  private input() {
    const mesh = workerMesh(this.geometry, 'cut');
    const retain =
      triangleCount(this.geometry) <= prepareTriangles && workerMeshBytes(mesh) <= prepareBytes;
    return { mesh, retain };
  }

  private start(stamp: string, retain: boolean) {
    this.stamp = stamp;
    this.retain = retain;
    this.worker =
      cutters.take() ?? new Worker(new URL('./cut.worker.ts', import.meta.url), { type: 'module' });
    return this.worker;
  }

  /** Only prepare the immutable solid. The user is still choosing the plane. */
  prepare() {
    if (this.worker) return;
    try {
      if (!canPrepareMesh(this.geometry, 'cut')) return;
      const source = this.input();
      if (!source.retain) return;
      const worker = this.start(geometryKey(this.geometry), true);
      worker.onerror = worker.onmessageerror = () => {
        if (this.worker === worker) this.release();
      };
      worker.postMessage({ source } satisfies CutRequest);
    } catch {
      // Retry on the user's request, where any failure is shown in the dialog.
      this.release();
    }
  }

  /** Prepare one small split on pointer entry or keyboard focus. */
  preparePlane(matrix: Matrix4Tuple) {
    if (
      !this.worker ||
      !this.retain ||
      this.appliedPlane ||
      this.cancel ||
      !canPrepareCut(triangleCount(this.geometry))
    )
      return;
    try {
      this.worker.postMessage({ preparePlane: matrix } satisfies CutRequest);
    } catch {
      this.release();
    }
  }

  /** Like a tentative plane, one small preview may be ready before confirmation. */
  preparePreview(keys: CutOptions) {
    if (
      !this.worker ||
      !this.retain ||
      !this.appliedPlane ||
      this.cancel ||
      !canPrepareCut(triangleCount(this.geometry), keys)
    )
      return;
    try {
      this.worker.postMessage({ preparePreview: keys } satisfies CutRequest);
    } catch {
      this.release();
    }
  }

  setPlane(matrix: Matrix4Tuple) {
    if (this.cancel) throw new Error('A cut is already in progress.');
    this.localToCut = matrix;
  }

  private release(keepCode = false) {
    const worker = this.worker;
    this.worker = undefined;
    this.appliedPlane = undefined;
    this.stamp = undefined;
    if (!worker) return;
    if (keepCode) {
      try {
        // Worker messages are ordered. It forgets the old dialog before
        // processing the next source, even if that dialog opens immediately.
        worker.postMessage({ release: true } satisfies CutRequest);
        cutters.keep(worker);
        return;
      } catch {
        // A worker that failed to release its model must be discarded.
      }
    }
    worker.terminate();
  }

  dispose() {
    if (this.cancel) this.cancel();
    else this.release(this.retain && !!this.appliedPlane);
  }

  run(progress: (text: string) => void, keys?: CutOptions) {
    return new Promise<CutLayout | { pieces: CutPieces }>((resolve, reject) => {
      if (this.cancel) return reject(new Error('A cut is already in progress.'));
      const cancel = () => {
        this.cancel = undefined;
        this.release();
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
        if (!retry) this.release();
        failTask(task, error.message);
        reject(error);
      };
      try {
        if (triangleCount(this.geometry) > 10_000_000)
          throw new Error(
            'Cut model supports up to 10 million triangles. Reduce the mesh before cutting.',
          );
        const stamp = geometryKey(this.geometry);
        if (this.worker && this.stamp !== stamp) this.release();
        const changed =
          !this.appliedPlane || this.appliedPlane.some((v, i) => v !== this.localToCut[i]);
        if (changed && !this.retain) this.release();
        const request: CutRequest = { keys };
        if (changed) {
          request.localToCut = this.localToCut;
          this.appliedPlane = undefined;
        }
        if (!this.worker) request.source = this.input();
        const worker = this.worker ?? this.start(stamp, request.source!.retain);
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
          if ('error' in data) return fail(new Error(data.error), !data.discard && !request.source);
          try {
            this.appliedPlane = [...this.localToCut];
            if ('face' in data) resolve(data);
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
