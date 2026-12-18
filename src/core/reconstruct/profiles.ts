import {
  corners,
  fitCircle,
  lineRms,
  onCircle,
  principalAxes,
  type Circle,
} from '../refine-polyline';
import type { Vec3 } from '../types';
import {
  along,
  at,
  dist,
  dot,
  ease,
  neighbourhood,
  project,
  unit,
  type Field,
  type Scan,
} from './scan';
import { chains, walker, type Edge } from './ridges';

interface Measurements {
  target: Float64Array;
  strength: Float32Array;
  angle: Float32Array;
}

/** In a section normal to a ridge, intersect the average tangent lines on
 * opposite sides. Ignore parallel faces, folds and faraway intersections. */
function intersectFlanks(scan: Scan, field: Field, paths: number[][]): Measurements {
  const {
    mesh: { weldedCount: n, position: p },
    step: h,
  } = scan;
  const { ns, k1, tangent, across } = field;
  const query = neighbourhood(scan),
    target = p.slice(),
    strength = new Float32Array(n),
    angle = new Float32Array(n);
  const width = 3.55 * h,
    reach = width * 1.45;
  const sums = new Float64Array(8);
  for (const path of paths) {
    if (path.length <= 4) continue;
    for (const v of path) {
      const i = 3 * v,
        sign = Math.sign(k1[v]);
      sums.fill(0);
      const nearby = query(v, reach);
      for (let k = 0; k < nearby.length; k++) {
        const j = nearby[k] * 3;
        // Resolve this offset in the three axes of a single ridge sample.
        const dx = p[j] - p[i],
          dy = p[j + 1] - p[i + 1],
          dz = p[j + 2] - p[i + 2];
        const x = project(dx, dy, dz, across, i),
          t = project(dx, dy, dz, tangent, i);
        if (Math.abs(x) < h || Math.abs(t) > width * 0.76) continue;
        const radius = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - t * t)),
          offset = (radius - width) / (0.58 * width);
        if (Math.abs(offset) > 1) continue;
        const nx = ns[j],
          ny = ns[j + 1],
          nz = ns[j + 2];
        const c = project(ns[i], ns[i + 1], ns[i + 2], ns, j);
        if (c < -0.15) continue;
        const z = project(dx, dy, dz, ns, i),
          s = project(nx, ny, nz, across, i);
        const w = ((1 - offset * offset) * (1 - (t / (width * 0.76)) ** 2)) ** 2;
        const side = x > 0 ? 0 : 4;
        // The local equation is s*x + c*z = intercept. Compensate for curvature
        // along the ridge with a second-order (half the tangent slope) correction.
        const intercept = x * s + z * c + t * project(nx, ny, nz, tangent, i) * 0.5;
        sums[side] += w;
        sums[side + 1] += s * w;
        sums[side + 2] += c * w;
        sums[side + 3] += intercept * w;
      }
      if (sums[0] < 0.22 || sums[4] < 0.22) continue;
      const a = sums[1] / sums[0],
        b = sums[2] / sums[0],
        c = sums[3] / sums[0];
      const d = sums[5] / sums[4],
        e = sums[6] / sums[4],
        g = sums[7] / sums[4];
      const theta = (Math.atan2(a, b) - Math.atan2(d, e)) * sign;
      angle[v] = theta;
      if (theta <= 0.38 || theta >= 2.64) continue;
      const det = a * e - b * d;
      if (Math.abs(det) < 1e-6) continue;
      const x = (c * e - b * g) / det,
        z = (a * g - c * d) / det;
      if (Math.abs(x) > h * 2.8 || z * sign < -0.17 * h) continue;
      const w =
        ease((theta - 0.38) / 0.29) *
        ease((2.66 - theta) / 0.59) *
        ease((2.9 - Math.abs(x) / h) / 1.6);
      const lift = Math.max(0, Math.min(z * sign, h * 2.45)) * sign;
      for (let k = 0; k < 3; k++)
        target[i + k] += w * (0.95 * x * across[i + k] + lift * ns[i + k]);
      strength[v] = w;
    }
  }
  return { target, strength, angle };
}

