import { useEffect, useMemo, useRef, useState } from 'react';
import { packedVectors } from '../core/mesh-arrays';
import { partMatrix } from '../core/geometry';
import type { Part } from '../core/types';
import { useEditor } from '../core/store';
import { idleWorker } from '../core/idle-worker';
import {
  canReuseInspectionWorker,
  InspectionCache,
  inspectionInput,
  inspectionMeshBytes,
} from '../core/inspection-cache';
import { cancelTask, completeTask, failTask, startTask, updateTask } from '../core/activity';
import type {
  InspectionMesh,
  InspectionProgress,
  InspectionResponse,
  InspectionResult,
} from '../core/inspection-types';

const inspections = idleWorker();
const unreadable = 'The inspection worker returned an unreadable result.';

function completeResult(result: InspectionResult, parts: number) {
  const overlay = (mesh: { positions: Float32Array }) =>
    mesh?.positions instanceof Float32Array && mesh.positions.length % 9 === 0;
  const point = (value: number[]) =>
    Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
  return (
    result?.checkedPairs === (parts * (parts - 1)) / 2 &&
    Number.isInteger(result.solidPairs) &&
    Number.isFinite(result.resolution) &&
    Array.isArray(result.solidParts) &&
    Array.isArray(result.warnings) &&
    result.warnings.every(
      (warning) => typeof warning?.message === 'string' && Array.isArray(warning.partIds),
    ) &&
    Array.isArray(result.pairs) &&
    result.pairs.every(
      (pair) =>
        Number.isFinite(pair?.distance) &&
        (pair.volume === null || Number.isFinite(pair.volume)) &&
        Array.isArray(pair.points) &&
        pair.points.length === 2 &&
        point(pair.points[0]) &&
        point(pair.points[1]),
    ) &&
    Array.isArray(result.overlaps) &&
    result.overlaps.every(overlay) &&
    Array.isArray(result.surfaces) &&
    result.surfaces.every(overlay)
  );
}

/** Copy each distinct mesh once. Instances use the same transferred arrays
 * but have independent matrices and get separate world-space geometry. */
async function copyMeshes(
  parts: Part[],
  report: (value: InspectionProgress) => void,
  active: () => boolean,
) {
  const meshes: InspectionMesh[] = [];
  const copies = new Map<Part['geometry'], Pick<InspectionMesh, 'positions' | 'indices'>>();
  const transfer: ArrayBuffer[] = [];
  let sliceStart = performance.now();
  for (const [i, part] of parts.entries()) {
    const geometry = part.geometry;
    let copy = copies.get(geometry);
    if (!copy) {
      const position = geometry.getAttribute('position');
      const packed = packedVectors(geometry, 'position');
      const positions = new Float32Array(position.count * 3);
      for (let start = 0; start < position.count; start += 65536) {
        const end = Math.min(position.count, start + 65536);
        if (packed) positions.set(packed.subarray(start * 3, end * 3), start * 3);
        else
          for (let j = start; j < end; j++) {
            positions[j * 3] = position.getX(j);
            positions[j * 3 + 1] = position.getY(j);
            positions[j * 3 + 2] = position.getZ(j);
          }
        // Let a long copy be cancelled without a timer per part or per chunk.
        if (performance.now() - sliceStart >= 8) {
          report({
            stage: 'preparing',
            detail: `Copying part ${i + 1} of ${parts.length}: ${part.name}`,
            fraction: (i + end / position.count) / parts.length,
          });
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          if (!active()) return;
          sliceStart = performance.now();
        }
      }
      const indices = geometry.index ? new Uint32Array(geometry.index.array) : undefined;
      copy = { positions, indices };
      copies.set(geometry, copy);
      transfer.push(positions.buffer);
      if (indices) transfer.push(indices.buffer);
    }
    meshes.push({ id: part.id, name: part.name, ...copy, matrix: partMatrix(part).toArray() });
  }
  return { meshes, transfer };
}

