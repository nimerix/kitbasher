import { along, dist, dist2, dot, next, neighbourhood, unit, type Field, type Scan } from './scan';

export type Edge = [number, number];

/** The strongest bend is rarely at a sampled vertex. Estimate a signed offset
 * to its centre of curvature in each cross section. Compare the peak with both
 * flanks to keep the gently curving body of a cylinder out of the edge map. */
function peaks(scan: Scan, { k1, k2, tangent, across }: Field) {
  const {
    mesh: { weldedCount: n, position: p },
    step: h,
    check,
  } = scan;
  const query = neighbourhood(scan),
    span = 4.6 * h;
  const offset = new Float32Array(n),
    contrast = new Float32Array(n);
  for (let v = 0; v < n; v++) {
    if ((v & 8191) === 0) check();
    const peak = k1[v],
      i = 3 * v;
    if (Math.abs(peak) * h < 0.026) continue;
    let left = 0,
      right = 0,
      leftWeight = 0,
      rightWeight = 0,
      sum = 0,
      moment = 0,
      total = 0;
    const patch = query(v, span);
    // Reuse one displacement for the two tangent projections and radial falloff.
    const px = p[i],
      py = p[i + 1],
      pz = p[i + 2],
      tx = tangent[i],
      ty = tangent[i + 1],
      tz = tangent[i + 2],
      ax = across[i],
      ay = across[i + 1],
      az = across[i + 2];
    for (let k = 0; k < patch.length; k++) {
      const u = patch[k],
        j = u * 3;
      const dx = p[j] - px,
        dy = p[j + 1] - py,
        dz = p[j + 2] - pz;
      const y = dx * tx + dy * ty + dz * tz;
      if (Math.abs(y) > span * 0.76) continue;
      const x = dx * ax + dy * ay + dz * az;
      const radial = Math.max(0, 1 - (dx * dx + dy * dy + dz * dz) / (span * span));
      if (Math.abs(x) > 0.58 * span) {
        const w = radial * Math.max(0, 1 - (y * y) / (span * span * 0.52));
        if (x < 0) {
          left += w * k1[u];
          leftWeight += w;
        } else {
          right += w * k1[u];
          rightWeight += w;
        }
      }
      if (k1[u] * peak <= 0) continue;
      const bend = Math.abs(k1[u]) - 0.43 * Math.abs(k2[u]);
      const alignment = tangent[j] * tx + tangent[j + 1] * ty + tangent[j + 2] * tz;
      const weight = (radial * alignment * Math.max(0, bend * h - 0.023)) ** 2;
      moment += weight * x;
      total += weight;
      sum += weight * bend;
    }
    if (!total || leftWeight < 0.02 || rightWeight < 0.02) continue;
    const flank = (left / leftWeight + right / rightWeight) / 2;
    offset[v] = moment / total;
    contrast[v] = Math.max(0, sum / total - Math.sign(peak) * flank) * h;
  }
  return { offset, contrast };
}

/** Extract along existing edges separating triangles on opposite sides of a peak.
 * The tangent from a principal axis has arbitrary sign. Align it before comparing offsets. */
function ridgeEdges(scan: Scan, field: Field) {
  const {
    index,
    opposite,
    mesh: { position: p },
    step: h,
  } = scan;
  const { k1, tangent, across } = field,
    { offset, contrast } = peaks(scan, field);
  const edges: Edge[] = [];
  for (let a = 0; a < index.length; a++) {
    const b = opposite[a];
    if (b <= a || opposite[b] !== a) continue;
    const v = index[a],
      u = index[next(a)],
      c = index[next(next(a))],
      d = index[next(next(b))];
    if (v === u || k1[v] * k1[u] < 0 || Math.abs(k1[v] + k1[u]) * h < 0.16) continue;
    if (contrast[v] + contrast[u] < 0.104 || k1[v] * k1[c] < 0 || k1[v] * k1[d] < 0) continue;
    const alignment = dot(tangent, v * 3, tangent, u * 3);
    if (Math.abs(alignment) < 0.5) continue;
    const sign = Math.sign(alignment);
    const sum = offset[v] + sign * offset[u];
    const first = sum + offset[c] * Math.sign(dot(tangent, 3 * c, tangent, 3 * v));
    const second = sum + offset[d] * Math.sign(dot(tangent, 3 * d, tangent, 3 * v));
    if (first * second >= 0) continue;
    const direction =
      along(p, 3 * c, p, 3 * d, across, 3 * v) + sign * along(p, 3 * c, p, 3 * d, across, 3 * u);
    if ((first - second) * direction <= 0) edges.push([v, u]);
  }
  return edges;
}

/** Maximal chains between junctions, followed by closed loops. */
export function chains(scan: Scan, edges: Edge[]) {
  const { weldedCount: n } = scan.mesh;
  const start = new Uint32Array(n + 1);
  for (const [a, b] of edges) {
    start[a + 1]++;
    start[b + 1]++;
  }
  for (let i = 1; i <= n; i++) start[i] += start[i - 1];
  const slots = start.slice(),
    links = new Uint32Array(edges.length * 2),
    used = new Uint8Array(edges.length);
  edges.forEach(([a, b], i) => {
    links[slots[a]++] = i;
    links[slots[b]++] = i;
  });
  const paths: number[][] = [];
  for (const loops of [false, true])
    for (let v = 0; v < n; v++) {
      if ((start[v + 1] - start[v] === 2) !== loops) continue;
      for (let j = start[v]; j < start[v + 1]; j++) {
        let edge = links[j],
          u = v;
        if (used[edge]) continue;
        const path = [v];
        while (!used[edge]) {
          used[edge] = 1;
          const [a, b] = edges[edge];
          u = u === a ? b : a;
          path.push(u);
          if (u === v || start[u + 1] - start[u] !== 2) break;
          edge = links[start[u]] === edge ? links[start[u] + 1] : links[start[u]];
        }
        paths.push(path);
      }
    }
  return paths.sort((a, b) => b.length - a.length);
}

