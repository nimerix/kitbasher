import type { BufferGeometry } from 'three';
import { binaryGeometry, deserializeGeometry, triangleCount } from './geometry';
import { JointForest, validSnapReferences } from './constraints';
import { hexColor } from './appearance';
import { sanitizeLighting } from './lighting';
import { meshCodecs, packedMesh, unpackMesh, validatePacked } from './mesh-pack';
import { validatePlaneConstraints } from './plane-constraints';
import { liveGroups } from './part-tree';
import type {
  BinaryGeometry,
  BinarySceneHeader,
  GeometryLayout,
  GeometrySection,
  Joint,
  PackedLayout,
  Part,
  PartGroup,
  PlaneConstraint,
  RawSceneHeader,
  SceneDocument,
  SceneFile,
} from './types';

// Layout and rationale: docs/scene-format.md
const fileVersion = 3;
// Autosave and shared sessions pass meshes as version 2 sections, which take no time to encode.
const sectionVersion = 2;
// How long packing may hold the page before it gives way to drawing and input.
const packingSliceMs = 20;
const yieldToPage = () =>
  globalThis.scheduler?.yield?.() ?? new Promise<void>((resolve) => setTimeout(resolve));
const fileMagic = new Uint8Array([0x4b, 0x49, 0x54, 0x42, 0x41, 0x53, 0x48, 0x1a]);
const prefixLength = 24;
const sectionAlignment = 4;
// Chrome rejects a Blob part over 2 GiB and cannot read that much in one call.
const blobChunkBytes = 64 * 2 ** 20;
const unreadable = 'This file could not be read as a Kitbasher scene.';
const incomplete =
  'This scene file is incomplete or damaged. It may not have finished downloading.';

export const sceneMetadata = (scene: SceneDocument) => {
  const groups = liveGroups(scene);
  return {
    format: 'kitbasher',
    version: sectionVersion,
    units: 'mm',
    name: scene.name,
    joints: scene.joints,
    constraints: scene.constraints ?? [],
    ...(scene.lighting ? { lighting: scene.lighting } : {}),
    ...(groups.length ? { groups } : {}),
  } as const;
};

export function blobParts(values: ArrayBufferView) {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for (let done = 0; done < values.byteLength; done += blobChunkBytes)
    parts.push(
      new Uint8Array(
        values.buffer as ArrayBuffer,
        values.byteOffset + done,
        Math.min(blobChunkBytes, values.byteLength - done),
      ),
    );
  return parts;
}

/** Bytes for the upload budget before converting attributes to the wire format. */
export function rawGeometryLength(geometry: BufferGeometry) {
  let bytes = 0;
  for (const name of ['position', 'normal', 'color'])
    bytes += (geometry.getAttribute(name)?.count ?? 0) * 12;
  const index = geometry.index?.array;
  if (index) {
    const width = index instanceof Uint16Array ? 2 : 4;
    bytes += Math.ceil((index.length * width) / sectionAlignment) * sectionAlignment;
  }
  return bytes;
}

/** Queues a mesh's buffers as Blob parts, so no single allocation holds the whole scene. */
export function appendGeometry(geometry: BufferGeometry, body: BlobPart[], start: number) {
  const data = binaryGeometry(geometry);
  let end = start;
  const append = (values: ArrayBufferView): GeometrySection => {
    const section = { offset: end, length: values.byteLength };
    body.push(...blobParts(values));
    end += values.byteLength;
    const padding = (sectionAlignment - (end % sectionAlignment)) % sectionAlignment;
    if (padding) {
      body.push(new Uint8Array(padding));
      end += padding;
    }
    return section;
  };
  const layout: GeometryLayout = {
    vertices: data.positions.length / 3,
    positions: append(data.positions),
  };
  if (data.normals) layout.normals = append(data.normals);
  if (data.colors) layout.colors = append(data.colors);
  if (data.indices) {
    // glTF can supply 8-bit indices, which the file format does not store.
    const indices =
      data.indices instanceof Uint16Array || data.indices instanceof Uint32Array
        ? data.indices
        : Uint32Array.from(data.indices);
    layout.indices = {
      ...append(indices),
      type: indices instanceof Uint16Array ? 'u16' : 'u32',
    };
  }
  return { layout, end };
}

