/// <reference lib="webworker" />
import { refineWorkerPreview } from './refine-worker-preview';
import { type RefineRequest, buffersOf, runRefineRequest } from './refine-model';

let preview = refineWorkerPreview();
self.onmessage = ({ data }: MessageEvent<RefineRequest | { type: 'release' }>) => {
  // A control message never replies. The next job can already have installed
  // its own response handler by the time this runs.
  if (data.type === 'release') {
    preview = refineWorkerPreview();
    return;
  }
  try {
    const result = runRefineRequest(
      data,
      (fraction) => self.postMessage({ type: 'progress', fraction }),
      undefined,
      preview(data),
    );
    self.postMessage({ result }, { transfer: buffersOf(result) });
  } catch (error) {
    preview = refineWorkerPreview();
    self.postMessage({ error: (error as Error).message });
  }
};
