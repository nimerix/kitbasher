import { kernelFactory, page } from './geometry-kernel';
import type { VertexNormals } from './refine-curvature';
import type { RefineMesh, RefineTopology } from './refine-mesh';
import binary from './refine-wasm';

const createKernel = kernelFactory(binary);

/** Find three nearby patches for Square, retaining each source vertex.
 * If the queue fills up, use the growable TypeScript heap from the start. */
export function patchSearchKernel(
  n: number,
  topology: RefineTopology,
  position: Float64Array,
  label: Int32Array,
  reach: number,
) {
  const { triangleStart, trianglesOf, neighbourStart, neighbours } = topology;
  if (
    n < 4096 ||
    position.length < 3 * n ||
    triangleStart.length !== n + 1 ||
    neighbourStart.length !== n + 1 ||
    triangleStart[n] > trianglesOf.length ||
    neighbourStart[n] > neighbours.length
  )
    return null;
  const arrays = [
    position.subarray(0, n * 3),
    triangleStart,
    trianglesOf,
    neighbourStart,
    neighbours,
    label,
  ];
  const capacity = 3 * n;
  // Entry zero in the one-based heap stays empty. Each seed records a
  // vertex and patch. Results have three 16-byte slots and a count per vertex.
  const heapBytes = (capacity + 1) * 16;
  const seedBytes = capacity * 8;
  const inputBytes = arrays.reduce((sum, array) => sum + array.byteLength, 0);
  const kernel = createKernel(heapBytes + seedBytes + inputBytes + 49 * n);
  if (!kernel) return null;
  const { buffer } = kernel;
  const heap = page,
    seeds = heap + heapBytes;
  const distance = new Float64Array(buffer, seeds + seedBytes, 3 * n).fill(Infinity);
  const patch = new Int32Array(buffer, distance.byteOffset + distance.byteLength, 3 * n).fill(-1);
  const from = new Int32Array(buffer, patch.byteOffset + patch.byteLength, 3 * n).fill(-1);
  const [xyz, incident, faces, start, adjacent, labels, end] = copyArrays(
    buffer,
    from.byteOffset + from.byteLength,
    arrays,
  );
  const count = new Uint8Array(buffer, end, n);
  const run = kernel.exports.nearbyPatches as (...args: number[]) => number;
  if (
    !run(
      n,
      reach,
      xyz,
      incident,
      faces,
      start,
      adjacent,
      labels,
      label.length,
      patch.byteOffset,
      distance.byteOffset,
      from.byteOffset,
      count.byteOffset,
      heap,
      seeds,
      capacity,
    )
  )
    return null;
  // The solver and subsequent cuts don't need to retain the queue or graph.
  return {
    patch: patch.slice(),
    distance: distance.slice(),
    from: from.slice(),
    count: count.slice(),
  };
}

function copyArrays(buffer: ArrayBuffer, offset: number, arrays: ArrayBufferView[]) {
  const addresses = arrays.map((array) => {
    const address = offset;
    new Uint8Array(buffer, offset, array.byteLength).set(
      new Uint8Array(array.buffer, array.byteOffset, array.byteLength),
    );
    offset += array.byteLength;
    return address;
  });
  addresses.push(offset);
  return addresses;
}

/** Eight contiguous neighbours per vertex and an overflow region for larger fans. */
function paddedSize(start: Uint32Array) {
  let size = 0;
  for (let v = 0; v < start.length - 1; v++) size += Math.max(8, start[v + 1] - start[v]);
  return size;
}