// A new file needs a new header, but saves close together can share each
// immutable mesh's Blob. Keep only a weak handle so a large raw attribute
// need not stay resident twice. Keep tiny meshes and multi-chunk files on
// the direct path.
let meshBlobs = new WeakMap<Uint8Array[], WeakRef<Blob>>();

function appendPackedMesh(body: BlobPart[], data: Uint8Array[], bytes: number) {
  if (bytes < 256 * 1024 || bytes > blobChunkBytes || typeof WeakRef === 'undefined') {
    for (const block of data) {
      if (block.byteLength <= blobChunkBytes) body.push(block as Uint8Array<ArrayBuffer>);
      else body.push(...blobParts(block));
    }
    return;
  }
  let chunk = meshBlobs.get(data)?.deref();
  if (!chunk) {
    chunk = new Blob(data.flatMap(blobParts));
    meshBlobs.set(data, new WeakRef(chunk));
  }
  body.push(chunk);
}

export async function sceneFileBlob(scene: SceneDocument): Promise<Blob> {
  await meshCodecs();
  let paused = performance.now();
  const pause = async () => {
    if (performance.now() - paused < packingSliceMs) return;
    await yieldToPage();
    paused = performance.now();
  };
  const body: BlobPart[] = [];
  const indexes = new Map<BufferGeometry, number>();
  const geometries: PackedLayout[] = [];
  const parts: BinarySceneHeader['parts'] = [];
  let bodyLength = 0;
  for (const part of scene.parts) {
    // Copies share one mesh in memory, and they stay shared in the file.
    let index = indexes.get(part.geometry);
    if (index === undefined) {
      const mesh = await packedMesh(part.geometry, pause);
      index = geometries.push({ offset: bodyLength, ...mesh.layout }) - 1;
      indexes.set(part.geometry, index);
      appendPackedMesh(body, mesh.data, mesh.layout.length);
      bodyLength += mesh.layout.length;
    }
    parts.push({ ...part, geometry: index });
  }
  const header: BinarySceneHeader = {
    ...sceneMetadata(scene),
    version: fileVersion,
    parts,
    geometries,
    bodyLength,
  };
  const encoded = new TextEncoder().encode(JSON.stringify(header));
  // Padded to four bytes as in version 2, with spaces, which JSON allows after a value.
  const headerLength =
    prefixLength +
    encoded.length +
    ((sectionAlignment - (encoded.length % sectionAlignment)) % sectionAlignment);
  const headerBytes = new Uint8Array(headerLength).fill(0x20);
  headerBytes.set(fileMagic);
  const prefix = new DataView(headerBytes.buffer);
  prefix.setUint32(8, fileVersion, true);
  prefix.setUint32(12, 0, true);
  prefix.setBigUint64(16, BigInt(headerLength - prefixLength), true);
  headerBytes.set(encoded, prefixLength);
  // Copying thousands of tiny sections into a bounded buffer is cheaper
  // than passing each one to the browser. Don't flatten larger files or
  // materialize cached Blobs.
  if (
    body.length >= 128 &&
    bodyLength <= 8 * 1024 * 1024 &&
    body.every((part) => part instanceof Uint8Array)
  ) {
    const packed = new Uint8Array(bodyLength);
    let offset = 0;
    for (const part of body) {
      packed.set(part, offset);
      offset += part.byteLength;
    }
    return new Blob([headerBytes, packed], { type: 'application/octet-stream' });
  }
  return new Blob([headerBytes, ...body], { type: 'application/octet-stream' });
}

/**
 * A browser that cannot hold a Blob, such as a private window past its memory limit, still
 * creates it and only fails on use. Download and IndexedDB can then accept it silently.
 */
export async function assertReadable(blob: Blob) {
  try {
    await blob.slice(Math.max(0, blob.size - 1)).arrayBuffer();
  } catch (error) {
    // A failed backing store must never be used for a retry.
    meshBlobs = new WeakMap();
    throw error;
  }
}

