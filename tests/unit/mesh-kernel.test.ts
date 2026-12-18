import { describe, expect, it } from 'vitest';
import { BoxGeometry, PlaneGeometry, SphereGeometry, TorusKnotGeometry } from 'three';
import { MeshoptSimplifier as original } from 'meshoptimizer/simplifier';
import {
  MeshoptSimplifier as bounded,
  type RemesherFlags,
} from '../../src/vendor/meshoptimizer/simplifier';

const bytes = (a: Float32Array | Uint32Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);

describe('bounded remeshing binding', () => {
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
