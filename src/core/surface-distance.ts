import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import { pointQuery } from './point-query';
import { MeshBVH } from 'three-mesh-bvh';
import { buildSpatialIndex } from './spatial-index';
import type { ProximitySource, ProximityField } from './proximity';
import shader from './surface-distance.wgsl?raw';

/** Own a position-only copy in one frame; no source index or attributes are reordered. */
function distanceMesh(sources: ProximitySource[]) {
  const vertices = sources.reduce((n, s) => n + s.geometry.attributes.position.count, 0);
  const count = sources.reduce(
    (n, s) => n + (s.geometry.index?.count ?? s.geometry.attributes.position.count),
    0,
  );
  if ((vertices * 3 + count) * 4 > 256 * 1024 * 1024)
    throw new Error('Distance mesh exceeds the memory budget.');
  const positions = new Float32Array(vertices * 3),
    indices = new Uint32Array(count);
  let v = 0,
    t = 0;
  const point = new Vector3();
  for (const { geometry, matrix } of sources) {
    const position = geometry.attributes.position;
    for (let i = 0; i < position.count; i++)
      point
        .fromBufferAttribute(position, i)
        .applyMatrix4(matrix)
        .toArray(positions, (v + i) * 3);
    const length = geometry.index?.count ?? position.count;
    for (let i = 0; i < length; i++) indices[t + i] = v + (geometry.index?.getX(i) ?? i);
    v += position.count;
    t += length;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  // setIndex accepts an attribute to preserve the Uint32Array without another copy.
  geometry.setIndex(new BufferAttribute(indices, 1));
  return geometry;
}

/** Write threaded preorder nodes directly into the shader's upload buffer.
 * The distance mesh has no groups, so its tree has one root. */
export function packDistanceTree(tree: MeshBVH) {
  const serialized = MeshBVH.serialize(tree, { cloneBuffers: false });
  // The same v1 node size as buildSpatialIndex. The callback below reads
  // the actual bounds, independent of their layout in the serialized tree.
  const nodes = serialized.roots[0].byteLength / 32;
  const buffer = new ArrayBuffer(nodes * 32);
  const floats = new Float32Array(buffer);
  const words = new Uint32Array(buffer);
  // A leaf stores its first triangle. An internal node stores the next
  // node after all its descendants, for a constant-time subtree skip.
  const stack: number[] = [];
  let i = 0;
  tree.traverse((depth, leaf, bounds, offset, count) => {
    while (stack.length > depth) words[stack.pop()!] = i;
    const index = i++ * 8;
    floats[index] = bounds[0];
    floats[index + 1] = bounds[1];
    floats[index + 2] = bounds[2];
    floats[index + 4] = bounds[3];
    floats[index + 5] = bounds[4];
    floats[index + 6] = bounds[5];
    if (leaf) {
      words[index + 3] = offset;
      words[index + 7] = count!;
    } else stack.push(index + 3);
  });
  if (i !== nodes) throw new Error('Unsupported distance tree format.');
  while (stack.length) words[stack.pop()!] = i;
  return buffer;
}

/** Clamped nearest-surface distances. A failed or software-only adapter returns null for CPU fallback. */
export async function gpuSurfaceDistances(
  sources: ProximitySource[],
  points: Float32Array | Omit<ProximityField, 'data'>,
  range: number,
  allowSoftware = false,
): Promise<Float32Array | null> {
  const grid = points instanceof Float32Array ? undefined : points;
  const [nx, ny, nz] = grid?.size ?? [0, 0, 0];
  const length = points instanceof Float32Array ? points.length / 3 : nx * ny * nz;
  if (
    !globalThis.navigator?.gpu ||
    !length ||
    !Number.isInteger(length) ||
    !Number.isFinite(range) ||
    range <= 0
  )
    return null;
  let device: GPUDevice | undefined, geometry: BufferGeometry | undefined;
  const buffers: GPUBuffer[] = [];
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter || (adapter.info.isFallbackAdapter && !allowSoftware)) return null;
    device = await adapter.requestDevice();
    device.pushErrorScope('out-of-memory');
    device.pushErrorScope('validation');
    geometry = distanceMesh(sources);
    if (!geometry.index?.count) return null;
    const tree = buildSpatialIndex(geometry, { targetLeafSize: 4 });
    const packed = packDistanceTree(tree);
    const positions = geometry.attributes.position.array as Float32Array;
    // The shader addresses triangles in leaf order. Gather once, leaving the
    // source indices available to the CPU fallback and all other consumers.
    const source = geometry.index.array;
    const indices = new Uint32Array(source.length);
    const resolve = tree.resolveTriangleIndex;
    for (let i = 0; i < source.length; i += 3) {
      const at = resolve(i / 3) * 3;
      indices[i] = source[at];
      indices[i + 1] = source[at + 1];
      indices[i + 2] = source[at + 2];
    }
    const create = (size: number, usage: GPUBufferUsageFlags) => {
      if (
        size > device!.limits.maxBufferSize ||
        (usage & GPUBufferUsage.STORAGE && size > device!.limits.maxStorageBufferBindingSize)
      )
        throw new Error('Distance buffers exceed this GPU limit.');
      const buffer = device!.createBuffer({ size: Math.max(4, size), usage });
      buffers.push(buffer);
      return buffer;
    };
    const upload = (data: ArrayBuffer | Float32Array | Uint32Array) => {
      const buffer = create(data.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
      device!.queue.writeBuffer(buffer, 0, data as GPUAllowSharedBufferSource);
      return buffer;
    };
    const nodes = upload(packed),
      position = upload(positions),
      index = upload(indices);
    // A field needs only three short coordinate axes. Computing them here
    // preserves the double-precision multiply/add and Float32 rounding of
    // the old point array, without generating or uploading every triple.
    const batch = grid
      ? Math.min(length, Math.max(1, Math.floor(524_288 / (nx * ny))) * nx * ny)
      : Math.min(65_536, device.limits.maxComputeWorkgroupsPerDimension * 64, length);
    let queries: GPUBuffer;
    if (grid) {
      const axes = new Float32Array(nx + ny + nz);
      for (let d = 0, offset = 0; d < 3; d++)
        for (let i = 0; i < grid.size[d]; i++) axes[offset++] = grid.origin[d] + i * grid.cell;
      queries = upload(axes);
    } else {
      queries = create(batch * 12, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    }
    const output = create(batch * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
    const readback = create(batch * 4, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    const params = create(32, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    const pipeline = await device.createComputePipelineAsync({
      layout: 'auto',
      compute: {
        module: device.createShaderModule({ code: shader }),
        entryPoint: grid ? 'field' : 'main',
      },
    });
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [nodes, position, index, queries, output, params].map((buffer, binding) => ({
        binding,
        resource: { buffer },
      })),
    });
    const result = new Float32Array(length);
    for (let start = 0; start < result.length; start += batch) {
      const count = Math.min(batch, result.length - start);
      const settings = new ArrayBuffer(32);
      new Uint32Array(settings).set([count, packed.byteLength / 32]);
      new Float32Array(settings)[2] = range;
      if (grid) new Uint32Array(settings).set([nx, ny, start / (nx * ny)], 3);
      device.queue.writeBuffer(params, 0, settings);
      if (points instanceof Float32Array)
        device.queue.writeBuffer(queries, 0, points.subarray(start * 3, (start + count) * 3));
      const encoder = device.createCommandEncoder(),
        pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      if (grid)
        pass.dispatchWorkgroups(
          Math.ceil(nx / 4),
          Math.ceil(ny / 4),
          Math.ceil(count / (nx * ny * 4)),
        );
      else pass.dispatchWorkgroups(Math.ceil(count / 64));
      pass.end();
      encoder.copyBufferToBuffer(output, 0, readback, 0, count * 4);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ, 0, count * 4);
      result.set(new Float32Array(readback.getMappedRange(0, count * 4)), start);
      readback.unmap();
    }
    const validation = await device.popErrorScope(),
      memory = await device.popErrorScope();
    if (validation || memory || result.some((value) => !Number.isFinite(value))) return null;
    return result;
  } catch {
    return null;
  } finally {
    for (const buffer of buffers) buffer.destroy();
    device?.destroy();
    geometry?.dispose();
  }
}

/** Reusable batch query API; CPU fallback measures the same triangles and never changes geometry. */
export async function surfaceDistances(
  sources: ProximitySource[],
  points: Float32Array,
  range: number,
  options: { gpu?: boolean; allowSoftware?: boolean } = {},
) {
  if (
    points.length % 3 ||
    !Number.isFinite(range) ||
    range <= 0 ||
    points.some((v) => !Number.isFinite(v))
  )
    throw new Error('Distance queries need finite points and a positive range.');
  const accelerated =
    options.gpu === false
      ? null
      : await gpuSurfaceDistances(sources, points, range, options.allowSoftware);
  if (accelerated) return { distances: accelerated, backend: 'webgpu' as const };
  const geometry = distanceMesh(sources);
  try {
    const result = new Float32Array(points.length / 3).fill(range);
    if (geometry.index?.count) {
      const tree = buildSpatialIndex(geometry, { targetLeafSize: 4 });
      const query = pointQuery(tree);
      const point = new Vector3();
      const hit = { point: new Vector3(), distance: 0, faceIndex: 0 };
      for (let i = 0; i < result.length; i++)
        result[i] = Math.min(
          range,
          query.closest(point.fromArray(points, i * 3), hit, range)?.distance ?? range,
        );
    }
    return { distances: result, backend: 'cpu' as const };
  } finally {
    geometry.dispose();
  }
}
