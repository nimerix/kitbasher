import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  Mesh,
  MeshStandardMaterial,
  SRGBColorSpace,
  Vector3,
} from 'three';
import { drawLimit, maxBufferBytes } from './geometry';

/**
 * Three's OBJ and text STL loaders need the whole file as one string and keep every number in
 * JavaScript arrays. Chrome caps a string at 512 MiB and a tab's heap at about 4 GiB, so those
 * loaders crash the tab on a 405 MiB OBJ. These read a file in pieces into typed arrays instead.
 */
const readChunkBytes = 16 * 2 ** 20;
const maxLineBytes = 64 * 2 ** 20;
const maxPositionFloats = Math.floor(maxBufferBytes / 4);

/** The file is fine, but this browser cannot use it. Says so instead of calling it damaged. */
export class ImportLimit extends Error {}

const assertDrawable = (floats: number) => {
  if (floats > maxPositionFloats)
    throw new ImportLimit(
      `is too large for a browser to draw. ${drawLimit} Split or decimate it first.`,
    );
};

type OnBytes = (length: number) => void;

// Address complete xyz/rgb triples so a read or write touches just one chunk.
const chunkBits = 14;
const chunkLength = 1 << chunkBits;
const offsetOf = (index: number) => (index & (chunkLength - 1)) * 3;

class Triples<T extends Float32Array | Float64Array> {
  private chunks: T[] = [];
  count = 0;
  constructor(private create: (length: number) => T) {}
  push(x: number, y: number, z: number) {
    const offset = offsetOf(this.count);
    if (!offset) {
      if (this.count >= 2 ** 32) throw new RangeError('Array buffer allocation failed');
      if (this.count || !this.chunks.length) this.chunks.push(this.create(chunkLength * 3));
    }
    const chunk = this.chunk(this.count++);
    chunk[offset] = x;
    chunk[offset + 1] = y;
    chunk[offset + 2] = z;
  }
  chunk(index: number) {
    return this.chunks[index >>> chunkBits];
  }
  /** Releases each chunk once it is copied, so the mesh is never held twice in full. */
  take() {
    const result = this.create(this.count * 3);
    for (let i = 0; i < this.chunks.length; i++) {
      const start = i * chunkLength * 3;
      const chunk = this.chunks[i];
      result.set(chunk.subarray(0, result.length - start), start);
      // Reuse one buffer across OBJ groups. The returned arrays are independent.
      if (i) this.chunks[i] = undefined as unknown as T;
    }
    this.chunks.length = Math.min(this.chunks.length, 1);
    this.count = 0;
    return result;
  }
}

const floats = () => new Triples((length) => new Float32Array(length));

const powersOfTen = [
  1, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17,
  1e18, 1e19, 1e20, 1e21, 1e22,
];
const decoder = new TextDecoder();
const isSpace = (byte: number) => byte <= 32;

/** Reads whitespace-separated numbers and words from a range of bytes without making strings. */
class Scanner {
  bytes: Uint8Array = new Uint8Array(0);
  at = 0;
  end = 0;
  skipSpaces() {
    while (this.at < this.end && isSpace(this.bytes[this.at])) this.at++;
  }
  skipToken() {
    while (this.at < this.end && !isSpace(this.bytes[this.at])) this.at++;
  }
  /** Matches parseFloat exactly, including on malformed text, which yields NaN or a prefix. */
  number() {
    this.skipSpaces();
    const { bytes, end } = this;
    const start = this.at;
    let i = start;
    const negative = bytes[i] === 45 && i < end;
    if (negative || (bytes[i] === 43 && i < end)) i++;
    let mantissa = 0;
    let digits = 0;
    let exponent = 0;
    for (let digit; i < end && (digit = bytes[i] - 48) >= 0 && digit <= 9; i++, digits++)
      mantissa = mantissa * 10 + digit;
    if (i < end && bytes[i] === 46) {
      i++;
      for (let digit; i < end && (digit = bytes[i] - 48) >= 0 && digit <= 9; i++, digits++) {
        mantissa = mantissa * 10 + digit;
        exponent--;
      }
    }
    let valid = digits > 0;
    if (i < end && (bytes[i] === 101 || bytes[i] === 69)) {
      i++;
      const negativePower = bytes[i] === 45 && i < end;
      if (negativePower || (bytes[i] === 43 && i < end)) i++;
      let power = 0;
      let powerDigits = 0;
      for (let digit; i < end && (digit = bytes[i] - 48) >= 0 && digit <= 9; i++, powerDigits++)
        power = power * 10 + digit;
      if (!powerDigits) valid = false;
      exponent += negativePower ? -power : power;
    }
    // A double holds these operands exactly, so this one operation rounds correctly.
    if (
      valid &&
      mantissa <= 2 ** 53 &&
      exponent >= -22 &&
      exponent <= 22 &&
      (i >= end || isSpace(bytes[i]))
    ) {
      this.at = i;
      const value =
        exponent < 0 ? mantissa / powersOfTen[-exponent] : mantissa * powersOfTen[exponent];
      return negative ? -value : value;
    }
    this.skipToken();
    return parseFloat(decoder.decode(bytes.subarray(start, this.at)));
  }
}

