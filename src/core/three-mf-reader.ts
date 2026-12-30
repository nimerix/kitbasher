import { BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, MeshStandardMaterial } from 'three';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { strFromU8, unzipSync } from 'fflate';
import { ImportLimit } from './model-readers';
import { computedNormals } from './mesh-arrays';

const units: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

function unitFactor(model: Element) {
  const unit = model.getAttribute('unit');
  return unit && Object.hasOwn(units, unit) ? units[unit] : 1;
}

const open = '<mesh>';
const close = '</mesh>';

// Count tags without splitting the whole string into an array of substrings.
function countTags(text: string, start: number, end: number) {
  let count = 0;
  for (let i = start; i < end && i >= 0; i = text.indexOf('<', i + 1)) count++;
  return count;
}

interface MeshData {
  positions: Float32Array;
  indices: Uint32Array;
  geometry?: BufferGeometry;
}

function readMesh(text: string): MeshData | undefined {
  // Consume the entire body, allowing only XML whitespace between plain tags.
  const start = /^<mesh>[ \t\r\n]*<vertices>[ \t\r\n]*/.exec(text)?.[0].length;
  const mid = text.indexOf('</vertices>');
  const end = text.lastIndexOf('</triangles>');
  const split = /<\/vertices>[ \t\r\n]*<triangles>[ \t\r\n]*/y;
  split.lastIndex = mid;
  if (
    !start ||
    mid < start ||
    mid >= end ||
    !split.test(text) ||
    !/^<\/triangles>[ \t\r\n]*<\/mesh>$/.test(text.slice(end))
  )
    return;
  const vertex =
    /<vertex[ \t\r\n]+x="([-+0-9.eE]+)"[ \t\r\n]+y="([-+0-9.eE]+)"[ \t\r\n]+z="([-+0-9.eE]+)"[ \t\r\n]*\/>[ \t\r\n]*/y;
  const triangle =
    /<triangle[ \t\r\n]+v1="(\d+)"[ \t\r\n]+v2="(\d+)"[ \t\r\n]+v3="(\d+)"[ \t\r\n]*\/>[ \t\r\n]*/y;
  // The shortest vertex and triangle take 27 and 32 characters. Bound both
  // allocations even if the body contains unrelated markup.
  const count = countTags(text, start, mid);
  if (!count || count * 27 > mid - start) return;
  const positions = new Float32Array(count * 3);
  vertex.lastIndex = start;
  for (let i = 0; i < positions.length; i += 3) {
    const values = vertex.exec(text);
    if (!values) return;
    positions[i] = Number(values[1]);
    positions[i + 1] = Number(values[2]);
    positions[i + 2] = Number(values[3]);
    if (!Number.isFinite(positions[i] + positions[i + 1] + positions[i + 2])) return;
  }
  if (vertex.lastIndex !== mid) return;
  triangle.lastIndex = split.lastIndex;
  const faces = countTags(text, triangle.lastIndex, end);
  if (!faces || faces * 32 > end - triangle.lastIndex) return;
  const indices = new Uint32Array(faces * 3);
  for (let i = 0; i < indices.length; i += 3) {
    const values = triangle.exec(text);
    if (!values) return;
    for (let j = 0; j < 3; j++) {
      const index = Number(values[j + 1]);
      if (index >= count) return;
      indices[i + j] = index;
    }
  }
  if (triangle.lastIndex !== end) return;
  return { positions, indices };
}

// Distinct resources own independent buffers, even when their XML is identical.
function buildGeometry(data: MeshData) {
  if (data.geometry) return data.geometry.clone();
  const { positions, indices } = data;
  data.geometry = new BufferGeometry()
    .setAttribute('position', new BufferAttribute(positions, 3))
    .setAttribute('normal', new BufferAttribute(computedNormals(positions, indices), 3))
    .setIndex(new BufferAttribute(indices, 1));
  return data.geometry;
}

function plain(node: Element | undefined, name: string, ...attributes: string[]): node is Element {
  return (
    node?.nodeName === name && Array.from(node.attributes).every((a) => attributes.includes(a.name))
  );
}

/** Parse only dense numeric lists directly. Keep XML parsing for names,
 * transforms and structure. Leave materials, components, extensions and
 * markup that could hide a mesh tag inside other text to Three. */