/** A longer interruption needs evidence from both ends. Fit one circle to the
 * intact stretches. Only continue it where a short walk on the actual mesh
 * follows the missing arc and the surface normals remain compatible. */
function continueArcs(
  scan: Scan,
  paths: number[][],
  { target, strength }: Measurements,
  { ns, k1 }: Field,
) {
  const {
    mesh: { weldedCount: n, position: p },
    step: h,
    check,
  } = scan;
  const busy = new Uint32Array(n);
  type End = { v: number; points: number[]; out: Vec3; trim: number[] };
  const ends: End[] = [],
    eligible: number[][] = [],
    rest: number[][] = [];
  for (const path of paths) {
    if (path.length < 9 || path.reduce((s, v) => s + strength[v], 0) < 0.27 * path.length) {
      rest.push(path);
      continue;
    }
    eligible.push(path);
    for (const v of path) busy[v]++;
    if (path[0] === path.at(-1)) continue;
    // At a seam, a trace can veer into the defect. Try the first well-supported
    // stretch instead. Only discard the weak tail if the bridge succeeds.
    for (const side of [path, path.slice().reverse()]) {
      let weak = 0;
      const max = Math.min(12, side.length - 9, Math.floor(side.length / 3));
      while (weak < max && (strength[side[weak]] < 0.33 || strength[side[weak + 1]] < 0.33)) weak++;
      const segment = side.slice(weak, weak + 56);
      const v = segment[0],
        a = v * 3,
        b = segment[7] * 3;
      const out = unit([p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]]);
      ends.push({ v, points: segment, out, trim: side.slice(0, weak) });
    }
  }
  const pairs: { a: End; b: End; fit: Circle; score: number }[] = [];
  ends.sort((a, b) => p[3 * a.v] - p[3 * b.v]);
  for (let i = 0; i < ends.length; i++) {
    if ((i & 127) === 0) check();
    const a = ends[i],
      v = a.v;
    if (busy[v] !== 1) continue;
    for (let j = i + 1; j < ends.length; j++) {
      const b = ends[j],
        u = b.v;
      if (p[3 * u] - p[3 * v] > 42 * h) break;
      if (busy[u] !== 1 || k1[v] * k1[u] < 0) continue;
      const d = dist(p, 3 * v, p, 3 * u);
      if (d > Math.min(42, a.points.length * 1.45, b.points.length * 1.45) * h || d < 2 * h)
        continue;
      const left = along(p, 3 * u, p, 3 * v, a.out, 0) / d,
        right = along(p, 3 * v, p, 3 * u, b.out, 0) / d;
      if (Math.min(left, right) < 0.42 || left + right < 1.28 || dot(ns, 3 * v, ns, 3 * u) < 0.35)
        continue;
      const points = [...a.points, ...b.points].flatMap((v) => at(target, 3 * v));
      const fit = fitCircle(points);
      if (!fit || fit.rms > 1.1 * h || fit.radius < d * 0.8 || fit.radius < 6 * h) continue;
      const score = (fit.rms / h) * 2 + d / (h * 10) + (2 - left - right) * 2;
      pairs.push({ a, b, fit, score });
    }
  }
  const walk = walker(scan),
    added: number[][] = [],
    removed = new Set<number>();
  for (const { a, b, fit } of pairs.sort((a, b) => a.score - b.score)) {
    const v = a.v,
      u = b.v;
    if (busy[v] !== 1 || busy[u] !== 1) continue;
    const d = dist(p, 3 * v, p, 3 * u);
    const trim = [...a.trim, ...b.trim];
    if (trim.some((w) => busy[w] !== 1)) continue;
    for (const w of trim) busy[w] = 0;
    const path = walk(v, u, busy, (5 * d) / h, (w, t) => {
      const i = 3 * w,
        point = onCircle(fit, at(p, i));
      const error = dist(point, 0, p, i) / h;
      const alignment = dot(ns, i, ns, 3 * v) * (1 - t / d) + (dot(ns, i, ns, 3 * u) * t) / d;
      return error > 3.2 || alignment < 0.45 ? Infinity : 0.22 + error * error * 0.9;
    });
    if (!path) {
      for (const w of trim) busy[w] = 1;
      continue;
    }
    for (const w of trim) removed.add(w);
    added.push(path);
    for (const w of path) {
      busy[w] = 2;
      target.set(onCircle(fit, at(p, 3 * w)), 3 * w);
      strength[w] = 1;
    }
    for (const end of [a, b])
      for (let j = 1; j <= 5; j++) {
        const w = end.points[j],
          i = w * 3;
        const point = onCircle(fit, at(p, i));
        for (let k = 0; k < 3; k++) target[i + k] += (1 - j / 6) * (point[k] - target[i + k]);
        strength[w] = Math.max(strength[w], 0.95);
      }
  }
  if (!added.length) return paths;
  const edges: Edge[] = [];
  for (const path of eligible)
    for (let i = 1; i < path.length; i++) {
      if (!removed.has(path[i - 1]) && !removed.has(path[i])) edges.push([path[i - 1], path[i]]);
    }
  for (const path of added)
    for (let i = 1; i < path.length; i++) edges.push([path[i - 1], path[i]]);
  return [...chains(scan, edges), ...rest].sort((a, b) => b.length - a.length);
}
export interface Profiles {
  /** Target positions and attachment weights, indexed by welded vertex. */
  goal: Float64Array;
  pin: Float32Array;
  angle: Float32Array;
  arcs: { fit: Circle; path: number[]; loop: boolean }[];
}

