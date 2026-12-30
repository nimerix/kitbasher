import { Matrix4, PlaneGeometry } from 'three';
import { expect, it, vi } from 'vitest';
import * as curve from '../../src/core/refine-curve';
import type { RefineProposal } from '../../src/core/refine-detect';
import { DetectionMatches } from '../../src/core/refine-matching';
import { buildRefineMesh } from '../../src/core/refine-mesh';
import type { RefineFeature } from '../../src/core/store';
import type { Vec3 } from '../../src/core/types';

const mesh = buildRefineMesh(new PlaneGeometry(2, 1, 2, 1), new Matrix4());
const comparisons = () => new DetectionMatches(mesh, () => true);
function guide(...points: Vec3[]): RefineProposal {
  return {
    type: 'edge',
    input: {
      width: null,
      strength: 1,
      closed: false,
      joints: [],
      segments: [{ kind: 'line', points: points.map((position) => ({ position, triangle: 0 })) }],
    },
  };
}

function kept(feature: RefineProposal): RefineFeature {
  return { id: 'kept', feature, origin: 'hand', state: 'pending' };
}

function applied(points: Vec3[], closed = false): RefineFeature {
  return {
    ...kept(guide([0, 3, 0], [1, 3, 0])),
    state: 'accepted',
    curve: {
      closed,
      points: Float64Array.from(points.flat()),
      lengths: new Float64Array(points.length),
      corner: new Uint8Array(points.length),
    },
  };
}

it('counts four of five samples at the distance limit, but rejects three or a wider gap', () => {
  const matches = comparisons();
  const edge = guide([0, 0, 0], [0.75, 0, 0]);
  const covers = (start: number, y: number, z = 0) =>
    matches.repeatsKept(edge, [
      applied([
        [start, y, z],
        [0.75, y, z],
      ]),
    ]);
  expect(covers(0.1875, 0.15)).toBe(true);
  expect(covers(0.375, 0)).toBe(false);
  expect(covers(0, 0.15000000000000002)).toBe(false);
  // Squaring and summing these offsets would round back down to 0.15 squared.
  expect(covers(0, -0.07992495305000963, -0.1269330606262756)).toBe(false);
});

it('uses the closing span of a solved curve only after acceptance', () => {
  const matches = comparisons();
  const points: Vec3[] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 1, 0],
    [1, 1, 0],
    [1, 0, 0],
  ];
  const edge = guide([0, 0, 0], [1, 0, 0]);
  expect(matches.repeatsKept(edge, [applied(points)])).toBe(false);
  const closed = applied(points, true);
  expect(matches.repeatsKept(edge, [{ ...closed, state: 'pending' }])).toBe(false);
  expect(matches.repeatsKept(edge, [closed])).toBe(true);
});

it('indexes each long guide once and still finds a reversed guide on the boundary', () => {
  const edge = guide([0, 0, 0], [100, 0, 0]);
  const other = kept(guide([100, 0.15, 0], [0, 0.15, 0]));
  const distant = kept(guide([0, 1, 0], [100, 1, 0]));
  const matches = comparisons();
  const build = vi.spyOn(curve, 'curveBoxes');
  try {
    expect(matches.repeatsKept(edge, [distant])).toBe(false);
    expect(matches.repeatsKept(edge, [distant, other])).toBe(true);
    expect(matches.repeatsKept(edge, [other])).toBe(true);
    expect(build).toHaveBeenCalledTimes(2);
  } finally {
    build.mockRestore();
  }
});

it('checks the last span of an indexed curve, including its wrap back to the start', () => {
  const points: Vec3[] = Array.from({ length: 40 }, (_, i) => [i, 5, 0]);
  points.unshift([0, 0, 0]);
  points.push([39, 0, 0]);
  const matches = comparisons();
  const vertical = guide([39, 4, 0], [39, 1, 0]);
  const across = guide([1, 0, 0], [38, 0, 0]);
  const open = applied(points);
  expect(matches.repeatsKept(vertical, [open])).toBe(true);
  expect(matches.repeatsKept(across, [open])).toBe(false);
  expect(matches.repeatsKept(across, [applied(points, true)])).toBe(true);
});

it('requires a majority in a single retained region, even when two overlap', () => {
  const matches = comparisons();
  const region = (...ids: number[]): RefineProposal => ({
    type: 'region',
    input: {
      triangles: Uint32Array.from(ids),
      treatment: 'flatten',
      shape: 'auto',
      strength: 1,
      keepDetail: true,
      detail: null,
      blend: null,
    },
  });
  const all = region(0, 1, 2, 3);
  expect(matches.repeatsKept(all, [kept(region(0, 1)), kept(region(1, 2))])).toBe(false);
  expect(matches.repeatsKept(all, [kept(region(0, 1, 2))])).toBe(true);
  expect(matches.repeatsKept(all, [kept(region(2, 1, 0))])).toBe(true);
});