/** Rejects layouts that could overlap or read past the data, then returns where they end. */
export function validateLayout(value: unknown, start: number, end: number) {
  const layout = value as GeometryLayout;
  const invalid = () => new Error('The scene contains invalid mesh data.');
  if (!layout || !Number.isSafeInteger(layout.vertices) || layout.vertices < 3) throw invalid();
  let cursor = start;
  const section = (entry: GeometrySection, length?: number) => {
    if (
      !entry ||
      !Number.isSafeInteger(entry.offset) ||
      !Number.isSafeInteger(entry.length) ||
      entry.offset < cursor ||
      entry.length < 0 ||
      entry.offset + entry.length > end ||
      (length !== undefined && entry.length !== length)
    )
      throw invalid();
    cursor = entry.offset + entry.length;
  };
  section(layout.positions, layout.vertices * 12);
  if (layout.normals) section(layout.normals, layout.vertices * 12);
  if (layout.colors) section(layout.colors, layout.vertices * 12);
  if (layout.indices) {
    const width = layout.indices.type === 'u16' ? 2 : layout.indices.type === 'u32' ? 4 : 0;
    section(layout.indices);
    if (!width || layout.indices.length % width) throw invalid();
  }
  return cursor;
}

/** Length including the trailing padding written by appendGeometry. */
export function geometryLength(layout: GeometryLayout) {
  return (
    Math.ceil(validateLayout(layout, 0, Number.MAX_SAFE_INTEGER) / sectionAlignment) *
    sectionAlignment
  );
}

/** Chrome fails to read 2.2 GiB in one call, and can read any size in pieces. */
export async function readBytes(
  source: Blob,
  start = 0,
  length = source.size,
  onBytes?: (length: number) => void,
) {
  if (length && length <= blobChunkBytes) {
    const buffer = await source.slice(start, start + length).arrayBuffer();
    if (buffer.byteLength !== length) throw new Error(incomplete);
    onBytes?.(length);
    return buffer;
  }
  const data = new Uint8Array(length);
  for (let done = 0; done < length; done += blobChunkBytes) {
    const end = Math.min(done + blobChunkBytes, length);
    const chunk = await source.slice(start + done, start + end).arrayBuffer();
    if (chunk.byteLength !== end - done) throw new Error(incomplete);
    data.set(new Uint8Array(chunk), done);
    onBytes?.(end - done);
  }
  return data.buffer;
}

// A scene can contain thousands of tiny attributes. Read neighboring sections
// together, keeping the buffers independently transferable to workers. Large
// sections go directly to their final buffers and retain chunked progress.
function sectionReader(source: Blob, base: number, progress?: (length: number) => void) {
  const windowBytes = 1024 * 1024;
  let buffer: ArrayBuffer | undefined;
  let from = 0;
  let paused = performance.now();
  return async (offset: number, length: number) => {
    const start = base + offset;
    if (!buffer || start < from || start + length > from + buffer.byteLength) {
      if (length >= windowBytes / 4 || start + length === source.size)
        return readBytes(source, start, length, progress);
      from = start;
      buffer = await readBytes(source, start, Math.min(windowBytes, source.size - start));
      paused = performance.now();
    } else if (performance.now() - paused >= packingSliceMs) {
      // Decoding many buffered meshes no longer yields on every attribute.
      await yieldToPage();
      paused = performance.now();
    }
    const result = buffer.slice(start - from, start - from + length);
    progress?.(length);
    return result;
  };
}

export function readGeometry(
  source: Blob | ArrayBuffer,
  layout: GeometryLayout,
  base = 0,
  onBytes?: (length: number) => void,
) {
  if (source instanceof ArrayBuffer) {
    return decodeGeometry(layout, async (offset, length) => {
      const start = base + offset;
      const buffer = source.slice(start, start + length);
      if (buffer.byteLength !== length) throw new Error(incomplete);
      onBytes?.(length);
      return buffer;
    });
  }
  return decodeGeometry(layout, sectionReader(source, base, onBytes));
}

/** One raw mesh or a concatenation of separately aligned mesh bodies.
 * Validate every section first and share one bounded read window. */
