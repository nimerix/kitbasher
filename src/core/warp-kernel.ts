import type { WarpGrid } from './warp-grid';
import type { WarpModel } from './warp-model';
import { kernelFactory, maxKernelBytes, page } from './geometry-kernel';
import binary from './warp-wasm';

const createKernel = kernelFactory(binary);

/** Build the free-node matrix and its work vectors once per constraint
 * pattern. Both solvers read the same arrays. There is no per-frame copy. */
export function warpLinearSystem(
  diagonalValues: Float64Array,
  starts: Uint32Array,
  cols: number[],
  entries: number[],
) {
  const count = diagonalValues.length;
  const bytes =
    8 * (2 * count + entries.length + 5 * 3 * count) + 4 * (starts.length + cols.length);
  const kernel = count >= 128 ? createKernel(bytes) : null;
  const buffer = kernel?.buffer ?? new ArrayBuffer(bytes);
  let offset = kernel ? page : 0;
  const doubles = (n: number) => {
    const out = new Float64Array(buffer, offset, n);
    offset += out.byteLength;
    return out;
  };
  const diagonal = doubles(count);
  const inverseDiagonal = doubles(count);
  const values = doubles(entries.length);
  const rhs = doubles(count * 3),
    x = doubles(count * 3),
    r = doubles(count * 3),
    p = doubles(count * 3),
    q = doubles(count * 3);
  const rowStart = new Uint32Array(buffer, offset, starts.length);
  const columns = new Uint32Array(buffer, offset + rowStart.byteLength, cols.length);
  diagonal.set(diagonalValues);
  for (let k = 0; k < count; k++) inverseDiagonal[k] = diagonal[k] > 0 ? 1 / diagonal[k] : 0;
  rowStart.set(starts);
  columns.set(cols);
  values.set(entries);
  const solve = kernel?.exports.solve as ((...args: number[]) => void) | undefined;
  const run = solve
    ? (iterations: number, tolerance: number) =>
        solve(
          count,
          diagonal.byteOffset,
          inverseDiagonal.byteOffset,
          rowStart.byteOffset,
          columns.byteOffset,
          values.byteOffset,
          rhs.byteOffset,
          x.byteOffset,
          r.byteOffset,
          p.byteOffset,
          q.byteOffset,
          iterations,
          tolerance,
        )
    : null;
  return { diagonal, inverseDiagonal, rowStart, columns, values, rhs, x, r, p, q, run };
}

/** The directed edges and their weights are constant across iterations.
 * Store them with the rotation matrices. The host still owns the constraints
 * and the authoritative positions and quaternions for the current gesture. */