function simpleModel(text: string) {
  const meshes: string[] = [];
  const skeleton: string[] = [];
  let from = 0;
  for (let at = text.indexOf('<mesh'); at >= 0; at = text.indexOf('<mesh', from)) {
    // Never send unstripped mesh data through both XML parsers.
    if (!text.startsWith(open, at)) return;
    const end = text.indexOf(close, at + open.length);
    if (end < 0) return;
    skeleton.push(text.slice(from, at), '<mesh/>');
    from = end + close.length;
    meshes.push(text.slice(at, from));
  }
  if (!meshes.length) return;
  skeleton.push(text.slice(from));
  // The removed bodies must match readMesh's complete grammar. Inspect just
  // the remaining XML for constructs that can contain literal markup.
  const xml = skeleton.join('');
  if (
    xml.includes('xmlns:') ||
    xml.includes('<!') ||
    xml.includes('<?', 1) ||
    (xml.startsWith('<?') && !/^<\?xml[ \t\r\n][^<>?]*\?>/.test(xml))
  )
    return;
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const model = doc.documentElement;
  if (
    !plain(model, 'model', 'unit', 'xml:lang', 'xmlns') ||
    model.getAttribute('xmlns') !== 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02'
  )
    return;
  const children = Array.from(model.children);
  const build = children.pop();
  const resources = children.pop();
  if (
    !plain(resources, 'resources') ||
    !plain(build, 'build') ||
    children.some(
      (child) => !plain(child, 'metadata', 'name', 'xml:lang') || child.children.length,
    ) ||
    resources.children.length !== meshes.length ||
    !build.children.length ||
    resources.textContent?.trim() ||
    build.textContent?.trim()
  )
    return;
  const nodes = Array.from(resources.children);
  const objects = new Map<string, number>();
  for (let i = 0; i < meshes.length; i++) {
    const object = nodes[i];
    const id = object.getAttribute('id');
    if (
      !plain(object, 'object', 'id', 'name', 'type', 'partnumber') ||
      !id ||
      !/^[1-9]\d*$/.test(id) ||
      objects.has(id) ||
      (object.getAttribute('type') ?? 'model') !== 'model' ||
      object.children.length !== 1 ||
      !plain(object.children[0], 'mesh') ||
      object.children[0].children.length
    )
      return;
    objects.set(id, i);
  }
  const placements: { index: number; transform?: number[] }[] = [];
  for (const item of build.children) {
    if (!plain(item, 'item', 'objectid', 'transform', 'partnumber') || item.children.length) return;
    const index = objects.get(item.getAttribute('objectid') ?? '');
    if (index === undefined) return;
    const transform = item
      .getAttribute('transform')
      ?.split(/[ \t\r\n]+/)
      .filter(Boolean)
      .map((s) => (/^[-+0-9.eE]+$/.test(s) ? Number(s) : NaN));
    if (transform && (transform.length !== 12 || !transform.every(Number.isFinite))) return;
    placements.push({ index, transform });
  }

  // A late unsupported face sends the entire archive to Three. Validate every
  // numeric list before allocating normals or copying any repeated objects.
  const parsed = new Map<string, MeshData>();
  const resourceData: MeshData[] = [];
  for (const body of meshes) {
    let data = parsed.get(body);
    if (!data) {
      data = readMesh(body);
      if (!data) return;
      parsed.set(body, data);
    }
    resourceData.push(data);
  }
  // Repeated items of one resource share the same geometry.
  const geometries = new Array<BufferGeometry>(meshes.length);
  const root = new Group();
  const material = new MeshStandardMaterial();
  for (const { index, transform: t } of placements) {
    const geometry = (geometries[index] ??= buildGeometry(resourceData[index]));
    const mesh = new Mesh(geometry, material);
    mesh.name = nodes[index].getAttribute('name') ?? '';
    const group = new Group().add(mesh);
    if (t) {
      // Three's column-major storage takes the 3MF row-vector values in file order.
      group.applyMatrix4(
        new Matrix4().fromArray([
          ...t.slice(0, 3),
          0,
          ...t.slice(3, 6),
          0,
          ...t.slice(6, 9),
          0,
          ...t.slice(9),
          1,
        ]),
      );
    }
    root.add(group);
  }
  return { root, factor: unitFactor(model), ownsBuffers: true };
}

function singleModelRelationship(text: string, name: string) {
  if (text.includes('<!')) return false;
  const root = new DOMParser().parseFromString(text, 'application/xml').documentElement;
  if (
    !plain(root, 'Relationships', 'xmlns') ||
    root.getAttribute('xmlns') !== 'http://schemas.openxmlformats.org/package/2006/relationships' ||
    root.children.length !== 1
  )
    return false;
  const rel = root.children[0];
  return (
    plain(rel, 'Relationship', 'Id', 'Type', 'Target') &&
    !rel.children.length &&
    !!rel.getAttribute('Id') &&
    rel.getAttribute('Type') === 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel' &&
    rel.getAttribute('Target') === '/' + name
  );
}

