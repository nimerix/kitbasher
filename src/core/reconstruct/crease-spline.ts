import { normal } from './guard';
import { chains, type Edge } from './ridges';
import { at, dist, dot, ease, rings, type Scan } from './scan';

/** Even a well-supported edge can notch where the fitted tip of a post
 * hands off to the measured ridge. Fair the path of the crease itself.
 * Never smooth across the crease, or round a deliberate corner. */
export function fairCreases(
  scan: Scan,
  p: Float64Array,
  pin: Float32Array,
  mobility: Float32Array,
  normals: Float64Array,
) {
  const { index, opposite, step: h } = scan;
  const edges: Edge[] = [];
  for (let i = 0; i < index.length; i += 3) normal(p, index, i, normals);
  for (let e = 0; e < index.length; e++) {
    const back = opposite[e];
    if (back <= e || opposite[back] !== e) continue;
    const a = index[e],
      b = index[back];
    if (
      Math.min(pin[a], pin[b]) >= 0.45 &&
      dot(normals, e - (e % 3), normals, back - (back % 3)) < 0.955
    )
      edges.push([a, b]);
  }
  if (edges.length < 6) return;
  const moved: number[] = [],
    delta = new Float64Array(p.length);
  for (const path of chains(scan, edges)) {
    const last = path.length - 1;
    if (last < 6 || path[0] === path[last] || !path.some((v) => mobility[v])) continue;
    scan.check();
    const q = new Float64Array(3 * path.length);
    for (let i = 0; i <= last; i++) q.set(at(p, 3 * path[i]), 3 * i);
    const base = q.slice();
    const bend = new Float64Array(q.length),
      w = new Float64Array(path.length),
      t = w.slice();
    const cosine = (pos: Float64Array, i: number, span = 1) => {
      const a = 3 * Math.max(i - span, 0),
        b = 3 * Math.min(i + span, last),
        j = 3 * i;
      let d = 0;
      for (let k = 0; k < 3; k++) d += (pos[j + k] - pos[a + k]) * (pos[b + k] - pos[j + k]);
      return d / (dist(pos, a, pos, j) * dist(pos, j, pos, b) || 1);
    };
    // Measure direction both at the sample and three steps away to
    // distinguish a small zigzag from a sustained change of direction.
    for (let i = 1; i < last; i++) {
      const j = 3 * i;
      const x = dist(q, j - 3, q, j),
        y = dist(q, j, q, j + 3);
      t[i] = x / (x + y || 1);
      w[i] =
        ease((cosine(q, i) - 0.77) / 0.14) *
        ease((cosine(q, i, 3) - 0.51) / 0.31) *
        ease((Math.min(x, y) / h - 0.23) / 0.26);
    }
    // Penalise the second difference in arc length. Both ends, branch
    // points and samples fixed to analytic surfaces stay in place.
    for (let pass = 0; pass < 64; pass++) {
      for (let i = 1; i < last; i++)
        for (let k = 3 * i; k < 3 * i + 3; k++)
          bend[k] = w[i] * ((1 - t[i]) * q[k - 3] + t[i] * q[k + 3] - q[k]);
      for (let i = 1; i < last; i++) {
        if (!w[i] || !mobility[path[i]]) continue;
        for (let k = 3 * i; k < 3 * i + 3; k++) {
          const d = bend[k] - t[i - 1] * bend[k - 3] - (1 - t[i + 1]) * bend[k + 3];
          q[k] += 0.3 * w[i] * (d + 0.015 * (base[k] - q[k]));
        }
      }
    }
    // Reject a fix that would concentrate the bend by a fixed corner.
    let gain = 1;
    for (let i = 1; i < last; i++) {
      const d = dist(q, 3 * i, base, 3 * i);
      if (d > 0.28 * h) gain = Math.min(gain, (0.28 * h) / d);
      const c = cosine(base, i);
      const worse = Math.min(0.996, c) - cosine(q, i);
      if (c > 0.68 && worse > 0.006) gain = Math.min(gain, 0.006 / worse);
    }
    if (gain < 0.3) continue;
    for (let i = 1; i < last; i++) {
      const v = path[i];
      if (dist(q, 3 * i, base, 3 * i) * gain < 0.002 * h) continue;
      for (let k = 0; k < 3; k++) delta[3 * v + k] = gain * (q[3 * i + k] - base[3 * i + k]);
      moved.push(v);
    }
  }
  if (!moved.length) return;
  // Carry the displacement a few rows onto each flank. Otherwise
  // the thinnest triangles can fold against the corrected edge.
  const { neighbourStart: start, neighbours: nb } = scan.topology;
  const depth = rings(scan, moved, 4);
  const near: number[] = [];
  for (let v = 0; v < pin.length; v++)
    if (depth[v] && depth[v] < 4 && pin[v] < 0.45 && mobility[v]) near.push(v);
  for (let pass = 0; pass < 7; pass++)
    for (const v of near)
      for (let k = 0; k < 3; k++) {
        let sum = 0;
        for (let j = start[v]; j < start[v + 1]; j++) sum += delta[nb[j] * 3 + k];
        delta[3 * v + k] = (sum / (start[v + 1] - start[v])) * 0.95 * mobility[v];
      }
  for (let i = 0; i < p.length; i++) p[i] += delta[i];
}
