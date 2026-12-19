/// <reference lib="webworker" />
import { MeshoptSimplifier } from '../vendor/meshoptimizer/simplifier';
import {
  buildWarpModel,
  resizeWarpGrid,
  type WarpGridRequest,
  type WarpModelInput,
} from './warp-model';

self.onmessage = async ({ data }: MessageEvent<WarpModelInput | WarpGridRequest>) => {
  try {
    const model = 'region' in data ? await resizeWarpGrid(data) : await buildWarpModel(data);
    const buffers = new Set<ArrayBufferLike>();
    const collect = (value: unknown) => {
      if (ArrayBuffer.isView(value)) buffers.add(value.buffer);
      else if (value && typeof value === 'object') Object.values(value).forEach(collect);
    };
    collect(model);
    const transfer = [...buffers].filter(
      (buffer): buffer is ArrayBuffer => buffer instanceof ArrayBuffer,
    );
    self.postMessage({ model, heapBytes: MeshoptSimplifier.heapBytes }, { transfer });
  } catch (error) {
    self.postMessage({ error: (error as Error).message });
  }
};
