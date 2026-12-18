/// <reference lib="webworker" />
import Module from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { CutMesh, CutSource } from './cut-mesh';
import type { CutRequest } from './cut-job';
import { snapshotGeometry, snapshotBuffers } from './geometry-transfer';

let ready: ReturnType<typeof prepare> | undefined;
let source: CutSource | undefined;
let cut: CutMesh | undefined;
let prepared: CutRequest['preparePlane'];
const progress = (detail: string) => self.postMessage({ detail });

// Keep only compiled code between dialogs. Instantiate a new runtime for
// each source so the entire previous WebAssembly heap can be collected.
let cutter: WebAssembly.Module | undefined;

async function instantiate() {
  if (!cutter) {
    const response = await fetch(wasmUrl);
    if (!response.ok) throw new Error('Could not load the solid cutter.');
    cutter =
      response.headers.get('Content-Type') === 'application/wasm' &&
      typeof WebAssembly.compileStreaming === 'function'
        ? await WebAssembly.compileStreaming(response)
        : await WebAssembly.compile(await response.arrayBuffer());
  }
  const binary = cutter;
  // Manifold 4.0.0 uses the Emscripten instantiateWasm hook. Keep its
  // standard locateFile path for builds which ignore the optional hook.
  const config = {
    locateFile: () => wasmUrl,
    instantiateWasm(
      imports: WebAssembly.Imports,
      receive: (instance: WebAssembly.Instance, compiled: WebAssembly.Module) => void,
    ) {
      const instance = new WebAssembly.Instance(binary, imports);
      receive(instance, binary);
      return instance.exports;
    },
  };
  return Module(config);
}

async function prepare({ mesh, retain }: NonNullable<CutRequest['source']>) {
  progress('Loading the solid cutter');
  const api = await instantiate();
  api.setup();
  if (retain) {
    progress('Checking the solid');
    source = new CutSource(api, mesh);
  }
  return api;
}

self.onmessage = async ({ data }: MessageEvent<CutRequest>) => {
  if (data.release) {
    cut?.dispose();
    cut = undefined;
    source?.dispose();
    source = undefined;
    ready = undefined;
    prepared = undefined;
    return;
  }
  if (data.preparePreview) {
    try {
      cut?.preparePreview(data.preparePreview);
    } catch {
      // A tentative placement neither reports errors nor publishes a result.
    }
    return;
  }
  if (data.preparePlane) {
    // Skip a slow import or an already prepared plane. Only confirmation
    // can publish progress, errors or a layout to the dialog.
    if (!ready || !source || cut || prepared) return;
    prepared = data.preparePlane;
    try {
      cut = new CutMesh(await ready, source, data.preparePlane);
    } catch {
      // A plane that misses the part may still be moved before confirmation.
    }
    return;
  }
  try {
    if (data.source) {
      ready = prepare(data.source);
      if (!data.localToCut) {
        // A click can arrive before loading completes. Both share the same
        // promise and only the explicit request publishes a result or error.
        void ready.catch(() => {});
        return;
      }
    }
    if (!ready) throw new Error('Set the cut plane again.');
    const api = await ready;
    const matrix = data.localToCut;
    const same = cut && matrix && prepared?.every((v, i) => v === matrix[i]);
    prepared = undefined;
    if (matrix && !same) {
      cut?.dispose();
      cut = undefined;
      const input = source ?? data.source?.mesh;
      if (!input) throw new Error('Set the cut plane again.');
      cut = new CutMesh(api, input, matrix, progress);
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
      discard: !source && !cut,
      error: (error as Error).message || 'The cut failed. Check that the model is a closed solid.',
    });
  }
};