/** Shortest low-cost walk in a narrow corridor around the proposed line or arc.
 * Never jump between nearby sheets or cross an existing strong contour. */
export function walker({
  mesh: { position: p, weldedCount: n },
  topology: { neighbourStart: start, neighbours: nb },
  step: h,
}: Scan) {
  const costs = new Float64Array(n),
    parent = new Int32Array(n),
    seen = new Uint32Array(n);
  const queue = new Uint32Array(3072);
  let stamp = 0;
  return (
    v: number,
    u: number,
    busy: Uint32Array,
    limit: number,
    penalty: (b: number, t: number) => number,
  ) => {
    const d = dist(p, 3 * v, p, 3 * u);
    if (!(d > 0)) return null;
    const dx = (p[3 * u] - p[3 * v]) / d,
      dy = (p[3 * u + 1] - p[3 * v + 1]) / d,
      dz = (p[3 * u + 2] - p[3 * v + 2]) / d;
    seen[v] = ++stamp;
    queue[0] = v;
    costs[v] = 0;
    let count = 1;
    for (let j = 0; j < count; j++) {
      const a = queue[j];
      for (let k = start[a]; k < start[a + 1]; k++) {
        const b = nb[k],
          i = 3 * b;
        if (b !== u && busy[b]) continue;
        const t =
          (p[i] - p[3 * v]) * dx + (p[i + 1] - p[3 * v + 1]) * dy + (p[i + 2] - p[3 * v + 2]) * dz;
        if (t < -0.1 * h || t > d + 0.1 * h) continue;
        const cost = costs[a] + dist(p, i, p, a * 3) / h + penalty(b, t);
        if (!(cost <= limit) || (seen[b] === stamp && costs[b] <= cost + 1e-6)) continue;
        parent[b] = a;
        costs[b] = cost;
        seen[b] = stamp;
        if (b !== u) {
          if (count === queue.length) return null;
          queue[count++] = b;
        }
      }
    }
    if (seen[u] !== stamp) return null;
    const path = [u];
    while (path[path.length - 1] !== v) path.push(parent[path[path.length - 1]]);
    return path;
  };
}
/** Join short interruptions where both tips point into the gap. At this scale
 * the chord is a good approximation even for a curved edge. */
export function ridges(scan: Scan, field: Field) {
  const {
    mesh: { weldedCount: n, position: p },
    step: h,
  } = scan;
  const { k1, ns, tangent } = field;
  const kept: Edge[] = [],
    ends: number[] = [],
    busy = new Uint32Array(n),
    directions = new Float32Array(3 * n);
  for (const path of chains(scan, ridgeEdges(scan, field))) {
    if (path.length < 3) continue;
    for (let j = 1; j < path.length; j++) {
      const a = path[j - 1],
        b = path[j];
      kept.push([a, b]);
      busy[a]++;
      busy[b]++;
    }
    if (path[0] === path.at(-1)) continue;
    for (const reverse of [false, true]) {
      if (reverse) path.reverse();
      const v = path[0],
        u = path[Math.min(4, path.length - 1)];
      const d = dist(p, v * 3, p, u * 3);
      if (!d) continue;
      const sign = Math.sign(along(p, v * 3, p, u * 3, tangent, v * 3));
      const component = (k: number) =>
        ((p[3 * v + k] - p[3 * u + k]) / d) * 0.6 + 0.4 * sign * tangent[3 * v + k];
      directions.set(unit([component(0), component(1), component(2)]), 3 * v);
      ends.push(v);
    }
  }
  const query = neighbourhood(scan),
    walk = walker(scan);
  const pairs: { v: number; u: number; score: number }[] = [];
  for (const v of ends) {
    if (busy[v] !== 1) continue;
    const i = 3 * v;
    for (const u of query(v, 6 * h)) {
      if (u <= v || busy[u] !== 1 || k1[u] * k1[v] < 0) continue;
      const k = 3 * u,
        d = dist(p, i, p, k);
      if (!d) continue;
      const a = along(p, k, p, i, directions, i) / d,
        b = along(p, i, p, k, directions, k) / d;
      const c = -dot(directions, i, directions, k),
        cosine = dot(ns, i, ns, k);
      const adjacent = d < 1.3 * h;
      if (
        c < 0.5 ||
        cosine < 0.3 ||
        Math.min(a, b) < (adjacent ? 0.02 : 0.45) ||
        a + b < (adjacent ? 0.75 : 1.32)
      )
        continue;
      pairs.push({ v, u, score: d / h + 3 * (2 - a - b) + (1 - c) + (1 - cosine) * 0.5 });
    }
  }
  for (const { v, u } of pairs.sort((a, b) => a.score - b.score)) {
    if (busy[v] !== 1 || busy[u] !== 1) continue;
    const path = walk(v, u, busy, (dist(p, 3 * v, p, 3 * u) / h) * 2.15 + 1, (b, t) => {
      const offset = Math.max(0, (dist2(p, 3 * b, p, 3 * v) - t * t) / (h * h));
      if (offset > 1.25 || k1[v] * k1[b] < 0) return Infinity;
      return 0.25 + offset * 1.2 + 0.38 * (1 - Math.abs(dot(tangent, b * 3, tangent, 3 * v)));
    });
    if (!path) continue;
    for (let j = 1; j < path.length; j++) {
      const a = path[j - 1],
        b = path[j];
      kept.push([a, b]);
      busy[a]++;
      busy[b]++;
    }
  }
  return chains(scan, kept);
}
