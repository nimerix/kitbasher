import { describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Euler, Matrix3, Matrix4, Quaternion, SphereGeometry, Vector3 } from 'three';
import { partMatrix } from '../../src/core/geometry';
import type { Part, Vec3 } from '../../src/core/types';
import { bindPoint, bindRegion } from '../../src/core/warp-bind';
import { buildWarpGrid } from '../../src/core/warp-grid';
import { warpLinearSystem, warpRotations } from '../../src/core/warp-kernel';
import { buildWarpRegion } from '../../src/core/warp-region';
import {
  createWarpState,
  skinMapOf,
  solveWarp,
  warpDragIterations,
  warpResponse,
  warpSettleIterations,
  warpSettleTolerance,
  type WarpConstraint,
  type WarpState,
} from '../../src/core/warp-solve';

const cap = [...Array(1500).keys()];
const offset: Vec3 = [1, 2, 3];

async function sphere(faces: number[] | null, matrix = new Matrix4()) {
  const region = buildWarpRegion(new SphereGeometry(10, 64, 48), faces);
  const restWorld = new Float32Array(region.rest.length);
  const v = new Vector3();
  for (let i = 0; i < region.weldedCount; i++)
    v.fromArray(region.rest, i * 3)
      .applyMatrix4(matrix)
      .toArray(restWorld, i * 3);
  const grid = await buildWarpGrid(region, 2);
  const binding = bindRegion(region, grid, restWorld);
  const restNodes = new Float64Array(grid.nodes.length * 3);
  grid.nodes.forEach((w, n) => restNodes.set(restWorld.subarray(w * 3, w * 3 + 3), n * 3));

  /** A point at the centre of the region triangle nearest a mesh-local direction. */
  const point = (direction: Vec3, move: Vec3 = [0, 0, 0]): WarpConstraint => {
    const d = new Vector3(...direction).normalize();
    const centre = new Vector3();
    let best = 0,
      bestDot = -Infinity;
    for (let t = 0; t < region.faces.length; t++) {
      centre.set(0, 0, 0);
      for (let k = 0; k < 3; k++)
        centre.add(v.fromArray(region.rest, region.triangles[t * 3 + k] * 3));
      const dot = centre.normalize().dot(d);
      if (dot > bestDot) [best, bestDot] = [t, dot];
    }
    const rest: Vec3 = [0, 0, 0];
    for (let k = 0; k < 3; k++)
      for (let a = 0; a < 3; a++) rest[a] += restWorld[region.triangles[best * 3 + k] * 3 + a] / 3;
    const pointBinding = bindPoint(region, binding, restWorld, region.faces[best], [
      1 / 3,
      1 / 3,
      1 / 3,
    ]);
    return {
      ...pointBinding,
      rest,
      target: [rest[0] + move[0], rest[1] + move[1], rest[2] + move[2]],
    };
  };
  const deformed = (c: WarpConstraint, state: WarpState) => deformedOn(grid, restNodes, c, state);
  return { grid, restNodes, point, deformed, state: createWarpState(restNodes) };
}

/** Where skinning puts a constrained point: each node's skin map applied to its offset. */
function deformedOn(
  grid: Awaited<ReturnType<typeof buildWarpGrid>>,
  restNodes: Float64Array,
  c: WarpConstraint,
  state: WarpState,
): Vec3 {
  const out = new Vector3(...(c.fixed ?? [0, 0, 0])),
    map = new Matrix3(),
    v = new Vector3();
  const m = new Float64Array(9);
  for (let k = 0; k < c.node.length; k++) {
    const n = c.node[k];
    const rest = c.restByNode?.[k] ?? c.rest;
    skinMapOf(grid, restNodes, state, n, m);
    map.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]);
    v.set(
      rest[0] - restNodes[n * 3],
      rest[1] - restNodes[n * 3 + 1],
      rest[2] - restNodes[n * 3 + 2],
    )
      .applyMatrix3(map)
      .add(new Vector3().fromArray(state.positions, n * 3));
    out.addScaledVector(v, c.weight[k]);
  }
  return out.toArray();
}