// Diffusion pads with a zero sentinel and reads the tail sequentially.
// Searches jump between rows, so index their tails and pad with the
// current vertex, which the search has already marked as visited.
function padNeighbours(
  start: Uint32Array,
  neighbours: Uint32Array,
  ids: Uint32Array,
  tail?: Uint32Array,
) {
  const count = start.length - 1;
  let extra = 8 * count;
  for (let v = 0; v < count; v++) {
    let j = start[v];
    const end = start[v + 1],
      pad = tail ? v : count;
    if (tail) tail[v] = extra;
    for (let k = 0; k < 8; k++) {
      // The search checks several stamps before writing any of them.
      // Use the ordinary rows if those candidates are not distinct.
      if (tail && k && j < end && neighbours[j] <= neighbours[j - 1]) return false;
      ids[8 * v + k] = j < end ? neighbours[j++] : pad;
    }
    while (j < end) ids[extra++] = neighbours[j++];
  }
  if (tail) tail[count] = extra;
  return true;
}

function traversal(
  start: Uint32Array,
  neighbours: Uint32Array,
  fields: number,
  reuse?: ReturnType<typeof filterKernel>,
) {
  const count = start.length - 1;
  if (start[0] !== 0 || start[count] > neighbours.length) return null;
  if (start[count] < neighbours.length) neighbours = neighbours.subarray(0, start[count]);
  let six = 0;
  for (let i = 0; i < count; i++) if (start[i + 1] - start[i] === 6) six++;
  // Regular grids repeat the same visit pattern and do better skipping
  // duplicate writes. Irregular rows can visit four candidates at a time.
  const regular = six >= count * 0.9;
  // Include an extra queue entry for a duplicate after the last vertex.
  const fixed = fields + start.byteLength + count * 8 + 4;
  // Sharpen can borrow the weights and normals between filtering
  // passes, but the pair table starting at reuse.start must survive.
  const available = reuse ? reuse.start.byteOffset - page : 0;
  const allocate = (bytes: number) =>
    reuse && bytes <= available ? reuse.scratch : createKernel(bytes);
  const size = regular ? 0 : paddedSize(start);
  const packedBytes = fixed + size * 4;
  const compactBytes = fixed + neighbours.byteLength;
  const fitsCompactOnly = compactBytes <= available && packedBytes > available;
  const padded = regular || fitsCompactOnly ? null : allocate(packedBytes);
  const kernel = padded ?? allocate(compactBytes);
  if (!kernel) return null;
  const { buffer } = kernel;
  const rows = page + fields,
    links = rows + start.byteLength;
  const offsets = new Uint32Array(buffer, rows, count + 1);
  const ids = new Uint32Array(buffer, links, padded ? size : neighbours.length);
  // See expand in native/refine.c. Keep compact rows when padding
  // alone would put the job over the memory limit.
  let layout = regular ? 1 : 0;
  if (padded && padNeighbours(start, neighbours, ids, offsets)) layout = 2;
  else {
    offsets.set(start);
    ids.set(neighbours);
  }
  const queue = links + ids.byteLength;
  const stamps = queue + (count + 1) * 4;
  if (reuse) new Uint32Array(buffer, stamps, count).fill(0);
  return { kernel, rows, links, queue, stamps, layout };
}

/** The normal and position snapshots stay fixed until every sharpen displacement is known. */
export function sharpenKernel(
  position: Float64Array,
  normal: Float64Array,
  start: Uint32Array,
  neighbours: Uint32Array,
  radius2: number,
  rings: number,
  strength: number,
  limit: number,
  reuse?: ReturnType<typeof filterKernel>,
) {
  const count = start.length - 1;
  if (count < 4096) return null;
  const graph = traversal(start, neighbours, position.byteLength + normal.byteLength, reuse);
  if (!graph) return null;
  const { kernel, rows: offsets, links, queue, stamps, layout } = graph;
  const [p, n] = copyArrays(kernel.buffer, page, [position, normal]);
  const sharpen = kernel.exports.sharpen as (...params: number[]) => number;
  return (v: number) =>
    sharpen(v, radius2, rings, strength, limit, p, n, offsets, links, queue, stamps, layout);
}

