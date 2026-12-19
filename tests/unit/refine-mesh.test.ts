import { describe, expect, it, vi } from 'vitest';
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Float16BufferAttribute,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Matrix4,
  Quaternion,
  SphereGeometry,
  Vector3,
} from 'three';
import {
  buildRefineMesh,
  buildTopology,
  cloneRefineMesh,
  foldedTriangles,
  medianEdgeLength,
  moveVertex,
  rebuildTopology,
  refillRefinedGeometry,
  setTriangle,
  trimRefineMesh,
  vertexNormal,
  writeRefinedGeometry,
} from '../../src/core/refine-mesh';
import {
  highValenceBipyramid,
  changedTriangles,
  changedVertices,
  closed,
  colorMismatches,
  cornerTetrahedron,
  decodedComponent,
  duplicatesAgree,
  extent,
  fanNormalError,
  farFan,
  halfFloats,
  hasNaN,
  modelOf,
  nearWeldSeam,
  outwardFraction,
  splitEdge,
  tetrahedron,
  untouchedMismatches,
  wideFan,
  writtenVertexOf,
} from '../helpers/refine';
import { softBox } from '../helpers/soft-edges';

const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const degrees = (start: Uint32Array) =>
  Array.from({ length: start.length - 1 }, (_, v) => start[v + 1] - start[v]);

it('builds sorted topology for a closed mesh with two 40,000-valence vertices', () => {
  const count = 40_000;
  const mesh = buildRefineMesh(highValenceBipyramid(count), new Matrix4());
  let cornerReads = 0;
  const corners = new Proxy(mesh.corners, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) cornerReads++;
      return Reflect.get(target, key, target);
    },
  });
  const sort = vi.spyOn(Uint32Array.prototype, 'sort');
  const { topology, sortedRows } = (() => {
    try {
      const topology = buildTopology({ ...mesh, corners });
      return { topology, sortedRows: sort.mock.contexts.map((row) => (row as Uint32Array).length) };
    } finally {
      sort.mockRestore();
    }
  })();
  const poles = degrees(topology.neighbourStart).flatMap((degree, v) =>
    degree === count ? [v] : [],
  );
  expect(poles).toHaveLength(2);
  for (const pole of poles) {
    const row = topology.neighbours.subarray(
      topology.neighbourStart[pole],
      topology.neighbourStart[pole + 1],
    );
    expect(
      row.every((v, i) => i === 0 || v > row[i - 1]),
      `pole ${pole}`,
    ).toBe(true);
  }
  expect(cornerReads).toBeLessThanOrEqual(mesh.triangleCount * 15);
  // A pole shares every edge with two triangles. Only its distinct
  // neighbours should reach the sort.
  expect(sortedRows).toEqual([count, count]);
});

it('keeps large cut buffers aligned and trims the working margin before undo', () => {
  const source = new SphereGeometry(5, 255, 178).toNonIndexed();
  const colors = new Float32Array(source.attributes.position.count * 3).fill(0.5);
  source.setAttribute('color', new BufferAttribute(colors, 3));
  const mesh = buildRefineMesh(source, new Matrix4());
  const before = { ...mesh };
  const { middle, other } = splitEdge(mesh, 1_500);
  expect(other).toBeGreaterThanOrEqual(0);
  const saved = trimRefineMesh(mesh);

  for (const [name, stride, count] of [
    ['position', 3, mesh.weldedCount],
    ['color', 3, mesh.vertexCount],
    ['corners', 3, mesh.triangleCount],
    ['weldOf', 1, mesh.vertexCount],
  ] as const) {
    const original = before[name]!;
    const grown = mesh[name]!;
    expect(original.byteLength).toBeGreaterThanOrEqual(1024 * 1024);
    expect(grown.length % stride).toBe(0);
    expect(grown.length).toBeGreaterThan(count * stride);
    expect(grown.length / stride).toBeLessThanOrEqual(
      Math.ceil((original.length / stride) * 1.125),
    );
    expect(saved[name]).toHaveLength(stride * count);
    expect(saved[name]!.buffer.byteLength).toBe(saved[name]!.byteLength);
    if (name !== 'corners') {
      const previous = Buffer.from(original.buffer);
      expect(Buffer.from(saved[name]!.buffer, 0, previous.byteLength).equals(previous)).toBe(true);
    }
  }
  expect(saved.weldOf[saved.corners[1_500 * 3 + 1]]).toBe(middle);
  expect(saved.color!.at(-1)).toBe(0.5);
  expect(saved.touched[middle]).toBe(1);
});

