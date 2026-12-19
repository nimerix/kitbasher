import { Deflate } from 'fflate';

export function deflateBlock(bytes: Uint8Array, level: 1 | 2 | 6, last: boolean) {
  const output: Uint8Array<ArrayBuffer>[] = [];
  const encoder = new Deflate({ level, mem: 9 }, (data) => {
    if (data.length) output.push(data);
  });
  encoder.push(bytes, last);
  if (!last) {
    // fflate 0.8.3 flush(true) misaligns some blocks. Flush the payload
    // normally, then ask for an empty final block. It consists of the
    // remaining 0-7 payload bits, 011 (final, fixed) and seven zero EOB bits.
    encoder.flush();
    encoder.push(new Uint8Array(), true);
    const tail = output.pop()!;
    const bits = tail[0] | (tail[1] << 8);
    const used = 30 - Math.clz32(bits);
    if (
      used < 0 ||
      used > 7 ||
      bits >>> used !== 3 ||
      tail.length !== Math.ceil((used + 10) / 8) ||
      tail[2]
    )
      throw new Error('Unexpected final DEFLATE block');
    // Replace only the empty block with a non-final stored block (000,
    // byte padding, LEN=0, NLEN=65535). The next worker starts on a byte.
    const end = new Uint8Array(used + 3 > 8 ? 6 : 5);
    end[0] = bits & ((1 << used) - 1);
    end.fill(255, end.length - 2);
    output.push(end);
  }
  return output;
}
