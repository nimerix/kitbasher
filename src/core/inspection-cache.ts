import { geometryKey } from './geometry-transfer';
import type { InspectionMesh, InspectionResult } from './inspection-types';
import type { Part } from './types';

// Array.every skips missing slots. A missing point or overlay must fail
// validation before a worker is returned to the pool or its result cached.
function allItems<T>(items: T[], check: (item: T) => boolean) {
  if (!Array.isArray(items)) return false;
  for (const item of items) if (!check(item)) return false;
  return true;
}

export function completeInspectionResult(result: InspectionResult, parts: number) {
  const overlay = (mesh: { positions: Float32Array }) =>
    mesh?.positions instanceof Float32Array && mesh.positions.length % 9 === 0;
  const point = (value: number[]) =>
    Array.isArray(value) && value.length === 3 && allItems(value, Number.isFinite);
  return (
    result?.checkedPairs === (parts * (parts - 1)) / 2 &&
    Number.isInteger(result.solidPairs) &&
    Number.isFinite(result.resolution) &&
    allItems(result.solidParts, (id) => typeof id === 'string') &&
    allItems(
      result.warnings,
      (warning) =>
        typeof warning?.message === 'string' &&
        allItems(warning.partIds, (id) => typeof id === 'string'),
    ) &&
    allItems(
      result.pairs,
      (pair) =>
        Number.isFinite(pair?.distance) &&
        typeof pair.a === 'string' &&
        typeof pair.b === 'string' &&
        typeof pair.nameA === 'string' &&
        typeof pair.nameB === 'string' &&
        (pair.volume === null || Number.isFinite(pair.volume)) &&
        Array.isArray(pair.points) &&
        pair.points.length === 2 &&
        point(pair.points[0]) &&
        point(pair.points[1]),
    ) &&
    allItems(
      result.overlaps,
      (item) => overlay(item) && typeof item.a === 'string' && typeof item.b === 'string',
    ) &&
    allItems(
      result.surfaces,
      (item) => overlay(item) && typeof item.id === 'string' && typeof item.otherId === 'string',
    )
  );
}

/** Measure before transfer. Instanced parts share a copy in transit, but each
 * needs its own transformed positions and indices during inspection. */
export function inspectionMeshBytes(meshes: Pick<InspectionMesh, 'positions' | 'indices'>[]) {
  return meshes.reduce(
    (bytes, mesh) => bytes + mesh.positions.byteLength + (mesh.indices?.byteLength ?? 0),
    0,
  );
}

function overlayBytes(result: InspectionResult) {
  let bytes = 0;
  for (const { positions } of result.overlaps) bytes += positions.byteLength;
  for (const { positions } of result.surfaces) bytes += positions.byteLength;
  return bytes;
}

/** Open sheets have no solid volume by design. A failed intersection
 * between closed parts can leave the geometry library's traversal state
 * unusable. Show the partial result once and retry in a new worker. */
function solidChecksFinished(result: InspectionResult) {
  const n = result.solidParts.length;
  return result.solidPairs === (n * (n - 1)) / 2;
}

/** Limit idle reuse to 8 MiB of input and overlay data combined. Also bound
 * pair work and contact records, which can grow quadratically even for tiny meshes. */
export function canReuseInspectionWorker(inputBytes: number, result: InspectionResult) {
  return (
    solidChecksFinished(result) &&
    result.checkedPairs <= 8192 &&
    result.pairs.length <= 1024 &&
    inputBytes + overlayBytes(result) <= 8 * 1024 * 1024
  );
}

/** Snapshot values, not mutable Part references, before handing work to a worker. */
export function inspectionInput(parts: Part[], distance: number) {
  return {
    distance,
    parts: new Map(
      parts.map((part) => [
        part.id,
        JSON.stringify([
          geometryKey(part.geometry),
          part.name,
          part.position,
          part.quaternion,
          part.scale,
        ]),
      ]),
    ),
  };
}

type InspectionInput = ReturnType<typeof inspectionInput>;

function covers(cached: InspectionInput, requested: InspectionInput) {
  return (
    cached.distance === requested.distance &&
    [...requested.parts].every(([id, key]) => cached.parts.get(id) === key)
  );
}

export function scopeInspection(result: InspectionResult, ids: Set<string>): InspectionResult {
  const includesPair = (pair: { a: string; b: string }) => ids.has(pair.a) && ids.has(pair.b);
  const pairs = result.pairs.filter(includesPair);
  const solidParts = result.solidParts.filter((id) => ids.has(id));
  const closed = new Set(solidParts);
  const failedSolids = pairs.filter(
    (pair) => pair.volume === null && closed.has(pair.a) && closed.has(pair.b),
  ).length;
  return {
    ...result,
    pairs,
    overlaps: result.overlaps.filter(includesPair),
    surfaces: result.surfaces.filter((surface) => ids.has(surface.id) && ids.has(surface.otherId)),
    solidParts,
    checkedPairs: (ids.size * (ids.size - 1)) / 2,
    solidPairs: (solidParts.length * (solidParts.length - 1)) / 2 - failedSolids,
    warnings: result.warnings.filter((warning) => warning.partIds.every((id) => ids.has(id))),
  };
}

/** Keep reusable results without retaining source meshes or unbounded overlay buffers. */
export class InspectionCache {
  private entries: { input: InspectionInput; result: InspectionResult; bytes: number }[] = [];

  get(input: InspectionInput): InspectionResult | null {
    const entry = this.entries.find((entry) => covers(entry.input, input));
    if (!entry) return null;
    return entry.input.parts.size === input.parts.size
      ? entry.result
      : scopeInspection(entry.result, new Set(input.parts.keys()));
  }

  set(input: InspectionInput, result: InspectionResult) {
    if (!solidChecksFinished(result)) return;
    // A wider result replaces any narrower results it already covers.
    this.entries = this.entries.filter((entry) => !covers(input, entry.input));
    this.entries.unshift({ input, result, bytes: overlayBytes(result) });
    let bytes = 0;
    this.entries = this.entries.filter((entry, index) => {
      bytes += entry.bytes;
      // Always retain the latest result, even if a single dense scan exceeds the budget.
      return index === 0 || (index < 4 && bytes <= 64 * 1024 * 1024);
    });
  }
}
