import { afterEach, expect, it, vi } from 'vitest';
import { DOMParser } from 'linkedom';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { BoxGeometry, Euler, Quaternion, SphereGeometry } from 'three';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { arrangeForPrint, export3mf, importModels } from '../../src/core/files';
import * as arrays from '../../src/core/mesh-arrays';
import { readThreeMf } from '../../src/core/three-mf-reader';
import { binaryGeometry } from '../../src/core/geometry';
import type { Part } from '../../src/core/types';

const copies = () => {
  const geometry = new SphereGeometry(8, 13, 7).translate(5, 3, -1);
  return Array.from({ length: 3 }, (_, i): Part => ({
    id: String(i),
    name: ['A & B <top>', '2.0" cap', "Café's base"][i],
    geometry: i < 2 ? geometry : new BoxGeometry(1e-7, 7, 10),
    position: [i * 3, -9, 10],
    quaternion: new Quaternion().setFromEuler(new Euler(0.4, -0.5, 0.7)).toArray(),
    scale: [i === 1 ? -1 : 1, 2, 0.1],
    visible: true,
    locked: false,
    color: '#eeeeee',
    source: 'test',
  }));
};

const archive = (parts: Part[]) =>
  unzipSync(export3mf({ name: 'T & T', parts, joints: [] }, parts));
const path = '3D/3dmodel.model';
const rels = '_rels/.rels';
const read = (entries: ReturnType<typeof archive>) =>
  importModels([new File([zipSync(entries).slice()], 'models.3mf')], {
    units: 'auto',
    up: 'auto',
    center: false,
  });
const inspect = ({ id, geometry, ...rest }: Part) => ({
  ...rest,
  ...binaryGeometry(geometry),
  box: geometry.boundingBox,
  sphere: geometry.boundingSphere,
});

