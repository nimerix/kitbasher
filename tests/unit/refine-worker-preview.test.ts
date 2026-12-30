import { BoxGeometry, Matrix4 } from 'three';
import { expect, it, vi } from 'vitest';
import { cleanDefaults, reconstructionDefaults } from '../../src/core/refine-clean-settings';
import { detectDefaults } from '../../src/core/refine-detect';
import { detectRefineJob, releaseIdleRefineWorker } from '../../src/core/refine-job';
import { refineModelInput, type RefineRequest } from '../../src/core/refine-model';
import { keepRefineWorker, refineWorkerPreview } from '../../src/core/refine-worker-preview';
import { modelOf } from '../helpers/refine';

type Detect = Extract<RefineRequest, { type: 'detect' }>;
function request(): Detect {
  return {
    type: 'detect',
    model: modelOf(new BoxGeometry()),
    options: { ...detectDefaults, triangles: null },
  };
}

it('can check different searches against one scan but never carries decisions across an edit', () => {
  const base = request();
  base.model.noise = 0;
  const get = refineWorkerPreview();
  const original = get(structuredClone(base))!.edges;
  expect(original).toBeDefined();
  const scoped = structuredClone(base);
  scoped.options = { ...base.options, kind: 'edge', triangles: new Uint32Array([1]), minLength: 2 };
  expect(get(scoped)?.edges).toBe(original);

  for (const edit of [
    (r: Detect) => (r.model.mesh.position[10] += 1e-12),
    (r: Detect) => (r.model.mesh.placement[12] = -0),
    (r: Detect) => (r.model.mesh.flipped = true),
    (r: Detect) => r.model.mesh.weldOf[2]++,
    (r: Detect) => r.model.mesh.corners[3]++,
    (r: Detect) => r.model.mesh.crease[2]++,
    (r: Detect) => r.model.mesh.touched[2]++,
    (r: Detect) => (r.model.mesh.color = new Float32Array(3 * r.model.mesh.vertexCount)),
    (r: Detect) => r.model.topology.neighbours[3]++,
    (r: Detect) => r.model.topology.trianglesOf[3]++,
    (r: Detect) => (r.model.noise = -0),
    (r: Detect) => (r.model.step += 1e-12),
  ]) {
    const checks = get(structuredClone(base))!.edges;
    const changed = structuredClone(base);
    edit(changed);
    expect(get(changed)?.edges).not.toBe(checks);
    expect(get(structuredClone(base))?.edges).not.toBe(checks);
  }
});

it('keeps at most one fit or set of checks and counts the entire stored buffer', () => {
  const base = request();
  const { model } = base;
  const clean: RefineRequest = {
    type: 'clean',
    model,
    input: { ...cleanDefaults, reconstruction: { ...reconstructionDefaults }, triangles: null },
  };
  const get = refineWorkerPreview();
  const fit = get(clean)!;
  expect(fit.edges).toBeUndefined();
  const first = get(base)!.edges;
  expect(get(clean)).not.toBe(fit);
  expect(get(base)!.edges).not.toBe(first);

  const large = structuredClone(base);
  large.model.mesh.position = new Float64Array((30 * 1024 * 1024) / 8).subarray(0, 24);
  const regions: Detect = { ...base, options: { ...base.options, kind: 'region' } };
  expect(keepRefineWorker(large)).toBe(false);
  expect(keepRefineWorker(regions)).toBe(false);
  const interrupt: RefineRequest[] = [
    large,
    regions,
    { type: 'surface', model, input: { pick: 0, kind: 'auto', reach: 'wide' } },
    { type: 'build', input: refineModelInput(new BoxGeometry(), new Matrix4()) },
  ];
  for (const other of interrupt) {
    const checks = get(base)!.edges;
    expect(get(other)).toBeUndefined();
    expect(get(base)!.edges).not.toBe(checks);
  }
});

it('retires the Detect worker after an abort, failure or ineligible search', async () => {
  const { model, options } = request();
  const workers: Detector[] = [];
  class Detector {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    postMessage = vi.fn();
    terminate = vi.fn();
    constructor() {
      workers.push(this);
    }
  }
  vi.stubGlobal('Worker', Detector);
  const detect = (controller = new AbortController()) =>
    detectRefineJob(model, options, controller.signal, () => {});
  const complete = async () => {
    const job = detect();
    const worker = workers.at(-1)!;
    worker.onmessage!({ data: { result: [] } });
    await job;
    return worker;
  };
  try {
    const first = await complete();
    const controller = new AbortController();
    const pending = detect(controller);
    expect(first.postMessage).toHaveBeenCalledTimes(2);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(first.terminate).toHaveBeenCalledOnce();

    const second = await complete();
    const failed = detect();
    second.onmessage!({ data: { error: 'detection failed' } });
    await expect(failed).rejects.toThrow('detection failed');
    expect(second.terminate).toHaveBeenCalledOnce();

    const third = await complete();
    options.kind = 'region';
    const last = await complete();
    expect(last).not.toBe(third);
    expect(third.terminate).toHaveBeenCalledOnce();
    expect(last.terminate).toHaveBeenCalledOnce();
  } finally {
    releaseIdleRefineWorker();
    vi.unstubAllGlobals();
  }
});
