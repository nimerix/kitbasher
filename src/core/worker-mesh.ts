import type { BufferGeometry } from 'three';
import { binaryGeometry, binarySurface, triangleCount } from './geometry';
import type { BinaryGeometry } from './types';

type Operation = 'cut' | 'process';
export const prepareTriangles = 500_000;
export const prepareBytes = 32 * 1024 * 1024;

/** Structured cloning copies the whole backing store. Check before converting
 * interleaved attributes or allocating a snapshot on opening a dialog. */
export function canPrepareMesh(source: BufferGeometry, operation: Operation) {
  if (triangleCount(source) > prepareTriangles) return false;
  let bytes = source.index?.array.buffer.byteLength ?? 0;
  for (const name of operation === 'process'
    ? ['position', 'color', 'normal']
    : ['position', 'color']) {
    const attribute = source.getAttribute(name);
    if (!attribute) continue;
    if (
      'data' in attribute ||
      !(attribute.array instanceof Float32Array) ||
      attribute.itemSize !== 3
    )
      return false;
    bytes += attribute.array.buffer.byteLength;
  }
  return bytes <= prepareBytes;
}

/** For an explicit request, copy a small view out of a large allocation
 * when the extra copy costs less than cloning all the unused bytes. */
export function workerMesh(source: BufferGeometry, operation: Operation) {
  const mesh = operation === 'process' ? binaryGeometry(source) : binarySurface(source);
  for (const name of ['positions', 'normals', 'colors'] as const) {
    const values = mesh[name];
    if (values && values.byteLength * 2 < values.buffer.byteLength) mesh[name] = values.slice();
  }
  if (mesh.indices && mesh.indices.byteLength * 2 < mesh.indices.buffer.byteLength)
    mesh.indices = mesh.indices.slice();
  return mesh;
}

export function workerMeshBytes(mesh: BinaryGeometry) {
  return Object.values(mesh).reduce((bytes, values) => bytes + (values?.buffer.byteLength ?? 0), 0);
}
