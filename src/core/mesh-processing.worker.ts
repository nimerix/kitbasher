/// <reference lib="webworker" />
import { MeshoptSimplifier } from '../vendor/meshoptimizer/simplifier';
import { MeshProcessor } from './mesh-processing';
import type { MeshProcessOptions } from './mesh-processing';
import type { BinaryGeometry } from './types';
import { deserializeGeometry } from './geometry';
import { snapshotGeometry, snapshotBuffers } from './geometry-transfer';

let cached: { key: string; processor: MeshProcessor } | undefined;

self.onmessage = async ({
  data,
}: MessageEvent<{
  mesh?: BinaryGeometry;
  key: string;
  retain: boolean;
  module?: WebAssembly.Module;
  options?: MeshProcessOptions;
}>) => {
  try {
    if (data.mesh) cached = { key: data.key, processor: new MeshProcessor(data.mesh) };
    if (!cached || cached.key !== data.key)
      throw new Error('The prepared mesh is no longer available. Try again.');
    const { processor } = cached;
    if (data.module) await MeshoptSimplifier.initialize(data.module);
    if (!data.options) {
      await processor.prepareReduction(true);
      return;
    }
    const progress = (detail: string) => self.postMessage({ type: 'progress', detail });
    const result = await processor.process(data.options, progress, data.retain);
    self.postMessage({ type: 'progress', detail: 'Returning processed mesh' });
    const geometry = deserializeGeometry(result.mesh);
    const snapshot = snapshotGeometry(geometry);
    const reply = { geometry: snapshot, error: result.error };
    const transfer = snapshotBuffers(snapshot);
    try {
      self.postMessage(data.module ? reply : { ...reply, module: MeshoptSimplifier.module }, {
        transfer,
      });
    } catch (error) {
      // An unsupported module clone fails before transferring the geometry.
      if (data.module || !(error instanceof DOMException) || error.name !== 'DataCloneError')
        throw error;
      self.postMessage(reply, { transfer });
    } finally {
      geometry.dispose();
    }
  } catch (error) {
    // A speculative failure is retried and reported only when explicitly requested.
    if (data.options) self.postMessage({ errorMessage: (error as Error).message });
  } finally {
    if (!data.retain) cached = undefined;
  }
};