function external() {
  const entries = archive(copies());
  entries[rels] = strToU8(
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n' +
      '<Relationship Id="rId7" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" Target="/3D/3dmodel.model" />\n' +
      '</Relationships>',
  );
  entries[path] = strToU8(
    strFromU8(entries[path])
      .replace('>Kitbasher<', '>Plain exporter<')
      .replace('unit="millimeter"', 'unit="inch"')
      .replace('A &amp; B &lt;top&gt;', 'Globe')
      .replace('id="1" type="model"', 'id="42"')
      .replace(/<item objectid="1"[^>]*\/>/, '<item objectid="3"/><item objectid="42"/>')
      .replaceAll('/>', ' />')
      .replaceAll('><', '>\r\n\t<'),
  );
  return entries;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('matches the general 3MF loader for names, placement, storage and repeated objects', async () => {
  vi.stubGlobal('DOMParser', DOMParser);
  const general = vi.spyOn(ThreeMFLoader.prototype, 'parse');
  const entries = archive(copies());
  const original = strFromU8(entries[path]);
  expect(original.match(/<object /g)).toHaveLength(3);
  expect(original.match(/<item /g)).toHaveLength(3);
  const fast = await read(entries);
  expect(general).not.toHaveBeenCalled();
  expect(fast[0].geometry.attributes.position.array).not.toBe(
    fast[1].geometry.attributes.position.array,
  );
  entries[path] = strToU8(original + '<!-- use the general loader -->');
  const reference = await read(entries);
  expect(general).toHaveBeenCalledOnce();
  expect(fast.map(inspect)).toEqual(reference.map(inspect));
});

it.each([path, '3D/plate.model'])(
  'reads third-party meshes from %s in build order with optional transforms and shared instances',
  async (file) => {
    vi.stubGlobal('DOMParser', DOMParser);
    const general = vi.spyOn(ThreeMFLoader.prototype, 'parse');
    const entries = external();
    if (file !== path) {
      entries[rels] = strToU8(strFromU8(entries[rels]).replace(path, file));
      entries[file] = entries[path];
      delete entries[path];
    }
    const fast = await read(entries);
    expect(general).not.toHaveBeenCalled();
    expect(fast.map((part) => part.name)).toEqual([
      "Café's base",
      'Globe',
      '2.0" cap',
      "Café's base",
    ]);
    expect(fast[0].geometry).toBe(fast[3].geometry);
    expect(fast[1].geometry).not.toBe(fast[2].geometry);
    expect(fast[0].scale).toEqual([25.4, 25.4, 25.4]);
    entries[file] = strToU8(strFromU8(entries[file]) + '<!-- use the general loader -->');
    const reference = await read(entries);
    expect(general).toHaveBeenCalledOnce();
    expect(reference[0].geometry).toBe(reference[3].geometry);
    expect(fast.map(inspect)).toEqual(reference.map(inspect));
  },
);

it('takes the declared unit from the model element on both import paths', async () => {
  vi.stubGlobal('DOMParser', DOMParser);
  const general = vi.spyOn(ThreeMFLoader.prototype, 'parse');
  const entries = external();
  const xml = strFromU8(entries[path]);
  const expected = (await read(entries)).map(inspect);
  for (const header of [
    xml.replace('"inch"', '"&#105;nch"'),
    xml.replace('"inch"', '"&#x69;nch"'),
    xml.replace('<model ', '<model ' + ' '.repeat(5000)),
  ]) {
    entries[path] = strToU8(header);
    expect((await read(entries)).map(inspect)).toEqual(expected);
  }
  expect(general).not.toHaveBeenCalled();
  const parser = vi.spyOn(DOMParser.prototype, 'parseFromString');
  const variants = [
    xml.replace('<model ', '<!DOCTYPE model><model '),
    xml.replace('<model ', '<!-- <model unit="meter"> --><model '),
    xml.replace('<model ', '<!--' + ' '.repeat(5000) + '--><model '),
    xml.replace('<model ', '<?info <model unit="meter"> ?><model '),
    xml.replace('"inch"', '"&#105;nch"') + '<!-- general -->',
    xml.replace('<model ', '<model ' + ' '.repeat(5000)) + '<!-- general -->',
  ];
  for (const header of variants) {
    entries[path] = strToU8(header);
    expect((await read(entries)).map(inspect)).toEqual(expected);
  }
  expect(general).toHaveBeenCalledTimes(variants.length);
  expect(parser.mock.calls.filter(([xml]) => xml.includes('<triangle '))).toHaveLength(
    variants.length,
  );
});

it('reports unsupported document declarations instead of silently changing scale', async () => {
  vi.stubGlobal('DOMParser', DOMParser);
  const entries = external();
  entries[path] = strToU8(
    strFromU8(entries[path]).replace('<model ', '<!DOCTYPE model [<!ELEMENT model ANY>]><model '),
  );
  await expect(read(entries)).rejects.toThrow('unsupported document type');
});

it('uses the root relationship for units when an archive starts with a different model', async () => {
  vi.stubGlobal('DOMParser', DOMParser);
  const entries = external();
  const expected = (await read(entries)).map(inspect);
  const submodel =
    '<model unit="meter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources/><build/></model>';
  entries[rels] = strToU8(
    strFromU8(entries[rels]).replace(
      '<Relationship Id=',
      '<Relationship Target="/Metadata/thumbnail.png" Id="other" Type="custom"/><Relationship Id=',
    ),
  );
  const parts = await read({ '3D/Objects/sub.model': strToU8(submodel), ...entries });
  expect(parts.map(inspect)).toEqual(expected);
  const nested = '3D/Objects/plate.model';
  entries[rels] = strToU8(strFromU8(entries[rels]).replace(path, nested));
  entries[nested] = entries[path];
  entries[path] = strToU8(submodel);
  expect((await read(entries)).map(inspect)).toEqual(expected);
  entries[rels] = strToU8(strFromU8(entries[rels]).padEnd(65537));
  const padded = await read({ [nested]: entries[nested], ...entries });
  expect(padded.map(inspect)).toEqual(expected);
  expect(() => readThreeMf(zipSync(entries).slice().buffer, 65536, '')).toThrow(
    'too much 3MF relationship data',
  );
});

it('preserves placement with extra whitespace between and around transform values', async () => {
  vi.stubGlobal('DOMParser', DOMParser);
  const general = vi.spyOn(ThreeMFLoader.prototype, 'parse');
  const entries = external();
  const expected = (await read(entries)).map(inspect);
  const original = strFromU8(entries[path]);
  for (const separator of ['  ', '\t', '\r\n', '&#x20;']) {
    entries[path] = strToU8(
      original.replace(
        /transform="([^"]+)"/g,
        (_, values: string) => 'transform="  ' + values.replaceAll(' ', separator) + '  "',
      ),
    );
    expect((await read(entries)).map(inspect)).toEqual(expected);
  }
  expect(general).not.toHaveBeenCalled();
});

it('leaves ambiguous relationships and unsupported or malformed models to Three', async () => {
  vi.stubGlobal('DOMParser', DOMParser);
  const general = vi.spyOn(ThreeMFLoader.prototype, 'parse').mockImplementation(() => {
    throw new Error('General loader');
  });
  const cases = [
    [rels, '/3D/3dmodel.model', '/3D/other.model'],
    [rels, '</Relationships>', '<Relationship Target="/3D/other.model"/></Relationships>'],
    [path, '<model ', '<model xmlns:m="urn:extension" '],
    [path, 'id="42"', 'id="2"'],
    [path, 'objectid="42"', 'objectid="7"'],
    [path, '<vertex x="', '<vertex x="NaN'],
    [path, '<vertex x=', '<vertex extra="x" x='],
    [path, '<triangle v1=', '<triangle pid="1" v1='],
    [path, 'v1="0"', 'v1="99999999"'],
    [path, 'transform="', 'transform="junk '],
    [path, '<mesh>', '<!-- <mesh></mesh> --><mesh>'],
  ];
  for (const [entry, before, after] of cases) {
    const entries = external();
    const original = strFromU8(entries[entry]);
    expect(original).toContain(before);
    entries[entry] = strToU8(original.replaceAll(before, after));
    await expect(read(entries)).rejects.toThrow('General loader');
  }
  expect(general).toHaveBeenCalledTimes(cases.length);
});