it('writes and refills a large split mesh without losing moved corners or source bits', () => {
  const source = new SphereGeometry(3, 96, 64).toNonIndexed();
  const matrix = new Matrix4().makeRotationX(0.23);
  const normals = source.attributes.normal;
  const words = new Uint32Array(normals.array.buffer);
  words[0] = 0x7fc12345;
  words[1] = 0x80000000;
  const mesh = buildRefineMesh(source, matrix);
  const { middle, other } = splitEdge(mesh, 1_500);
  const topology = buildTopology(mesh);
  const preview = writeRefinedGeometry(source, matrix, mesh, topology);
  expect(preview.attributes.position.count).toBeGreaterThan(32_768);
  expect(changedTriangles(source, preview, [1_500, other])).toEqual([]);

  // Restore one welded vertex, move another and overwrite stale preview data.
  const v = mesh.weldOf[1000];
  const p = mesh.position.subarray(3 * v, 3 * v + 3);
  moveVertex(mesh, v, p[0], p[1], p[2]);
  mesh.position[3 * middle] += 0.01;
  preview.attributes.position.array.fill(-1);
  preview.attributes.normal.array.fill(-1);
  expect(refillRefinedGeometry(preview, source, matrix, mesh, topology)).toBe(true);

  // An interleaved normal takes the general per-corner copy path.
  source.setAttribute(
    'normal',
    new InterleavedBufferAttribute(new InterleavedBuffer(normals.array, 3), 3, 0),
  );
  const expected = writeRefinedGeometry(source, matrix, mesh, topology);
  for (const name of ['position', 'normal']) {
    expect(
      Buffer.from(preview.attributes[name].array.buffer).equals(
        Buffer.from(expected.attributes[name].array.buffer),
      ),
    ).toBe(true);
  }
});

it('copies only complete unchanged neighbour lists after a local cut', () => {
  const geometry = new SphereGeometry(2, 144, 96).toNonIndexed();
  const mesh = buildRefineMesh(geometry, new Matrix4());
  const next = cloneRefineMesh(mesh, true);
  splitEdge(next, 2000);
  // The same geometry corner can acquire a different welded endpoint.
  next.weldOf[next.corners[30000]] = next.weldOf[next.corners[30001]];
  const expected = buildTopology(next);
  const mask = new Uint8Array(mesh.triangleCount).fill(1);
  mask.fill(0, 7000, 7500);
  for (const scope of [undefined, mask]) {
    const old = buildTopology(mesh, scope);
    const updated = rebuildTopology(next, mesh, old);
    for (const key of Object.keys(old) as (keyof typeof old)[]) {
      expect(updated[key].buffer).not.toBe(old[key].buffer);
      expect(Buffer.from(updated[key].buffer).equals(Buffer.from(expected[key].buffer))).toBe(true);
    }
  }
});

it('keeps each incident triangle and neighbour once on repeated and collapsed faces', () => {
  const mesh = buildRefineMesh(
    new BufferGeometry()
      .setAttribute(
        'position',
        new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 3, 3, 3]), 3),
      )
      .setIndex([0, 1, 2, 0, 1, 2, 1, 1, 2, 3, 3, 3]),
    new Matrix4(),
  );
  const topology = buildTopology(mesh);
  expect([...topology.triangleStart]).toEqual([0, 2, 5, 8, 9]);
  expect([...topology.trianglesOf]).toEqual([0, 1, 0, 1, 2, 0, 1, 2, 3]);
  expect([...topology.neighbourStart]).toEqual([0, 2, 4, 6, 6]);
  expect([...topology.neighbours]).toEqual([1, 2, 0, 2, 0, 1]);

  const painted = buildTopology(mesh, new Uint8Array([0, 0, 1, 1]));
  expect([...painted.triangleStart]).toEqual([0, 0, 1, 2, 3]);
  expect([...painted.trianglesOf]).toEqual([2, 2, 3]);
  expect([...painted.neighbourStart]).toEqual([0, 0, 1, 2, 2]);
  expect([...painted.neighbours]).toEqual([2, 1]);
});

const cases = [
  ['unindexed', {}],
  ['indexed', { indexed: true }],
] as const;
describe.each(cases)('refine mesh, %s', (_, options) => {
  const source = softBox([2, 1.5, 1], 0.3, options);
  const identity = new Matrix4();
  it('writes an untouched mesh back bit for bit', () => {
    const out = writeRefinedGeometry(source, identity, buildRefineMesh(source, identity));
    expect(out.getAttribute('position').array).toEqual(source.getAttribute('position').array);
    expect(out.getAttribute('normal').array).toEqual(source.getAttribute('normal').array);
    expect(!!out.index).toBe(!!source.index);
  });
  it('gives every duplicate of a moved vertex the same bits and leaves the rest alone', () => {
    const mesh = buildRefineMesh(source, identity);
    moveVertex(mesh, 7, mesh.position[21] + 0.1, mesh.position[22], mesh.position[23]);
    const out = writeRefinedGeometry(source, identity, mesh);
    expect(duplicatesAgree(out, mesh)).toBe(true);
    const changed = changedVertices(source, out);
    expect(changed.length).toBeGreaterThan(0);
    expect(changed.every((g) => mesh.weldOf[g] === 7)).toBe(true);
    expect(closed(out)).toBe(true);
  });
});