/** Passes the file on in blocks that end at a line break, so no line or number is ever split. */
async function readBlocks(
  file: Blob,
  onBlock: (bytes: Uint8Array, end: number) => void,
  onBytes?: OnBytes,
  blockBytes = readChunkBytes,
) {
  let start = 0;
  let end = 0;
  while (end < file.size) {
    // Reread the trailing partial line instead of copying the entire next block.
    // Grow geometrically when one very long line spans several reads.
    const pending = end - start;
    const step = Math.min(
      file.size - end,
      maxLineBytes + 1 - pending,
      Math.max(blockBytes, pending),
    );
    end += step;
    const block = new Uint8Array(await file.slice(start, end).arrayBuffer());
    const last = block.lastIndexOf(10);
    if (last >= 0) onBlock(block, last);
    start += last + 1;
    if (end - start > maxLineBytes) throw new Error('A line of text is too long to read.');
    onBytes?.(step);
    if (end === file.size && start < end) onBlock(block.subarray(last + 1), end - start);
  }
}

function attribute(values: Float32Array) {
  return new BufferAttribute(values, 3);
}

const stlHeaderLength = 84;
const stlFaceLength = 50;

function stlIsBinary(head: DataView, size: number) {
  if (size < stlHeaderLength) return false;
  if (stlHeaderLength + head.getUint32(80, true) * stlFaceLength === size) return true;
  // Up to 5 bytes can precede the text, depending on the encoding's byte order mark.
  const text = String.fromCharCode(...new Uint8Array(head.buffer, 0, 10));
  return !text.slice(0, 9).includes('solid');
}

