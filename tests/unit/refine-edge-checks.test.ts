import { expect, it, vi } from 'vitest';
import type { GuidePoint } from '../../src/core/refine-band';
import type { EdgeInput } from '../../src/core/refine-edge';
import { EdgeChecks } from '../../src/core/refine-edge-checks';

function guide(edit?: (input: EdgeInput) => void): EdgeInput {
  const input: EdgeInput = {
    segments: [
      {
        kind: 'arc',
        points: [
          { triangle: 1, position: [0, 0, 0] },
          { triangle: 2, position: [0.5, 1, 0] },
          { triangle: 3, position: [1, 0, 0] },
        ],
      },
    ],
    joints: [],
    closed: false,
    width: null,
    strength: 1,
  };
  edit?.(input);
  return input;
}

it('reuses decisions across copies, including refusals, only within one snapshot', () => {
  const checks = new EdgeChecks();
  const input = guide();
  expect(checks.check(input, () => false)).toBe(false);
  input.segments[0].points[1].position[1] += Number.EPSILON;
  expect(checks.check(input, () => true)).toBe(true);
  expect(checks.check(guide(), () => true)).toBe(false);
  expect(checks.check(structuredClone(input), () => false)).toBe(true);
  expect(new EdgeChecks().check(guide(), () => true)).toBe(true);
});

it('distinguishes exact guide settings, ordered points, triangle IDs and signed zero', () => {
  const checks = new EdgeChecks();
  const solve = vi.fn(() => true);
  const inputs = [
    guide(),
    guide((g) => (g.segments[0].points[0].position[2] = -0)),
    guide((g) => (g.segments[0].points[1].triangle = 5)),
    guide((g) => g.segments[0].points.reverse()),
    guide((g) => {
      g.segments[0].kind = 'line';
      g.segments[0].points.pop();
    }),
    guide((g) => (g.segments[0].kind = 'spline')),
    guide((g) => (g.width = 0.2)),
    guide((g) => (g.strength = 0.5)),
    ...(['sharp', 'smooth'] as const).map((joint) =>
      guide((g) => {
        g.closed = true;
        g.joints = [joint];
      }),
    ),
  ];
  for (const input of inputs) {
    checks.check(input, solve);
    expect(checks.check(structuredClone(input), () => false)).toBe(true);
  }
  expect(solve).toHaveBeenCalledTimes(inputs.length);
});

it('propagates exceptions without storing a decision', () => {
  const checks = new EdgeChecks();
  expect(() =>
    checks.check(guide(), () => {
      throw new Error('solve failed');
    }),
  ).toThrow('solve failed');
  expect(checks.check(guide(), () => true)).toBe(true);
  expect(checks.check(guide(), () => false)).toBe(true);
});

it('bypasses extended, malformed, nonfinite and oversized guides', () => {
  const checks = new EdgeChecks();
  checks.check(guide(), () => true);
  for (const input of [
    guide((g) => (g.fit = 1)),
    guide((g) => (g.path = true)),
    guide((g) => g.segments.push(g.segments[0])),
    guide((g) => (g.closed = true)),
    guide((g) => (g.width = Infinity)),
    guide((g) => (g.strength = NaN)),
    guide((g) => (g.segments[0].points[0].triangle = -1)),
    guide((g) => (g.segments[0].points[0].position[2] = NaN)),
    guide((g) => g.segments[0].points[0].position.pop()),
    guide((g) => g.segments[0].points.pop()),
    guide((g) => (g.segments[0].points = Array(3))),
    guide((g) => {
      const segment = g.segments[0];
      segment.kind = 'spline';
      segment.points = Array(129).fill(segment.points[0]);
    }),
  ]) {
    expect(checks.check(input, () => false)).toBe(false);
    expect(checks.check(input, () => true)).toBe(true);
  }
});

it('bounds entry count and total key size while preserving earlier hits', () => {
  for (const long of [false, true]) {
    const checks = new EdgeChecks();
    const input = guide();
    const segment = input.segments[0];
    if (long) {
      segment.kind = 'spline';
      segment.points = Array.from({ length: 128 }, (_, triangle): GuidePoint => ({
        triangle,
        position: [Math.PI, Math.E, Math.SQRT2],
      }));
    }
    const first = segment.points[0];
    const count = long ? 100 : 1024;
    for (let i = 0; i < count; i++) {
      first.triangle = i;
      checks.check(input, () => true);
    }
    if (!long) expect(checks.check(input, () => false)).toBe(true);
    first.triangle = count;
    expect(checks.check(input, () => true)).toBe(true);
    expect(checks.check(input, () => false)).toBe(false);
    first.triangle = 0;
    expect(checks.check(input, () => false)).toBe(true);
  }
});