/** Use the compiled inner loop only for meshes large enough to amortize copying. */
export function curvatureKernel(
  mesh: RefineMesh,
  topology: RefineTopology,
  normals: VertexNormals,
) {
  const count = mesh.weldedCount;
  if (count < 4096) return null;
  const { neighbourStart, neighbours } = topology;
  const position = mesh.position.subarray(0, count * 3);
  const n = normals.normals;
  const graph = traversal(neighbourStart, neighbours, 56 + position.byteLength + n.byteLength);
  if (!graph) return null;
  const { kernel, rows: starts, links, queue, stamps, layout } = graph;
  const { buffer } = kernel;
  const ring = kernel.exports.ring as (...params: number[]) => void;
  const out = new Float64Array(buffer, page, 7);
  for (let i = 0; i < count; i++) if (neighbourStart[i] !== neighbourStart[i + 1]) normals.of(i);
  const [points, directions] = copyArrays(buffer, page + out.byteLength, [position, n]);
  // Repeated visits to the same vertex still need independent marks.
  let mark = 0;
  return (
    v: number,
    limit: number,
    ex: number,
    ey: number,
    ez: number,
    fx: number,
    fy: number,
    fz: number,
  ) => {
    ring(
      v,
      ++mark,
      limit,
      ex,
      ey,
      ez,
      fx,
      fy,
      fz,
      points,
      directions,
      starts,
      links,
      queue,
      stamps,
      out.byteOffset,
      layout,
    );
    return out;
  };
}

/**
 * The local smoothing graph is built directly in the kernel's memory.
 * Each anchor has at most one queue entry per local vertex and each
 * gathered vertex is returned once, in first-discovery order.
 */
export function smoothingKernel(count: number, edges: number, radius: number) {
  if (count < 4096) return null;
  const kernel = createKernel(12 * edges + 22 * count + 4);
  if (!kernel) return null;
  const { buffer } = kernel;
  const gather = kernel.exports.gather as (...params: number[]) => number;
  const length = new Float64Array(buffer, page, edges);
  const distance = new Float64Array(buffer, page + length.byteLength, count).fill(radius);
  const neighbours = new Uint32Array(buffer, distance.byteOffset + distance.byteLength, edges);
  const start = new Uint32Array(buffer, neighbours.byteOffset + neighbours.byteLength, count + 1);
  const gathered = new Uint32Array(buffer, start.byteOffset + start.byteLength, count);
  const queue = gathered.byteOffset + gathered.byteLength;
  const barrier = new Uint8Array(buffer, queue + count * 4, count);
  const queued = barrier.byteOffset + barrier.byteLength;
  return {
    length,
    distance,
    neighbours,
    start,
    gathered,
    barrier,
    search(v: number) {
      return gather(
        v,
        radius,
        count,
        start.byteOffset,
        neighbours.byteOffset,
        length.byteOffset,
        barrier.byteOffset,
        queue,
        queued,
        distance.byteOffset,
        gathered.byteOffset,
      );
    },
  };
}

/** Store the face geometry next to the ordered pairs so filtering needs no
 * extra copy. Each pass consumes the last result before reusing its storage.
 * The degree bound is even, so both banks of doubles are aligned. */