export function useInspection() {
  const parts = useEditor((state) => (state.view.inspection.enabled ? state.scene.parts : null));
  const selected = useEditor((state) =>
    state.view.inspection.enabled && state.view.inspection.scope === 'selected'
      ? state.selected
      : null,
  );
  const isolated = useEditor((state) => (state.view.inspection.enabled ? state.isolated : null));
  const settings = useEditor((state) => state.view.inspection);
  const [retryId, setRetryId] = useState(0);
  const [cache] = useState(() => new InspectionCache());
  const cancelCurrent = useRef<(() => void) | null>(null);
  const selectionKey = selected?.join('\0') ?? '';
  const request = useMemo(() => {
    // An isolated view compares what it shows, not parts that are out of sight.
    const visible = isolated && new Set(isolated);
    const chosen = selected && new Set(selected);
    const comparedParts =
      parts?.filter(
        (part) =>
          part.visible && (!visible || visible.has(part.id)) && (!chosen || chosen.has(part.id)),
      ) ?? [];
    return {
      parts: comparedParts,
      input: inspectionInput(comparedParts, settings.distance),
      distance: settings.distance,
      enabled: settings.enabled,
      retryId,
    };
  }, [parts, selectionKey, isolated, settings.scope, settings.distance, settings.enabled, retryId]);
  const cached = useMemo(
    () => (request.parts.length >= 2 ? cache.get(request.input) : null),
    [cache, request],
  );
  const last = useRef<typeof request | null>(null);
  const [completed, setCompleted] = useState<{
    request: typeof request;
    result?: InspectionResult;
    error?: string;
    cancelled?: boolean;
  } | null>(null);
  const [progress, setProgress] = useState<{
    request: typeof request;
    value: InspectionProgress;
  } | null>(null);
  useEffect(() => {
    // Start on enable, retry and explicit distance commits. Coalesce streams
    // of placement edits so dragging does not launch a new worker every frame.
    const previous = last.current;
    last.current = request;
    if (!request.enabled || request.parts.length < 2 || cached) return;
    const settle =
      previous?.enabled &&
      previous.distance === request.distance &&
      previous.retryId === request.retryId;
    let worker: Worker | null = null;
    let inputBytes = Infinity;
    let taskId: string | null = null;
    let active = true;
    let frame = 0;
    let latest: InspectionProgress;
    const report = (value: InspectionProgress) => {
      if (!active) return;
      latest = value;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!active) return;
        setProgress({ request, value: latest });
        if (taskId) updateTask(taskId, { detail: latest.detail, progress: latest.fraction });
      });
    };
    const release = (result?: InspectionResult) => {
      active = false;
      cancelAnimationFrame(frame);
      clearTimeout(debounce);
      window.removeEventListener('pagehide', cancel);
      if (cancelCurrent.current === cancel) cancelCurrent.current = null;
      // Cleanup for this request must never terminate the next request's worker.
      const current = worker;
      worker = null;
      if (current && result && canReuseInspectionWorker(inputBytes, result))
        inspections.keep(current);
      else current?.terminate();
    };
    const finish = (response: { result?: InspectionResult; error?: string }) => {
      if (!active) return;
      if (!response.result && !response.error) response = { error: unreadable };
      release(response.result);
      if (response.result) cache.set(request.input, response.result);
      if (taskId) {
        if (response.error) failTask(taskId, response.error);
        else if (response.result) {
          const result = response.result;
          const overlapCount = result.pairs.filter(
            (pair) => pair.volume !== null && pair.volume > 0,
          ).length;
          completeTask(
            taskId,
            `${result.checkedPairs} ${result.checkedPairs === 1 ? 'pair' : 'pairs'} checked · ${overlapCount} overlapping${result.warnings.length ? ' · Partial analysis: see inspection notes' : ''}`,
          );
        }
      }
      setCompleted({ request, ...response });
    };
    const cancel = () => {
      if (!active) return;
      release();
      if (taskId) cancelTask(taskId, 'Inspection cancelled');
      setCompleted({ request, cancelled: true });
    };
    cancelCurrent.current = cancel;
    window.addEventListener('pagehide', cancel);
    const debounce = setTimeout(
      async () => {
        taskId = startTask({
          title: 'Interference inspection',
          detail: `Preparing ${request.parts.length} parts`,
          progress: null,
          cancel,
        });
        try {
          worker =
            inspections.take() ??
            new Worker(new URL('../core/inspection.worker.ts', import.meta.url), {
              type: 'module',
            });
          worker.onmessage = (event: MessageEvent<InspectionResponse>) => {
            if (!active) return;
            const data = event.data;
            if (!data || typeof data !== 'object') return finish({ error: unreadable });
            if ('error' in data)
              finish({ error: typeof data.error === 'string' ? data.error : unreadable });
            else if ('result' in data)
              finish(
                completeResult(data.result, request.parts.length)
                  ? { result: data.result }
                  : { error: unreadable },
              );
            else if ('progress' in data && typeof data.progress?.detail === 'string')
              report(data.progress);
            else finish({ error: unreadable });
          };
          worker.onerror = (event) =>
            finish({ error: event.message || 'The inspection worker stopped.' });
          worker.onmessageerror = () => finish({ error: unreadable });
          const input = await copyMeshes(request.parts, report, () => active);
          if (!active || !input) return;
          const { meshes, transfer } = input;
          inputBytes = inspectionMeshBytes(meshes);
          worker.postMessage({ meshes, distance: request.distance }, transfer);
        } catch (error) {
          finish({ error: (error as Error).message });
        }
      },
      settle ? 100 : 0,
    );
    return () => {
      if (!active) return;
      release();
      if (taskId) cancelTask(taskId, 'Inspection stopped because the view or parts changed');
    };
  }, [request, cache, cached]);
  const current = completed?.request === request ? completed : null;
  const result = request.enabled && request.parts.length >= 2 ? (current?.result ?? cached) : null;
  return {
    settings,
    count: request.parts.length,
    status: !request.enabled
      ? 'off'
      : request.parts.length < 2
        ? 'empty'
        : current?.cancelled
          ? 'cancelled'
          : current?.error
            ? 'error'
            : result
              ? 'ready'
              : 'working',
    result,
    error: current?.error,
    progress: progress?.request === request ? progress.value : null,
    cancel: () => cancelCurrent.current?.(),
    retry: () => setRetryId((id) => id + 1),
  } as const;
}

export type InspectionState = ReturnType<typeof useInspection>;
