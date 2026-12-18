import { expect, it } from 'vitest';
import Module from 'manifold-3d';
import { BoxGeometry, SphereGeometry } from 'three';
import { mergeSoup } from '../../src/core/cut-merge';

const api = await Module();
api.setup();

function compare(p: Float32Array) {
  const triVerts = Uint32Array.from({ length: p.length / 3 }, (_, i) => i);
  const reference = new api.Mesh({ numProp: 3, vertProperties: p, triVerts }).merge();
  const result = mergeSoup(p);
  expect(result).not.toBeNull();
  for (const key of ['mergeFromVert', 'mergeToVert'] as const) {
    expect(
      Buffer.from(result![key].buffer).equals(
        Buffer.from(reference[key].buffer, reference[key].byteOffset, reference[key].byteLength),
      ),
    ).toBe(true);
  }
}

it('keeps the same seam representatives as Manifold, including signed zeros and Morton ties', () => {
  for (const geometry of [
    new SphereGeometry(22, 64, 32),
    new SphereGeometry(22, 48, 24).rotateX(0.21).rotateY(0.3).translate(10, 0, 0),
    new BoxGeometry(30, 20, 10, 10, 10, 10),
  ]) {
    const mesh = geometry.toNonIndexed();
    compare(mesh.getAttribute('position').array as Float32Array);
    mesh.dispose();
    geometry.dispose();
  }
});

it('matches inclusive tolerance contacts and separated points on either side of a grid boundary', () => {
  const eps = 2 ** -23;
  const p = new Float32Array(3 * 1026);
  for (let v = 0; v < p.length / 3; v++) p[3 * v] = 1;
  for (const delta of [0.5, 1, 1.5]) {
    for (let i = 0; i < 6; i++) {
      p[3 * i] = (32 + (i < 3 ? -delta / 2 : delta / 2)) * eps;
      p[3 * i + 1] = i % 2 ? 0 : -0;
    }
    compare(p);
  }
});

it('defers multi-position chains, singleton ties and invalid input to the original merge', () => {
  const p = new Float32Array(3 * 1026);
  p[0] = -1;
  p[3] = 1;
  p[6] = 2 ** -23;
  p[9] = 2 ** -22;
  expect(mergeSoup(p)).toBeNull();
  p[9] = 0;
  p[6] = -(2 ** -24);
  compare(p);
  p[6] = 0;
  p[9] = -(2 ** -24);
  expect(mergeSoup(p)).toBeNull();
  p[6] = Infinity;
  expect(mergeSoup(p)).toBeNull();
  expect(mergeSoup(p.subarray(1))).toBeNull();
});