const distance = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function expectTranslated(restNodes: Float64Array, state: WarpState) {
  let worst = 0;
  for (let n = 0; n < restNodes.length / 3; n++)
    for (let a = 0; a < 3; a++)
      worst = Math.max(
        worst,
        Math.abs(state.positions[n * 3 + a] - restNodes[n * 3 + a] - offset[a]),
      );
  expect(worst).toBeLessThan(1e-4);
}

describe('solveWarp', () => {
  it('matches the portable solve on every axis across repeated drags and settling', async () => {
    const { grid, restNodes, point } = await sphere(null);
    const count = grid.nodes.length;
    const kernel = () =>
      warpLinearSystem(new Float64Array(count), new Uint32Array(count + 1), [], []);
    expect(kernel().run).toBeTypeOf('function');
    const pins = [point([-1, 0, 0]), point([0, 0.6, -0.8])];
    const run = () => {
      // Each independent grid gets a fresh solver and reuses it on later frames.
      const independent = { ...grid };
      const state = createWarpState(restNodes);
      const handle = point([1, 0, 0]);
      const changes = [];
      for (const [i, delta] of [[0, 0, 0], [1, 0, 0], [-0.5, 1.25, 2], offset].entries()) {
        handle.target = handle.rest.map((x, a) => x + delta[a]) as Vec3;
        changes.push(
          solveWarp(
            independent,
            restNodes,
            [handle, ...pins],
            state,
            i === 3 ? warpSettleIterations : warpDragIterations,
          ),
        );
      }
      return { ...state, changes };
    };
    const actual = run();
    vi.stubGlobal('WebAssembly', undefined);
    try {
      expect(kernel().run).toBeNull();
      expect(run()).toEqual(actual);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('fits an odd final node and preserves an independently settled neighbor', async () => {
    const { grid, restNodes } = await sphere(null);
    const n = grid.nodes.length;
    // The first node is isolated. Its paired neighbor and the odd final
    // node both have nontrivial rotations.
    const size = n % 2 ? n : n - 1;
    const free = Uint32Array.from({ length: size }, (_, i) => i);
    const edges = grid.edges.slice(grid.edgeStart[1]);
    const edgeStart = grid.edgeStart.map((e, i) => (i ? e - grid.edgeStart[1] : 0));
    const vectors = new Float64Array(3 * edges.length);
    for (let i = 0; i < n; i++)
      for (let e = edgeStart[i]; e < edgeStart[i + 1]; e++)
        for (let d = 0; d < 3; d++)
          vectors[e * 3 + d] = restNodes[i * 3 + d] - restNodes[edges[e] * 3 + d];
    const weights = new Float64Array(edges.length).fill(1);
    const kernel = (neighbors: Uint32Array, used = 0) =>
      warpRotations({ ...grid, edges: neighbors, edgeStart }, free, vectors, weights, used);
    const local = kernel(edges)!;
    const { positions, rotations } = createWarpState(restNodes);
    for (let i = 0; i < n; i++) {
      positions[3 * i] = -restNodes[3 * i + 1];
      positions[3 * i + 1] = restNodes[3 * i];
    }
    expect(local.fit(positions, rotations, 3)).toBe(true);
    expect(Array.from(rotations.subarray(0, 4))).toEqual([0, 0, 0, 1]);
    expect(rotations[7]).toBeLessThan(1);
    expect(rotations[size * 4 - 1]).toBeLessThan(1);
    if (n > size) expect(rotations[n * 4 - 1]).toBe(1);
    expect(local.fit(positions.subarray(3), rotations, 3)).toBe(false);
    expect(kernel(edges, 128 * 1024 * 1024)).toBeNull();
    expect(kernel(edges.slice().fill(n, -1))).toBeNull();
  });

  it('rebuilds the response and rotations when the grid is rebound at another pose', async () => {
    const { grid, restNodes } = await sphere(null);
    const transformed = restNodes.map((v, i) => (i % 3 === 0 ? v * 2.5 : v));
    const guides = { node: [2, 5], stiffness: [10, 40], target: [1, 2, 3, -1, -2, -3] };
    const solve = (g: typeof grid, rest: Float64Array) => {
      const state = createWarpState(rest);
      const response = warpResponse(g, rest, [], guides, [], [1, 0]);
      const moved = solveWarp(g, rest, [], state, warpDragIterations, guides);
      return { response, moved, ...state };
    };
    const initial = solve(grid, restNodes);
    const rebound = solve(grid, transformed);
    expect(rebound.response).not.toEqual(initial.response);
    vi.stubGlobal('WebAssembly', undefined);
    try {
      expect(rebound).toEqual(solve({ ...grid }, transformed));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps fixed nodes exactly at rest', async () => {
    const { grid, restNodes, point, state } = await sphere(cap);
    const constraints = [point([0, 1, 0], [3, 0, 0])];
    solveWarp(grid, restNodes, constraints, state, warpSettleIterations);

    let fixed = 0,
      moved = 0;
    for (let n = 0; n < grid.nodes.length; n++) {
      const position = Array.from(state.positions.subarray(n * 3, n * 3 + 3));
      if (grid.fixed[n]) {
        fixed++;
        expect(position).toEqual(Array.from(restNodes.subarray(n * 3, n * 3 + 3)));
        expect(Array.from(state.rotations.subarray(n * 4, n * 4 + 4))).toEqual([0, 0, 0, 1]);
      } else if (distance(position, restNodes.subarray(n * 3)) > 0.5) moved++;
    }
    expect(fixed).toBeGreaterThan(0);
    expect(moved).toBeGreaterThan(0);
  });

  it('translates rigidly when every constraint moves by the same offset', async () => {
    const { grid, restNodes, point, state } = await sphere(null);
    expect(grid.fixed.includes(1)).toBe(false);
    const constraints = [
      point([1, 0, 0], offset),
      point([-0.5, 0.8, 0], offset),
      point([-0.5, -0.6, 0.7], offset),
    ];
    solveWarp(grid, restNodes, constraints, state, warpDragIterations);
    expectTranslated(restNodes, state);
  });

  it('meets a single moved point within 0.01 mm while others pin', async () => {
    const { grid, restNodes, point, deformed, state } = await sphere(null);
    const moved = point([1, 0, 0], [0, 2, 0]);
    const pins = [point([-1, 0, 0]), point([0, 0.6, -0.8]), point([0, -0.6, 0.8])];
    solveWarp(grid, restNodes, [moved, ...pins], state, warpSettleIterations);
    expect(distance(deformed(moved, state), moved.target)).toBeLessThan(0.01);
    for (const pin of pins) expect(distance(deformed(pin, state), pin.target)).toBeLessThan(0.01);
  });

  it('warm start converges below warpSettleTolerance within warpSettleIterations', async () => {
    const { grid, restNodes, point, deformed, state } = await sphere(cap);
    const handle = point([0, 1, 0]);
    const pin = point([0.5, 0.8, 0]);
    for (let frame = 1; frame <= 30; frame++) {
      const f = frame / 30;
      handle.target = [handle.rest[0], handle.rest[1] + 2 * f, handle.rest[2] + f];
      solveWarp(grid, restNodes, [handle, pin], state, warpDragIterations);
    }
    let move = Infinity;
    for (let i = 0; i < warpSettleIterations && move >= warpSettleTolerance; i++)
      move = solveWarp(grid, restNodes, [handle, pin], state, 1);
    expect(move).toBeLessThan(warpSettleTolerance);
    expect(distance(deformed(handle, state), handle.target)).toBeLessThan(0.01);
  });

  it('stays rigid in world space for a mirrored, non-uniform part', async () => {
    const part: Part = {
      id: 'part',
      name: 'Mirrored part',
      geometry: new BoxGeometry(),
      position: [20, -5, 7],
      quaternion: new Quaternion()
        .setFromEuler(new Euler(0.3, -0.4, 0.5))
        .toArray() as Part['quaternion'],
      scale: [1, 2, -1],
      color: '#aabbcc',
      visible: true,
      locked: false,
      source: 'test',
    };
    const { grid, restNodes, point, state } = await sphere(null, partMatrix(part));
    const constraints = [
      point([1, 0, 0], offset),
      point([-0.5, 0.8, 0], offset),
      point([-0.5, -0.6, 0.7], offset),
    ];
    solveWarp(grid, restNodes, constraints, state, warpDragIterations);
    expectTranslated(restNodes, state);
  });
});
