import { equalBytes } from './byte-equality';
import { EdgeChecks } from './refine-edge-checks';
import type { RefineRequest, RefineModel } from './refine-model';

/** Only the unconstrained whole-scan proposal is reusable. Strength, paint and
 * excluded faces change how it is applied and checked against the input. */
export interface ReconstructionPreview {
  fit?: { position: Float64Array; pin: Float32Array; label: Uint8Array };
}

export interface RefineWorkerPreview extends ReconstructionPreview {
  edges?: EdgeChecks;
}

export function keepRefineWorker(request: RefineRequest) {
  if (request.type === 'surface') return true;
  const maxBytes = 32 * 1024 * 1024;
  if (request.type === 'build') {
    const { positions, index, color } = request.input;
    return positions.byteLength + (index?.byteLength ?? 0) + (color?.byteLength ?? 0) <= maxBytes;
  }
  if (request.type === 'detect' && request.options.kind === 'region') return false;
  const { mesh, topology } = request.model;
  // Reserve space for either the bounded edge decisions or the reconstruction
  // candidate (one position, one pin and one label per weld). Never retain both.
  let bytes =
    request.type === 'detect' ? 2 * 1024 * 1024 : mesh.position.byteLength + 5 * mesh.weldedCount;
  for (const value of [...Object.values(mesh), ...Object.values(topology)])
    if (ArrayBuffer.isView(value)) bytes += value.buffer.byteLength;
  return bytes <= maxBytes;
}

function sameSnapshot(a: object, b: object) {
  if (Object.keys(a).length !== Object.keys(b).length) return false;
  for (const [name, prior] of Object.entries(a)) {
    if (!Object.hasOwn(b, name)) return false;
    const value = (b as Record<string, unknown>)[name];
    if (ArrayBuffer.isView(prior)) {
      if (
        !ArrayBuffer.isView(value) ||
        prior.constructor !== value.constructor ||
        prior.byteLength !== value.byteLength
      )
        return false;
      const x = new Uint8Array(prior.buffer, prior.byteOffset, prior.byteLength);
      const y = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      if (!equalBytes(x, y)) return false;
    } else if (Array.isArray(prior)) {
      if (
        !Array.isArray(value) ||
        prior.length !== value.length ||
        prior.some((n, i) => !Object.is(n, value[i]))
      )
        return false;
    } else if (!Object.is(prior, value)) return false;
  }
  return true;
}

function sameModel(previous: RefineModel | undefined, model: RefineModel) {
  return (
    !!previous &&
    Object.is(previous.step, model.step) &&
    Object.is(previous.noise, model.noise) &&
    sameSnapshot(previous.mesh, model.mesh) &&
    sameSnapshot(previous.topology, model.topology)
  );
}

/** Worker messages own private, immutable model snapshots. Keep just the latest
 * one. Never trust object identity across edits or a hash of the position data. */
export function refineWorkerPreview() {
  let previous: RefineModel | undefined;
  let detail = 0,
    bridge = false;
  let slot: RefineWorkerPreview = {};
  return (request: RefineRequest) => {
    if (request.type === 'detect' && keepRefineWorker(request)) {
      // A changed search can suggest some of the same edges. Their individual
      // solves depend only on the model and each exact input, never on the search.
      if (!slot.edges || !sameModel(previous, request.model)) slot = { edges: new EdgeChecks() };
      previous = request.model;
      return slot;
    }
    const settings = request.type === 'clean' ? request.input.reconstruction : undefined;
    if (
      request.type !== 'clean' ||
      !settings ||
      settings.heal ||
      settings.subdivide ||
      !keepRefineWorker(request)
    ) {
      previous = undefined;
      slot = {};
      return;
    }
    const { model } = request;
    if (
      slot.edges ||
      detail !== settings.detail ||
      bridge !== settings.bridge ||
      !sameModel(previous, model)
    )
      slot = {};
    previous = model;
    detail = settings.detail;
    bridge = settings.bridge;
    return slot;
  };
}