export function filterKernel(count: number, capacity: number) {
  if (count < 4096) return null;
  // Each unordered pair can be visited twice. Bias and logWeights in
  // refine.c each need one extra double for trailing reverse visits.
  const kernel = createKernel(12 * capacity + 64 * count + 4 + 2 * 8);
  if (!kernel) return null;
  const { buffer, exports } = kernel;
  const values = new Float64Array(buffer, page, capacity / 2),
    bias = new Float64Array(buffer, values.byteOffset + values.byteLength + 8, capacity / 2),
    normals = new Float64Array(buffer, bias.byteOffset + bias.byteLength + 8, 3 * count),
    centres = new Float64Array(buffer, normals.byteOffset + 24 * count, 3 * count),
    areas = new Float64Array(buffer, centres.byteOffset + 24 * count, count),
    start = new Uint32Array(buffer, areas.byteOffset + 8 * count, count + 1),
    ids = new Uint32Array(buffer, start.byteOffset + start.byteLength, capacity),
    first = new Uint32Array(buffer, ids.byteOffset + ids.byteLength, count);
  const prepare = exports.bias as (...args: number[]) => void;
  const logWeights = exports.logWeights as (...args: number[]) => number;
  const bilateral = exports.bilateral as (...args: number[]) => void;
  function filter(
    normal: Float64Array,
    centre: Float64Array,
    area: Float64Array,
    spatial: number,
    similar: number,
    rounds: number,
    progress: () => void,
    // In a region the outer ring only supplies inputs. Each round needs
    // one fewer ring. Every active prefix includes all earlier neighbours.
    ends?: Uint32Array,
  ) {
    if (normal !== normals) normals.set(normal);
    if (centre !== centres) centres.set(centre);
    if (area !== areas) areas.set(area);
    prepare(
      ends?.[0] ?? count,
      start.byteOffset,
      ids.byteOffset,
      centres.byteOffset,
      spatial,
      bias.byteOffset,
    );
    let current = normals,
      next = centres;
    for (let round = 0; round < rounds; round++) {
      const limit = ends?.[round] ?? count;
      // Use the host's Math.exp for the same rounding as the portable
      // path. Cross the Wasm boundary by block instead of once per pair.
      for (let row = 0; row < limit; row += 512) {
        const end = Math.min(row + 512, limit);
        const to = logWeights(
          row,
          end,
          start.byteOffset,
          ids.byteOffset,
          first.byteOffset,
          bias.byteOffset,
          values.byteOffset,
          similar,
          current.byteOffset,
        );
        let j = first[row];
        for (; j + 3 < to; j += 4) {
          const x = values[j],
            y = values[j + 1],
            z = values[j + 2],
            w = values[j + 3];
          values[j] = Math.exp(x);
          values[j + 1] = Math.exp(y);
          values[j + 2] = Math.exp(z);
          values[j + 3] = Math.exp(w);
        }
        for (; j < to; j++) values[j] = Math.exp(values[j]);
        bilateral(
          row,
          end,
          start.byteOffset,
          ids.byteOffset,
          first.byteOffset,
          values.byteOffset,
          areas.byteOffset,
          current.byteOffset,
          next.byteOffset,
        );
      }
      [current, next] = [next, current];
      progress();
    }
    return current;
  }

  function fit(
    position: Float64Array,
    normal: Float64Array,
    weight: Float32Array,
    corners: Uint32Array,
    faceStart: Uint32Array,
    faces: Uint32Array,
    rounds: number,
  ) {
    // Bias and bilateral weights have no readers until the next filtering
    // pass recomputes them. Leave its connectivity and normal buffer intact.
    if (corners.length > 3 * count) return false;
    const inputs = [position, weight, corners, faceStart, faces];
    if (inputs.reduce((n, a) => n + a.byteLength, page) > normals.byteOffset) return false;
    const [p, w, c, s, f] = copyArrays(buffer, page, inputs);
    if (normal !== normals) normals.set(normal);
    const fitNormals = exports.fit as (...args: number[]) => void;
    fitNormals(
      corners.length / 3,
      weight.length,
      rounds,
      p,
      normals.byteOffset,
      w,
      c,
      s,
      f,
      centres.byteOffset,
    );
    position.set(new Float64Array(buffer, p, position.length));
    return true;
  }

  function buildPairs(faceStart: Uint32Array, faces: Uint32Array, corners: Uint32Array) {
    const used = corners.length / 3;
    if (used > count) return null;
    // Borrow the not-yet-written face geometry for the inputs and three
    // count-sized scratch arrays. Sparse graphs can still build in JS.
    const needed = faceStart.byteLength + faces.byteLength + corners.byteLength + 12 * used;
    if (needed > start.byteOffset - normals.byteOffset) return null;
    const [row, facesAt, cs, scratch] = copyArrays(buffer, normals.byteOffset, [
      faceStart,
      faces,
      corners,
    ]);
    const build = exports.pairs as (...args: number[]) => number;
    return build(
      used,
      values.length,
      row,
      facesAt,
      cs,
      start.byteOffset,
      ids.byteOffset,
      first.byteOffset,
      values.byteOffset,
      scratch,
    );
  }
  const geometry = { normal: normals, centre: centres, area: areas };
  return { values, bias, start, ids, first, geometry, filter, fit, buildPairs, scratch: kernel };
}

