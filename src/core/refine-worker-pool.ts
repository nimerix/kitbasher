import { idleWorker } from './idle-worker';

export const refineWorkers = idleWorker();
export const createRefineWorker = () =>
  new Worker(new URL('./refine.worker.ts', import.meta.url), { type: 'module' });
export const prepareRefineWorker = () => refineWorkers.prepare(createRefineWorker);
