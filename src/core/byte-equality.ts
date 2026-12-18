/** Compare exact bytes, including the bit patterns of floating point values. */
export function equalBytes(left: Uint8Array, right: Uint8Array) {
  if (left.length !== right.length) return false;
  let start = 0;
  // Compare four bytes at a time on aligned pages. Both views use the same
  // native byte order. Keep the byte loop for subviews and any final bytes.
  if (left.byteOffset % 4 === 0 && right.byteOffset % 4 === 0) {
    const words = Math.floor(left.length / 4);
    const a = new Uint32Array(left.buffer, left.byteOffset, words);
    const b = new Uint32Array(right.buffer, right.byteOffset, words);
    for (let i = 0; i < words; i++) if (a[i] !== b[i]) return false;
    start = words * 4;
  }
  for (let i = start; i < left.length; i++) if (left[i] !== right[i]) return false;
  return true;
}