/** On dense reconstruction passes, keep all rounds in the same private memory.
 * A partial selection or a collapsed face omits corners from the incidence
 * list, so those must still gather normals from the individual rows. */
export function relaxKernel(
  mesh: RefineMesh,
  topology: RefineTopology,
  index: Uint32Array,
  gain: Float64Array,
  pin: Float32Array,
  rounds: number,
  check: () => void,
) {
  const count = mesh.weldedCount;
  if (count < 4096 || topology.trianglesOf.length !== index.length) return false;
  const position = mesh.position.subarray(0, count * 3);
  const inputs = [position, gain, index, topology.neighbourStart, topology.neighbours, pin];
  // Store double sums first and float normals last to keep the doubles aligned.
  const kernel = createKernel(inputs.reduce((n, a) => n + a.byteLength, 36 * count));
  if (!kernel) return false;
  const { buffer, exports } = kernel;
  const [p, g, idx, start, nb, anchors, normals] = copyArrays(buffer, page + 24 * count, inputs);
  const relax = exports.relax as (...args: number[]) => void;
  for (let t = 0; t < rounds; t++) {
    check();
    relax(count, index.length, mesh.flipped ? -1 : 1, p, idx, start, nb, anchors, g, page, normals);
  }
  position.set(new Float64Array(buffer, p, position.length));
  return true;
}

/** Capture positions once for repeated queries on a fixed surface.
 * The returned view is valid until the next search. */
export function connectedKernel(mesh: RefineMesh, topology: RefineTopology, limit: number) {
  const count = mesh.weldedCount;
  if (count < 4096) return null;
  const { neighbourStart, neighbours } = topology;
  // A complete breadth-first layer can be much larger than the
  // requested prefix at a very high-valence pole. Stop mid-row in JS there.
  if (count > 4 * limit) {
    for (let v = 0; v < count; v++)
      if (neighbourStart[v + 1] - neighbourStart[v] > 4 * limit) return null;
  }
  const position = mesh.position.subarray(0, 3 * count);
  const graph = traversal(neighbourStart, neighbours, position.byteLength);
  if (!graph) return null;
  const { kernel, rows: start, links: nb, queue, stamps, layout } = graph;
  const { buffer, exports } = kernel;
  const [p] = copyArrays(buffer, page, [position]);
  const ids = new Uint32Array(buffer, queue, Math.min(count, limit));
  const ball = exports.ball as (...args: number[]) => number;
  let mark = 0;
  return (v: number, radius: number) => {
    const end = ball(v, ++mark, radius * radius, ids.length, p, start, nb, queue, stamps, layout);
    return ids.subarray(0, end);
  };
}

type NeighbourGraph = Pick<RefineTopology, 'neighbourStart' | 'neighbours'>;

/** Eight neighbours per vertex plus a tail for larger fans. Align the
 * following workspace for both scalar and paired signals. */