it('has six neighbours and six triangles around a typical vertex', () => {
  const { topology } = modelOf(softBox([2, 1.5, 1], 0.3));
  expect(median(degrees(topology.neighbourStart))).toBe(6);
  expect(median(degrees(topology.triangleStart))).toBe(6);
});

it('works in world space and returns mesh-local positions', () => {
  const matrix = new Matrix4().compose(
    new Vector3(5, 0, 0),
    new Quaternion(),
    new Vector3(1, 2, -1),
  );
  const smooth = buildRefineMesh(softBox([2, 1.5, 1], 0.3, { ripple: 0, noise: 0 }), matrix);
  expect(extent(smooth.position)).toEqual([4, 6, 2].map((v) => expect.closeTo(v, 1)));

  const source = softBox([2, 1.5, 1], 0.3);
  const mesh = buildRefineMesh(source, matrix);
  expect(mesh.flipped).toBe(true);
  const size = new Box3()
    .setFromBufferAttribute(source.getAttribute('position') as BufferAttribute)
    .getSize(new Vector3());
  expect(extent(mesh.position)).toEqual(
    [size.x, size.y * 2, size.z].map((v) => expect.closeTo(v, 5)),
  );
  expect(outwardFraction(mesh, [5, 0, 0])).toBeGreaterThan(0.99);

  moveVertex(mesh, 7, mesh.position[21] + 0.1, mesh.position[22], mesh.position[23]);
  const out = writeRefinedGeometry(source, matrix, mesh);
  const vertex = mesh.weldOf.indexOf(7);
  const local = new Vector3().fromBufferAttribute(out.getAttribute('position'), vertex);
  const world = new Vector3(mesh.position[21], mesh.position[22], mesh.position[23]);
  expect(local.applyMatrix4(matrix).distanceTo(world)).toBeLessThan(1e-5);
});

it('recomputes outward normals for moved vertices under a mirroring matrix', () => {
  const matrix = new Matrix4().makeScale(1, 1, -1);
  const source = softBox([2, 1.5, 1], 0.3);
  const mesh = buildRefineMesh(source, matrix);
  moveVertex(mesh, 7, mesh.position[21], mesh.position[22], mesh.position[23]);
  const out = writeRefinedGeometry(source, matrix, mesh);
  const vertex = mesh.weldOf.indexOf(7);
  expect(changedVertices(source, out)).toContain(vertex);
  const before = new Vector3().fromBufferAttribute(source.getAttribute('normal'), vertex);
  const after = new Vector3().fromBufferAttribute(out.getAttribute('normal'), vertex);
  expect(after.length()).toBeCloseTo(1, 5);
  expect(after.dot(before)).toBeGreaterThan(0.9);
});

it('reports a triangle folded by pushing a vertex through its neighbours', () => {
  const { mesh, topology } = modelOf(softBox([2, 1.5, 1], 0.3));
  const distance = (v: number) =>
    Math.hypot(mesh.position[v * 3], mesh.position[v * 3 + 1], mesh.position[v * 3 + 2] - 1);
  let vertex = 0;
  for (let v = 1; v < mesh.weldedCount; v++) if (distance(v) < distance(vertex)) vertex = v;
  const before = mesh.position.slice();
  const around = Uint32Array.of(vertex);
  expect(foldedTriangles(mesh, topology, before, around).length).toBe(0);
  const normal = new Float32Array(3);
  vertexNormal(mesh, topology, vertex, normal);
  expect(normal[2]).toBeGreaterThan(0.95);
  // Drag the vertex across the +z face, past the far side of its ring.
  moveVertex(
    mesh,
    vertex,
    before[vertex * 3] + 0.15,
    before[vertex * 3 + 1],
    before[vertex * 3 + 2],
  );
  const folded = foldedTriangles(mesh, topology, before, around);
  const own = topology.trianglesOf.subarray(
    topology.triangleStart[vertex],
    topology.triangleStart[vertex + 1],
  );
  expect(folded.length).toBeGreaterThan(0);
  expect([...folded].every((t) => own.includes(t))).toBe(true);
  expect(mesh.touched[vertex]).toBe(1);
});

it('does not copy topology arrays unless asked', () => {
  const mesh = buildRefineMesh(softBox([2, 1.5, 1], 0.3), new Matrix4());
  expect(cloneRefineMesh(mesh, false).corners).toBe(mesh.corners);
  expect(cloneRefineMesh(mesh, true).corners).not.toBe(mesh.corners);
  expect(cloneRefineMesh(mesh, false).position).not.toBe(mesh.position);
});

