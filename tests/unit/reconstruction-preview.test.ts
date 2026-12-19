import { expect, it, vi } from 'vitest';
import { keepRefineWorker, reconstructionPreview } from '../../src/core/reconstruct/preview';
import type { CleanResult } from '../../src/core/refine-clean';
import { cleanDefaults, reconstructionDefaults } from '../../src/core/refine-clean-settings';
import { buffersOf, runRefineRequest, type RefineRequest } from '../../src/core/refine-model';
import { modelOf } from '../helpers/refine';
import { rippledSphere } from '../helpers/soft-edges';

type Request = Extract<RefineRequest, { type: 'clean' }>;
function request(): Request {
  return {
    type: 'clean',
    model: modelOf(rippledSphere(1, { step: 0.095 })),
    input: { ...cleanDefaults, reconstruction: { ...reconstructionDefaults }, triangles: null },
  };
}

it('rechecks paint, strength and exclusions against the unchanged scan after transferring the result', () => {
  const get = reconstructionPreview();
  const base = request();
  const run = (req: Request, reuse: boolean) => {
    const data = structuredClone(req);
    const progress: number[] = [];
    const result = runRefineRequest(
      data,
      (f) => progress.push(f),
      undefined,
      get(data),
    ) as CleanResult;
    expect(progress.at(-1)).toBe(1);
    expect(progress.includes(0.06)).toBe(!reuse);
    const reply = structuredClone(result, { transfer: buffersOf(result) });
    expect(reply.moved.length).toBeGreaterThan(0);
    return reply;
  };
  const first = run(base, false);
  const patch = Uint32Array.from(
    { length: Math.floor(base.model.mesh.triangleCount / 3) },
    (_, i) => i,
  );
  for (const changes of [{}, { excluded: patch }, { triangles: patch }]) {
    const next = structuredClone(base);
    Object.assign(next.input, changes);
    next.input.reconstruction!.strength = 0.67;
    next.input.reconstruction!.outside = 0.15;
    const repeated = run(next, true);
    const fresh = runRefineRequest(next, () => {});
    expect(repeated).toEqual(fresh);
  }
  expect(run(base, true)).toEqual(first);
});

it('invalidates the proposal on a changed input, placement, topology or fit parameter', () => {
  const base = request();
  for (const edit of [
    (r: Request) => (r.model.mesh.position[15] += 1e-12),
    (r: Request) => (r.model.mesh.placement[0] *= -1),
    (r: Request) => (r.model.mesh.crease[2] = 1),
    (r: Request) => r.model.topology.neighbours[3]++,
    (r: Request) => (r.model.step *= 1.001),
    (r: Request) => (r.input.reconstruction!.detail = 0.2),
    (r: Request) => (r.input.reconstruction!.bridge = false),
    (r: Request) => (r.input.reconstruction!.heal = true),
    (r: Request) => (r.input.reconstruction!.subdivide = true),
  ]) {
    const get = reconstructionPreview();
    const original = get(structuredClone(base));
    expect(original).toBeDefined();
    const next = structuredClone(base);
    edit(next);
    expect(get(next)).not.toBe(original);
    expect(get(structuredClone(base))).not.toBe(original);
  }
});

it('drops a large snapshot and releases its worker instead of retaining a proposal', () => {
  const data = request();
  data.model.mesh.position = new Float64Array(2 * 1024 * 1024);
  expect(keepRefineWorker(data)).toBe(false);
  expect(reconstructionPreview()(data)).toBeUndefined();
});

it('discards a fit between sessions without sending a reply to the next job', async () => {
  const messages: { fraction?: number; result?: CleanResult }[] = [];
  type Message = Request | { type: 'release' };
  const host = {
    onmessage: null as ((e: MessageEvent<Message>) => void) | null,
    postMessage: (data: (typeof messages)[number]) => messages.push(data),
  };
  vi.stubGlobal('self', host);
  try {
    await import('../../src/core/refine.worker');
    const send = (data: Message) =>
      host.onmessage!({ data: structuredClone(data) } as MessageEvent<Message>);
    const sample = request();
    for (const reuse of [false, true, false]) {
      if (!reuse) {
        send({ type: 'release' });
        expect(messages).toHaveLength(0);
      }
      send(sample);
      expect(messages.at(-1)?.result?.moved.length).toBeGreaterThan(0);
      expect(messages.some(({ fraction }) => fraction === 0.06)).toBe(!reuse);
      messages.length = 0;
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