export function warpRotations(
  grid: WarpGrid,
  free: Uint32Array,
  vectors: Float64Array,
  weights: Float64Array,
  used: number,
) {
  const { fixed, edgeStart, edges } = grid;
  const n = fixed.length;
  if (
    free.length < 128 ||
    edgeStart.length !== n + 1 ||
    edgeStart[0] !== 0 ||
    edgeStart[n] !== edges.length ||
    vectors.length !== edges.length * 3 ||
    weights.length !== edges.length
  )
    return null;
  const bytes =
    8 * (16 * n + vectors.length + 3 * free.length) +
    free.byteLength +
    edgeStart.byteLength +
    edges.byteLength;
  const kernel = createKernel(bytes, used);
  if (!kernel) return null;
  const { buffer } = kernel;
  let offset = page;
  const doubles = (length: number) => {
    const view = new Float64Array(buffer, offset, length);
    offset += view.byteLength;
    return view;
  };
  const copy = (array: Uint32Array) => {
    const address = offset;
    new Uint32Array(buffer, offset, array.length).set(array);
    offset += array.byteLength;
    return address;
  };
  const rotation = doubles(n * 9),
    points = doubles(n * 3),
    quaternions = doubles(n * 4),
    weighted = doubles(vectors.length),
    contributions = doubles(3 * free.length);
  for (const i of free) if (i >= n) return null;
  for (let i = 0; i < n; i++) if (edgeStart[i + 1] < edgeStart[i]) return null;
  for (let e = 0; e < edges.length; e++) {
    if (edges[e] >= n) return null;
    for (let d = 0; d < 3; d++) weighted[e * 3 + d] = weights[e] * vectors[e * 3 + d];
  }
  const nodes = copy(free),
    starts = copy(edgeStart),
    neighbors = copy(edges);
  const assemble = kernel.exports.assemble as (...args: number[]) => void;
  const rotate = kernel.exports.rotate as (...args: number[]) => void;
  return {
    rotation,
    assemble(rhs: Float64Array) {
      assemble(
        free.length,
        nodes,
        starts,
        neighbors,
        weighted.byteOffset,
        rotation.byteOffset,
        contributions.byteOffset,
      );
      rhs.set(contributions);
    },
    fit(positions: Float64Array, rotations: Float64Array, steps: number) {
      if (positions.length !== points.length || rotations.length !== quaternions.length)
        return false;
      points.set(positions);
      quaternions.set(rotations);
      rotate(
        free.length,
        nodes,
        starts,
        neighbors,
        weighted.byteOffset,
        rotation.byteOffset,
        points.byteOffset,
        quaternions.byteOffset,
        steps,
      );
      rotations.set(quaternions);
      return true;
    },
  };
}

/** Preserve the same order for equally distant nodes. Compute edge lengths
 * once with Math.hypot so both paths queue the same double precision values.
 * Larger frontiers or insufficient memory fall back to the growable JS heap. */
export function nearestWarpNodes(
  starts: Uint32Array,
  neighbors: Uint32Array,
  nodes: Uint32Array,
  rest: Float32Array | Float64Array,
  slots: number,
) {
  const n = starts.length - 1;
  if (
    neighbors.length < 20000 ||
    starts[0] !== 0 ||
    starts[n] !== neighbors.length ||
    rest.length < 3 * n ||
    !Number.isInteger(slots) ||
    slots < 1 ||
    slots > 255
  )
    return null;
  for (const node of nodes) if (node >= n) return null;
  const initial = Math.min(750000, Math.max(65536, neighbors.length, nodes.length));
  // Each accepted source can queue another entry for the same edge. A
  // dense grid can exceed the initial reservation several times over.
  const arrays = neighbors.length * 12 + 4 * (starts.length + nodes.length) + n * (slots * 8 + 1);
  const heap = page + Math.ceil(arrays / 16) * 16;
  const kernel = createKernel(heap - page + (initial + 1) * 16);
  if (!kernel) return null;
  const { buffer, memory } = kernel;
  // Index zero is unused. Limit the queue to 32 MiB inside the job cap.
  const capacity = (buffer.byteLength - heap) / 16 - 1;
  const maxPages = Math.floor(Math.min(heap + 32 * 1024 * 1024, maxKernelBytes) / page);
  let offset = page;
  const length = new Float64Array(buffer, offset, neighbors.length);
  offset += length.byteLength;
  const copy = (array: Uint32Array) => {
    const address = offset;
    new Uint32Array(buffer, offset, array.length).set(array);
    offset += array.byteLength;
    return address;
  };
  const adjacencyStart = copy(starts),
    adjacency = copy(neighbors),
    sources = copy(nodes);
  const foundNode = offset;
  const foundDist = foundNode + 4 * n * slots;
  const count = foundDist + 4 * n * slots;
  for (let v = 0; v < n; v++) {
    if (starts[v + 1] < starts[v] || starts[v + 1] > neighbors.length) return null;
    for (let e = starts[v]; e < starts[v + 1]; e++) {
      const u = neighbors[e];
      if (u >= n) return null;
      length[e] = Math.hypot(
        rest[u * 3] - rest[v * 3],
        rest[u * 3 + 1] - rest[v * 3 + 1],
        rest[u * 3 + 2] - rest[v * 3 + 2],
      );
      if (!Number.isFinite(length[e])) return null;
    }
  }
  const run = kernel.exports.nearest as (...args: number[]) => number;
  if (
    !run(
      slots,
      adjacencyStart,
      adjacency,
      length.byteOffset,
      nodes.length,
      sources,
      count,
      foundNode,
      foundDist,
      heap,
      capacity,
      maxPages,
    )
  )
    return null;
  // Growing WebAssembly memory detaches all previous views.
  return {
    foundNode: new Uint32Array(memory.buffer, foundNode, n * slots),
    foundDist: new Float32Array(memory.buffer, foundDist, n * slots),
    count: new Uint8Array(memory.buffer, count, n),
  };
}

