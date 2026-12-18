import { deflateBlock } from './deflate-block';
self.onmessage = ({ data: { bytes, last, level } }) => {
  const output = deflateBlock(bytes, level, last);
  self.postMessage(output, { transfer: output.map((block) => block.buffer) });
};