describe.each(cases)('crease fans, %s', (_, options) => {
  const source = softBox([2, 1.5, 1], 0.3, options);
  /** Creases a vertex on the +z face and the two most opposite of its neighbours. */
  const creased = () => {
    const { mesh, topology } = modelOf(source);
    const p = (v: number) => new Vector3().fromArray(mesh.position, v * 3);
    let vertex = 0;
    for (let v = 1; v < mesh.weldedCount; v++)
      if (p(v).distanceTo(new Vector3(0, 0, 1)) < p(vertex).distanceTo(new Vector3(0, 0, 1)))
        vertex = v;
    const ring = [
      ...topology.neighbours.subarray(
        topology.neighbourStart[vertex],
        topology.neighbourStart[vertex + 1],
      ),
    ];
    const direction = (w: number) => p(w).sub(p(vertex)).normalize();
    const first = ring[0];
    const opposite = ring.reduce((best, w) =>
      direction(w).dot(direction(first)) < direction(best).dot(direction(first)) ? w : best,
    );
    for (const v of [vertex, first, opposite]) mesh.crease[v] = 1;
    moveVertex(mesh, vertex, ...(p(vertex).toArray() as [number, number, number]));
    return { mesh, vertex };
  };
  it('gives the corners of a crease vertex one normal per fan', () => {
    const { mesh, vertex } = creased();
    const out = writeRefinedGeometry(source, new Matrix4(), mesh);
    const normal = out.getAttribute('normal');
    const normals = new Set<string>();
    for (let i = 0; i < mesh.triangleCount * 3; i++)
      if (mesh.weldOf[mesh.corners[i]] === vertex) {
        const g = out.index ? out.index.getX(i) : i;
        normals.add([normal.getX(g), normal.getY(g), normal.getZ(g)].join());
      }
    expect(normals.size).toBe(2);
    expect(duplicatesAgree(out, mesh)).toBe(true);
    expect(closed(out)).toBe(true);
    const appended = source.index ? 1 : 0;
    expect(out.getAttribute('position').count).toBe(
      source.getAttribute('position').count + appended,
    );
  });
});

it('carries colour in the source array type and normalization', () => {
  const source = softBox([2, 1.5, 1], 0.3, { indexed: true });
  const count = source.getAttribute('position').count;
  const values = Uint8Array.from({ length: count * 4 }, (_, i) => (i * 37) % 256);
  source.setAttribute('color', new BufferAttribute(values, 4, true));
  const mesh = buildRefineMesh(source, new Matrix4());
  moveVertex(mesh, 7, mesh.position[21] + 0.1, mesh.position[22], mesh.position[23]);
  const color = writeRefinedGeometry(source, new Matrix4(), mesh).getAttribute('color');
  expect(color.array).toBeInstanceOf(Uint8Array);
  expect(color.normalized).toBe(true);
  expect(color.itemSize).toBe(4);
  expect(color.array).toEqual(values);
});

describe.each(cases)('closed cuts, %s', (_, options) => {
  const indexed = 'indexed' in options;
  const sources = [
    ['tetrahedron', tetrahedron(indexed)],
    ['soft box', softBox([2, 1.5, 1], 0.3, options)],
  ] as const;
  it.each(sources)('writes a split edge of a %s back valid and closed', (_, source) => {
    const mesh = buildRefineMesh(source, new Matrix4());
    const triangles = mesh.triangleCount;
    const { other } = splitEdge(mesh, 0);
    const out = writeRefinedGeometry(source, new Matrix4(), mesh);
    const box = out.boundingBox!,
      sphere = out.boundingSphere!;
    expect(
      hasNaN(
        out.getAttribute('position').array,
        out.getAttribute('normal').array,
        [...box.min.toArray(), ...box.max.toArray()],
        [...sphere.center.toArray(), sphere.radius],
      ),
    ).toBe(false);
    expect(closed(out)).toBe(true);
    expect((out.index?.count ?? out.getAttribute('position').count) / 3).toBe(triangles + 2);
    expect(changedTriangles(source, out, [0, other])).toEqual([]);
    expect(duplicatesAgree(out, mesh)).toBe(true);
  });
});

describe.each(cases)('near-weld seams, %s', (_, options) => {
  it('writes fan normals that match the faces as written', () => {
    const source = nearWeldSeam('indexed' in options);
    const mesh = buildRefineMesh(source, new Matrix4());
    const centre = mesh.weldOf[0];
    moveVertex(mesh, centre, mesh.position[centre * 3], mesh.position[centre * 3 + 1], 1e-6);
    const out = writeRefinedGeometry(source, new Matrix4(), mesh);
    expect(fanNormalError(out, mesh, centre)).toBeLessThan(0.5);
  });
});