const minTrace = 6;

/** A fitted patch may replace only part of an earlier crest. A few
 * disconnected targets left in the middle of a wall would pull it into
 * a point. Keep short runs attached to a confirmed edge or corner. */
export function releaseFragments(
  { topology: { neighbours, neighbourStart: start } }: Scan,
  { pin }: Profiles,
  reserved: Set<number>,
) {
  const seen = new Uint8Array(pin.length);
  const run: number[] = [];
  for (let v = 0; v < pin.length; v++) {
    if (!pin[v] || seen[v] || reserved.has(v)) continue;
    seen[v] = 1;
    run.length = 0;
    run.push(v);
    let attached = false;
    for (const w of run) {
      for (let j = start[w]; j < start[w + 1]; j++) {
        const u = neighbours[j];
        if (seen[u] || !pin[u]) continue;
        if (reserved.has(u)) attached = true;
        else {
          seen[u] = 1;
          run.push(u);
        }
      }
    }
    if (!attached && run.length < minTrace) for (const w of run) pin[w] = 0;
  }
}

/** A triangle with all three points on one guide can collapse. Cut out two-edge
 * detours before fitting anything, including at the join in a closed loop. */
export function shortcuts(
  { topology: { neighbours, neighbourStart: start } }: Scan,
  vertices: number[],
  closed: boolean,
) {
  const adjacent = (a: number, b: number) => {
    for (let j = start[a]; j < start[a + 1]; j++) if (neighbours[j] === b) return true;
    return false;
  };
  const path: number[] = [];
  for (const v of vertices) {
    while (path.length > 1 && adjacent(path[path.length - 2], v)) path.pop();
    path.push(v);
  }
  if (closed) {
    while (path.length > 5 && adjacent(path[path.length - 2], path[0])) path.pop();
    while (path.length > 5 && adjacent(path[path.length - 1], path[1])) path.shift();
  }
  return path;
}

function smoothTrace(p: Float64Array, path: number[], closed: boolean) {
  const count = path.length,
    sm: number[] = [];
  const index = (i: number) => (closed ? (i + count) % count : Math.min(count - 1, Math.max(0, i)));
  for (let j = 0; j < count; j++)
    for (let k = 0; k < 3; k++) {
      let sum = 0;
      for (let off = -2; off <= 2; off++)
        sum += p[3 * path[index(j + off)] + k] * (3 - Math.abs(off));
      sm.push(sum / 9);
    }
  return sm;
}

/** Split at persistent turns. Fit a line or an arc in 3D to each segment, trimming
 * the uncertain ends. A circular fit must explain more than the straight line. */