/** Dense indexed previews accumulate normals in face order. Copying a
 * whole position buffer is only worthwhile for a large affected patch. */
function normalKernel(model: WarpModel, used: number) {
  const { index, region, positions } = model;
  const { interiorVertices, faces } = region;
  if (!index || positions.length % 3 || positions.length > 12 * interiorVertices.length)
    return null;
  const bytes = faces.length * 12 + positions.length * 8;
  const kernel = createKernel(bytes, used);
  if (!kernel) return null;
  const { buffer } = kernel;
  const corners = new Uint32Array(buffer, page, faces.length * 3);
  for (let i = 0; i < faces.length; i++) {
    for (let k = 0; k < 3; k++) {
      const g = index[faces[i] * 3 + k];
      if (!(3 * g + 2 < positions.length)) return null;
      corners[i * 3 + k] = g;
    }
  }
  const points = new Float32Array(buffer, page + corners.byteLength, positions.length);
  const sums = new Float32Array(buffer, points.byteOffset + points.byteLength, positions.length);
  const run = kernel.exports.normalSum as (...args: number[]) => void;
  return (values: Float32Array) => {
    if (values.length !== points.length) return null;
    points.set(values);
    run(
      corners.length,
      corners.byteOffset,
      points.byteOffset,
      sums.byteOffset,
      positions.length / 3,
    );
    return sums;
  };
}

/** For unindexed scans, pack just the consecutive runs of painted faces.
 * Avoid a copy per triangle on sparse, fragmented selections. */
function flatKernel(model: WarpModel, used: number) {
  const { faces } = model.region;
  if (model.index) return null;
  const spans: { from: number; end: number; offset: number; normals: Float32Array }[] = [];
  const pairs: number[] = [];
  for (let i = 0; i < faces.length;) {
    let j = i + 1;
    while (j < faces.length && faces[j] === faces[j - 1] + 1) j++;
    pairs.push(i, j);
    if (pairs.length * 32 > faces.length || (faces[j - 1] + 1) * 9 > model.positions.length)
      return null;
    i = j;
  }
  const kernel = createKernel(faces.length * 2 * 9 * 4, used);
  if (!kernel) return null;
  const { buffer } = kernel;
  const points = new Float32Array(buffer, page, faces.length * 9);
  const normals = new Float32Array(buffer, page + points.byteLength, points.length);
  for (let i = 0; i < pairs.length; i += 2) {
    const a = pairs[i],
      b = pairs[i + 1];
    spans.push({
      from: faces[a] * 9,
      end: (faces[b - 1] + 1) * 9,
      offset: a * 9,
      normals: normals.subarray(a * 9, b * 9),
    });
  }
  const run = kernel.exports.flat as (...args: number[]) => number;
  return (positions: Float32Array, out: Float32Array) => {
    if (positions.length !== model.positions.length || out.length !== model.positions.length)
      return false;
    for (const span of spans) points.set(positions.subarray(span.from, span.end), span.offset);
    if (!run(points.length / 3, points.byteOffset, normals.byteOffset)) return false;
    for (const span of spans) out.set(span.normals, span.from);
    return true;
  };
}

