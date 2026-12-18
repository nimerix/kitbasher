import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  CylinderGeometry,
  IcosahedronGeometry,
  PlaneGeometry,
  SphereGeometry,
  TorusKnotGeometry,
} from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshoptSimplifier as original } from 'meshoptimizer/simplifier';
import {
  MeshoptSimplifier as bounded,
  type RemesherFlags,
  type SimplifierFlags,
} from '../../src/vendor/meshoptimizer/simplifier';

const bytes = (a: Float32Array | Uint32Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);

describe('triangle reduction', () => {
  it('preserves collapse order and error on welded meshes, open edges and seams', async () => {
    await Promise.all([original.ready, bounded.ready]);
    const flags: SimplifierFlags[][] = [
      [],
      ['LockBorder'],
      ['Permissive', 'PreserveFolds'],
      ['Sparse', 'Regularize'],
    ];
    const ball = new IcosahedronGeometry(8, 14);
    const welded = mergeVertices(ball.deleteAttribute('normal').deleteAttribute('uv'));
    for (const geometry of [
      welded,
      new PlaneGeometry(10, 8, 32, 36),
      new BoxGeometry(10, 7, 13, 14, 12, 9),
    ]) {
      const positions = geometry.attributes.position.array as Float32Array;
      const indices = new Uint32Array(geometry.index!.array);
      const target = Math.floor(indices.length / 12) * 3;
      const colors = Float32Array.from(positions, (_, i) => ((i * 13) % 97) / 96);
      const locks = Uint8Array.from({ length: positions.length / 3 }, (_, i) =>
        Number(i % 13 === 0),
      );
      for (const options of flags) {
        for (const colored of [false, true]) {
          const run = (kernel: typeof original) =>
            colored
              ? kernel.simplifyWithAttributes(
                  indices,
                  positions,
                  3,
                  colors,
                  3,
                  [1, 1, 1],
                  locks,
                  target,
                  0.5,
                  options,
                )
              : kernel.simplify(indices, positions, 3, target, 0.5, options);
          const [result, error] = run(bounded);
          const [expected, deviation] = run(original);
          expect(bytes(result).equals(bytes(expected)), geometry.type).toBe(true);
          expect(error).toBe(deviation);
        }
      }
    }
  });
});

describe('bounded remeshing binding', () => {
  it('compacts the single-pass grid in the same order as the two-pass grid', async () => {
    await Promise.all([original.ready, bounded.ready]);
    const resolution = 48;
    const threshold = resolution ** 3 / 2;
    for (const shape of [
      new SphereGeometry(8, 80, 64),
      new CylinderGeometry(1, 1, 100, 32).rotateZ(0.2),
    ]) {
      const positions = shape.attributes.position.array as Float32Array;
      const source = new Uint32Array(shape.index!.array);
      // Degenerate faces have no effect on the samples. Add just enough
      // to cross the threshold without changing the input surface.
      const padded = new Uint32Array(threshold);
      padded.set(source);
      const reference = bytes(original.remesh(source, positions, 3, resolution));
      for (const indices of [padded, padded.subarray(0, threshold - 3)]) {
        expect(bytes(bounded.remesh(indices, positions, 3, resolution)).equals(reference)).toBe(
          true,
        );
      }
    }
  });

  it('keeps the sample order on narrow triangles in either direction', async () => {
    await Promise.all([original.ready, bounded.ready]);
    const rod = new CylinderGeometry(1, 1, 100, 32).rotateX(0.2).rotateZ(0.7);
    const positions = rod.attributes.position.array as Float32Array;
    const indices = new Uint32Array(rod.index!.array);
    for (const order of [indices, indices.slice().reverse()]) {
      const result = bounded.remesh(order, positions, 3, 256);
      const expected = original.remesh(order, positions, 3, 256);
      expect(result.length).toBeGreaterThan(0);
      expect(bytes(result).equals(bytes(expected))).toBe(true);
    }
  });

  it.each([24, 64, 128])('preserves exact output at resolution %s', async (resolution) => {
    await Promise.all([original.ready, bounded.ready]);
    for (const geometry of [new BoxGeometry(10, 8, 6), new SphereGeometry(10, 32, 24)]) {
      const positions = geometry.attributes.position.array as Float32Array;
      const indices = new Uint32Array(geometry.index!.array);
      const result = bounded.remesh(indices, positions, 3, resolution);
      expect(bytes(result).equals(bytes(original.remesh(indices, positions, 3, resolution)))).toBe(
        true,
      );
    }
  });

  it.each([31, 32, 33, 65, 161, 256])(
    'preserves open surfaces and holes across row words at %i',
    async (resolution) => {
      await Promise.all([original.ready, bounded.ready]);
      const flags: RemesherFlags[][] = [[], ['Solve'], ['Shell'], ['Shell', 'Solve']];
      for (const geometry of [
        new PlaneGeometry(10, 7, 13, 11),
        new TorusKnotGeometry(10, 2, 80, 12),
      ]) {
        geometry.rotateX(0.4).rotateY(0.1);
        const positions = geometry.attributes.position.array as Float32Array;
        const indices = new Uint32Array(geometry.index!.array);
        for (const options of flags) {
          const result = bounded.remesh(indices, positions, 3, resolution, options);
          const reference = original.remesh(indices, positions, 3, resolution, options);
          expect(bytes(result).equals(bytes(reference)), options.join(', ')).toBe(true);
        }
      }
    },
  );

  it('checks the occupied voxel limit before allocating the surface', async () => {
    await bounded.ready;
    // 33 separate sheets with 254 by 254 samples exceed 2,097,152 voxels.
    const points: number[] = [],
      triangles: number[] = [];
    for (let z = 0; z < 33; z++) {
      const i = z * 4;
      points.push(0, 0, z * 5, 256, 0, z * 5, 256, 256, z * 5, 0, 256, z * 5);
      triangles.push(i, i + 1, i + 2, i, i + 2, i + 3);
    }
    expect(() =>
      bounded.remesh(new Uint32Array(triangles), new Float32Array(points), 3, 256),
    ).toThrow('voxel memory limit');
  });

  it('rejects truncated output and leaves the heap usable for another attempt', async () => {
    await Promise.all([original.ready, bounded.ready]);
    const geometry = new BoxGeometry(10, 10, 10);
    const positions = geometry.attributes.position.array as Float32Array;
    const indices = new Uint32Array(geometry.index!.array);
    expect(() => bounded.remesh(indices, positions, 3, 32, [], 1)).toThrow('exceeded');
    expect(
      bytes(bounded.remesh(indices, positions, 3, 32)).equals(
        bytes(original.remesh(indices, positions, 3, 32)),
      ),
    ).toBe(true);
  });
});
