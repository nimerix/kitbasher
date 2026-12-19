import { BoxGeometry, BufferAttribute } from 'three';
import { expect, it, vi } from 'vitest';
import { MeshPreviews, previewKey } from '../../src/core/mesh-previews';

const reduce = { mode: 'decimate' as const, ratio: 0.25, error: 0.001, lockBorder: true };

it('matches all the settings and the exact source revision', () => {
  const source = new BoxGeometry();
  const key = previewKey(source, reduce);
  expect(previewKey(source, { ...reduce })).toBe(key);
  expect(previewKey(source.clone(), reduce)).not.toBe(key);
  for (const change of [{ ratio: 0.5 }, { error: 0.01 }, { lockBorder: false }])
    expect(previewKey(source, { ...reduce, ...change })).not.toBe(key);
  const remesh = previewKey(source, { mode: 'remesh', resolution: 64 });
  expect(remesh).not.toBe(key);
  expect(previewKey(source, { mode: 'remesh', resolution: 128 })).not.toBe(remesh);
  source.attributes.position.needsUpdate = true;
  expect(previewKey(source, reduce)).not.toBe(key);
  expect(previewKey(source, { mode: 'remesh', resolution: 64 })).not.toBe(remesh);
});

function preview(key: string, mebibytes = 0) {
  const geometry = new BoxGeometry();
  if (mebibytes) {
    const buffer = new ArrayBuffer(mebibytes * 1024 * 1024);
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(buffer, 0, 72), 3));
  }
  const disposed = vi.fn();
  geometry.addEventListener('dispose', disposed);
  return { geometry, key, error: 0.001, disposed };
}

it('keeps two choices and never disposes a result after it passes to the scene', () => {
  const previews = new MeshPreviews();
  const a = preview('a'),
    b = preview('b'),
    c = preview('c');
  previews.keep(a);
  previews.keep(b);
  expect(previews.take('a')).toBe(a);
  previews.keep(a);
  previews.keep(c);
  expect(b.disposed).toHaveBeenCalledOnce();
  expect(previews.take('b')).toBeUndefined();
  expect(previews.take('a')).toBe(a);
  expect(previews.take('a')).toBeUndefined();
  previews.dispose();
  previews.dispose();
  expect(c.disposed).toHaveBeenCalledOnce();
  expect(a.disposed).not.toHaveBeenCalled();
});

it('counts backing buffers, evicts the oldest and skips oversized results', () => {
  const previews = new MeshPreviews();
  const a = preview('a', 9),
    b = preview('b', 8),
    c = preview('c', 17);
  previews.keep(a);
  previews.keep(b);
  previews.keep(c);
  expect(a.disposed).toHaveBeenCalledOnce();
  expect(c.disposed).toHaveBeenCalledOnce();
  expect(previews.take('a')).toBeUndefined();
  expect(previews.take('c')).toBeUndefined();
  expect(previews.take('b')).toBe(b);
  expect(b.disposed).not.toHaveBeenCalled();
});
