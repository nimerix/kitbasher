import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Group,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Mesh,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  Vector3,
} from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { expectTightSphere } from '../helpers/mesh-bounds';
import {
  bakedPartGeometry,
  binaryGeometry,
  combineParts,
  deserializeGeometry,
  isMirrored,
  partMatrix,
} from '../../src/core/geometry';
import { geometryKey, restoreGeometry, snapshotGeometry } from '../../src/core/geometry-transfer';
import { assertClosed, mergedPart } from '../../src/core/merge';
import { MeshProcessor, processMesh } from '../../src/core/mesh-processing';
import { weldPositions } from '../../src/core/topology-kernel';
import {
  hasClosedEdges,
  weldedPositionIndex,
  weldedVertexIndex,
} from '../../src/core/mesh-topology';
import { exportStl } from '../../src/core/files';
import type { Part } from '../../src/core/types';
import { evaluateBoolean } from '../../src/core/boolean';
import { MeshoptSimplifier } from '../../src/vendor/meshoptimizer/simplifier';
import { MAX_REMESH_RESOLUTION } from '../../src/core/remesh-settings';

const part = (geometry: BufferGeometry, mirrored = false): Part => ({
  id: geometry.uuid,
  name: 'Scan',
  geometry,
  position: [19.25, -3.125, 5.7],
  quaternion: new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 0.7).toArray(),
  scale: [mirrored ? -2 : 2, 0.7, 1.3],
  color: '#db753f',
  visible: true,
  locked: false,
  source: 'test',
});