it('leaves model-specific relationships to the general loader', async () => {
  vi.stubGlobal('DOMParser', DOMParser);
  const general = vi.spyOn(ThreeMFLoader.prototype, 'parse');
  const entries = external();
  entries['3D/_rels/3dmodel.model.rels'] = strToU8(
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="custom" Target="/Metadata/info.xml"/></Relationships>',
  );
  expect(await read(entries)).toHaveLength(4);
  expect(general).toHaveBeenCalledOnce();
});

it.each([
  ['<item objectid="2"', '<item printable="1" objectid="2"'],
  ['<object id="3"', '<object pid="3" id="3"'],
  ['transform="', 'transform="0 '],
])('checks unsupported metadata before computing any normals for %s', async (before, after) => {
  vi.stubGlobal('DOMParser', DOMParser);
  const normals = vi.spyOn(arrays, 'computedNormals');
  const general = vi.spyOn(ThreeMFLoader.prototype, 'parse').mockImplementation(() => {
    throw new Error('General loader');
  });
  const entries = external();
  entries[path] = strToU8(strFromU8(entries[path]).replace(before, after));
  await expect(read(entries)).rejects.toThrow('General loader');
  expect(general).toHaveBeenCalledOnce();
  expect(normals).not.toHaveBeenCalled();
});

it('leaves mixed mesh tag layouts to one full XML parse', async () => {
  vi.stubGlobal('DOMParser', DOMParser);
  const parser = vi.spyOn(DOMParser.prototype, 'parseFromString');
  const entries = external();
  entries[path] = strToU8(strFromU8(entries[path]).replace('<mesh>', '<mesh >'));
  expect(await read(entries)).toHaveLength(4);
  expect(parser.mock.calls.filter(([xml]) => xml.includes('<triangle '))).toHaveLength(1);
});

it('builds normals only for used mesh bodies and shares geometry only within a resource', async () => {
  vi.stubGlobal('DOMParser', DOMParser);
  const normals = vi.spyOn(arrays, 'computedNormals');
  const entries = archive(copies());
  entries[path] = strToU8(
    strFromU8(entries[path]).replace(
      /<build>.*<\/build>/,
      '<build><item objectid="2"/><item objectid="1"/><item objectid="2"/></build>',
    ),
  );
  const [a, b, same] = await read(entries);
  expect(normals).toHaveBeenCalledOnce();
  expect(a.geometry).toBe(same.geometry);
  expect(a.geometry.attributes.position.array).not.toBe(b.geometry.attributes.position.array);
  expect(binaryGeometry(a.geometry)).toEqual(binaryGeometry(b.geometry));
});

it('defers geometry normals until the last numeric list is known to be plain', async () => {
  vi.stubGlobal('DOMParser', DOMParser);
  const entries = external();
  const expected = (await read(entries)).map(inspect);
  const general = vi.spyOn(ThreeMFLoader.prototype, 'parse');
  const normals = vi.spyOn(arrays, 'computedNormals');
  const xml = strFromU8(entries[path]);
  const last = xml.lastIndexOf('<triangle ');
  entries[path] = strToU8(
    xml.slice(0, last) + xml.slice(last).replace(/v1="(\d+)" v2="(\d+)"/, 'v2="$2" v1="$1"'),
  );
  expect((await read(entries)).map(inspect)).toEqual(expected);
  expect(general).toHaveBeenCalledOnce();
  expect(normals).not.toHaveBeenCalled();
});

it('uses Three for material properties or composite objects', async () => {
  vi.stubGlobal('DOMParser', DOMParser);
  const general = vi.spyOn(ThreeMFLoader.prototype, 'parse');
  const entries = archive(copies().slice(0, 2));
  const original = strFromU8(entries[path]);
  const composite = original.replace(
    /(<object id="2"[^>]*>)<mesh>.*?<\/mesh>/,
    '$1<components><component objectid="1"/></components>',
  );
  entries[path] = strToU8(composite);
  expect(await read(entries)).toHaveLength(2);
  expect(general).toHaveBeenCalledOnce();
  const material = original
    .replace(
      '<resources>',
      '<resources><basematerials id="3"><base name="Copper" displaycolor="#BB5511"/></basematerials>',
    )
    .replaceAll('<triangle v1=', '<triangle pid="3" p1="0" v1=');
  entries[path] = strToU8(material);
  const colored = await read(entries);
  expect(general).toHaveBeenCalledTimes(2);
  expect(colored[0].color).toBe('#bb5511');
});

it('measures shared meshes separately when orientation or scale changes', () => {
  const parts = copies();
  const shared = [
    parts[0],
    parts[1],
    { ...parts[0], id: 'extra' },
    {
      ...parts[0],
      id: 'turned',
      quaternion: [0, 0, 0, 1] as Part['quaternion'],
    },
  ];
  const independent = shared.map((p) => ({ ...p, geometry: p.geometry.clone() }));
  const result = arrangeForPrint(shared);
  const reference = arrangeForPrint(independent);
  expect(result.dimensions).toEqual(reference.dimensions);
  expect(result.parts.map((p) => p.position)).toEqual(reference.parts.map((p) => p.position));
});
