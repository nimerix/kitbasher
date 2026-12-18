import { BufferAttribute, type BufferGeometry, type Group, REVISION } from 'three';
import { GLTFExporter, type GLTFWriter } from 'three/addons/exporters/GLTFExporter.js';
import { positionBounds } from './mesh-arrays';

// The exporter plugin API hands us the per-export writer. Keep Three in
// charge of the document, attribute sharing, materials and normal repair.
// Only bypass its component-by-component copies for compatible layouts.
interface Writer extends GLTFWriter {
  byteOffset: number;
  json: { accessors?: object[]; bufferViews?: object[]; buffers?: object[] };
  processBuffer(buffer: ArrayBuffer | Uint8Array): number;
  processAccessor(
    attribute: BufferAttribute,
    geometry?: BufferGeometry,
    start?: number,
    count?: number,
  ): number | null;
  isNormalizedNormalAttribute(attribute: BufferAttribute): boolean;
}

function extrema(array: Float32Array | Uint32Array | Uint16Array, size: number) {
  if (size === 3 && array instanceof Float32Array) {
    const box = positionBounds(array);
    return { max: box.max.toArray(), min: box.min.toArray() };
  }
  const min = new Array<number>(size).fill(Infinity);
  const max = new Array<number>(size).fill(-Infinity);
  for (let i = 0; i < size; i++) {
    let lo = Infinity,
      hi = -Infinity;
    for (let j = i; j < array.length; j += size) {
      lo = Math.min(lo, array[j]);
      hi = Math.max(hi, array[j]);
    }
    min[i] = lo;
    max[i] = hi;
  }
  return { max, min };
}

function packedValues(attribute: BufferAttribute, index: boolean) {
  const { array, itemSize, count } = attribute;
  if (
    !(attribute instanceof BufferAttribute) ||
    attribute.normalized ||
    !count ||
    !Number.isInteger(count) ||
    count * itemSize !== array.length ||
    !(array.buffer instanceof ArrayBuffer) ||
    attribute.getX !== BufferAttribute.prototype.getX ||
    attribute.getY !== BufferAttribute.prototype.getY ||
    attribute.getZ !== BufferAttribute.prototype.getZ ||
    attribute.getW !== BufferAttribute.prototype.getW
  )
    return;
  if (index) {
    if (itemSize === 1 && (array instanceof Uint32Array || array instanceof Uint16Array))
      return array;
  } else if (array instanceof Float32Array && (itemSize === 2 || itemSize === 3 || itemSize === 4))
    return array;
}

function packedAccessors(base: GLTFWriter, blocks: Uint8Array[]) {
  const writer = base as Writer;
  // Keep the BIN chunk outside the JSON writer. Building the GLB directly
  // avoids reading the entire binary through FileReader twice.
  writer.processBuffer = (buffer) => {
    // Reserve the same key order as Three for byte-identical exports.
    if (!blocks.length) writer.json.buffers = undefined;
    blocks.push(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));
    return 0;
  };
  const original = writer.processAccessor;
  writer.processAccessor = function (attribute, geometry, start, count) {
    const index = attribute === geometry?.index;
    const { itemSize } = attribute;
    const array = packedValues(attribute, index);
    if (!array || !geometry || start || (count !== undefined && count !== attribute.count))
      return original.call(writer, attribute, geometry, start, count);

    const componentType = index ? (array instanceof Uint32Array ? 5125 : 5123) : 5126;
    const byteLength = Math.ceil(array.byteLength / 4) * 4;
    let buffer = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    if (byteLength !== array.byteLength) {
      const aligned = new Uint8Array(byteLength);
      aligned.set(buffer);
      buffer = aligned;
    }
    const views = (writer.json.bufferViews ??= []);
    const bufferView =
      views.push({
        buffer: writer.processBuffer(buffer),
        byteOffset: writer.byteOffset,
        byteLength,
        target: index ? 34963 : 34962,
        ...(index ? {} : { byteStride: itemSize * 4 }),
      }) - 1;
    writer.byteOffset += byteLength;
    const accessors = (writer.json.accessors ??= []);
    return (
      accessors.push({
        bufferView,
        componentType,
        count: attribute.count,
        ...extrema(array, itemSize),
        type: index ? 'SCALAR' : 'VEC' + itemSize,
      }) - 1
    );
  };
  const checked = new Map<BufferAttribute, boolean>();
  const normalized = writer.isNormalizedNormalAttribute;
  writer.isNormalizedNormalAttribute = function (attribute) {
    if (!checked.has(attribute)) checked.set(attribute, normalized.call(writer, attribute));
    return checked.get(attribute)!;
  };
  return {};
}

function binaryFile(json: Record<string, unknown>, blocks: Uint8Array[]) {
  const size = blocks.reduce((total, block) => total + block.byteLength, 0);
  if (blocks.length) json.buffers = [{ byteLength: size }];
  const text = new TextEncoder().encode(JSON.stringify(json));
  const length = Math.ceil(text.length / 4) * 4;
  const bytes = new Uint8Array(28 + length + size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x46546c67, true); // glTF
  view.setUint32(4, 2, true);
  view.setUint32(8, bytes.length, true);
  view.setUint32(12, length, true);
  view.setUint32(16, 0x4e4f534a, true); // JSON
  bytes.set(text, 20);
  bytes.fill(0x20, 20 + text.length, 20 + length);
  view.setUint32(20 + length, size, true);
  view.setUint32(24 + length, 0x004e4942, true); // BIN
  let offset = 28 + length;
  for (const block of blocks) {
    bytes.set(block, offset);
    offset += block.byteLength;
  }
  return bytes.buffer;
}

export async function writeGlb(root: Group) {
  const exporter = new GLTFExporter();
  // The fast path depends on the r187 writer layout and native little-endian floats.
  const packed = REVISION === '187' && new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;
  const blocks: Uint8Array[] = [];
  if (packed) exporter.register((writer) => packedAccessors(writer, blocks));
  const result = await exporter.parseAsync(root, { binary: !packed, onlyVisible: false });
  if (result instanceof ArrayBuffer) return result;
  if (packed) return binaryFile(result, blocks);
  throw new Error('GLB export did not produce a binary file.');
}