describe('lossless mesh preparation', () => {
  it('writes the same binary STL as Three for indexed, reflected and mixed storage', () => {
    const solid = new SphereGeometry(7, 21, 12);
    const precise = new BoxGeometry().toNonIndexed();
    const values = new Float64Array(precise.attributes.position.array);
    values[0] = 0.12345678912345;
    precise.setAttribute('position', new BufferAttribute(values, 3));
    const normalized = new BoxGeometry();
    normalized.setAttribute(
      'position',
      new BufferAttribute(
        Int16Array.from(normalized.attributes.position.array, (n) => n * 32000),
        3,
        true,
      ),
    );
    const flat = new BufferGeometry().setAttribute(
      'position',
      new BufferAttribute(
        new Float32Array([0, 0, 0, -0, 0, 0, 0, 0, 0, 0, 0, 0, 10000, 1, 0, 10001, 1, 1e-8]),
        3,
      ),
    );
    const offset = new BufferGeometry();
    const positions = new Float32Array([999, 0, 2, 0, -1, 1, 5, 0, 0, 0, 777]);
    offset.setAttribute('position', new BufferAttribute(positions.subarray(1, 10), 3));
    offset.setIndex(new BufferAttribute(new Uint32Array([2, 0, 1]), 1));
    const strided = new BufferGeometry();
    const interleaved = new InterleavedBuffer(
      new Float32Array([5, 1, 2, 0, 7, -1, 1, 5, 9, 0, 0, 0]),
      4,
    );
    strided.setAttribute('position', new InterleavedBufferAttribute(interleaved, 3, 1));
    const inputs = [
      solid,
      solid.toNonIndexed(),
      precise,
      normalized,
      flat,
      strided,
      offset,
    ].flatMap((geometry) => [part(geometry), part(geometry, true)]);
    const root = new Group();
    root.rotation.x = Math.PI / 2;
    for (const input of inputs) {
      const reflected = isMirrored(input);
      const mesh = new Mesh(reflected ? bakedPartGeometry(input) : input.geometry);
      if (!reflected) mesh.matrix.copy(partMatrix(input));
      mesh.matrixAutoUpdate = false;
      root.add(mesh);
    }
    root.updateMatrixWorld(true);
    const expected = new STLExporter().parse(root, { binary: true });
    expect(new Uint8Array(exportStl(inputs))).toEqual(new Uint8Array(expected.buffer));
  });

  it.each([false, true])(
    'keeps corners inside a centered interleaved mesh, precomputed sphere %s',
    (precomputed) => {
      const geometry = new BufferGeometry();
      const buffer = new InterleavedBuffer(
        new Float32Array([4, -2, 0, 1, 6, -2, 0, 1, 6, 8, 0, 1]),
        4,
      );
      geometry.setAttribute('position', new InterleavedBufferAttribute(buffer, 3, 0));
      if (precomputed) geometry.computeBoundingSphere();
      expect(mergedPart(geometry, 'Plate', 'test').position).toEqual([5, 3, 0]);
      expect(geometry.boundingSphere!.center).toEqual(new Vector3());
      expect(geometry.boundingSphere!.containsPoint(new Vector3(1, 5, 0))).toBe(true);
      expect(geometry.boundingSphere!.radius).toBeLessThanOrEqual(
        Math.sqrt(26) * (1 + Number.EPSILON),
      );
    },
  );

  it.each([false, true])(
    'preserves exact triangle attributes and STL bytes, mixed inputs: %s',
    (mixed) => {
      const indexed = new BoxGeometry(10, 8, 6, 8, 6, 4);
      const colors = new Float32Array(indexed.getAttribute('position').count * 3);
      for (let i = 0; i < colors.length; i++) colors[i] = (i % 17) / 17;
      indexed.setAttribute('color', new BufferAttribute(colors, 3));
      const inputs = [part(indexed), part(mixed ? indexed.toNonIndexed() : indexed.clone(), true)];
      const originals = inputs.map((p) => p.geometry.clone());
      const expanded = inputs.map((p) => bakedPartGeometry(p));
      const reference = mergeGeometries(expanded)!;
      const combined = combineParts(inputs);
      expect(combined.index).not.toBeNull();
      expect(combined.attributes.position.count).toBeLessThan(reference.attributes.position.count);
      const triangles = combined.toNonIndexed();
      for (const name of ['position', 'normal', 'color'])
        expect(triangles.getAttribute(name).array).toEqual(reference.getAttribute(name).array);
      reference.computeBoundingBox();
      const center = reference.boundingBox!.getCenter(new Vector3());
      reference.translate(-center.x, -center.y, -center.z);
      reference.computeBoundingSphere();
      const a: Part = {
        ...part(reference),
        position: center.toArray(),
        scale: [1, 1, 1],
        quaternion: [0, 0, 0, 1],
      };
      const b = mergedPart(combined, 'Optimized', 'test');
      expect(b.position).toEqual(a.position);
      expect(b.geometry.boundingBox).toEqual(reference.boundingBox);
      expectTightSphere(b.geometry, reference);
      const result = b.geometry.toNonIndexed();
      for (const name of ['position', 'normal', 'color'])
        expect(result.getAttribute(name).array).toEqual(reference.getAttribute(name).array);
      expect(new Uint8Array(exportStl([b]))).toEqual(new Uint8Array(exportStl([a])));
      for (let i = 0; i < inputs.length; i++) {
        expect(inputs[i].geometry.index?.array).toEqual(originals[i].index?.array);
        expect(inputs[i].geometry.attributes.position.array).toEqual(
          originals[i].attributes.position.array,
        );
      }
    },
  );

  it('widens and offsets shared indices, then rechecks vertex coverage on the next merge', () => {
    const geometry = new BoxGeometry(10, 8, 6, 80, 80, 80);
    const inputs = [part(geometry), part(geometry), part(geometry, true)];
    const count = geometry.attributes.position.count;
    const indices = geometry.index!.array;
    expect(indices).toBeInstanceOf(Uint16Array);
    const merged = combineParts(inputs);
    expect(merged.index!.array).toBeInstanceOf(Uint32Array);
    const result = merged.index!.array;
    expect(result.length).toBe(3 * indices.length);
    expect(
      indices.every((value, i) => {
        const mirror = i % 3 === 0 ? i : i % 3 === 1 ? i + 1 : i - 1;
        return (
          result[i] === value &&
          result[indices.length + i] === count + value &&
          result[2 * indices.length + mirror] === 2 * count + value
        );
      }),
    ).toBe(true);

    // The last vertex is no longer used. All copies should exclude the outlier.
    geometry.setIndex([0, 1, 2]);
    geometry.attributes.position.setX(count - 1, 1e6);
    const expanded = combineParts(inputs);
    expect(expanded.index).toBeNull();
    expect(expanded.attributes.position.count).toBe(9);
    expanded.computeBoundingBox();
    expect(expanded.boundingBox!.max.x).toBeLessThan(100);
  });

  it('centers the rounded scan surface exactly even far from the origin', () => {
    const scan = new SphereGeometry(1, 16, 10).toNonIndexed();
    const inputs = [part(scan), part(scan, true)];
    inputs[0].position = [1e6 + 0.3, -1e6 - 0.025, 1e-6];
    inputs[1].position = [1e6 + 1.7, -1e6, 1e-4];
    const reference = mergeGeometries(inputs.map((p) => bakedPartGeometry(p)))!;
    reference.computeBoundingBox();
    const center = reference.boundingBox!.getCenter(new Vector3());
    reference.translate(-center.x, -center.y, -center.z);
    reference.computeBoundingSphere();
    const actual = mergedPart(combineParts(inputs), 'Scan', 'test');
    expect(actual.position).toEqual(center.toArray());
    expect(binaryGeometry(actual.geometry)).toEqual(binaryGeometry(reference));
    expect(actual.geometry.boundingBox).toEqual(reference.boundingBox);
    expectTightSphere(actual.geometry, reference);
  });

  it('round-trips worker attributes without rounding Float64 positions or losing bounds', () => {
    const geometry = new BoxGeometry();
    geometry.setAttribute(
      'position',
      new BufferAttribute(new Float64Array(geometry.attributes.position.array), 3),
    );
    geometry.attributes.position.setX(0, 0.12345678912345);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const restored = restoreGeometry(structuredClone(snapshotGeometry(geometry)));
    expect(restored.attributes.position.array).toEqual(geometry.attributes.position.array);
    expect(restored.boundingBox).toEqual(geometry.boundingBox);
    expect(restored.boundingSphere).toEqual(geometry.boundingSphere);
  });

  it('preserves normalized interleaved storage in worker snapshots', () => {
    const geometry = new BoxGeometry();
    const buffer = new InterleavedBuffer(new Int16Array([7, 32767, 0, -32768, 9, 0, 16384, 0]), 4);
    geometry.setAttribute('normal', new InterleavedBufferAttribute(buffer, 3, 1, true));
    const restored = restoreGeometry(structuredClone(snapshotGeometry(geometry)));
    expect(restored.attributes.normal.normalized).toBe(true);
    expect(restored.attributes.normal.array).toEqual(
      new Int16Array([32767, 0, -32768, 0, 16384, 0]),
    );
  });

  it('preserves flat normals and excludes unused position outliers', () => {
    for (const kind of ['missing-normal', 'unused-vertex']) {
      const geometry = new BoxGeometry();
      if (kind === 'missing-normal') geometry.deleteAttribute('normal');
      else {
        for (const name of ['position', 'normal']) {
          const previous = geometry.getAttribute(name).array;
          const next = new Float32Array(previous.length + 3);
          next.set(previous);
          next.set([1_000_000, 0, 0], previous.length);
          geometry.setAttribute(name, new BufferAttribute(next, 3));
        }
      }
      const input = part(geometry);
      const reference = bakedPartGeometry(input);
      const result = bakedPartGeometry(input, true);
      expect(result.attributes.position.array).toEqual(reference.attributes.position.array);
      expect(result.attributes.normal.array).toEqual(reference.attributes.normal.array);
    }
  });

  it.each(['union', 'subtract', 'intersect'] as const)(
    'keeps Boolean %s triangle attributes identical with indexed preparation',
    (mode) => {
      const inputs = [
        part(new SphereGeometry(10, 24, 16)),
        part(new BoxGeometry(15, 15, 15), true),
      ];
      inputs[1].position = [22, -1, 7];
      const oldInputs = inputs.map((p) => binaryGeometry(bakedPartGeometry(p)));
      const newInputs = inputs.map((p) => binaryGeometry(bakedPartGeometry(p, true)));
      const actual = deserializeGeometry(evaluateBoolean(newInputs, mode));
      const expected = deserializeGeometry(evaluateBoolean(oldInputs, mode));
      const a = actual.index ? actual.toNonIndexed() : actual;
      const b = expected.index ? expected.toNonIndexed() : expected;
      for (const name of ['position', 'normal', 'color']) {
        const x = a.getAttribute(name).array,
          y = b.getAttribute(name).array;
        expect(x.length, name).toBe(y.length);
        expect(
          x.every((value, i) => Object.is(value, y[i])),
          name,
        ).toBe(true);
      }
    },
  );

  it('invalidates validation when index or position attributes change', () => {
    const geometry = new BoxGeometry();
    const input = part(geometry);
    assertClosed(input);
    const key = geometryKey(geometry);
    expect(geometryKey(geometry)).toBe(key);
    geometry.index!.setX(0, geometry.index!.getX(1));
    geometry.index!.needsUpdate = true;
    expect(geometryKey(geometry)).not.toBe(key);
    expect(() => assertClosed(input)).toThrow('open or non-manifold');
    const positionKey = geometryKey(geometry);
    geometry.attributes.position.needsUpdate = true;
    expect(geometryKey(geometry)).not.toBe(positionKey);
  });

  it('rejects missing and multiply shared edges without confusing numeric keys', () => {
    const tetra = new Uint32Array([0, 1, 2, 0, 3, 1, 0, 2, 3, 1, 3, 2]);
    expect(hasClosedEdges(tetra, 4)).toBe(true);
    expect(hasClosedEdges(tetra.subarray(3), 4)).toBe(false);
    expect(hasClosedEdges(new Uint32Array([...tetra, 0, 1, 2]), 4)).toBe(false);
    expect(hasClosedEdges(new Uint32Array([0, 0, 1]), 2)).toBe(false);
    expect(hasClosedEdges([...tetra, ...tetra], 4)).toBe(false);
    expect(hasClosedEdges([...tetra, 3, 3, 2], 4, true)).toBe(true);
    expect(hasClosedEdges([...tetra, 3, 3, 2], 4)).toBe(false);
    expect(
      hasClosedEdges(
        tetra.map((v) => v * 1_000_000),
        3_000_001,
      ),
    ).toBe(true);
    expect(hasClosedEdges(tetra, 3)).toBe(false);
    expect(hasClosedEdges([2, 1, 2, 3], 4)).toBe(false);
    expect(() => hasClosedEdges(tetra, 100_000_000)).toThrow('too large');
  });

  it('welds signed zeros but preserves tiny exact differences and first-use order', () => {
    const geometry = new BufferGeometry().setAttribute(
      'position',
      new BufferAttribute(
        new Float64Array([-0, 0, 0, 1e-30, 0, 0, 0, -0, 0, 1e15, 0, 0, 1e15 + 1, 0, 0, 1e15, 0, 0]),
        3,
      ),
    );
    expect(Array.from(weldedPositionIndex(geometry, 'exact').indices)).toEqual([0, 1, 0, 2, 3, 2]);
    geometry.setIndex([4, 5, 3, 0, 2, 1]);
    expect(Array.from(weldedPositionIndex(geometry, 'exact').indices)).toEqual([0, 1, 1, 2, 2, 3]);
    geometry.setIndex([5, 3, 0]);
    expect(weldedVertexIndex(geometry)).toEqual({
      vertices: 4,
      indices: new Uint32Array([0, 1, 0, 2, 3, 2]),
    });
    geometry.setIndex([4, 5, 6]);
    expect(() => weldedPositionIndex(geometry)).toThrow('invalid triangle indices');
  });

  it('matches legacy welding exactly at tolerance boundaries and large coordinates', () => {
    for (const indexed of [false, true]) {
      for (const offset of [0, -1, 100_000, -100_000]) {
        const positions: number[] = [];
        for (let i = 0; i < 400; i++) {
          const x = (i % 13) * 0.00001 + offset;
          for (const delta of [-0.000005001, -0.000004999, 0, 0.000004999, 0.000005001])
            positions.push(x + delta, (i % 17) * 0.125, (i % 7) * -0.25);
        }
        const geometry = new BufferGeometry().setAttribute(
          'position',
          new BufferAttribute(new Float64Array(positions), 3),
        );
        if (indexed)
          geometry.setIndex(
            Array.from({ length: positions.length / 3 }, (_, i) => positions.length / 3 - i - 1),
          );
        const legacy = mergeVertices(geometry, 1e-5);
        const result = weldedPositionIndex(geometry);
        expect(Array.from(result.indices)).toEqual(Array.from(legacy.index!.array));
        expect(result.vertices).toBe(legacy.attributes.position.count);
      }
    }
  });

  it.each(['closed', 'csg', 'exact'] as const)(
    'keeps %s corner order through multiple tiles, including seams and unused positions',
    (mode) => {
      const scale = mode === 'closed' ? 100_000 : mode === 'csg' ? 1_000_000 : 0;
      const count = 72_003;
      const values = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        values[3 * i] = ((i % 41) - 20) * 0.000005 + (i % 2 ? 1e-10 : -1e-10);
        values[3 * i + 1] = i % 13 === 0 ? -0 : i % 13;
        values[3 * i + 2] = i % 19;
      }
      values.set([-0, 0, 0, 0, 0, 0, 1e-30, 0, 0]);
      const packed = new BufferGeometry().setAttribute('position', new BufferAttribute(values, 3));
      const portable = new BufferGeometry().setAttribute(
        'position',
        new BufferAttribute(new Float64Array(values), 3),
      );
      for (const order of [
        undefined,
        Uint16Array.from({ length: count }, (_, i) => (i * 71 + 2) % 65_536),
        Uint32Array.from({ length: count }, (_, i) => count - 2 - (i % (count - 1))),
      ]) {
        if (order) {
          const index = new BufferAttribute(order, 1);
          packed.setIndex(index);
          portable.setIndex(index);
        }
        const expected = weldedPositionIndex(portable, mode);
        const raw = weldPositions(values, order, scale);
        expect(raw).not.toBeNull();
        for (const result of [raw!, weldedPositionIndex(packed, mode)]) {
          expect(result.vertices).toBe(expected.vertices);
          expect(
            Buffer.from(result.indices.buffer).equals(Buffer.from(expected.indices.buffer)),
          ).toBe(true);
        }
      }
      const invalid = new Uint32Array(count);
      invalid[count - 1] = count;
      packed.setIndex(new BufferAttribute(invalid, 1));
      expect(() => weldedPositionIndex(packed, mode)).toThrow('invalid triangle indices');
    },
  );

  it('preserves large coordinates and int32 wrap when a later tile exceeds the fast range', () => {
    const values = new Float32Array(70_002 * 3);
    values.set([0, 0, 0, 1e8, 0, 0, 1e8, 0, 0], values.length - 9);
    const mesh = new BufferGeometry().setAttribute('position', new BufferAttribute(values, 3));
    for (const [mode, scale] of [
      ['closed', 100_000],
      ['csg', 1_000_000],
    ] as const) {
      expect(weldPositions(values, undefined, scale)).toBeNull();
      expect(weldedPositionIndex(mesh, mode).indices.slice(-3)).toEqual(new Uint32Array([0, 1, 1]));
    }
  });
});

