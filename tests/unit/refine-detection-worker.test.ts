import { expect, it, vi } from 'vitest';
import * as detection from '../../src/core/refine-detect';
import * as edge from '../../src/core/refine-edge';
import {
  buffersOf,
  runRefineRequest,
  type RefineRequest,
  unpackProposals,
} from '../../src/core/refine-model';
import { modelOf } from '../helpers/refine';
import { softBox } from '../helpers/soft-edges';

type Request = Extract<RefineRequest, { type: 'detect' }>;
type Message = Request | { type: 'release' };

it('detects afresh and only reuses unchanged edge checks until the worker is released', async () => {
  const model = modelOf(softBox([2, 1.5, 1], 0.3, { step: 0.14 }));
  const messages: unknown[] = [];
  const host = {
    onmessage: null as ((e: MessageEvent<Message>) => void) | null,
    postMessage(data: unknown, options?: StructuredSerializeOptions) {
      const buffers = buffersOf(data);
      messages.push(structuredClone(data, options));
      for (const buffer of buffers) expect(buffer.byteLength).toBe(0);
    },
  };
  vi.stubGlobal('self', host);
  const detect = vi.spyOn(detection, 'detectFeatures');
  const solve = vi.spyOn(edge, 'solveEdge');
  try {
    await import('../../src/core/refine.worker');
    const send = (data: Message) =>
      host.onmessage!({ data: structuredClone(data) } as MessageEvent<Message>);
    const checks = () => solve.mock.calls.map(([, , input]) => input);
    const fresh = (changes: Partial<detection.DetectOptions> = {}) => {
      const options = { ...detection.detectDefaults, triangles: null, ...changes };
      const request: Request = { type: 'detect', model, options };
      const expected: unknown[] = [];
      solve.mockClear();
      const result = unpackProposals(
        runRefineRequest(structuredClone(request), (fraction) =>
          expected.push({ type: 'progress', fraction }),
        ),
      );
      expected.push({ result });
      const edges = result.filter((p) => p.type === 'edge').length;
      return { request, expected, checks: checks(), counts: [edges, result.length - edges] };
    };
    const run = (reference: ReturnType<typeof fresh>, inputs: edge.EdgeInput[]) => {
      detect.mockClear();
      solve.mockClear();
      send(reference.request);
      expect(messages).toStrictEqual(reference.expected);
      expect(detect).toHaveBeenCalledTimes(1);
      expect(solve).toHaveBeenCalledTimes(inputs.length);
      expect(checks()).toStrictEqual(inputs);
      messages.length = 0;
    };

    const original = fresh();
    const longer = fresh({ minLength: 2 });
    const sensitive = fresh({ sensitivity: 0.65 });
    expect(original.counts).toEqual([12, 6]);
    expect(longer.counts).toEqual([8, 4]);
    expect(original.checks).toHaveLength(12);
    expect(longer.checks).toHaveLength(8);
    for (const input of longer.checks) expect(original.checks).toContainEqual(input);
    expect(sensitive.checks.length).toBeGreaterThan(0);
    for (const input of sensitive.checks) expect(original.checks).not.toContainEqual(input);

    run(original, original.checks);
    run(original, []);
    run(longer, []);
    run(original, []);
    run(sensitive, sensitive.checks);
    send({ type: 'release' });
    expect(messages).toHaveLength(0);
    run(sensitive, sensitive.checks);
  } finally {
    solve.mockRestore();
    detect.mockRestore();
    vi.unstubAllGlobals();
  }
}, 15_000);
