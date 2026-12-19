import { prepareWeldedReduction } from './prepared-reduction';
import { MeshoptSimplifier } from '../vendor/meshoptimizer/simplifier';
import { deserializeGeometry } from './geometry';
import type { BinaryGeometry } from './types';
import { hasClosedEdges } from './mesh-topology';
import { RemeshLimitError, sparseRemesh } from './sparse-remesh';
import {
  DENSE_REMESH_RESOLUTION,
  isRemeshResolution,
  MAX_REMESH_RESOLUTION,
  MIN_REMESH_RESOLUTION,
  SPARSE_REMESH_MAX_TRIANGLES,
  SPARSE_REMESH_MAX_VOXELS,
} from './remesh-settings';

export type MeshProcessOptions =
  | { mode: 'decimate'; ratio: number; error: number; lockBorder: boolean }
  | { mode: 'remesh'; resolution: number };

export interface MeshKernelBackend {
  reduce(
    data: BinaryGeometry,
    target: number,
    error: number,
    lockBorder: boolean,
  ): Promise<[Uint32Array, number]> | [Uint32Array, number];
  remesh(data: BinaryGeometry, resolution: number): Promise<Float32Array> | Float32Array;
}

export const wasmMeshKernels: MeshKernelBackend = {
  reduce(data, target, error, lockBorder) {
    const indices = data.indices as Uint32Array;
    const flags = lockBorder ? ['LockBorder' as const] : [];
    return data.colors
      ? MeshoptSimplifier.simplifyWithAttributes(
          indices,
          data.positions,
          3,
          data.colors,
          3,
          [1, 1, 1],
          null,
          target,
          error,
          flags,
        )
      : MeshoptSimplifier.simplify(indices, data.positions, 3, target, error, flags);
  },
  remesh(data, resolution) {
    return MeshoptSimplifier.remesh(data.indices as Uint32Array, data.positions, 3, resolution);
  },
};

/** Compact in first-corner order. For input without indices each preceding
 * representative has already been replaced by its final destination. */
function compact(data: BinaryGeometry, reduced?: Uint32Array): BinaryGeometry {
  const elements = data.positions.length / 3;
  const weld = reduced ? undefined : MeshoptSimplifier.generatePositionRemap(data.positions, 3);
  const source = reduced ?? data.indices;
  // Both the kernel result and the position remap are owned here. An
  // indexed input needs a fresh buffer to avoid modifying the live scene.
  const indices = reduced ?? (source ? new Uint32Array(source.length) : weld!);
  const originals = new Uint32Array(Math.min(elements, indices.length));
  let count = 0;
  if (source) {
    const remap = new Uint32Array(elements);
    for (let i = 0; i < source.length; i++) {
      const vertex = weld ? weld[source[i]] : source[i];
      let id = remap[vertex];
      if (!id) {
        originals[count] = vertex;
        remap[vertex] = id = ++count;
      }
      indices[i] = id - 1;
    }
  } else {
    for (let i = 0; i < indices.length; i++) {
      const first = indices[i];
      if (first === i) {
        originals[count] = i;
        indices[i] = count++;
      } else indices[i] = indices[first];
    }
  }
  const copy = (values?: Float32Array) => {
    if (!values) return;
    const target = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const from = originals[i] * 3,
        to = i * 3;
      target[to] = values[from];
      target[to + 1] = values[from + 1];
      target[to + 2] = values[from + 2];
    }
    return target;
  };
  return {
    positions: copy(data.positions)!,
    indices,
    colors: copy(data.colors),
    normals: copy(data.normals),
  };
}

/** Above the dense grid, remesh sparsely with quadric vertex placement so fine detail
 * stays within a small fraction of a voxel. The result is indexed. */
function sparse(data: BinaryGeometry, resolution: number): BinaryGeometry {
  try {
    const mesh = sparseRemesh(data.indices as Uint32Array, data.positions, resolution, {
      solve: true,
      maxVoxels: SPARSE_REMESH_MAX_VOXELS,
      maxTriangles: SPARSE_REMESH_MAX_TRIANGLES,
    });
    if (!mesh.indices.length)
      throw new Error('No surface survived at this resolution. Increase voxel resolution.');
    return { positions: mesh.positions, indices: mesh.indices };
  } catch (error) {
    if (error instanceof RemeshLimitError)
      throw new Error(
        error.limit === 'voxels'
          ? 'The remesh exceeded the voxel memory limit. Lower voxel resolution.'
          : 'The remesh exceeded ten million triangles. Lower voxel resolution.',
      );
    throw error;
  }
}

/** Owns one immutable source snapshot and reuses its welded topology across attempts. */
export class MeshProcessor {
  private prepared?: BinaryGeometry;
  private closed?: boolean;
  private reduction?: ReturnType<typeof prepareWeldedReduction>;
  constructor(
    private data: BinaryGeometry | undefined,
    private readonly kernels = wasmMeshKernels,
  ) {}

