import { afterEach, expect, it, vi } from 'vitest';
import { DOMParser } from 'linkedom';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { BoxGeometry, Euler, Quaternion, SphereGeometry } from 'three';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { arrangeForPrint, export3mf, importModels } from '../../src/core/files';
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
const read = (entries: ReturnType<typeof archive>) =>
  importModels([new File([zipSync(entries).slice()], 'models.3mf')], {
    units: 'auto',
    up: 'auto',
    center: false,
  });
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
  entries[path] = strToU8(original.replace('>Kitbasher<', '>Another app<'));
  const reference = await read(entries);
  expect(general).toHaveBeenCalledOnce();
  const inspect = ({ id, geometry, ...rest }: Part) => ({
    ...rest,
    ...binaryGeometry(geometry),
    box: geometry.boundingBox,
    sphere: geometry.boundingSphere,
  });
  expect(fast.map(inspect)).toEqual(reference.map(inspect));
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
