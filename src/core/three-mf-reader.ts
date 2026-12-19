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

const open = '<mesh><vertices>';
const split = '</vertices><triangles>';
const close = '</triangles></mesh>';

// Count tags without splitting the whole string into an array of substrings.
function countTags(text: string, start: number, end: number) {
  let count = 0;
  for (let i = start; i < end && i >= 0; i = text.indexOf('<', i + 1)) count++;
  return count;
}

function readMesh(text: string) {
  const start = open.length;
  const mid = text.indexOf(split, start);
  const end = text.length - close.length;
  if (mid < 0 || mid >= end) return;
  const vertex = /<vertex x="([-+0-9.eE]+)" y="([-+0-9.eE]+)" z="([-+0-9.eE]+)"\/>/y;
  const triangle = /<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"\/>/y;
  const count = countTags(text, start, mid);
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
  triangle.lastIndex = mid + split.length;
  const indices = new Uint32Array(countTags(text, triangle.lastIndex, end) * 3);
  for (let i = 0; i < indices.length; i += 3) {
    const values = triangle.exec(text);
    if (!values) return;
    for (let j = 0; j < 3; j++) {
      const index = Number(values[j + 1]);
      if (index >= count) return;
      indices[i + j] = index;
    }
  }
  if (triangle.lastIndex !== end || !indices.length) return;
  return new BufferGeometry()
    .setAttribute('position', new BufferAttribute(positions, 3))
    .setAttribute('normal', new BufferAttribute(computedNormals(positions, indices), 3))
    .setIndex(new BufferAttribute(indices, 1));
}

/** Kitbasher writes independent, untextured objects. Parse only their dense
 * numeric lists directly. Keep XML parsing for names, transforms and structure,
 * and let Three handle every other layout, material, component or extension. */
function simpleModel(text: string) {
  if (
    !text.includes('<metadata name="Application">Kitbasher</metadata>') ||
    text.includes('<!') ||
    text.includes('xmlns:')
  )
    return;
  const meshes: string[] = [];
  const skeleton: string[] = [];
  let from = 0;
  for (let at = text.indexOf(open); at >= 0; at = text.indexOf(open, from)) {
    const end = text.indexOf(close, at + open.length);
    if (end < 0) return;
    skeleton.push(text.slice(from, at), '<mesh/>');
    from = end + close.length;
    meshes.push(text.slice(at, from));
  }
  if (!meshes.length) return;
  skeleton.push(text.slice(from));
  const doc = new DOMParser().parseFromString(skeleton.join(''), 'application/xml');
  const model = doc.documentElement;
  const resources = model?.querySelector('resources'),
    build = model?.querySelector('build');
  if (
    model?.nodeName !== 'model' ||
    !resources ||
    !build ||
    resources.children.length !== meshes.length ||
    build.children.length !== meshes.length ||
    model.querySelectorAll('mesh').length !== meshes.length
  )
    return;
  const root = new Group();
  const parsed = new Map<string, BufferGeometry>();
  const material = new MeshStandardMaterial();
  for (let i = 0; i < meshes.length; i++) {
    const object = resources.children[i],
      item = build.children[i];
    if (
      object.nodeName !== 'object' ||
      object.children.length !== 1 ||
      object.children[0].nodeName !== 'mesh' ||
      object.getAttribute('id') !== String(i + 1) ||
      object.getAttribute('type') !== 'model' ||
      object.hasAttribute('pid') ||
      item.nodeName !== 'item' ||
      item.getAttribute('objectid') !== String(i + 1)
    )
      return;
    const t = item.getAttribute('transform')?.split(' ').map(Number);
    if (t?.length !== 12 || !t.every(Number.isFinite)) return;
    // The 12 row-vector values are also Three's first three rows in column-major order.
    const matrix = new Matrix4().fromArray([
      ...t.slice(0, 3),
      0,
      ...t.slice(3, 6),
      0,
      ...t.slice(6, 9),
      0,
      ...t.slice(9),
      1,
    ]);
    const body = meshes[i];
    // Resources remain independent. Only copies pay for a second buffer.
    const previous = parsed.get(body);
    const geometry = previous ? previous.clone() : readMesh(body);
    if (!geometry) return;
    if (!previous) parsed.set(body, geometry);
    const mesh = new Mesh(geometry, material);
    mesh.name = object.getAttribute('name') ?? '';
    const group = new Group().add(mesh);
    group.applyMatrix4(matrix);
    root.add(group);
  }
  return root;
}

export function readThreeMf(buffer: ArrayBuffer, maxTextBytes: number, relationships: string) {
  const entries = unzipSync(new Uint8Array(buffer), {
    filter: ({ name, originalSize }) => {
      if (name === '_rels/.rels') return originalSize === relationships.length;
      if (!name.toLowerCase().endsWith('.model')) return false;
      if (originalSize > maxTextBytes)
        throw new ImportLimit(
          `holds ${Math.round(originalSize / 2 ** 20)} MB of model text, more than a browser can parse as 3MF. Export it as STL, OBJ, or GLB instead.`,
        );
      return true;
    },
  });
  const rels = entries['_rels/.rels'];
  delete entries['_rels/.rels'];
  const models = Object.values(entries);
  const model = models[0];
  const unit =
    model &&
    strFromU8(model.subarray(0, 4096)).match(/<model\b[^>]*\bunit\s*=\s*["']([^"']+)["']/i)?.[1];
  if (
    models.length === 1 &&
    entries['3D/3dmodel.model'] &&
    rels &&
    strFromU8(rels) === relationships
  ) {
    const root = simpleModel(strFromU8(model));
    if (root) return { root, factor: units[unit ?? ''] ?? 1, ownsBuffers: true };
  }
  return {
    root: new ThreeMFLoader().parse(buffer),
    factor: units[unit ?? ''] ?? 1,
    ownsBuffers: false,
  };
}
