import { MeshoptSimplifier } from '../vendor/meshoptimizer/simplifier';
import type { BinaryGeometry } from './types';

interface ReductionExports extends WebAssembly.Exports {
  __wasm_call_ctors(): void;
  memory: WebAssembly.Memory;
  sbrk(bytes: number): number;
  meshopt_simplifySession: (...args: number[]) => number;
  meshopt_simplifyTarget: (...args: number[]) => number;
}

// The session starts with a validated, welded source. The output, input
// and adjacency need 16 bytes per index, then up to 16 more for a candidate
// and its rank. Per vertex, budget 96 bytes for source XYZ, offsets, remaps,
// kinds, loops, normalized XYZ and quadrics. Allow another MiB for the stack,
// header, padding and rounding. Later passes need less scratch than the seed.
const maxSeed = 31 * 1024 * 1024;

/** Only pass positions welded by MeshProcessor. The preview kernel skips its own position hash. */
export function prepareWeldedReduction(data: BinaryGeometry, lockBorder: boolean) {
  const { indices, positions, colors } = data;
  const module = MeshoptSimplifier.module;
  const vertices = positions.length / 3;
  if (
    !module ||
    colors ||
    !(indices instanceof Uint32Array) ||
    indices.length < 100_000 ||
    indices.length * 32 + vertices * 96 > maxSeed
  )
    return;

  // One dedicated heap per preview. The ordinary module remains independent
  // and can still process a different mesh or fall back after an allocation failure.
  try {
    const { __wasm_call_ctors, memory, sbrk, meshopt_simplifySession, meshopt_simplifyTarget } =
      new WebAssembly.Instance(module).exports as ReductionExports;
    __wasm_call_ctors();
    const count = indices.length;
    const options = lockBorder ? 1 : 0;
    const source = sbrk(indices.byteLength),
      points = sbrk(positions.byteLength),
      output = sbrk(indices.byteLength),
      deviation = sbrk(4);
    new Uint32Array(memory.buffer, source, count).set(indices);
    new Float32Array(memory.buffer, points, positions.length).set(positions);
    const session = meshopt_simplifySession(source, count, points, vertices, options);
    if (!session) return;

    return {
      lockBorder,
      reduce(target: number, error: number): [Uint32Array, number] {
        const length = meshopt_simplifyTarget(
          session,
          output,
          source,
          count,
          points,
          vertices,
          target,
          error,
          options,
          deviation,
        );
        // A caller can compact or transfer the result before trying a different ratio.
        return [
          new Uint32Array(memory.buffer, output, length).slice(),
          new Float32Array(memory.buffer, deviation, 1)[0],
        ];
      },
    };
  } catch {
    return;
  }
}