function diffusionGraph(
  topology: NeighbourGraph,
  bytes: number,
  reuse?: ReturnType<typeof filterKernel>,
) {
  const { neighbourStart, neighbours } = topology;
  const count = neighbourStart.length - 1;
  if (count < 4096) return null;
  // Pad the common rows so the WebAssembly loop can always read eight
  // values. Keep every remaining neighbour in original order after them.
  const size = paddedSize(neighbourStart);
  const required = neighbourStart.byteLength + size * 4 + bytes + 15;
  // Depth can overwrite old filter weights and normals. Leave the pair
  // table from reuse.start onwards intact for Polish.
  const shared = reuse && page + required <= reuse.start.byteOffset ? reuse.scratch : null;
  const kernel = shared ?? createKernel(required);
  if (!kernel) return null;
  const { buffer } = kernel;
  const [start, nb] = copyArrays(buffer, page, [neighbourStart]);
  const ids = new Uint32Array(buffer, nb, size);
  padNeighbours(neighbourStart, neighbours, ids);
  return { kernel, start, nb, offset: (nb + size * 4 + 15) & ~15 };
}

/** Laplacian passes over the same neighbourhood for Depth. */
export function depthKernel(
  graph: NeighbourGraph,
  values: Float64Array,
  fixed: Uint8Array,
  reuse?: ReturnType<typeof filterKernel>,
) {
  const count = fixed.length;
  if (graph.neighbourStart.length !== count + 1 || values.length !== 3 * count) return null;
  const stride = 24 * (count + 1);
  const packed = diffusionGraph(graph, 2 * stride + count, reuse);
  if (!packed) return null;
  const { kernel, start, nb, offset: a } = packed;
  const pass = kernel.exports.laplace as (...args: number[]) => void;
  const { buffer } = kernel;
  const positions = new Float64Array(buffer, a, count * 3);
  positions.set(values);
  const b = a + stride,
    mask = b + stride;
  new Uint8Array(buffer, mask, count).set(fixed);
  // The padded neighbourhood reads a zero XYZ just past both fields.
  // A borrowed buffer may still have weights or normals in those slots.
  if (reuse) {
    new Float64Array(buffer, a + values.byteLength, 3).fill(0);
    new Float64Array(buffer, b + values.byteLength, 3).fill(0);
  }
  return {
    positions,
    step(lambda: number, mu: number) {
      pass(count, start, nb, mask, a, b, lambda);
      pass(count, start, nb, mask, b, a, mu);
    },
  };
}

/** Prepare one graph for many diffusion passes on different fields. */
export function diffuseKernel(
  topology: RefineTopology,
  keep: number,
  spread: number,
  check?: () => void,
) {
  const count = topology.neighbourStart.length - 1;
  const graph = diffusionGraph(topology, (count + 1) * 8);
  if (!graph) return null;
  const { kernel, start, nb, offset: a } = graph;
  const { buffer, exports } = kernel;
  // Both arrays have a zero sentinel element outside the visible view.
  const src = new Float32Array(buffer, a, count),
    dst = new Float32Array(buffer, a + 4 * (count + 1), count);
  const diffuse = exports.diffuse as (...args: number[]) => void;
  return (values: Float32Array, steps: number) => {
    src.set(values);
    let from = src,
      to = dst;
    for (let t = 0; t < steps; t++) {
      if (!(t & 7)) check?.();
      diffuse(count, start, nb, from.byteOffset, to.byteOffset, keep, spread);
      [from, to] = [to, from];
    }
    values.set(from);
    return values;
  };
}

// A detection pass can solve thousands of small fits synchronously. Borrow
// a single two-page instance, returning it only after all reweighting rounds.
// Larger clouds and overlapping calls always have their own workspace.
let spareFit: ReturnType<typeof createKernel> = null;
let clearingFit = false;
function clearFit() {
  spareFit = null;
  clearingFit = false;
}