describe('prepared mesh reuse', () => {
  it('preserves first-reference vertex order, colors, normals and signed zero at 100%', async () => {
    await MeshoptSimplifier.ready;
    const shapes = [new BoxGeometry(5, 4, 3, 4, 3, 2), new SphereGeometry(5, 24, 16)];
    for (const shape of shapes)
      for (const geometry of [shape, shape.toNonIndexed()]) {
        const data = binaryGeometry(geometry);
        data.colors = Float32Array.from(data.positions, (_, i) => (i % 53) / 53);
        data.indices?.reverse();
        const before = structuredClone(data);
        const weld = MeshoptSimplifier.generatePositionRemap(data.positions, 3);
        const indices = data.indices ? Uint32Array.from(data.indices, (i) => weld[i]) : weld;
        const [remap] = MeshoptSimplifier.compactMesh(indices);
        const processor = new MeshProcessor(data);
        const options = { mode: 'decimate' as const, ratio: 1, error: 0.001, lockBorder: true };
        const actual = await processor.process(options);
        expect(actual.error).toBe(0);
        expect(actual.mesh.indices).toEqual(indices);
        for (const name of ['positions', 'normals', 'colors'] as const) {
          const expected = new Float32Array(actual.mesh[name]!.length);
          for (let i = 0; i < remap.length; i++)
            if (remap[i] !== 0xffffffff)
              expected.set(data[name]!.subarray(i * 3, i * 3 + 3), remap[i] * 3);
          expect(actual.mesh[name]).toEqual(expected);
        }
        const shared = structuredClone(actual, {
          transfer: Object.values(actual.mesh).map((a) => a!.buffer),
        });
        expect(await processor.process(options)).toEqual(shared);
        expect(data).toEqual(before);
        geometry.dispose();
      }
  });

  it('welds only once when settings arrive during preparation', async () => {
    const data = binaryGeometry(new BoxGeometry(8, 4, 12, 5, 4, 3).toNonIndexed());
    const processor = new MeshProcessor(data);
    const options = { mode: 'decimate' as const, ratio: 0.25, error: 0.01, lockBorder: true };
    const stages: string[] = [];
    const note = (detail: string) => stages.push(detail);
    const [, result] = await Promise.all([
      processor.prepare(note),
      processor.process(options, note),
    ]);
    expect(stages.filter((detail) => detail === 'Welding identical vertices')).toHaveLength(1);
    expect(result).toEqual(await processMesh(data, options));
  });

  it('returns the same reduction and remesh as cold processing, including after transfer', async () => {
    const data = binaryGeometry(new BoxGeometry(10, 10, 10, 24, 24, 24).toNonIndexed());
    const before = structuredClone(data);
    const processor = new MeshProcessor(data);
    for (const options of [
      { mode: 'decimate' as const, ratio: 0.5, error: 0.01, lockBorder: true },
      { mode: 'remesh' as const, resolution: 32 },
      { mode: 'decimate' as const, ratio: 0.2, error: 0.001, lockBorder: true },
      { mode: 'remesh' as const, resolution: 40 },
    ]) {
      const warm = await processor.process(options);
      const cold = await processMesh(data, options);
      expect(warm).toEqual(cold);
      // Worker results are transferred; cached inputs must remain usable afterward.
      const transfer = [
        ...new Set(
          Object.values(warm.mesh)
            .filter(Boolean)
            .map((a) => a!.buffer),
        ),
      ];
      structuredClone(warm, { transfer });
    }
    expect(data).toEqual(before);
    const stages: string[] = [];
    await processor.process({ mode: 'remesh', resolution: 32 }, (stage) => stages.push(stage));
    expect(stages).toEqual(['Reusing prepared mesh', 'Rebuilding surface on voxel grid']);
  });

  it('keeps rejecting an open surface across retries but still allows reduction', async () => {
    const processor = new MeshProcessor(binaryGeometry(new PlaneGeometry(10, 10, 8, 8)));
    for (let i = 0; i < 2; i++)
      await expect(processor.process({ mode: 'remesh', resolution: 32 })).rejects.toThrow('closed');
    await expect(
      processor.process({ mode: 'decimate', ratio: 0.5, error: 0.01, lockBorder: true }),
    ).resolves.toHaveProperty('mesh');
    await expect(
      processor.process({ mode: 'remesh', resolution: MAX_REMESH_RESOLUTION + 1 }),
    ).rejects.toThrow('resolution');
  });
});