it('copies untouched values in their own storage', () => {
  const source = softBox([2, 1.5, 1], 0.3, { indexed: true });
  const count = source.getAttribute('position').count;
  const position = Float64Array.from(source.getAttribute('position').array, (v) => v + 1e-9);
  source.setAttribute('position', new BufferAttribute(position, 3));
  const colors = Uint32Array.from({ length: count * 3 }, (_, i) => 16777217 + i);
  source.setAttribute('color', new BufferAttribute(colors, 3));
  const mesh = buildRefineMesh(source, new Matrix4());
  moveVertex(mesh, 7, mesh.position[21] + 0.1, mesh.position[22], mesh.position[23]);
  const out = writeRefinedGeometry(source, new Matrix4(), mesh);
  const written = out.getAttribute('position').array;
  expect(written).toBeInstanceOf(Float64Array);
  for (let g = 0; g < count; g++)
    if (mesh.weldOf[g] !== 7)
      for (let axis = 0; axis < 3; axis++)
        expect(written[g * 3 + axis]).toBe(position[g * 3 + axis]);
  const color = out.getAttribute('color').array;
  expect(color).toBeInstanceOf(Uint32Array);
  expect(color).toEqual(colors);
  expect(color[0]).toBe(16777217);
});

it('writes back a touched vertex with 50,000 triangles around it quickly', () => {
  const source = wideFan(50_000);
  const mesh = buildRefineMesh(source, new Matrix4());
  const centre = mesh.weldOf[0];
  moveVertex(mesh, centre, 0, 0, 0.1);
  const start = performance.now();
  const out = writeRefinedGeometry(source, new Matrix4(), mesh);
  expect(performance.now() - start).toBeLessThan(2000);
  expect(out.getAttribute('normal').getZ(0)).toBeGreaterThan(0.99);
});

it('places unmoved vertices at their translated world position', () => {
  const matrix = new Matrix4().compose(
    new Vector3(5.5, -1.25, 0.75),
    new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.3),
    new Vector3(1, 2, -1),
  );
  const source = softBox([2, 1.5, 1], 0.3);
  const mesh = buildRefineMesh(source, matrix);
  const position = source.getAttribute('position');
  for (const g of [0, 100, position.count - 1]) {
    const expected = new Vector3().fromBufferAttribute(position, g).applyMatrix4(matrix);
    const world = new Vector3().fromArray(mesh.position, mesh.weldOf[g] * 3);
    expect(world.distanceTo(expected)).toBeLessThan(1e-5);
  }
});