// Three reads the first .model target in the package relationships. A submodel
// can precede that entry in the archive and use a different physical unit.
function mainModel(names: string[], rels: string | undefined) {
  if (names.length === 1) return names[0];
  if (rels) {
    const doc = new DOMParser().parseFromString(rels, 'application/xml');
    for (const node of doc.querySelectorAll('Relationship')) {
      const target = node.getAttribute('Target');
      if (target && /\.model$/i.test(target)) return target.slice(1);
    }
  }
  return names.filter((name) => /^3D\/[^/]+\.model$/.test(name)).at(-1);
}

// Three does not expose the unit after parsing. Read only the model start
// tag, skipping comments and processing instructions that can contain markup.
// A literal '<' cannot occur in an XML attribute, even inside quotes.
function generalUnit(bytes: Uint8Array) {
  const lt = 60,
    gt = 62;
  let at = bytes.indexOf(lt);
  while (at >= 0) {
    const tag = strFromU8(bytes.subarray(at, at + 6));
    if (tag === '<model') {
      const end = bytes.indexOf(lt, at + 1);
      if (end < 0) break;
      const xml = strFromU8(bytes.subarray(at, end)) + '</model>';
      return unitFactor(new DOMParser().parseFromString(xml, 'application/xml').documentElement);
    }
    if (tag === '<!DOCT') {
      // A bare declaration has no effect on units. A subset may define them.
      const end = bytes.indexOf(gt, at + 1);
      if (
        end < 0 ||
        !/^<!DOCTYPE[ \t\r\n]+model[ \t\r\n]*>$/.test(strFromU8(bytes.subarray(at, end + 1)))
      )
        throw new Error('The 3MF has an unsupported document type declaration.');
      at = bytes.indexOf(lt, end + 1);
      continue;
    }
    const instruction = tag.startsWith('<?');
    if (!instruction && !tag.startsWith('<!--')) break;
    // Look for the whole closing delimiter (?> or -->), not just a '>'.
    do {
      at = bytes.indexOf(gt, at + 1);
      if (at < 0) return 1;
    } while (instruction ? bytes[at - 1] !== 63 : bytes[at - 1] !== 45 || bytes[at - 2] !== 45);
    at = bytes.indexOf(lt, at + 1);
  }
  return 1;
}

export function readThreeMf(buffer: ArrayBuffer, maxTextBytes: number, relationships: string) {
  // Count entries before unzipSync collapses duplicate names.
  let models = 0,
    relationshipFiles = 0;
  const entries = unzipSync(new Uint8Array(buffer), {
    filter: ({ name, originalSize }) => {
      if (name.toLowerCase().endsWith('.rels')) {
        relationshipFiles++;
        return name === '_rels/.rels' && originalSize <= 65536;
      }
      if (!name.toLowerCase().endsWith('.model')) return false;
      models++;
      if (originalSize > maxTextBytes)
        throw new ImportLimit(
          `holds ${Math.round(originalSize / 2 ** 20)} MB of model text, more than a browser can parse as 3MF. Export it as STL, OBJ, or GLB instead.`,
        );
      return true;
    },
  });
  // Only multi-model packages need an oversized relationship file to choose
  // their physical unit. Keep the small-header limit for the plain reader.
  let packageRels = entries['_rels/.rels'];
  delete entries['_rels/.rels'];
  if (!packageRels && models > 1) {
    packageRels = unzipSync(new Uint8Array(buffer), {
      filter: ({ name, originalSize }) => {
        if (name !== '_rels/.rels') return false;
        if (originalSize > maxTextBytes)
          throw new ImportLimit('has too much 3MF relationship data to read.');
        return true;
      },
    })['_rels/.rels'];
  }
  const rels = packageRels && strFromU8(packageRels);
  const name = mainModel(Object.keys(entries), rels);
  const model = name && entries[name];
  if (
    name &&
    model &&
    models === 1 &&
    relationshipFiles === 1 &&
    /^3D\/[^/]+\.model$/.test(name) &&
    rels &&
    ((name === '3D/3dmodel.model' && rels === relationships) || singleModelRelationship(rels, name))
  ) {
    const simple = simpleModel(strFromU8(model));
    if (simple) return simple;
  }
  const factor = model ? generalUnit(model) : 1;
  return {
    root: new ThreeMFLoader().parse(buffer),
    factor,
    ownsBuffers: false,
  };
}