function regularize(
  path: number[],
  closed: boolean,
  sm: number[],
  desired: number[],
  h: number,
  arcs: Profiles['arcs'],
) {
  const count = path.length,
    out = desired.slice(),
    regular = new Float32Array(count);
  let cuts = corners(sm, closed, h * 6, 24);
  if (count >= 44)
    cuts = cuts.filter((j) => {
      const index = (i: number) =>
        3 * (closed ? (i + count) % count : Math.min(count - 1, Math.max(0, i)));
      const a = index(j - 12),
        b = index(j),
        c = index(j + 12);
      const chord: Vec3 = [sm[b] - sm[a], sm[b + 1] - sm[a + 1], sm[b + 2] - sm[a + 2]];
      return along(sm, c, sm, b, chord, 0) < 0.91 * dist(sm, a, sm, b) * dist(sm, b, sm, c);
    });
  const loop = closed && cuts.length < 2;
  if (loop) cuts = [0];
  if (closed) cuts.push(cuts[0] + count);
  else cuts = [0, ...cuts, count - 1];
  // A noisy trace can have a false corner at a join. Merge only when one
  // circle explains both pieces and passes close to the supposed corner.
  if (!closed)
    for (let i = cuts.length - 2; i > 0; i--) {
      const l = cuts[i - 1],
        mid = cuts[i],
        r = cuts[i + 1];
      if (Math.min(mid - l, r - mid) < 14 || r - l < 40) continue;
      const core = desired.slice(3 * (l + 4), 3 * (r - 3)),
        circle = fitCircle(core);
      if (
        circle &&
        circle.rms < h &&
        circle.rms < lineRms(core) * 0.45 &&
        circle.radius > 5 * h &&
        circle.radius < 150 * h &&
        dist(onCircle(circle, at(desired, 3 * mid)), 0, desired, 3 * mid) < h * 2.75
      )
        cuts.splice(i, 1);
    }
  for (let k = 1; k < cuts.length; k++) {
    const first = cuts[k - 1],
      length = cuts[k] - first + (loop ? 0 : 1);
    if (length < 10) continue;
    const trim = loop ? 0 : Math.min(4, Math.floor(length / 7));
    const core: number[] = [];
    for (let j = trim; j < length - trim; j++) core.push(...at(desired, 3 * ((first + j) % count)));
    const circle = fitCircle(core),
      line = lineRms(core);
    const arc =
      circle && circle.rms < line * 0.72 && circle.radius > 3 * h && circle.radius < 180 * h
        ? circle
        : null;
    const error = arc ? arc.rms : line;
    const broad = length > 66;
    const tolerance = (broad ? 1.83 : 1.49) * h;
    const confidence = ease(2 * (1 - error / tolerance));
    if (!(confidence > 0)) continue;
    if (arc)
      arcs.push({
        fit: arc,
        loop,
        path: Array.from({ length }, (_, j) => path[(first + j) % count]),
      });
    const {
      mean,
      vectors: [axis],
    } = principalAxes(core);
    for (let j = 0; j < length; j++) {
      const i = (first + j) % count,
        offset = 3 * i;
      const t = along(sm, offset, mean, 0, axis, 0);
      const projected = arc
        ? onCircle(arc, at(sm, offset))
        : mean.map((value, k) => value + t * axis[k]);
      const deviation = dist(projected, 0, desired, offset);
      const fade = loop ? 1 : ease(Math.min(j, length - 1 - j) / 3);
      const weight = confidence * fade * ease(((broad ? 4.75 : 3.55) - deviation / h) / 1.5);
      for (let k = 0; k < 3; k++) out[offset + k] += weight * (projected[k] - out[offset + k]);
      regular[i] = weight;
    }
  }
  return { out, regular };
}

/** Weighted quadratic regression in arc length fills weak stretches and smooths
 * freeform curves without pulling their crests towards a straight chord. */