async function readBinaryStl(file: Blob, head: DataView, onBytes?: OnBytes) {
  const faces = head.getUint32(80, true);
  if (stlHeaderLength + faces * stlFaceLength > file.size)
    throw new Error('The file is incomplete. It may not have finished downloading.');
  assertDrawable(faces * 9);
  const positions = new Float32Array(faces * 9);
  const normals = new Float32Array(faces * 9);

  // Materialise Magics stores a default color in the header and a color on each facet.
  let colors: Float32Array | undefined;
  let defaultColor: number[] = [];
  for (let i = 0; i <= 70; i++) {
    if (
      head.getUint32(i) === 0x434f4c4f &&
      head.getUint8(i + 4) === 0x52 &&
      head.getUint8(i + 5) === 0x3d
    ) {
      colors = new Float32Array(faces * 9);
      defaultColor = [
        head.getUint8(i + 6) / 255,
        head.getUint8(i + 7) / 255,
        head.getUint8(i + 8) / 255,
      ];
    }
  }
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  let end = 0;
  const color = new Color();

  const facesPerRead = Math.floor(readChunkBytes / stlFaceLength);
  onBytes?.(stlHeaderLength);
  for (let face = 0; face < faces; face += facesPerRead) {
    const count = Math.min(facesPerRead, faces - face);
    const start = stlHeaderLength + face * stlFaceLength;
    const view = new DataView(await file.slice(start, start + count * stlFaceLength).arrayBuffer());
    for (let i = 0; i < count; i++) {
      const record = i * stlFaceLength;
      // Compact valid faces as they are decoded. Invalid coordinates must
      // still reach the importer's error check, even on a collapsed face.
      const ax = view.getFloat32(record + 12, true),
        ay = view.getFloat32(record + 16, true),
        az = view.getFloat32(record + 20, true);
      const bx = view.getFloat32(record + 24, true),
        by = view.getFloat32(record + 28, true),
        bz = view.getFloat32(record + 32, true);
      const cx = view.getFloat32(record + 36, true),
        cy = view.getFloat32(record + 40, true),
        cz = view.getFloat32(record + 44, true);
      if (
        ((ax === bx && ay === by && az === bz) ||
          (bx === cx && by === cy && bz === cz) ||
          (ax === cx && ay === cy && az === cz)) &&
        Number.isFinite(ax + ay + az + bx + by + bz + cx + cy + cz)
      )
        continue;
      minX = Math.min(minX, ax, bx, cx);
      minY = Math.min(minY, ay, by, cy);
      minZ = Math.min(minZ, az, bz, cz);
      maxX = Math.max(maxX, ax, bx, cx);
      maxY = Math.max(maxY, ay, by, cy);
      maxZ = Math.max(maxZ, az, bz, cz);
      const target = end;
      end += 9;
      positions[target] = ax;
      positions[target + 1] = ay;
      positions[target + 2] = az;
      positions[target + 3] = bx;
      positions[target + 4] = by;
      positions[target + 5] = bz;
      positions[target + 6] = cx;
      positions[target + 7] = cy;
      positions[target + 8] = cz;
      const nx = view.getFloat32(record, true);
      const ny = view.getFloat32(record + 4, true);
      const nz = view.getFloat32(record + 8, true);
      normals[target] = normals[target + 3] = normals[target + 6] = nx;
      normals[target + 1] = normals[target + 4] = normals[target + 7] = ny;
      normals[target + 2] = normals[target + 5] = normals[target + 8] = nz;
      if (colors) {
        const packed = view.getUint16(record + 48, true);
        if (packed & 0x8000)
          color.setRGB(defaultColor[0], defaultColor[1], defaultColor[2], SRGBColorSpace);
        else
          color.setRGB(
            (packed & 0x1f) / 31,
            ((packed >> 5) & 0x1f) / 31,
            ((packed >> 10) & 0x1f) / 31,
            SRGBColorSpace,
          );
        for (let corner = 0; corner < 9; corner += 3) color.toArray(colors, target + corner);
      }
    }
    onBytes?.(count * stlFaceLength);
  }
  const result = stlAttributes(positions, normals, end, colors);
  result.boundingBox = new Box3(new Vector3(minX, minY, minZ), new Vector3(maxX, maxY, maxZ));
  return result;
}

/** A scanner can leave facets collapsed to a point or a line, even far from the surface.
 * Drop only exact repeated corners. Compact in place so a large scan needs no second buffer. */
function textStlGeometry(p: Float32Array, normals: Float32Array) {
  const same = (a: number, b: number) =>
    p[a] === p[b] && p[a + 1] === p[b + 1] && p[a + 2] === p[b + 2];
  // A single collapsed facet near the beginning otherwise forces a separate
  // copy for every remaining facet. Move contiguous runs of valid faces.
  let start = 0;
  let end = 0;
  const keepUntil = (limit: number) => {
    if (start !== end && start < limit) {
      p.copyWithin(end, start, limit);
      normals.copyWithin(end, start, limit);
    }
    end += limit - start;
  };
  for (let i = 0; i < p.length; i += 9) {
    if (!same(i, i + 3) && !same(i + 3, i + 6) && !same(i + 6, i)) continue;
    // Leave invalid coordinates for the importer's error check.
    if (!p.subarray(i, i + 9).every(Number.isFinite)) continue;
    keepUntil(i);
    start = i + 9;
  }
  keepUntil(p.length);
  return stlAttributes(p, normals, end);
}

