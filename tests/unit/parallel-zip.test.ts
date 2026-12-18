import { crc32, inflateRawSync } from 'node:zlib';
import { unzipSync } from 'fflate';
import { BoxGeometry } from 'three';
import { exportBlenderPackage, exportGlb } from '../../src/core/files';
import type { Part } from '../../src/core/types';
import { afterEach, expect, it, vi } from 'vitest';
import { deflateBlock } from '../../src/core/deflate-block';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('joins DEFLATE blocks at arbitrary bit offsets for independent ZIP readers', () => {
  // Length 65536, salt 15 reproduces a broken sync flush in fflate 0.8.3.
  const chunks: Uint8Array[] = [];
  for (const size of [0, 1, 8000, 8191, 8192, 8193, 65535, 65536, 65537, 100000]) {
    for (const salt of [0, 8, 15]) {
      const bytes = new Uint8Array(size);
      for (let i = 0; i < size; i++) bytes[i] = ((i % 33) * 13) ^ (i % (salt + 1)) ^ (i >> 3);
      chunks.push(bytes);
    }
  }
  const expected = Buffer.concat(chunks);
  for (const level of [1, 2, 6] as const) {
    const compressed = chunks.flatMap((chunk, i) =>
      deflateBlock(chunk, level, i === chunks.length - 1),
    );
    expect(inflateRawSync(Buffer.concat(compressed)).equals(expected)).toBe(true);
  }
});

it('orders out-of-order worker replies and writes the uncompressed CRC and size per entry', async () => {
  const lifecycle = new EventTarget();
  vi.stubGlobal('window', lifecycle);
  let sequence = 0;
  let finishFirst: () => void;
  const order: number[] = [];
  class Worker {
    onmessage?: (event: { data: Uint8Array[] }) => void;
    postMessage(
      request: { bytes: Uint8Array; last: boolean; level: 1 | 2 },
      transfer: ArrayBuffer[],
    ) {
      const { bytes, last, level } = structuredClone(request, { transfer });
      const id = sequence++;
      const finish = () => {
        order.push(id);
        this.onmessage?.({ data: deflateBlock(bytes, level, last) });
      };
      if (id === 0) finishFirst = finish;
      else {
        queueMicrotask(finish);
        if (id === 1) queueMicrotask(finishFirst);
      }
    }
    terminate() {}
  }
  vi.stubGlobal('Worker', Worker);
  vi.stubGlobal('navigator', { hardwareConcurrency: 4 });
  const { parallelZip } = await import('../../src/core/parallel-zip');
  const files: Record<string, Uint8Array> = {
    header: Uint8Array.of(5, 6),
    'large.stl': new Uint8Array(7 * 1024 * 1024 + 1),
    empty: new Uint8Array(),
    '別.glb': new Uint8Array(2 * 1024 * 1024 - 3),
  };
  for (const bytes of Object.values(files)) {
    for (let i = 0; i < bytes.length; i++) bytes[i] = i ^ (i >> 9) ^ (i >> 16);
  }
  try {
    const archive = await parallelZip(files, 2);
    expect(order[0]).not.toBe(0);
    const decoded = unzipSync(archive);
    expect(Object.keys(decoded)).toEqual(Object.keys(files));
    const view = new DataView(archive.buffer);
    let offset = view.getUint32(archive.length - 6, true);
    for (const [name, bytes] of Object.entries(files)) {
      expect(Buffer.from(decoded[name]).equals(bytes)).toBe(true);
      expect(view.getUint32(offset, true)).toBe(0x02014b50);
      expect(view.getUint32(offset + 16, true)).toBe(crc32(bytes));
      expect(view.getUint32(offset + 24, true)).toBe(bytes.length);
      offset +=
        46 +
        view.getUint16(offset + 28, true) +
        view.getUint16(offset + 30, true) +
        view.getUint16(offset + 32, true);
    }
  } finally {
    lifecycle.dispatchEvent(new Event('pagehide'));
  }
});

it('releases the entire pool when one worker cannot be created', async () => {
  const lifecycle = new EventTarget();
  vi.stubGlobal('window', lifecycle);
  vi.stubGlobal('navigator', { hardwareConcurrency: 4 });
  let started = 0;
  let sent = 0;
  let stopped = 0;
  vi.stubGlobal(
    'Worker',
    class {
      constructor() {
        if (++started === 2) throw new Error('Worker limit exceeded');
      }
      postMessage() {
        sent++;
      }
      terminate() {
        stopped++;
      }
    },
  );
  const { parallelZip } = await import('../../src/core/parallel-zip');
  const files = { 'large.stl': new Uint8Array(7 * 1024 * 1024) };
  await expect(parallelZip(files, 2)).rejects.toThrow('Worker limit exceeded');
  expect(started).toBe(2);
  expect(stopped).toBe(1);
  expect(sent).toBe(0);
});

it('can retry a failed worker after transferring a GLB chunk', async () => {
  let sent = 0;
  vi.stubGlobal(
    'Worker',
    class {
      postMessage(request: unknown, transfer: ArrayBuffer[]) {
        structuredClone(request, { transfer });
        sent++;
        throw new Error('Worker failed');
      }
      terminate() {}
    },
  );
  const part: Part = {
    id: 'a',
    name: 'box',
    geometry: new BoxGeometry(4, 5, 6, 100, 100, 100),
    color: '#abcdef',
    visible: true,
    locked: false,
    source: 'test',
    position: [0, 0, 0],
    quaternion: [0, 0, 0, 1],
    scale: [1, 1, 1],
  };
  const scene = { name: 'test', parts: [part], joints: [] };
  const zip = await exportBlenderPackage(scene, scene.parts);
  expect(sent).toBeGreaterThan(0);
  const expected = await exportGlb(scene, scene.parts);
  expect(Buffer.from(expected).equals(unzipSync(zip)['assembly.glb'])).toBe(true);
});