export async function readMeshGroup(source: Blob, layouts: GeometryLayout[]) {
  if (layouts.length === 1) {
    validateLayout(layouts[0], 0, source.size);
    return [await readGeometry(source, layouts[0])];
  }
  let length = 0;
  const offsets = layouts.map((layout) => {
    const offset = length;
    length += geometryLength(layout);
    return offset;
  });
  if (!length || length !== source.size) throw new Error(incomplete);
  const read = sectionReader(source, 0);
  const geometries: BufferGeometry[] = [];
  for (const [i, layout] of layouts.entries())
    geometries.push(await decodeGeometry(layout, (at, bytes) => read(offsets[i] + at, bytes)));
  return geometries;
}

async function decodeGeometry(layout: GeometryLayout, read: ReturnType<typeof sectionReader>) {
  const bytes = ({ offset, length }: GeometrySection) => read(offset, length);
  const data: BinaryGeometry = { positions: new Float32Array(await bytes(layout.positions)) };
  if (layout.normals) data.normals = new Float32Array(await bytes(layout.normals));
  if (layout.colors) data.colors = new Float32Array(await bytes(layout.colors));
  if (layout.indices) {
    const buffer = await bytes(layout.indices);
    data.indices =
      layout.indices.type === 'u16' ? new Uint16Array(buffer) : new Uint32Array(buffer);
  }
  return deserializeGeometry(data);
}

/** Opens scene files of every version: packed, uncompressed sections, and JSON. */
export async function readSceneFile(
  file: Blob,
  onProgress?: (fraction: number) => void,
): Promise<SceneDocument> {
  const prefix = await file.slice(0, prefixLength).arrayBuffer();
  const prefixBytes = new Uint8Array(prefix);
  if (!fileMagic.every((byte, i) => prefixBytes[i] === byte)) {
    let data: unknown;
    try {
      data = JSON.parse(await file.text());
    } catch {
      throw new Error(unreadable);
    }
    return parseScene(data);
  }
  if (file.size < prefixLength) throw new Error(incomplete);
  const view = new DataView(prefix);
  const version = view.getUint32(8, true);
  if (version > fileVersion)
    throw new Error('This scene was saved by a newer version of Kitbasher.');
  if (version !== fileVersion && version !== sectionVersion) throw new Error(unreadable);
  const bodyStart = prefixLength + Number(view.getBigUint64(16, true));
  if (bodyStart > file.size) throw new Error(incomplete);
  let header: BinarySceneHeader | RawSceneHeader;
  try {
    header = JSON.parse(
      new TextDecoder().decode(await file.slice(prefixLength, bodyStart).arrayBuffer()),
    );
  } catch {
    throw new Error(unreadable);
  }
  if (!header || !Number.isSafeInteger(header.bodyLength) || !Array.isArray(header.geometries))
    throw new Error(unreadable);
  if (bodyStart + header.bodyLength !== file.size) throw new Error(incomplete);
  // The version in the prefix decides how the meshes are read, whatever the header claims.
  const packed = version === fileVersion;
  // Every layout is checked before any mesh memory is read.
  const validate = packed ? validatePacked : validateLayout;
  let cursor = 0;
  for (const layout of header.geometries) cursor = validate(layout, cursor, header.bodyLength);
  let read = 0;
  const progress = (length: number) => {
    read += length;
    onProgress?.(header.bodyLength ? read / header.bodyLength : 1);
  };
  const geometries: BufferGeometry[] = [];
  const readSection = sectionReader(file, bodyStart, progress);
  if (packed) {
    await meshCodecs();
    for (const layout of header.geometries as PackedLayout[])
      geometries.push(
        await unpackMesh(layout, (start, length) => readSection(layout.offset + start, length)),
      );
  } else
    for (const layout of header.geometries as GeometryLayout[])
      geometries.push(await decodeGeometry(layout, readSection));
  return parseSceneDocument(header, version, (reference) => {
    const geometry = Number.isInteger(reference) ? geometries[reference as number] : undefined;
    if (!geometry) throw new Error('The scene contains invalid part data.');
    return geometry;
  });
}

/** Relationships to excluded parts would make the resulting scene file invalid. */
export function sceneSubset(scene: SceneDocument, parts: Part[]): SceneDocument {
  const ids = new Set(parts.map((part) => part.id));
  return {
    ...scene,
    parts,
    joints: scene.joints.filter((j) => ids.has(j.parentId) && ids.has(j.childId)),
    constraints: scene.constraints?.filter((c) => ids.has(c.sourceId) && ids.has(c.targetId)),
  };
}

