import { equalBytes } from '../byte-equality';
import type { RefineRequest, RefineModel } from '../refine-model';

/** Only the unconstrained whole-scan proposal is reusable. Strength, paint and
 * excluded faces change how it is applied and checked against the input. */
export interface ReconstructionPreview {
  fit?: { position: Float64Array; pin: Float32Array; label: Uint8Array };
}

export function keepRefineWorker(request: RefineRequest) {
  if (request.type === 'surface') return true;
  const maxBytes = 32 * 1024 * 1024;
  if (request.type === 'build') {
    const { positions, index, color } = request.input;
    return positions.byteLength + (index?.byteLength ?? 0) + (color?.byteLength ?? 0) <= maxBytes;
  }
  if (request.type !== 'clean') return false;
  const { mesh, topology } = request.model;
  // The retained candidate needs one position, one pin and one label per weld.
  let bytes = mesh.position.byteLength + 5 * mesh.weldedCount;
  for (const value of [...Object.values(mesh), ...Object.values(topology)])
    if (ArrayBuffer.isView(value)) bytes += value.buffer.byteLength;
  return bytes <= maxBytes;
}

function sameSnapshot(a: object, b: object) {
  if (Object.keys(a).length !== Object.keys(b).length) return false;
  for (const [name, prior] of Object.entries(a)) {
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

/** Worker messages own private, immutable model snapshots. Keep just the latest
 * one. Never trust object identity across edits or a hash of the position data. */
export function reconstructionPreview() {
  let previous: RefineModel | undefined;
  let detail = 0,
    bridge = false;
  let slot: ReconstructionPreview = {};
  return (request: RefineRequest) => {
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
      !previous ||
      previous.step !== model.step ||
      previous.noise !== model.noise ||
      detail !== settings.detail ||
      bridge !== settings.bridge ||
      !sameSnapshot(previous.mesh, model.mesh) ||
      !sameSnapshot(previous.topology, model.topology)
    )
      slot = {};
    previous = model;
    detail = settings.detail;
    bridge = settings.bridge;
    return slot;
  };
}
