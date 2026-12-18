import { expect, it } from 'vitest';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { createSample } from '../../src/core/sample';

it('preserves the rounded faces and normals of Scout, including rotated base details', () => {
  const { parts } = createSample();
  const torso = parts.find((part) => part.id === 'torso')!.geometry;
  const base = parts.find((part) => part.id === 'base')!.geometry;
  const angle = (7 * Math.PI) / 4;
  const marks = new RoundedBoxGeometry(0.6, 0.4, 5, 2, 0.4 * 0.12);
  marks.applyMatrix4(
    new Matrix4().compose(
      new Vector3(Math.sin(angle) * 25, 4.55, Math.cos(angle) * 25),
      new Quaternion().setFromEuler(new Euler(0, angle, 0)),
      new Vector3(1, 1, 1),
    ),
  );
  const shell = new RoundedBoxGeometry(31, 25, 20, 2, 20 * 0.12).applyMatrix4(new Matrix4());
  for (const name of ['position', 'normal']) {
    const expected = shell.attributes[name].array;
    expect(torso.attributes[name].array.slice(0, expected.length)).toEqual(expected);
    const detail = marks.attributes[name].array;
    expect(base.attributes[name].array.slice(-detail.length)).toEqual(detail);
  }
  const bounds = torso.boundingBox!.clone();
  const sphere = torso.boundingSphere!.clone();
  torso.computeBoundingBox();
  torso.computeBoundingSphere();
  expect(torso.boundingBox).toEqual(bounds);
  expect(torso.boundingSphere).toEqual(sphere);
});
