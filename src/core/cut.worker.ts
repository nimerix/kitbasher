/// <reference lib="webworker" />
import Module from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { CutMesh } from './cut-mesh';
import type { CutRequest } from './cut-job';
import { snapshotGeometry, snapshotBuffers } from './geometry-transfer';

let cut: CutMesh | undefined;
const progress = (detail: string) => self.postMessage({ detail });

self.onmessage = async ({ data }: MessageEvent<CutRequest>) => {
  try {
    if (data.source) {
      progress('Loading the solid cutter');
      const api = await Module({ locateFile: () => wasmUrl });
      api.setup();
      cut = new CutMesh(api, data.source.mesh, data.source.localToCut, progress);
    }
    if (!cut) throw new Error('Set the cut plane again.');
    if (!data.keys) {
      self.postMessage({ face: cut.face, sections: cut.sections });
      return;
    }
    const sides = cut.preview(data.keys, progress);
    try {
      const pieces = sides.map(snapshotGeometry);
      self.postMessage({ pieces }, { transfer: pieces.flatMap(snapshotBuffers) });
    } finally {
      sides.forEach((geometry) => geometry.dispose());
    }
  } catch (error) {
    self.postMessage({
      error: (error as Error).message || 'The cut failed. Check that the model is a closed solid.',
    });
  }
};