describe.each(cases)('storage that cannot hold new values, %s', (_, options) => {
  const indexed = 'indexed' in options;
  const moved = (source: ReturnType<typeof cornerTetrahedron>) => {
    const mesh = buildRefineMesh(source, new Matrix4());
    const v = mesh.weldOf[3];
    moveVertex(mesh, v, 0.1, 0.2, 0.7);
    return { mesh, out: writeRefinedGeometry(source, new Matrix4(), mesh) };
  };
  const sameStorage = (a: BufferAttribute, b: BufferAttribute) => {
    expect(b.constructor).toBe(a.constructor);
    expect(b.array.constructor).toBe(a.array.constructor);
    expect(b.normalized).toBe(a.normalized);
    expect(b.itemSize).toBe(a.itemSize);
    expect(b.array).toEqual(a.array);
  };

  it('writes a split edge of an Int16 tetrahedron closed at its true midpoint', () => {
    const source = cornerTetrahedron(
      indexed,
      (points) => new BufferAttribute(new Int16Array(points), 3),
    );
    const mesh = buildRefineMesh(source, new Matrix4());
    const { middle } = splitEdge(mesh, 0);
    const out = writeRefinedGeometry(source, new Matrix4(), mesh);
    expect(closed(out)).toBe(true);
    const position = out.getAttribute('position');
    expect(position.array).toBeInstanceOf(Float32Array);
    expect(position.normalized).toBe(false);
    const vertex = writtenVertexOf(out, mesh, middle);
    expect([0, 1, 2].map((k) => decodedComponent(position, vertex, k))).toEqual([0, 0.5, 0]);
    expect(untouchedMismatches(source, out, mesh, 'position')).toBe(0);
    expect(untouchedMismatches(source, out, mesh, 'normal')).toBe(0);
  });

  it('keeps normalized Int16 positions and Int8 normals untouched, and decodes them when moved', () => {
    const source = cornerTetrahedron(
      indexed,
      (points) =>
        new BufferAttribute(
          Int16Array.from(points, (v) => Math.round(v * 0.9 * 32767)),
          3,
          true,
        ),
    );
    const normals = source.getAttribute('normal').array;
    source.setAttribute(
      'normal',
      new BufferAttribute(
        Int8Array.from(normals, (v) => Math.round(v * 127)),
        3,
        true,
      ),
    );
    const mesh = buildRefineMesh(source, new Matrix4());
    const untouched = writeRefinedGeometry(source, new Matrix4(), mesh);
    for (const name of ['position', 'normal'])
      sameStorage(
        source.getAttribute(name) as BufferAttribute,
        untouched.getAttribute(name) as BufferAttribute,
      );

    const { mesh: after, out } = moved(source);
    for (const name of ['position', 'normal']) {
      expect(out.getAttribute(name).array).toBeInstanceOf(Float32Array);
      expect(untouchedMismatches(source, out, after, name)).toBe(0);
    }
  });

  it('keeps half-float positions untouched, and decodes them when moved', () => {
    const source = cornerTetrahedron(indexed, (points) => halfFloats(points, 3));
    const untouched = writeRefinedGeometry(
      source,
      new Matrix4(),
      buildRefineMesh(source, new Matrix4()),
    );
    const position = untouched.getAttribute('position') as BufferAttribute;
    sameStorage(source.getAttribute('position') as BufferAttribute, position);
    expect(position).toBeInstanceOf(Float16BufferAttribute);
    const one = indexed ? 1 : 2;
    expect(position.getX(one)).toBe(1);

    const { mesh, out } = moved(source);
    expect(out.getAttribute('position').array).toBeInstanceOf(Float32Array);
    expect(untouchedMismatches(source, out, mesh, 'position')).toBe(0);
    expect(decodedComponent(out.getAttribute('position'), one, 0)).toBe(1);
  });

  const colors = [
    ['half-float', (values: number[]) => halfFloats(values, 3), 1e-3],
    [
      'normalized Uint8',
      (values: number[]) =>
        new BufferAttribute(
          Uint8Array.from(values, (v) => Math.round(v * 255)),
          3,
          true,
        ),
      1 / 255,
    ],
  ] as const;
  it.each(colors)('carries %s colour through a cut', (_, store, resolution) => {
    const source = cornerTetrahedron(indexed);
    const count = source.getAttribute('position').count;
    const sourceColor = store(Array.from({ length: count * 3 }, (_, i) => ((i * 37) % 101) / 100));
    source.setAttribute('color', sourceColor);
    const mesh = buildRefineMesh(source, new Matrix4());
    const ends = [0, 1].map((k) => mesh.corners[k]);
    const { middle } = splitEdge(mesh, 0);
    const color = writeRefinedGeometry(source, new Matrix4(), mesh);
    const written = color.getAttribute('color');
    expect(written.constructor).toBe(sourceColor.constructor);
    expect(written.array.constructor).toBe(sourceColor.array.constructor);
    expect(written.normalized).toBe(sourceColor.normalized);
    expect(colorMismatches(source, color, mesh)).toBe(0);
    const vertex = writtenVertexOf(color, mesh, middle);
    for (let k = 0; k < 3; k++) {
      const expected =
        (decodedComponent(sourceColor, ends[0], k) + decodedComponent(sourceColor, ends[1], k)) / 2;
      expect(Math.abs(decodedComponent(written, vertex, k) - expected)).toBeLessThanOrEqual(
        resolution,
      );
    }
  });

  it('writes normals from the positions as rounded into storage', () => {
    const source = farFan(indexed);
    const matrix = new Matrix4().makeTranslation(-1e5 + 0.3, 0, 0);
    const mesh = buildRefineMesh(source, matrix);
    const centre = mesh.weldOf[0];
    moveVertex(mesh, centre, 0.3035, 0, 0.004);
    const out = writeRefinedGeometry(source, matrix, mesh);
    expect(fanNormalError(out, mesh, centre)).toBeLessThan(0.5);
  });
});

/**
 * Closed triangular bipyramid whose equator vertices 0 and 1 are `gap` apart along x, poles 3 and 4.
 * `store` builds the position attribute from the final coordinates.
 */
function bipyramid(
  indexed: boolean,
  origin: number,
  gap: number,
  size: number,
  store: (points: number[]) => BufferAttribute | InterleavedBufferAttribute,
) {
  const o = origin;
  const points = [
    [o, o, o],
    [o + gap, o, o],
    [o, o + size, o],
    [o, o + size / 2, o + size],
    [o, o + size / 2, o - size],
  ].flat();
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float64Array(points), 3));
  geometry.setIndex([3, 0, 1, 3, 1, 2, 3, 2, 0, 4, 1, 0, 4, 2, 1, 4, 0, 2]);
  const result = indexed ? geometry : geometry.toNonIndexed();
  result.computeVertexNormals();
  result.setAttribute('position', store(Array.from(result.getAttribute('position').array)));
  return result;
}