/** Compact only the immutable bindings used by the interior. Maps and
 * shifts are written directly into the module on each drag frame. */
function skinKernel(model: WarpModel) {
  const { region, binding, restWorld } = model;
  const n = model.grid.nodes.length,
    v = region.interior.length;
  if (
    v < 4096 ||
    binding.node.length !== 4 * region.weldedCount ||
    binding.weight.length !== binding.node.length ||
    restWorld.length !== 3 * region.weldedCount ||
    binding.base.length !== restWorld.length ||
    model.inverse.length !== 16 ||
    binding.half.length !== 3 * n
  )
    return null;
  const bytes = restWorld.byteLength + 8 * (3 * v + 18 * n + 22) + 4 * 9 * v;
  const kernel = createKernel(bytes);
  if (!kernel) return null;
  const { buffer } = kernel;
  let at = page;
  const doubles = (count: number) => {
    const view = new Float64Array(buffer, at, count);
    at += view.byteLength;
    return view;
  };
  const world = doubles(restWorld.length),
    map = doubles(9 * n),
    shift = doubles(3 * n),
    nodePos = doubles(3 * n),
    half = doubles(3 * n),
    base = doubles(3 * v),
    inverse = doubles(16),
    bounds = doubles(6);
  world.set(restWorld);
  half.set(binding.half);
  const vertices = new Uint32Array(buffer, at, v);
  at += vertices.byteLength;
  const node = new Uint32Array(buffer, at, v * 4);
  at += node.byteLength;
  const weight = new Float32Array(buffer, at, v * 4);
  vertices.set(region.interior);
  const moved = new Uint8Array(region.weldedCount);
  for (let i = 0; i < v; i++) {
    const g = vertices[i];
    if (g >= region.weldedCount) return null;
    moved[g] = 1;
    for (let k = 0; k < 4; k++) {
      const id = binding.node[4 * g + k];
      if (id !== 0xffffffff && id >= n) return null;
      node[4 * i + k] = id;
      weight[4 * i + k] = binding.weight[4 * g + k];
    }
    for (let k = 0; k < 3; k++) base[3 * i + k] = binding.base[3 * g + k];
  }
  const localize = kernel.exports.localize as (...args: number[]) => void;
  const run = kernel.exports.skin as (...args: number[]) => number;
  return {
    world,
    map,
    shift,
    moved,
    writeLocal(positions: Float32Array, box: Float64Array) {
      inverse.set(model.inverse);
      localize(v, vertices.byteOffset, world.byteOffset, inverse.byteOffset, bounds.byteOffset);
      box.set(bounds);
      // The compiled skin succeeds only if every interior weld was written.
      // Its corners need no individual validity check.
      const { interiorVertices, weldOf } = region;
      for (let i = 0; i < interiorVertices.length; i++) {
        const g = interiorVertices[i],
          w = weldOf[g];
        positions[g * 3] = world[w * 3];
        positions[g * 3 + 1] = world[w * 3 + 1];
        positions[g * 3 + 2] = world[w * 3 + 2];
      }
    },
    apply: (positions: Float64Array) => {
      if (positions.length !== nodePos.length) return false;
      nodePos.set(positions);
      return run(
        v,
        vertices.byteOffset,
        node.byteOffset,
        weight.byteOffset,
        base.byteOffset,
        half.byteOffset,
        map.byteOffset,
        shift.byteOffset,
        nodePos.byteOffset,
        world.byteOffset,
      );
    },
  };
}

/** Limit the combined module memory for each cached preview to 128 MiB. */
export function warpEvaluationKernels(model: WarpModel) {
  const compiled = skinKernel(model);
  const used = compiled?.world.buffer.byteLength ?? 0;
  const normals = model.normals && model.region.faces.length >= 8192;
  return {
    compiled,
    sums: normals ? normalKernel(model, used) : null,
    flat: normals ? flatKernel(model, used) : null,
  };
}