function stlAttributes(p: Float32Array, normals: Float32Array, end: number, colors?: Float32Array) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', attribute(p.subarray(0, end)));
  geometry.setAttribute('normal', attribute(normals.subarray(0, end)));
  if (colors) geometry.setAttribute('color', attribute(colors.subarray(0, end)));
  return geometry;
}

const tokenIs = (bytes: Uint8Array, start: number, length: number, word: Uint8Array) => {
  if (length !== word.length) return false;
  for (let i = 0; i < length; i++) if (bytes[start + i] !== word[i]) return false;
  return true;
};
const word = (text: string) => new TextEncoder().encode(text);
const vertexWord = word('vertex');
const normalWord = word('normal');
const solidWord = word('solid');
const endFacetWord = word('endfacet');

async function readTextStl(file: Blob, onBytes?: OnBytes) {
  const positions = floats();
  const normals = floats();
  let nx = 0;
  let ny = 0;
  let nz = 0;
  const scanner = new Scanner();
  await readBlocks(
    file,
    (bytes, end) => {
      scanner.bytes = bytes;
      scanner.at = 0;
      scanner.end = end;
      assertDrawable(positions.count * 3);
      for (;;) {
        scanner.skipSpaces();
        if (scanner.at >= end) return;
        const start = scanner.at;
        scanner.skipToken();
        const length = scanner.at - start;
        if (tokenIs(bytes, start, length, vertexWord)) {
          positions.push(scanner.number(), scanner.number(), scanner.number());
          normals.push(nx, ny, nz);
        } else if (tokenIs(bytes, start, length, normalWord)) {
          nx = scanner.number();
          ny = scanner.number();
          nz = scanner.number();
        } else if (tokenIs(bytes, start, length, solidWord)) {
          // A solid's name is free text, and could contain words that mean something here.
          const lineEnd = bytes.indexOf(10, scanner.at);
          scanner.at = lineEnd < 0 || lineEnd > end ? end : lineEnd;
        } else if (tokenIs(bytes, start, length, endFacetWord) && positions.count % 3) {
          throw new Error('A facet does not have three vertices.');
        }
      }
    },
    onBytes,
  );
  if (positions.count % 3) throw new Error('The last facet does not have three vertices.');
  assertDrawable(positions.count * 3);
  return textStlGeometry(positions.take(), normals.take());
}

export async function readStl(file: Blob, onBytes?: OnBytes) {
  const head = new DataView(await file.slice(0, stlHeaderLength).arrayBuffer());
  if (stlIsBinary(head, file.size)) return readBinaryStl(file, head, onBytes);
  if (!decoder.decode(head).includes('solid')) throw new Error('This is not an STL file.');
  return readTextStl(file, onBytes);
}

const noColor = -1;

