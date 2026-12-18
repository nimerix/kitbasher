import { expect, it } from 'vitest';
import { equalBytes } from '../../src/core/byte-equality';

it('compares only the visible bytes at aligned and unaligned offsets, including the last partial word', () => {
  for (let n = 0; n < 15; n++) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => i * 13 + 32);
    for (let offset = 0; offset < 8; offset++) {
      const buffer = new Uint8Array(n + 12).fill(255);
      const other = buffer.subarray(offset, offset + n);
      other.set(bytes);
      expect(equalBytes(bytes, other)).toBe(true);
      expect(equalBytes(bytes, buffer.subarray(offset, offset + n + 1))).toBe(false);
      for (let i = 0; i < n; i++) {
        other[i] ^= 0x80;
        expect(equalBytes(bytes, other)).toBe(false);
        other[i] ^= 0x80;
      }
    }
  }
});

it('keeps distinct floating-point bit patterns separate', () => {
  const view = (...bits: number[]) => new Uint8Array(new Uint32Array(bits).buffer);
  expect(equalBytes(view(0, 0x7fc00001), view(0x80000000, 0x7fc00001))).toBe(false);
  expect(equalBytes(view(0, 0x7fc00001), view(0, 0x7fc00002))).toBe(false);
  expect(equalBytes(view(0, 0x7fc00001), view(0, 0x7fc00001))).toBe(true);
});
