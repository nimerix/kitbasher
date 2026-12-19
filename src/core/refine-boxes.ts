import type { Vec3 } from './types';

interface Bounds {
  lo: Vec3;
  hi: Vec3;
}
type Tree = Bounds & ({ ids: number[] } | { left: Tree; right: Tree });

// Use a spatial tree only to prune distant pieces. Visit the remaining
// candidates in their original order, since ties determine which edges join.
export function orderedBoxQuery(boxes: Bounds[]) {
  function build(ids: number[]): Tree {
    const lo: Vec3 = [Infinity, Infinity, Infinity],
      hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const i of ids)
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], boxes[i].lo[k]);
        hi[k] = Math.max(hi[k], boxes[i].hi[k]);
      }
    if (ids.length <= 16) return { lo, hi, ids };
    let k = 0;
    for (let j = 1; j < 3; j++) if (hi[j] - lo[j] > hi[k] - lo[k]) k = j;
    ids.sort((i, j) => boxes[i].lo[k] + boxes[i].hi[k] - (boxes[j].lo[k] + boxes[j].hi[k]));
    const mid = ids.length >> 1;
    return { lo, hi, left: build(ids.slice(0, mid)), right: build(ids.slice(mid)) };
  }

  const root = build(boxes.map((_, i) => i));
  return (low: Vec3, high: Vec3, gap = 0) => {
    const result: number[] = [];
    const near = ({ lo, hi }: Bounds) =>
      !(
        low[0] - hi[0] > gap ||
        lo[0] - high[0] > gap ||
        low[1] - hi[1] > gap ||
        lo[1] - high[1] > gap ||
        low[2] - hi[2] > gap ||
        lo[2] - high[2] > gap
      );
    function search(node: Tree) {
      if (!near(node)) return;
      if ('ids' in node) {
        for (const i of node.ids) if (near(boxes[i])) result.push(i);
      } else {
        search(node.left);
        search(node.right);
      }
    }
    search(root);
    return result.sort((a, b) => a - b);
  };
}

/** Query an axis-aligned cube. The caller still checks the exact distance. */
export function orderedPointQuery(points: Vec3[]) {
  const query = orderedBoxQuery(points.map((point) => ({ lo: point, hi: point })));
  return (point: Vec3, reach: number) => query(point, point, reach);
}