/** Reads the same subset of OBJ as three's loader that this editor keeps: meshes and colors. */
export async function readObj(file: Blob, onBytes?: OnBytes) {
  const root = new Group();
  // Doubles, because large scan coordinates would give noisy face normals as 32-bit floats.
  const vertices = new Triples((length) => new Float64Array(length));
  const vertexNormals = floats();
  let vertexColors: ReturnType<typeof floats> | undefined;

  let name = '';
  let declared = false;
  const positions = floats();
  const normals = floats();
  const colors = floats();
  // Without a material library, three's loader gives every mesh a white default material.
  const material = new MeshStandardMaterial({ color: '#ffffff' });

  const finishObject = () => {
    if (!positions.count) return;
    assertDrawable(positions.count * 3);
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', attribute(positions.take()));
    geometry.setAttribute('normal', attribute(normals.take()));
    if (colors.count) geometry.setAttribute('color', attribute(colors.take()));
    const mesh = new Mesh(geometry, material);
    mesh.name = name;
    root.add(mesh);
  };

  const scanner = new Scanner();
  const integer = () => {
    const { bytes, end } = scanner;
    let i = scanner.at;
    const negative = i < end && bytes[i] === 45;
    if (negative) i++;
    const first = i;
    let value = 0;
    for (let digit; i < end && (digit = bytes[i] - 48) >= 0 && digit <= 9; i++)
      value = value * 10 + digit;
    scanner.at = i;
    if (i === first) return NaN;
    return negative ? -value : value;
  };

  const addColor = (vertex: number) => {
    const chunk = vertexColors!.chunk(vertex);
    const offset = offsetOf(vertex);
    const red = chunk[offset];
    if (!colors.count) {
      if (red === noColor) return;
      // Fill in uncolored corners, including those at the start of this triangle.
      for (let i = 0; i < positions.count; i++) colors.push(1, 1, 1);
    }
    if (red === noColor) colors.push(1, 1, 1);
    else colors.push(red, chunk[offset + 1], chunk[offset + 2]);
  };

  const addNormal = (normal: number) => {
    const chunk = vertexNormals.chunk(normal);
    const offset = offsetOf(normal);
    normals.push(chunk[offset], chunk[offset + 1], chunk[offset + 2]);
  };

  const addTriangle = (va: number, vb: number, vc: number, na: number, nb: number, nc: number) => {
    const a = vertices.chunk(va);
    const b = vertices.chunk(vb);
    const c = vertices.chunk(vc);
    const ai = offsetOf(va);
    const bi = offsetOf(vb);
    const ci = offsetOf(vc);
    if (vertexColors) addColor(va);
    positions.push(a[ai], a[ai + 1], a[ai + 2]);
    if (vertexColors) addColor(vb);
    positions.push(b[bi], b[bi + 1], b[bi + 2]);
    if (vertexColors) addColor(vc);
    positions.push(c[ci], c[ci + 1], c[ci + 2]);
    if (na >= 0 && nb >= 0 && nc >= 0) {
      addNormal(na);
      addNormal(nb);
      addNormal(nc);
      return;
    }
    const cbx = c[ci] - b[bi];
    const cby = c[ci + 1] - b[bi + 1];
    const cbz = c[ci + 2] - b[bi + 2];
    const abx = a[ai] - b[bi];
    const aby = a[ai + 1] - b[bi + 1];
    const abz = a[ai + 2] - b[bi + 2];
    const x = cby * abz - cbz * aby;
    const y = cbz * abx - cbx * abz;
    const z = cbx * aby - cby * abx;
    const length = Math.sqrt(x * x + y * y + z * z) || 1;
    const nx = x / length;
    const ny = y / length;
    const nz = z / length;
    normals.push(nx, ny, nz);
    normals.push(nx, ny, nz);
    normals.push(nx, ny, nz);
  };

  const readFace = () => {
    const { bytes, end } = scanner;
    const count = vertices.count;
    const available = vertexNormals.count;
    // Fan a polygon as it is read. Only the first and previous corners have to survive.
    let first = -1;
    let previous = -1;
    let firstNormal = -1;
    let previousNormal = -1;
    for (;;) {
      scanner.skipSpaces();
      if (scanner.at >= end) break;
      const vertex = integer();
      let normal = NaN;
      if (scanner.at < end && bytes[scanner.at] === 47) {
        scanner.at++;
        // A texture coordinate, which this editor does not keep.
        if (bytes[scanner.at] !== 47) integer();
        if (scanner.at < end && bytes[scanner.at] === 47) {
          scanner.at++;
          normal = integer();
        }
      }
      scanner.skipToken();
      const index = vertex >= 0 ? vertex - 1 : vertex + count;
      // Also rejects 0 and malformed numbers, which three's loader turned into NaN vertices.
      if (!(index >= 0 && index < count))
        throw new Error('A face uses a vertex that is not in the file.');
      const candidate = normal >= 0 ? normal - 1 : normal + available;
      const normalIndex = candidate >= 0 && candidate < available ? candidate : -1;
      if (first < 0) {
        first = index;
        firstNormal = normalIndex;
        continue;
      }
      if (previous >= 0)
        addTriangle(first, previous, index, firstNormal, previousNormal, normalIndex);
      previous = index;
      previousNormal = normalIndex;
    }
  };

  const linear = new Color();
  let lastRed: number | undefined;
  let lastGreen: number | undefined;
  let lastBlue: number | undefined;
  const readVertex = () => {
    vertices.push(scanner.number(), scanner.number(), scanner.number());
    scanner.skipSpaces();
    let hasColor = false;
    if (scanner.at < scanner.end) {
      const red = scanner.number();
      scanner.skipSpaces();
      if (scanner.at < scanner.end) {
        const green = scanner.number();
        scanner.skipSpaces();
        if (scanner.at < scanner.end) {
          const blue = scanner.number();
          hasColor = true;
          if (!vertexColors) {
            vertexColors = floats();
            for (let i = 1; i < vertices.count; i++) vertexColors.push(noColor, noColor, noColor);
          }
          if (
            !Object.is(lastRed, red) ||
            !Object.is(lastGreen, green) ||
            !Object.is(lastBlue, blue)
          ) {
            linear.setRGB(red, green, blue, SRGBColorSpace);
            lastRed = red;
            lastGreen = green;
            lastBlue = blue;
          }
          vertexColors.push(linear.r, linear.g, linear.b);
        }
      }
    }
    if (!hasColor && vertexColors) vertexColors.push(noColor, noColor, noColor);
  };

  const readLine = (bytes: Uint8Array, start: number, end: number) => {
    scanner.bytes = bytes;
    scanner.at = start;
    scanner.end = end;
    scanner.skipSpaces();
    if (scanner.at >= end) return;
    const first = bytes[scanner.at];
    const second = scanner.at + 1 < end ? bytes[scanner.at + 1] : 32;
    if (first === 118) {
      if (isSpace(second)) {
        scanner.at++;
        readVertex();
      } else if (second === 110 && scanner.at + 2 < end && isSpace(bytes[scanner.at + 2])) {
        scanner.at += 2;
        vertexNormals.push(scanner.number(), scanner.number(), scanner.number());
      }
    } else if (first === 102 && isSpace(second)) {
      scanner.at++;
      readFace();
    } else if ((first === 111 || first === 103) && isSpace(second)) {
      scanner.at++;
      scanner.skipSpaces();
      let nameEnd = end;
      while (nameEnd > scanner.at && isSpace(bytes[nameEnd - 1])) nameEnd--;
      const next = decoder.decode(bytes.subarray(scanner.at, nameEnd));
      // Faces before the first declaration belong to it, as they do in three's loader.
      if (declared) finishObject();
      declared = true;
      name = next;
    }
  };

  // Backslash continuations can cross block boundaries. Append geometrically
  // so a long polygon split over thousands of lines is still linear to read.
  let joined = new Uint8Array(0);
  let continued = 0;
  const append = (part: Uint8Array) => {
    const size = continued + part.length;
    if (joined.length < size) {
      const next = new Uint8Array(Math.max(size, joined.length * 2));
      next.set(joined);
      joined = next;
    }
    joined.set(part, continued);
    continued = size;
  };
  await readBlocks(
    file,
    (bytes, blockEnd) => {
      assertDrawable(positions.count * 3);
      let start = 0;
      while (start < blockEnd) {
        let end = start;
        while (end < blockEnd && bytes[end] !== 10) end++;
        let lineEnd = end;
        if (lineEnd > start && bytes[lineEnd - 1] === 13) lineEnd--;
        if (lineEnd > start && bytes[lineEnd - 1] === 92) {
          // A trailing backslash joins this line to the next one.
          append(bytes.subarray(start, lineEnd - 1));
        } else if (continued) {
          append(bytes.subarray(start, lineEnd));
          readLine(joined, 0, continued);
          continued = 0;
          if (joined.length > readChunkBytes) joined = new Uint8Array(0);
        } else readLine(bytes, start, lineEnd);
        start = end + 1;
      }
    },
    onBytes,
    2 * 2 ** 20, // Give the browser a chance to process input between face batches.
  );
  if (continued) readLine(joined, 0, continued);
  finishObject();
  return root;
}
