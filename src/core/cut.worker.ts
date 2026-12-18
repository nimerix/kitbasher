/// <reference lib="webworker" />
import Module from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { CutMesh, CutSource } from './cut-mesh';
import type { CutRequest } from './cut-job';
import { snapshotGeometry, snapshotBuffers } from './geometry-transfer';

let api: Awaited<ReturnType<typeof Module>>;
let source: CutSource | undefined;
let cut: CutMesh | undefined;
const progress = (detail: string) => self.postMessage({ detail });

self.onmessage = async ({ data }: MessageEvent<CutRequest>) => {
  try {
    if (data.source) {
      progress('Loading the solid cutter');
      api = await Module({ locateFile: () => wasmUrl });
      api.setup();
      if (data.source.retain) {
        progress('Checking the solid');
        source = new CutSource(api, data.source.mesh);
      }
    }
    if (data.localToCut) {
      cut?.dispose();
      cut = undefined;
      const input = source ?? data.source?.mesh;
      if (!input) throw new Error('Set the cut plane again.');
      cut = new CutMesh(api, input, data.localToCut, progress);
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
