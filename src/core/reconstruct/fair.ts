import { VertexNormals } from '../refine-curvature';
import { bendKernel, fairKernel, relaxKernel } from '../refine-kernel';
import type { Forms } from './forms';
import type { Profiles } from './profiles';
import {
  along,
  dot,
  ease,
  fieldBlur,
  project,
  rings,
  withPositions,
  type Field,
  type Scan,
} from './scan';

/** First extend the displacement of the fitted curves. Smoothing positions
 * before this step would pull the scan back over the edges we just recovered.
 * Next redistribute the vertices near creases, then smooth the Laplacian
 * itself to remove fine ripples with less shrinkage on the unmarked faces. */
export function fair(scan: Scan, profiles: Profiles, report: (fraction: number) => void) {
  const {
    mesh: { weldedCount: n, position: p },
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const { goal, pin } = profiles;
  const fixed: number[] = [];
  for (let v = 0; v < n; v++) if (pin[v] > 0.2) fixed.push(v);
  const near = rings(scan, fixed, 6);
  const prepared = fairKernel(scan.topology, p, goal, pin, near);
  let a = prepared?.from ?? p.slice(),
    b = prepared?.to ?? new Float64Array(a.length);
  const delta = prepared?.delta ?? new Float64Array(n * 3);
  const extend = 24,
    settle = 10,
    polish = 10;
  for (let it = -extend; it < settle + polish; it++) {
    if (it % 4 === 0) report((0.45 * (it + extend)) / (extend + settle + polish));
    const spread = it < 0,
      rolling = it >= settle;
    if (prepared) {
      prepared.move(a, b, spread, rolling);
      [a, b] = [b, a];
      continue;
    }
    // During extension every incident vertex reads the same displacement.
    // Reuse the output buffer until the Laplacian is complete.
    const field = spread ? b : a;
    if (spread) for (let i = 0; i < 3 * n; i++) b[i] = a[i] - p[i];
    for (let v = 0; v < n; v++) {
      const count = start[v + 1] - start[v];
      if (!count || pin[v] > 0.45) continue;
      const i = 3 * v;
      let x = 0,
        y = 0,
        z = 0;
      for (let k = start[v]; k < start[v + 1]; k++) {
        const j = nb[k] * 3;
        x += field[j];
        y += field[j + 1];
        z += field[j + 2];
      }
      delta[i] = x / count - a[i] + (spread ? p[i] : 0);
      delta[i + 1] = y / count - a[i + 1] + (spread ? p[i + 1] : 0);
      delta[i + 2] = z / count - a[i + 2] + (spread ? p[i + 2] : 0);
    }
    for (let v = 0; v < n; v++) {
      const i = v * 3;
      let x = 0,
        y = 0,
        z = 0;
      if (rolling)
        for (let k = start[v]; k < start[v + 1]; k++) {
          const j = nb[k] * 3;
          x += delta[j];
          y += delta[j + 1];
          z += delta[j + 2];
        }
      const gain = rolling
        ? 0.31
        : spread
          ? 0.65
          : 0.45 * Math.max(0.12, Math.min(1, 1.5 - near[v] * 0.24));
      const beta = rolling ? gain / Math.max(1, start[v + 1] - start[v]) : 0;
      const w = pin[v];
      b[i] = (1 - w) * (a[i] + delta[i] * gain - beta * x) + w * goal[i];
      b[i + 1] = (1 - w) * (a[i + 1] + delta[i + 1] * gain - beta * y) + w * goal[i + 1];
      b[i + 2] = (1 - w) * (a[i + 2] + delta[i + 2] * gain - beta * z) + w * goal[i + 2];
    }
    [a, b] = [b, a];
  }
  const result = withPositions(scan, prepared ? a.slice() : a);
  smoothBends(result, profiles, report, b, prepared);
  return result;
}

/** Smooth the signed mean bend on each side of the fitted curves. Scale by
 * squared edge length so that a dense row of triangles doesn't leave a dent.
 * Use that field as the source term of a constrained Poisson solve. */
function smoothBends(
  { mesh, step: h, topology }: Scan,
  { pin, goal }: Profiles,
  report: (fraction: number) => void,
  scratch: Float64Array<ArrayBuffer>,
  prepared: ReturnType<typeof fairKernel>,
) {
  const { position: p, weldedCount: n } = mesh,
    { neighbourStart: start, neighbours: nb } = topology;
  const vn = new VertexNormals(mesh, topology),
    ns = vn.normals;
  // Reuse the other position buffer from the displacement solve.
  scratch.fill(0);
  let bend = new Float64Array(n),
    next = scratch.subarray(0, n),
    weight = new Float64Array(n),
    nextWeight = scratch.subarray(n, 2 * n);
  // Pinned samples have zero bend and weight in both buffers. Count
  // free neighbours once so the 48 passes can sum entire rows directly.
  const fixed = 0.3,
    share = scratch.subarray(2 * n, 3 * n);
  for (let v = 0; v < n; v++) {
    if (pin[v] > fixed) continue;
    const i = 3 * v;
    vn.of(v);
    let delta = 0,
      length = 0,
      count = 0,
      confidence = 1;
    for (let j = start[v]; j < start[v + 1]; j++) {
      const u = nb[j];
      const dx = p[3 * u] - p[i],
        dy = p[3 * u + 1] - p[i + 1],
        dz = p[3 * u + 2] - p[i + 2];
      delta += dx * ns[i] + dy * ns[i + 1] + dz * ns[i + 2];
      length += dx * dx + dy * dy + dz * dz;
      if (pin[u] > fixed) confidence = 0.65;
      else count++;
    }
    if (count) share[v] = 0.75 / count;
    if (length < h * h * 0.1) continue;
    const curvature = delta / length;
    weight[v] = confidence / (1 + ((curvature * h) / 0.15) ** 2);
    bend[v] = curvature * weight[v];
  }
  const progress = (t: number) => report(0.45 + (0.28 * t) / 48);
  if (!bendKernel(topology, bend, weight, share, 48, progress, prepared)) {
    for (let t = 0; t < 48; t++) {
      if (t % 8 === 0) progress(t);
      for (let v = 0; v < n; v++) {
        const mix = share[v];
        if (!mix) continue;
        let a = 0,
          b = 0;
        for (let j = start[v]; j < start[v + 1]; j++) {
          const u = nb[j];
          a += bend[u];
          b += weight[u];
        }
        next[v] = bend[v] * 0.25 + mix * a;
        nextWeight[v] = weight[v] * 0.25 + mix * b;
      }
      [bend, next] = [next, bend];
      [weight, nextWeight] = [nextWeight, weight];
    }
  }
  for (let v = 0; v < n; v++) bend[v] = weight[v] > 0 ? (0.97 * bend[v]) / weight[v] : 0;
  const base = p.slice();
  for (let t = 0; t < 14; t++) {
    if (t % 3 === 0) report(0.73 + (0.27 * t) / 14);
    for (let v = 0; v < n; v++) {
      const degree = start[v + 1] - start[v],
        i = 3 * v;
      if (!degree || pin[v] > 0.99) continue;
      let x = 0,
        y = 0,
        z = 0,
        length = 0;
      for (let j = start[v]; j < start[v + 1]; j++) {
        const b = nb[j] * 3;
        x += p[b];
        y += p[b + 1];
        z += p[b + 2];
        length += (p[i] - p[b]) ** 2 + (p[i + 1] - p[b + 1]) ** 2 + (p[i + 2] - p[b + 2]) ** 2;
      }
      // Damp tangential drift, which otherwise bunches samples up at a crease.
      const normal = project(base[i] - p[i], base[i + 1] - p[i + 1], base[i + 2] - p[i + 2], ns, i),
        damp = 0.08 * degree;
      const correction = bend[v] * Math.min(length, h * h * degree * 1.6) + damp * normal;
      const free = (1 - pin[v]) ** 2,
        gain = (free * 1.05) / degree;
      for (let k = i; k < i + 3; k++) {
        const sum = k === i ? x : k === i + 1 ? y : z;
        p[k] =
          free * p[k] +
          (1 - free) * goal[k] +
          gain * (sum - degree * p[k] + damp * (base[k] - p[k]) - ns[k] * correction);
      }
    }
  }
}

export function settleNormals(
  scan: Scan,
  pin: Float32Array,
  reserved: Set<number>,
  weight: Float32Array,
) {
  relaxNormals(scan, pin, (v) => (reserved.has(v) || weight[v] > 0.8 ? 0 : 1 - weight[v]));
}

/** Blending a flat end into a curved wall can leave a shallow dimple
 * between two rows with different weights. Only revisit the smooth
 * flanks of that transition, before the final checks for sharp turns. */
export function settlePatchBorders(
  scan: Scan,
  pin: Float32Array,
  mobility: Float32Array,
  transition: Map<number, number>,
) {
  if (!transition.size) return;
  const { neighbourStart: start, neighbours: nb } = scan.topology;
  const depth = rings(scan, [...transition.keys()], 4);
  const normals = new VertexNormals(scan.mesh, scan.topology);
  relaxNormals(scan, pin, (v) => {
    if (!mobility[v] || depth[v] >= 4) return 0;
    let alignment = 1;
    for (let j = start[v]; j < start[v + 1]; j++) {
      const u = nb[j];
      if (pin[u] > 0.46) continue;
      alignment = Math.min(alignment, dot(normals.of(v), 3 * v, normals.of(u), 3 * u));
    }
    return mobility[v] * ease((4 - depth[v]) / 3) * ease((alignment - 0.98) / 0.016);
  });
}

/** On a circular section the chord is perpendicular to the sum of the
 * endpoint normals. Project along the vertex normal to remove the small
 * violations from uneven sampling. The correction vanishes on a plane,
 * sphere or cylinder with exact normals. Stop at supported edges. */
function relaxNormals(
  { mesh, topology, check, index }: Scan,
  pin: Float32Array,
  influence: (v: number) => number,
) {
  const { position: p, weldedCount: n } = mesh;
  const { neighbourStart: start, neighbours: nb } = topology;
  const rounds = 7;
  const gain = new Float64Array(n);
  let active = 0;
  for (let v = 0; v < n; v++) {
    if (pin[v] > 0.46) continue;
    const strength = influence(v);
    if (strength > 0.001) {
      gain[v] = 0.66 * strength * (1 - pin[v]);
      active++;
    }
  }
  if (!active) return;
  // Small patches touch only a few rows. Keep their normals lazy.
  if (active > n / 4 && relaxKernel(mesh, topology, index, gain, pin, rounds, check)) return;
  const free: number[] = [];
  for (let v = 0; v < n; v++) if (gain[v]) free.push(v);
  const offset = new Float64Array(n);
  for (let t = 0; t < rounds; t++) {
    check();
    const field = new VertexNormals(mesh, topology);
    for (const v of free) {
      const ns = field.of(v),
        i = 3 * v;
      let total = 0,
        sum = 0;
      for (let k = start[v]; k < start[v + 1]; k++) {
        const u = nb[k],
          j = 3 * u;
        if (pin[u] > 0.46) continue;
        const cosine = dot(ns, i, field.of(u), j);
        if (cosine <= 0.78) continue;
        const w = ease((cosine - 0.78) / 0.215);
        sum += (w * (along(p, j, p, i, ns, j) + along(p, j, p, i, ns, i))) / (1 + cosine);
        total += w;
      }
      offset[v] = (gain[v] * sum) / Math.max(3, total);
    }
    for (const v of free)
      for (let i = 3 * v; i < 3 * v + 3; i++) p[i] += offset[v] * field.normals[i];
  }
}

/** Retain small relief only where the smooth reconstruction has actually
 * flattened dense changes of curvature. A single seam or the flank of an
 * already fitted profile should not get its scan noise added back. */
export function keepDetail(
  source: Scan,
  result: Scan,
  field: Field,
  profiles: Profiles,
  forms: Forms,
  seats: Set<number>[],
  detail: number,
) {
  const {
    mesh: { weldedCount: n, position: p },
    topology: { neighbourStart: start, neighbours: nb },
    step: h,
    check,
  } = source;
  const { k1, k2, ns } = field,
    { pin } = profiles,
    a = result.mesh.position;
  const activity = new Float32Array(n),
    slope = new Float32Array(n);
  const fixed: number[] = [];
  for (let v = 0; v < n; v++) {
    const i = 3 * v,
      bend = (k1[v] + k2[v]) * h;
    const loss = along(p, i, a, i, ns, i) / h;
    activity[v] =
      0.87 * ease((Math.abs(k1[v]) * h - 0.1) / 0.15) +
      0.69 * ease((Math.abs(k2[v]) * h - 0.04) / 0.09) +
      0.62 * ease((loss * bend - 0.007) / 0.058);
    slope[v] = Math.max(-0.45, Math.min(0.45, bend));
    if (pin[v] > 0.22 || forms.weight[v] > 0.54) fixed.push(v);
  }
  for (const patch of seats) for (const v of patch) fixed.push(v);
  const depth = rings(source, fixed, 6);
  const blur = fieldBlur(source.topology, 0.3);
  const density = blur(activity, 13);
  check();
  for (let v = 0; v < n; v++) density[v] = ease((density[v] - 0.56) / 0.48) * ease(depth[v] / 4);
  const weight = blur(density, 3),
    base = blur(slope.slice(), 10),
    signal = blur(slope, 1);
  for (let v = 0; v < n; v++) {
    const i = 3 * v;
    const amount = Math.min(1, weight[v] * 1.13) * ease((depth[v] - 0.75) / 3.5) * detail;
    const delta = along(p, i, a, i, ns, i);
    // A rounded crest may already be back at full height after restoring
    // the broad bend. Limit any extra relief to what was actually lost.
    const limit = Math.abs(delta) * 0.32 + 0.025 * h;
    const lift = Math.max(-limit, Math.min(limit, (signal[v] - base[v]) * h * 1.1));
    weight[v] = amount * (delta + 0.8 * lift);
  }
  // Restore coherent relief along the new surface normal. Copying the raw
  // XYZ residual would also undo the tangential spacing around a tight
  // bend, pulling adjacent samples back into spikes and folds.
  if (detail) {
    const rise = blur(weight, 2);
    const normals = new VertexNormals(result.mesh, result.topology);
    for (let v = 0; v < n; v++) if (rise[v]) normals.of(v);
    for (let v = 0; v < n; v++) {
      const lift = rise[v] * ease(depth[v] / 2);
      if (!lift) continue;
      for (let i = 3 * v; i < 3 * v + 3; i++) a[i] += normals.normals[i] * lift;
    }
  }
  // Paired Taubin steps settle fine sampling noise without erasing the relief.
  const spare = a.slice();
  for (let t = 0; t < 8; t++) {
    const gain = t % 2 === 0 ? 0.52 : -0.49,
      src = t % 2 === 0 ? a : spare,
      to = t % 2 === 0 ? spare : a;
    for (let v = 0; v < n; v++) {
      const d = start[v + 1] - start[v];
      if (!depth[v] || !d) continue;
      let x = 0,
        y = 0,
        z = 0;
      for (let j = start[v]; j < start[v + 1]; j++) {
        const i = nb[j] * 3;
        x += src[i];
        y += src[i + 1];
        z += src[i + 2];
      }
      to[v * 3] = (1 - gain) * src[v * 3] + (gain * x) / d;
      to[v * 3 + 1] = (1 - gain) * src[v * 3 + 1] + (gain * y) / d;
      to[v * 3 + 2] = (1 - gain) * src[v * 3 + 2] + (gain * z) / d;
    }
  }
}

/** A narrow valley can disappear even when every triangle stays upright.
 * Compare the spread of normals over the same connected samples before
 * and after fitting. A translated wall keeps its spread, a filled groove
 * loses it. Spread the correction across both flanks to avoid a new lip. */
export function retainRecesses(
  source: Scan,
  result: Scan,
  field: Field,
  detail: number,
  reserved: ReadonlySet<number>,
) {
  if (!detail) return;
  const {
    mesh: { weldedCount: n, position: p },
    step: h,
  } = source;
  const a = result.mesh.position;
  const normals = new VertexNormals(result.mesh, result.topology);
  for (let v = 0; v < n; v++) normals.of(v);
  const loss = new Float32Array(n);
  const variance = new Float32Array(n);
  for (let v = 0; v < n; v++) loss[v] = along(a, 3 * v, p, 3 * v, normals.normals, 3 * v) / h;
  const blur = fieldBlur(source.topology, 0.3);
  const rise = blur(loss, 2);
  // For unit vectors the variance is one minus the squared length of their mean.
  const component = new Float32Array(n),
    other = new Float32Array(n);
  for (let k = 0; k < 3; k++) {
    source.check();
    for (let v = 0; v < n; v++) component[v] = field.ns[3 * v + k];
    const before = blur(component, 5);
    for (let v = 0; v < n; v++) other[v] = normals.normals[3 * v + k];
    const after = blur(other, 5);
    for (let v = 0; v < n; v++) variance[v] += after[v] ** 2 - before[v] ** 2;
  }
  for (let v = 0; v < n; v++)
    variance[v] =
      ease((-(field.k1[v] + field.k2[v]) * h - 0.12) / 0.14) *
      ease((variance[v] - 0.065) / 0.095) *
      ease((rise[v] - 0.18) / 0.32);
  // A crease can slide sideways and still have the same normal spread.
  // Preserve the flanks around sustained tight valleys outside fitted patches.
  const depth = rings(source, [...reserved], 10);
  const pocket = new Float32Array(n);
  for (let v = 0; v < n; v++) if (depth[v] >= 6) pocket[v] = ease((-field.k1[v] * h - 0.22) / 0.15);
  const near = blur(pocket, 3);
  const seeds: number[] = [];
  for (let v = 0; v < n; v++) if (near[v] > 0.29) seeds.push(v);
  const distance = rings(source, seeds, 12);
  const lost = blur(variance, 4);
  for (let v = 0; v < n; v++) lost[v] = ease((lost[v] - 0.07) * 5);
  // Feather once more after thresholding so the edge of a restored
  // pocket doesn't leave a ridge around a fitted tab.
  const weight = blur(lost, 4);
  for (let v = 0; v < n; v++)
    weight[v] = Math.max(
      Math.min(1, 1.35 * weight[v]),
      ease((12 - distance[v]) / 9) * ease((depth[v] - 4) / 6),
    );
  if (!weight.some((w) => w > 0)) return;
  const smooth = withPositions(source, p.slice());
  const unpinned = new Float32Array(n);
  relaxNormals(smooth, unpinned, (v) => 0.42 * weight[v]);
  for (let v = 0; v < n; v++) {
    const w = detail * weight[v];
    for (let i = 3 * v; i < 3 * v + 3; i++) a[i] += w * (smooth.mesh.position[i] - a[i]);
  }
  // Settle the blended walls without rounding the valley floor.
  if (seeds.length)
    relaxNormals(
      result,
      unpinned,
      (v) =>
        detail *
        ease((10 - distance[v]) / 6) *
        ease((depth[v] - 4) / 6) *
        ease((field.k1[v] * h + 0.32) / 0.24),
    );
}
