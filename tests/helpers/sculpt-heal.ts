import { BoxGeometry, Vector3 } from 'three';

/** A 4 x 4 x 2 block with a missing patch on the front (z = 1). */
export function openBlock(
  missing: (x: number, y: number) => boolean = (x, y) => Math.max(Math.abs(x), Math.abs(y)) < 0.5,
  segments = 8,
) {
  const block = new BoxGeometry(4, 4, 2, segments, segments, 4);
  const position = block.getAttribute('position');
  const index = block.index!.array;
  const kept: number[] = [];
  const center = new Vector3(),
    corner = new Vector3();
  for (let i = 0; i < index.length; i += 3) {
    center.set(0, 0, 0);
    for (let j = i; j < i + 3; j++) center.add(corner.fromBufferAttribute(position, index[j]));
    center.divideScalar(3);
    if (center.z === 1 && missing(center.x, center.y)) continue;
    kept.push(index[i], index[i + 1], index[i + 2]);
  }
  block.clearGroups();
  return block.setIndex(kept);
}