  /** Validate and weld only the source. The operation and its settings can come later. */
  async prepare(onProgress?: (detail: string) => void) {
    if (this.prepared) return;
    onProgress?.('Validating mesh');
    // Check imported data without computing normals and bounds only to discard them.
    deserializeGeometry(this.data!, false).dispose();
    onProgress?.('Loading mesh processor');
    await MeshoptSimplifier.ready;
    // A request may reach the worker while its initial module is still loading.
    if (this.prepared) return;
    onProgress?.('Welding identical vertices');
    this.prepared = compact(this.data!);
    this.data = undefined;
  }

  /** Only the reusable preview worker keeps a private simplifier heap. */
  async prepareReduction(lockBorder: boolean) {
    if (!this.prepared) await this.prepare();
    if (this.kernels !== wasmMeshKernels || this.reduction?.lockBorder === lockBorder) return;
    // Release the old instance before allocating one for a different border rule.
    this.reduction = undefined;
    this.reduction = prepareWeldedReduction(this.prepared!, lockBorder);
  }

  async process(
    options: MeshProcessOptions,
    onProgress?: (detail: string) => void,
    retainReduction = false,
  ) {
    if (!options || !['decimate', 'remesh'].includes(options.mode))
      throw new Error('Choose reduction or remeshing.');
    if (options.mode === 'decimate') {
      if (!(options.ratio > 0 && options.ratio <= 1) || !(options.error >= 0 && options.error <= 1))
        throw new Error(
          'Choose a triangle percentage above 0 and at most 100, and a valid error limit.',
        );
    } else if (!isRemeshResolution(options.resolution)) {
      throw new Error(
        `Voxel resolution must be a whole number from ${MIN_REMESH_RESOLUTION} to ${MAX_REMESH_RESOLUTION}.`,
      );
    }
    if (this.prepared) onProgress?.('Reusing prepared mesh');
    else await this.prepare(onProgress);
    const data = this.prepared!;
    const indices = data.indices as Uint32Array;
    if (options.mode === 'decimate') {
      const target = Math.max(3, Math.floor((indices.length / 3) * options.ratio) * 3);
      onProgress?.('Reducing triangles');
      // At 100% the welded mesh already has first-reference order and
      // no unreferenced vertices. Give the caller a transferable copy.
      if (target === indices.length && this.kernels === wasmMeshKernels) {
        onProgress?.('Packing reduced mesh');
        return { mesh: structuredClone(data), error: 0 };
      }
      if (retainReduction) await this.prepareReduction(options.lockBorder);
      let result: [Uint32Array, number] | undefined;
      if (this.reduction && this.reduction.lockBorder === options.lockBorder) {
        try {
          result = this.reduction.reduce(target, options.error);
        } catch {
          // Discard the private heap and retry through the ordinary kernel.
          this.reduction = undefined;
        }
      }
      const [reduced, deviation] =
        result ?? (await this.kernels.reduce(data, target, options.error, options.lockBorder));
      if (!reduced.length)
        throw new Error(
          'The reduction would remove the entire mesh. Use a higher triangle target.',
        );
      onProgress?.('Packing reduced mesh');
      return { mesh: compact(data, reduced), error: deviation as number | null };
    }
    this.reduction = undefined;
    if (this.closed === undefined) {
      onProgress?.('Checking closed surface');
      this.closed = hasClosedEdges(indices, data.positions.length / 3, true);
    }
    if (!this.closed)
      throw new Error(
        'Voxel remeshing requires a closed, manifold mesh. Repair open edges first, or use Decimate.',
      );
    onProgress?.('Rebuilding surface on voxel grid');
    if (options.resolution > DENSE_REMESH_RESOLUTION)
      return { mesh: sparse(data, options.resolution), error: null };
    const positions = await this.kernels.remesh(data, options.resolution);
    if (!positions.length)
      throw new Error('No surface survived at this resolution. Increase voxel resolution.');
    if (positions.length / 9 > 1_000_000)
      throw new Error('The remesh exceeded one million triangles. Lower voxel resolution.');
    return { mesh: { positions } as BinaryGeometry, error: null };
  }
}

export async function processMesh(
  data: BinaryGeometry,
  options: MeshProcessOptions,
  onProgress?: (detail: string) => void,
) {
  return new MeshProcessor(data).process(options, onProgress);
}

export async function decimateMesh(
  data: BinaryGeometry,
  ratio: number,
  error: number,
  lockBorder = true,
  onProgress?: (detail: string) => void,
) {
  return processMesh(data, { mode: 'decimate', ratio, error, lockBorder }, onProgress);
}

export async function remeshMesh(
  data: BinaryGeometry,
  resolution: number,
  onProgress?: (detail: string) => void,
): Promise<BinaryGeometry> {
  return (await processMesh(data, { mode: 'remesh', resolution }, onProgress)).mesh;
}
