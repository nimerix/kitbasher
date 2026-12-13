import { chains, type Edge } from './ridges';
import { ease, type Field, type Scan } from './scan';

/** Decide whether to sharpen an entire stretch of a crest or trough.
 * On small rounded tubes the normals on the two flanks can intersect
 * convincingly for a few samples. Require a longer trace there.
 * Closed loops don't need a minimum length. Leave the edges of
 * independently measured patches alone. */
export function supportGuides(
  scan: Scan,
  { k1, k2 }: Field,
  pin: Float32Array,
  reserved: Set<number>,
  rolling?: Uint8Array,
) {
  const {
    step: h,
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const edges: Edge[] = [];
  const attached = new Uint8Array(pin.length);
  for (let v = 0; v < pin.length; v++) {
    if (!pin[v] || reserved.has(v)) continue;
    for (let j = start[v]; j < start[v + 1]; j++) {
      const u = nb[j];
      if (!pin[u] || k1[v] * k1[u] <= 0) continue;
      if (reserved.has(u)) attached[v] = 1;
      else if (u < v) edges.push([u, v]);
    }
  }
  const support = new Float32Array(pin.length);
  for (const line of chains(scan, edges)) {
    scan.check();
    const last = line.length - 1;
    const closed = line[0] === line[last];
    const length = closed ? last : line.length;
    let bend = 0,
      votes = 0,
      along = 0;
    for (let i = 0; i < length; i++) {
      bend += Math.abs(k1[line[i]]) * h;
      along += Math.max(0, k2[line[i]]) * h;
      votes += rolling?.[line[i]] ?? 0;
    }
    // A rolling surface should release a whole trace. Dropping single
    // samples between two good fits leaves teeth along a continuous groove.
    // On the outside of a curved tube the crown bends outwards along
    // the trace as well as across it. A long open trace there is still
    // weak evidence of an edge. Keep sharp bends, grooves and loops.
    const rounded =
      closed || k1[line[0]] <= 0
        ? 0
        : ease((along / bend - 0.14) / 0.045) * ease((0.24 - bend / length) / 0.04);
    const release = Math.max(rounded, ease((votes / length - 0.42) / 0.24));
    const sharp = ease((bend / length - 0.24) / 0.07);
    const keep =
      (1 - release) *
      (closed ? 1 : Math.max(ease((last - 14) / 18), sharp * ease((last - 8) / 12)));
    if (!keep) continue;
    const fadeStart = !closed && !attached[line[0]],
      fadeEnd = !closed && !attached[line[last]];
    for (let i = 0; i < length; i++) {
      const v = line[i];
      // A pin is applied on every fairing pass. Taper its influence
      // towards unsupported ends before it can emboss a dimple.
      const end = Math.min(fadeStart ? i : 7, fadeEnd ? last - i : 7);
      support[v] = Math.max(support[v], keep * ease(end / 7) ** 3);
    }
  }
  for (let v = 0; v < pin.length; v++) {
    if (!pin[v] || reserved.has(v)) continue;
    pin[v] *= support[v];
    if (pin[v] < 0.002) pin[v] = 0;
  }
}