function finiteTuple(value: unknown, size: number): value is number[] {
  return Array.isArray(value) && value.length === size && value.every(Number.isFinite);
}

/** Parses the JSON scene document written by earlier versions. */
export function parseScene(value: unknown): SceneDocument {
  return parseSceneDocument(value, 1, (geometry) =>
    deserializeGeometry(geometry as SceneFile['parts'][number]['geometry']),
  );
}

export function parseSceneDocument(
  value: unknown,
  version: number,
  geometryOf: (reference: unknown) => BufferGeometry,
): SceneDocument {
  const data = value as SceneFile;
  if (
    !data ||
    data.format !== 'kitbasher' ||
    data.version !== version ||
    data.units !== 'mm' ||
    !Array.isArray(data.parts) ||
    !Array.isArray(data.joints) ||
    typeof data.name !== 'string'
  ) {
    throw new Error('This is not a supported Kitbasher scene.');
  }
  // Groups only organize the editor, so a bad one is dropped rather than refusing the scene.
  const groups: PartGroup[] = [];
  const groupIds = new Set<string>();
  for (const group of Array.isArray(data.groups) ? data.groups : [])
    if (
      group &&
      typeof group.id === 'string' &&
      group.id &&
      typeof group.name === 'string' &&
      !groupIds.has(group.id)
    ) {
      groups.push({ id: group.id, name: group.name });
      groupIds.add(group.id);
    }
  const byId = new Map<string, Part>();
  const parts = data.parts.map((p) => {
    if (
      !p ||
      typeof p.id !== 'string' ||
      byId.has(p.id) ||
      typeof p.name !== 'string' ||
      !finiteTuple(p.position, 3) ||
      !finiteTuple(p.quaternion, 4) ||
      !finiteTuple(p.scale, 3) ||
      (p.pivot !== undefined && !finiteTuple(p.pivot, 3)) ||
      p.scale.some((n) => Math.abs(n) < 1e-6) ||
      Math.abs(Math.hypot(...p.quaternion) - 1) > 0.01 ||
      typeof p.color !== 'string' ||
      !/^#[\da-f]{6}$/i.test(p.color) ||
      typeof p.visible !== 'boolean' ||
      typeof p.locked !== 'boolean'
    ) {
      throw new Error('The scene contains invalid part data.');
    }
    if (p.anchors !== undefined) {
      const anchorIds = new Set<string>();
      if (!Array.isArray(p.anchors)) throw new Error('The scene contains invalid fit anchors.');
      for (const anchor of p.anchors) {
        if (
          !anchor ||
          typeof anchor.id !== 'string' ||
          anchorIds.has(anchor.id) ||
          !finiteTuple(anchor.point, 3) ||
          !finiteTuple(anchor.target, 3)
        )
          throw new Error('The scene contains invalid fit anchors.');
        anchorIds.add(anchor.id);
      }
    }
    if (p.pins !== undefined) {
      const pinIds = new Set<string>();
      if (!Array.isArray(p.pins)) throw new Error('The scene contains invalid pins.');
      for (const pin of p.pins) {
        if (
          !pin ||
          typeof pin.id !== 'string' ||
          !pin.id ||
          pinIds.has(pin.id) ||
          !finiteTuple(pin.point, 3) ||
          !finiteTuple(pin.target, 3) ||
          (pin.kind !== 'hard' && pin.kind !== 'soft') ||
          !Number.isFinite(pin.priority) ||
          pin.priority < 0 ||
          pin.priority > 100
        )
          throw new Error('The scene contains invalid pins.');
        pinIds.add(pin.id);
      }
    }
    const geometry = geometryOf(p.geometry);
    if (p.snaps !== undefined) {
      const invalid = () => new Error('The scene contains invalid snap guides.');
      if (!Array.isArray(p.snaps)) throw invalid();
      const seen = new Set<string>();
      for (const guide of p.snaps) {
        if (!guide || typeof guide.id !== 'string' || !guide.id || seen.has(guide.id))
          throw invalid();
        seen.add(guide.id);
        if (guide.kind === 'point') {
          if (!finiteTuple(guide.point, 3)) throw invalid();
        } else if (guide.kind === 'line' || guide.kind === 'curve') {
          const points = guide.points;
          if (
            !Array.isArray(points) ||
            (guide.kind === 'line' ? points.length !== 2 : points.length < 3) ||
            !points.every(
              (point, i) =>
                finiteTuple(point, 3) && (!i || point.some((v, k) => v !== points[i - 1][k])),
            )
          )
            throw invalid();
        } else if (guide.kind === 'area') {
          const faces = guide.faces,
            count = triangleCount(geometry);
          if (
            !Array.isArray(faces) ||
            !faces.length ||
            !faces.every((face) => Number.isInteger(face) && face >= 0 && face < count) ||
            new Set(faces).size !== faces.length
          )
            throw invalid();
        } else throw invalid();
      }
    }
    const { displayColor, groupId, ...rest } = p;
    const part = {
      ...rest,
      // Editor-only, so a bad value is dropped rather than refusing the scene.
      ...(typeof displayColor === 'string' && hexColor.test(displayColor) ? { displayColor } : {}),
      ...(typeof groupId === 'string' && groupIds.has(groupId) ? { groupId } : {}),
      source: typeof p.source === 'string' ? p.source : 'Scene',
      geometry,
    };
    byId.set(p.id, part);
    return part;
  });
  const jointIds = new Set<string>(),
    joints: Joint[] = [],
    forest = new JointForest();
  for (const j of data.joints) {
    if (
      !j ||
      typeof j.id !== 'string' ||
      jointIds.has(j.id) ||
      typeof j.name !== 'string' ||
      !byId.has(j.parentId) ||
      !byId.has(j.childId) ||
      !finiteTuple(j.parentAnchor, 3) ||
      !finiteTuple(j.childAnchor, 3) ||
      !finiteTuple(j.restRotation, 4) ||
      Math.abs(Math.hypot(...j.restRotation) - 1) > 0.01 ||
      !Array.isArray(j.rotationLocks) ||
      j.rotationLocks.length !== 3 ||
      !j.rotationLocks.every((b) => typeof b === 'boolean') ||
      (j.keepConnected !== undefined && typeof j.keepConnected !== 'boolean')
    ) {
      throw new Error('The scene contains an invalid joint.');
    }
    if (j.snap !== undefined) {
      const child = byId.get(j.childId)!;
      const parent = byId.get(j.parentId)!;
      if (!validSnapReferences(j, parent, child))
        throw new Error('The scene contains an invalid snap connection.');
    }
    forest.add(j.parentId, j.childId);
    joints.push({ ...j, keepConnected: j.keepConnected ?? true });
    jointIds.add(j.id);
  }
  if (data.constraints !== undefined && !Array.isArray(data.constraints))
    throw new Error('The scene contains invalid plane constraints.');
  const constraints: PlaneConstraint[] = [],
    constraintIds = new Set<string>();
  for (const constraint of data.constraints ?? []) {
    const planeValid = (frame: unknown) => {
      const plane = frame as PlaneConstraint['sourcePlane'];
      return (
        plane &&
        finiteTuple(plane.point, 3) &&
        finiteTuple(plane.normal, 3) &&
        Math.abs(Math.hypot(...plane.normal) - 1) < 0.01
      );
    };
    if (
      !constraint ||
      typeof constraint.id !== 'string' ||
      constraintIds.has(constraint.id) ||
      typeof constraint.name !== 'string' ||
      typeof constraint.enabled !== 'boolean' ||
      typeof constraint.opposed !== 'boolean' ||
      !planeValid(constraint.sourcePlane) ||
      !planeValid(constraint.targetPlane)
    )
      throw new Error('The scene contains an invalid plane constraint.');
    constraints.push(constraint);
    constraintIds.add(constraint.id);
  }
  const scene: SceneDocument = {
    name: data.name,
    parts,
    joints,
    constraints,
    ...(data.lighting && typeof data.lighting === 'object' && !Array.isArray(data.lighting)
      ? { lighting: sanitizeLighting(data.lighting) }
      : {}),
  };
  const live = liveGroups({ parts, groups });
  if (live.length) scene.groups = live;
  if (constraints.length) validatePlaneConstraints(scene);
  return scene;
}