describe.each(cases)('promoted storage, %s', (_, options) => {
  const indexed = 'indexed' in options;
  const promoted = [
    [
      'interleaved Float64',
      1000,
      2e-5,
      1,
      0.1,
      (points: number[]) => {
        const padded = new Float64Array((points.length / 3) * 4);
        for (let i = 0; i < points.length / 3; i++)
          padded.set(points.slice(i * 3, i * 3 + 3), i * 4);
        return new InterleavedBufferAttribute(new InterleavedBuffer(padded, 4), 3, 0);
      },
      Float64Array,
    ],
    [
      'Int32 above 2^24',
      2 ** 24,
      1,
      4,
      8,
      (points: number[]) => new BufferAttribute(new Int32Array(points), 3),
      Float64Array,
    ],
  ] as const;
  it.each(promoted)(
    'keeps two %s vertices that Float32 would merge apart',
    (_, origin, gap, size, push, store, Type) => {
      const source = bipyramid(indexed, origin, gap, size, store);
      // Geometry vertices of the two close equator vertices and the first pole.
      const [ga, gb, gp] = indexed ? [0, 1, 3] : [1, 2, 0];
      const position = source.getAttribute('position');
      expect(Math.fround(position.getX(ga))).toBe(Math.fround(position.getX(gb)));
      const mesh = buildRefineMesh(source, new Matrix4());
      const [a, b, pole] = [ga, gb, gp].map((g) => mesh.weldOf[g]);
      expect(a).not.toBe(b);
      moveVertex(
        mesh,
        pole,
        mesh.position[pole * 3] + push,
        mesh.position[pole * 3 + 1],
        mesh.position[pole * 3 + 2],
      );
      const out = writeRefinedGeometry(source, new Matrix4(), mesh);
      expect(closed(out)).toBe(true);
      const written = out.getAttribute('position');
      expect(written.array).toBeInstanceOf(Type);
      const [x, y] = [a, b].map((v) => written.getX(writtenVertexOf(out, mesh, v)));
      expect(x).not.toBe(y);
      expect(y - x).toBeCloseTo(gap, 9);
    },
  );

  it('keeps Int16 positions when a triangle is only reordered', () => {
    const source = cornerTetrahedron(
      indexed,
      (points) => new BufferAttribute(new Int16Array(points), 3),
    );
    const mesh = buildRefineMesh(source, new Matrix4());
    const [p, q, r] = mesh.corners.slice(0, 3);
    setTriangle(mesh, 0, q, r, p);
    const out = writeRefinedGeometry(source, new Matrix4(), mesh);
    const before = source.getAttribute('position').array;
    const after = out.getAttribute('position').array;
    expect(after).toBeInstanceOf(Int16Array);
    for (let c = 0; c < mesh.triangleCount * 3; c++) {
      const vertex = out.index ? out.index.getX(c) : c;
      const g = mesh.corners[c];
      expect(Array.from(after.subarray(vertex * 3, vertex * 3 + 3))).toEqual(
        Array.from(before.subarray(g * 3, g * 3 + 3)),
      );
    }
  });

  it('keeps an interleaved subclass when a triangle is only reordered', () => {
    class TaggedBuffer extends InterleavedBuffer {}
    class Tagged extends InterleavedBufferAttribute {}
    const source = cornerTetrahedron(
      indexed,
      (points) => new Tagged(new TaggedBuffer(new Int16Array(points), 3), 3, 0),
    );
    const mesh = buildRefineMesh(source, new Matrix4());
    const [p, q, r] = mesh.corners.slice(0, 3);
    setTriangle(mesh, 0, q, r, p);
    const position = writeRefinedGeometry(source, new Matrix4(), mesh).getAttribute('position');
    expect(position.array).toBeInstanceOf(Int16Array);
    // An indexed reorder only rewrites the index, and three's own clone returns the base class.
    if (indexed) return;
    expect(position).toBeInstanceOf(Tagged);
    expect((position as Tagged).data).toBeInstanceOf(TaggedBuffer);
  });

  it('carries a NaN normal of an untouched vertex bit for bit', () => {
    const source = cornerTetrahedron(indexed);
    const mesh = buildRefineMesh(source, new Matrix4());
    const moved = mesh.weldOf[0];
    let g = 0;
    while (mesh.weldOf[g] === moved) g++;
    const normal = source.getAttribute('normal').array as Float32Array;
    new Uint32Array(normal.buffer, normal.byteOffset, normal.length)[g * 3] = 0x7f800001;
    moveVertex(mesh, moved, -0.1, -0.1, -0.1);
    const out = writeRefinedGeometry(source, new Matrix4(), mesh);
    const written = out.getAttribute('normal').array as Float32Array;
    const bits = new Uint32Array(written.buffer, written.byteOffset, written.length);
    expect(bits[g * 3]).toBe(0x7f800001);
  });
});

const farMatrix = () =>
  new Matrix4().compose(
    new Vector3(1234.5, -987.25, 4321.125),
    new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 0.7),
    new Vector3(1, 2, -1),
  );
const bytesOf = (array: ArrayLike<number> & { buffer: ArrayBufferLike; byteOffset: number }) =>
  new Uint8Array(array.buffer, array.byteOffset, (array as Float32Array).byteLength);