export function fitEquations(points: Float64Array, size: number) {
  const count = points.length / 3;
  if (
    points.length % 3 !== 0 ||
    count < 96 ||
    (size !== 4 && size !== 5 && size !== 6) ||
    typeof WebAssembly === 'undefined'
  )
    return null;
  // XYZ, weights, current and trial residuals. A cone stores a full frame
  // in each of six states. A cylinder or sphere uses at most five states.
  const entries = size === 6 ? 48 : 35;
  const bytes = 8 * (count * 6 + entries + size * size + size);
  const kernel = bytes <= page && spareFit ? spareFit : createKernel(bytes);
  if (!kernel) return null;
  if (kernel === spareFit) spareFit = null;
  const { buffer, exports } = kernel;
  const [p, w] = copyArrays(buffer, page, [points]);
  const weights = new Float64Array(buffer, w, count);
  const current = new Float64Array(buffer, w + 8 * count, count);
  const next = new Float64Array(buffer, w + 16 * count, count);
  const states = new Float64Array(buffer, w + 24 * count, entries);
  const normal = new Float64Array(buffer, states.byteOffset + states.byteLength, size * size);
  const gradient = new Float64Array(buffer, normal.byteOffset + normal.byteLength, size);
  function writeState(column: number, state: Float64Array) {
    if (size !== 6) {
      states.set(state, column * 7);
      return;
    }
    const at = 8 * column;
    const sign = state[6] < 0 ? -1 : 1;
    for (let i = 0; i < 3; i++) {
      states[at + i] = state[i];
      states[at + 3 + i] = sign * state[i + 3];
    }
    states[at + 6] = Math.cos(sign * state[6]);
    states[at + 7] = Math.sin(sign * state[6]);
  }
  const form = exports.equations as (...args: number[]) => void;
  const loss = exports.loss as (...args: number[]) => number;
  let released = false;
  return {
    normal,
    gradient,
    current,
    next,
    weights,
    probe: writeState,
    release() {
      if (released || bytes > page) return;
      released = true;
      spareFit = kernel;
      if (!clearingFit) {
        clearingFit = true;
        queueMicrotask(clearFit);
      }
    },
    cost(state: Float64Array, residual: Float64Array) {
      writeState(0, state);
      return loss(count, size, p, states.byteOffset, w, residual.byteOffset);
    },
    solve(h: number, residual: Float64Array) {
      form(
        count,
        size,
        h,
        p,
        states.byteOffset,
        w,
        residual.byteOffset,
        normal.byteOffset,
        gradient.byteOffset,
      );
    },
  };
}

/** Work on three XYZ fields, each with a zero sentinel past the last vertex.
 * Only the final positions need copying. The second stage can reuse
 * the storage occupied by the original coordinates and constraints. */
export function fairKernel(
  topology: RefineTopology,
  position: Float64Array,
  goal: Float64Array,
  pin: Float32Array,
  near: Uint8Array,
) {
  const n = topology.neighbourStart.length - 1;
  if (position.length !== 3 * n || goal.length !== 3 * n || pin.length !== n || near.length !== n)
    return null;
  const stride = Math.ceil((24 * (n + 1)) / 16) * 16;
  const inputs = [position, goal, pin, near];
  const graph = diffusionGraph(
    topology,
    inputs.reduce((total, v) => total + v.byteLength, 3 * stride),
  );
  if (!graph) return null;
  const { kernel, start, nb, offset: a } = graph;
  const { buffer, exports } = kernel;
  const [p, target, w, depth] = copyArrays(buffer, a + 3 * stride, inputs);
  const from = new Float64Array(buffer, a, n * 3);
  from.set(position);
  const delta = new Float64Array(buffer, a + 2 * stride, n * 3);
  const pass = exports.fair as (...args: number[]) => void;
  return {
    from,
    to: new Float64Array(buffer, a + stride, n * 3),
    delta,
    move(src: Float64Array, dst: Float64Array, spread: boolean, rolling: boolean) {
      pass(
        n,
        start,
        nb,
        p,
        target,
        w,
        depth,
        src.byteOffset,
        dst.byteOffset,
        delta.byteOffset,
        Number(spread),
        Number(rolling),
      );
    },
    // A pair of double fields and their weights need 40*n+32 bytes.
    // The inputs above occupy 53*n bytes for n >= 4096.
    bendGraph: { kernel, start, nb, offset: p },
  };
}