function fitPath(
  scan: Scan,
  path: number[],
  closed: boolean,
  marks: Measurements,
  profiles: Profiles,
) {
  const {
    mesh: { position: p },
    step: h,
  } = scan;
  const { goal, pin, arcs } = profiles;
  const n = path.length,
    sm = smoothTrace(p, path, closed);
  const desired = path.flatMap((v) => at(marks.target, 3 * v));
  const { out, regular } = regularize(path, closed, sm, desired, h, arcs);
  const s = new Float64Array(n + 1);
  for (let j = 0; j < n; j++)
    s[j + 1] = s[j] + Math.max(0.38 * h, dist(sm, 3 * j, sm, 3 * ((j + 1) % n)));
  const reach = Math.min(12 * h, closed ? s[n] * 0.445 : s[n - 1] * 0.63);
  const window = Math.min(28, Math.floor((n - 1) / 2));
  for (let j = 0; j < n; j++) {
    const v = path[j],
      i = v * 3;
    let total = 0,
      a = 0,
      b = 0,
      c = 0,
      d = 0,
      e = 0;
    // The first row of the inverse moment matrix gives the value at t=0.
    const x = [0, 0, 0],
      y = [0, 0, 0],
      z = [0, 0, 0];
    for (let offset = -window; offset <= window; offset++) {
      const k = j + offset;
      if (!closed && (k < 0 || k >= n)) continue;
      const u = (k + n) % n;
      const t = (s[u] + (k < 0 ? -s[n] : k >= n ? s[n] : 0) - s[j]) / reach;
      if (Math.abs(t) > 1) continue;
      const support = Math.max(regular[u] * 0.9, marks.strength[path[u]]);
      const w = (1 - t * t) ** 2 * (0.25 + 0.75 * support);
      a += w;
      b += w * t;
      c += w * t * t;
      d += w * t * t * t;
      e += w * t * t * t * t;
      total += w * support;
      for (let l = 0; l < 3; l++) {
        const q = w * out[3 * u + l];
        x[l] += q;
        y[l] += q * t;
        z[l] += q * t * t;
      }
    }
    const det = a * (c * e - d * d) - b * (b * e - c * d) + c * (b * d - c * c);
    if (a < 0.5 || c < 0.02 || det <= 1e-6) continue;
    const confidence =
      ease((total / a - 0.12) / 0.52) * (closed ? 1 : ease(Math.min(j + 1, n - j) / 4));
    if (confidence < 0.02 || confidence < pin[v]) continue;
    const value = x.map((q, k) => {
      const fit = ((c * e - d * d) * q + (c * d - b * e) * y[k] + (b * d - c * c) * z[k]) / det;
      return fit + regular[j] * (out[3 * j + k] - fit);
    });
    const factor = Math.min(1, ((n > 66 ? 3.9 : 2.6) * h) / dist(p, i, value, 0)) * confidence;
    for (let k = 0; k < 3; k++) goal[i + k] = p[i + k] + (value[k] - p[i + k]) * factor;
    pin[v] = confidence;
  }
}

export function fitProfiles(
  scan: Scan,
  field: Field,
  paths: number[][],
  bridge: boolean,
): Profiles {
  const marks = intersectFlanks(scan, field, paths);
  scan.check();
  const joined = bridge ? continueArcs(scan, paths, marks, field) : paths;
  const profiles: Profiles = {
    goal: scan.mesh.position.slice(),
    pin: new Float32Array(scan.mesh.weldedCount),
    angle: marks.angle,
    arcs: [],
  };
  for (const segment of joined) {
    scan.check();
    if (
      segment.length < minTrace ||
      segment.reduce((s, v) => s + marks.strength[v], 0) < 0.22 * segment.length
    )
      continue;
    const closed = segment[0] === segment.at(-1);
    const path = shortcuts(scan, closed ? segment.slice(0, -1) : segment, closed);
    // A small dome can produce a short ridge through its crown merely
    // because one sampled direction bends slightly more than the other.
    // Intersecting flanks there would turn the dome into a blade.
    if (!closed && path.length < 22) {
      const rounded = path.filter((v) => {
        const a = field.k1[v],
          b = field.k2[v];
        return a * b > 0 && Math.abs(b) > 0.5 * Math.abs(a) && Math.abs(b) * scan.step > 0.075;
      });
      if (rounded.length > 0.3 * path.length) continue;
    }
    if (path.length >= minTrace) fitPath(scan, path, closed, marks, profiles);
  }
  return profiles;
}
