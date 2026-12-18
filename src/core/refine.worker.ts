/// <reference lib="webworker" />
import { reconstructionPreview } from './reconstruct/preview';
import { type RefineRequest, buffersOf, runRefineRequest } from './refine-model';

const preview = reconstructionPreview();
self.onmessage = ({ data }: MessageEvent<RefineRequest>) => {
  try {
    const result = runRefineRequest(
      data,
      (fraction) => self.postMessage({ type: 'progress', fraction }),
      undefined,
      preview(data),
    );
    self.postMessage({ result }, { transfer: buffersOf(result) });
  } catch (error) {
    self.postMessage({ error: (error as Error).message });
  }
};