/** Pair the signed bend with its confidence through all 48 passes. */
export function bendKernel(
  topology: RefineTopology,
  bend: Float64Array,
  weight: Float64Array,
  share: Float64Array,
  steps: number,
  report: (step: number) => void,
  reuse?: ReturnType<typeof fairKernel>,
) {
  const count = bend.length;
  const graph = reuse?.bendGraph ?? diffusionGraph(topology, 32 * (count + 1) + 8 * count);
  if (!graph) return false;
  const { kernel, start, nb, offset: a } = graph;
  let from = new Float64Array(kernel.buffer, a, (count + 1) * 2);
  let to = new Float64Array(kernel.buffer, a + 16 * (count + 1), (count + 1) * 2);
  const mix = new Float64Array(kernel.buffer, a + 32 * (count + 1), count);
  // Clear the sentinel and the initially untouched destination rows.
  if (reuse) {
    from.fill(0, 2 * count);
    to.fill(0);
  }
  mix.set(share);
  for (let v = 0; v < count; v++) {
    from[2 * v] = bend[v];
    from[2 * v + 1] = weight[v];
  }
  const pass = kernel.exports.bendBlur as (...args: number[]) => void;
  for (let step = 0; step < steps; step++) {
    if (!(step & 7)) report(step);
    pass(count, start, nb, from.byteOffset, to.byteOffset, mix.byteOffset);
    [from, to] = [to, from];
  }
  for (let v = 0; v < count; v++) {
    bend[v] = from[2 * v];
    weight[v] = from[2 * v + 1];
  }
  return true;
}

/**
 * Quadric residuals for whole-mesh noise sampling. On a regular triangulated
 * grid each new ring adds six more vertices than the last. When samples
 * visit too little of the mesh the portable fit wins by avoiding the copy.
 */
export function noiseSamples(
  mesh: RefineMesh,
  topology: RefineTopology,
  samples: number,
  rings: number,
  tolerance: number,
) {
  const n = mesh.weldedCount;
  if (
    samples < 256 ||
    samples > n ||
    !Number.isInteger(rings) ||
    rings < 1 ||
    rings > 24 ||
    n > 3 * samples * (3 * rings * (rings + 1) + 1)
  )
    return null;
  const { triangleStart, trianglesOf, neighbourStart, neighbours } = topology;
  const { position, weldOf, corners, triangleCount } = mesh;
  // Bound the seven-column fit separately. The traversal can still reach
  // every vertex. A larger neighbourhood retries the fit in TypeScript.
  const capacity = Math.min(n, 16384);
  const arrays = [position, triangleStart, trianglesOf, neighbourStart, neighbours];
  const size =
    arrays.reduce((sum, a) => sum + a.byteLength, 0) +
    12 * triangleCount +
    (12 + 4 + 4 + 1) * n +
    (capacity * 7 + samples) * 8;
  if (size + page > 64 * 1024 * 1024) return null;
  const kernel = createKernel(size);
  if (!kernel) return null;
  const { buffer, exports } = kernel;
  const design = page,
    result = design + capacity * 7 * 8;
  const [p, incident, faces, start, adjacent, indices] = copyArrays(
    buffer,
    result + samples * 8,
    arrays,
  );
  const index = new Uint32Array(buffer, indices, triangleCount * 3);
  for (let i = 0; i < index.length; i++) index[i] = weldOf[corners[i]];
  const normal = indices + index.byteLength,
    queue = normal + 12 * n,
    stamp = queue + 4 * n,
    known = stamp + 4 * n;
  const run = exports.noise as (...args: number[]) => number;
  const used = run(
    n,
    samples,
    rings,
    mesh.flipped ? -1 : 1,
    tolerance,
    p,
    indices,
    incident,
    faces,
    start,
    adjacent,
    normal,
    known,
    queue,
    stamp,
    capacity,
    design,
    result,
  );
  return used < 0 ? null : new Float64Array(buffer, result, used);
}