describe.each([
  ['Float32', Float32Array],
  ['Float64', Float64Array],
] as const)('64-bit world positions, %s source', (_, Store) => {
  it.each(cases)(
    'writes a touched vertex left in place back with its source bits, %s',
    (__, options) => {
      const source = softBox([2, 1.5, 1], 0.3, options);
      const stored = source.getAttribute('position');
      source.setAttribute('position', new BufferAttribute(Store.from(stored.array), 3));
      const matrix = farMatrix();
      const mesh = buildRefineMesh(source, matrix);
      expect(mesh.position).toBeInstanceOf(Float64Array);
      for (const v of [0, 7, 19, 42, mesh.weldedCount - 1]) {
        const [x, y, z] = mesh.position.subarray(v * 3, v * 3 + 3);
        moveVertex(mesh, v, x, y, z);
      }
      const written = writeRefinedGeometry(source, matrix, mesh).getAttribute('position');
      expect(written.array).toBeInstanceOf(Store);
      expect(bytesOf(written.array as Float32Array)).toEqual(
        bytesOf(source.getAttribute('position').array as Float32Array),
      );
    },
    // About 1.8 s alone for the Float64 unindexed case, over the default 5 s on a loaded machine.
    30_000,
  );
});

it('restores each duplicate of a vertex left in place from its own source bits', () => {
  const source = softBox([2, 1.5, 1], 0.3);
  const welded = buildRefineMesh(source, new Matrix4()).weldedCount;
  const array = source.getAttribute('position').array as Float32Array;
  const bits = new Uint32Array(array.buffer, array.byteOffset, array.length);
  // One Float32 step on one duplicate: inside the weld tolerance, so it still welds.
  let g = 0;
  for (; ; g++) {
    bits[g * 3] += 1;
    if (buildRefineMesh(source, new Matrix4()).weldedCount === welded) break;
    bits[g * 3] -= 1;
  }
  const matrix = farMatrix();
  const mesh = buildRefineMesh(source, matrix);
  const v = mesh.weldOf[g];
  const [x, y, z] = mesh.position.subarray(v * 3, v * 3 + 3);
  moveVertex(mesh, v, x, y, z);
  const written = writeRefinedGeometry(source, matrix, mesh).getAttribute('position');
  expect(bytesOf(written.array as Float32Array)).toEqual(bytesOf(array));
});

it('selects the upper middle of an even edge sample and puts NaNs last', () => {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    'position',
    new BufferAttribute(
      new Float32Array([0, 0, 0, 3, 0, 0, 0, 4, 0, 0, 0, 1, 6, 0, 1, 0, 8, 1]),
      3,
    ),
  );
  const mesh = buildRefineMesh(geometry, new Matrix4());
  // The two right triangles have lengths 3, 4, 5 and 6, 8, 10.
  expect(medianEdgeLength(mesh)).toBe(6);
  mesh.position[0] = NaN;
  expect(medianEdgeLength(mesh)).toBe(10);
});

it('measures its median edge length in world space', () => {
  const box = softBox([2, 1.5, 1], 0.3);
  const step = medianEdgeLength(buildRefineMesh(box, new Matrix4()));
  expect(step).toBeGreaterThan(0.04);
  expect(step).toBeLessThan(0.08);
  const doubled = medianEdgeLength(buildRefineMesh(box, new Matrix4().makeScale(2, 2, 2)));
  expect(doubled).toBeCloseTo(2 * step, 9);
});

describe('clearance', () => {
  const box = softBox([2, 1.5, 1], 0.3);
  it('is 1e-4 scaled by the matrix norm for a small part', () => {
    expect(buildRefineMesh(box, new Matrix4()).clearance).toBeCloseTo(1e-4 * Math.sqrt(3), 9);
    const scaled = buildRefineMesh(box, new Matrix4().makeScale(100, 100, 100)).clearance;
    expect(Math.abs(scaled - 100 * 1e-4 * Math.sqrt(3))).toBeLessThan(1e-9);
  });
  it('counts a source vertex that no triangle uses', () => {
    const indexed = softBox([2, 1.5, 1], 0.3, { indexed: true });
    for (const name of ['position', 'normal']) {
      const array = indexed.getAttribute(name).array as Float32Array;
      const grown = new Float32Array(array.length + 3);
      grown.set(array);
      if (name === 'position') grown[array.length] = 1e6;
      indexed.setAttribute(name, new BufferAttribute(grown, 3));
    }
    const expected = 16 * 1e6 * 2 ** -23 * Math.sqrt(3);
    expect(buildRefineMesh(indexed, new Matrix4()).clearance).toBeCloseTo(expected, 6);
  });
  it('is copied by a clone', () => {
    const mesh = buildRefineMesh(box, farMatrix());
    expect(cloneRefineMesh(mesh, false).clearance).toBe(mesh.clearance);
  });
});
