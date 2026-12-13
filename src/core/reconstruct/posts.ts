import type { Vec3 } from '../types';
import type { Profiles } from './profiles';
import { surfaceLabels, attachEdges, fadeBoundary, type Constraint } from './patches';
import { postFrame, postCoordinates, sign } from './post-frame';
import { sweptEnd } from './swept-end';
import { along, at, dist, dot, ease, type Scan, type Field } from './scan';

type Wall = { intercept: number; slope: number };
/** Measure each wall in sampling intervals from the tip. Fit offset as a
 * function of depth so the post can lean and taper. Normals constrain the
 * slope when a fillet leaves only a short stretch of straight wall. */
function wall(
  faces: { offset: number; z: number; alignment: number; nz: number }[],
): Wall | undefined {
  if (faces.length < 10) return;
  let slope = 0,
    intercept = 0;
  for (let pass = 0; pass < 4; pass++) {
    let s = 0,
      sx = 0,
      sy = 0,
      sxx = 0,
      sxy = 0,
      error = 0,
      deriv = 0;
    for (const { offset: y, z: x, alignment, nz } of faces) {
      const r = y - (intercept + slope * x);
      const w = (alignment - 0.8) ** 3 / (pass ? 1 + (r / 0.26) ** 2 : 1);
      s += w;
      sx += w * x;
      sy += w * y;
      sxx += w * x * x;
      sxy += w * x * y;
      error += Math.min(1, r * r);
      deriv -= (w * nz) / alignment;
    }
    const det = sxx * s - sx * sx;
    if (det < 0.26 * s * s || (pass === 3 && error > faces.length * 0.51 ** 2)) return;
    slope = (s * sxy - sx * sy + 0.32 * s * deriv) / (det + 0.32 * s * s);
    intercept = (sy - sx * slope) / s;
  }
  if (!(intercept > 2.4 && intercept < 8.65 && Math.abs(slope) < 0.37)) return;
  return { intercept, slope };
}

function rectangle(scan: Scan, field: Field, cap: number[]) {
  const basis = postFrame(scan, field, cap);
  if (!basis) return;
  const { x, y, centre, h, side, patch, axis } = basis;
  const {
    mesh: { position: p },
  } = scan;
  const { ns } = field;
  const dims = [x, y, axis];
  const { read, write, alignment } = postCoordinates(basis, field, x, y);
  let strong = 0;
  const walls: Wall[] = [];
  for (let i = 0; i < 4; i++) {
    const faces = [];
    for (const v of side) {
      const j = 3 * v,
        dir = dims[i % 2],
        alignment = sign[i] * dot(ns, j, dir, 0);
      if (alignment < 0.81) continue;
      const offset = (sign[i] * along(p, j, centre, 0, dir, 0)) / h;
      const z = along(p, j, centre, 0, axis, 0) / h;
      faces.push({ offset, z, alignment, nz: dot(ns, j, axis, 0) });
    }
    if (faces.filter((f) => f.alignment > 0.946).length >= faces.length * 0.25) strong++;
    const plane = wall(faces);
    if (!plane) return;
    walls.push(plane);
  }
  // Allow one wall to be foreshortened, but all four need a supported fit.
  if (strong < 3) return;
  const edge = (i: number, z: number) => walls[i].intercept + z * walls[i].slope;
  // Bit 0 selects the tip, then +x, +y, -x, -y in its measured frame.
  function project(q: Vec3, bits: number) {
    if (bits & 1) q[2] = 0;
    for (let i = 0; i < 4; i++) {
      const d = edge(i, q[2]);
      q[i % 2] = sign[i] * (bits & (2 << i) ? d : Math.min(d - 0.13, q[i % 2] * sign[i]));
    }
    return write(q);
  }
  function classify(q: Vec3) {
    let m = q[2],
      bits = 1;
    for (let i = 0; i < 4; i++) {
      const d = q[i % 2] * sign[i] - edge(i, q[2]);
      if (d > m) {
        m = d;
        bits = 2 << i;
      }
    }
    return bits;
  }
  return { patch, read, alignment, project, classify };
}
type Fit = NonNullable<ReturnType<typeof rectangle>> & { fade?: (q: Vec3) => number };

function constrain(
  scan: Scan,
  { patch, read, project, classify, alignment, fade }: Fit,
  profiles: Profiles,
  reserved: Set<number>,
) {
  const {
    mesh: { position: p },
    step: h,
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  // Where the end meets an existing ridge, let vertices inside each
  // adjacent face determine its label. Both fits then use the same edge.
  const weight = fade
    ? (v: number) => 1 - 0.98 * ease(profiles.pin[v] / 0.68) * ease((-read(p, 3 * v)[2] - 2) / 2.1)
    : undefined;
  const labels = surfaceLabels(scan, patch, (mid) => classify(read(mid, 0)), undefined, weight);
  const constraints = new Map<number, Constraint>();
  const corners: number[] = [];
  for (const v of patch) {
    const q = read(p, 3 * v);
    const bits = labels(v);
    // A vertex shared by opposite walls cannot represent a solid post.
    if (bits & 6 & (bits >> 2)) return;
    if (!bits) continue;
    const next = project(q.slice() as Vec3, bits);
    const d = dist(p, v * 3, next, 0) / h;
    const gain =
      (fade ? fade(q) : ease((q[2] + 8.9) / 4.4)) *
      ease((3.9 - d) / 1.16) *
      ease((alignment(bits, v) - 0.09) / 0.45);
    if (bits & 1 && bits & 10 && bits & 20) {
      if (gain < 0.31 || reserved.has(v)) return;
      corners.push(bits);
    }
    if (gain <= 0.001 || reserved.has(v)) continue;
    constraints.set(v, { bits, gain, next });
  }
  // Require exactly one vertex at each three-way corner.
  if (corners.length !== 4 || new Set(corners).size !== 4) return;
  fadeBoundary(scan, constraints, fade ? 3 : 4);
  attachEdges(constraints, profiles, reserved);
  return (result: Scan) => {
    const p = result.mesh.position;
    const old = new Map<number, Vec3>();
    for (const [v, { gain }] of constraints) if (gain < 1) old.set(v, at(p, v * 3));
    for (let round = 0; round < 28; round++) {
      if (!(round % 8)) result.check();
      for (const [v, { bits, gain }] of constraints) {
        for (let k = 0; k < 3; k++) {
          let sum = 0;
          for (let j = start[v]; j < start[v + 1]; j++) sum += p[nb[j] * 3 + k];
          p[v * 3 + k] +=
            0.53 * (0.4 + 0.6 * gain) * (sum / (start[v + 1] - start[v]) - p[v * 3 + k]);
        }
        const next = project(read(p, v * 3), bits);
        for (let k = 0; k < 3; k++) p[v * 3 + k] += (fade ? 1 : gain) * (next[k] - p[v * 3 + k]);
      }
    }
    for (const [v, q] of old) {
      const gain = constraints.get(v)!.gain;
      for (let k = 0; k < 3; k++) p[v * 3 + k] = q[k] + gain * (p[v * 3 + k] - q[k]);
    }
  };
}

/** Small end caps have too few flat samples for the large panel fit.
 * Seed on separate islands of low curvature, confirm using all four walls. */
export function fitPosts(scan: Scan, field: Field, profiles: Profiles, reserved: Set<number>) {
  const {
    mesh: { weldedCount: n },
    step: h,
    topology: { neighbours: nb, neighbourStart: start },
  } = scan;
  const remaining = new Uint8Array(n);
  for (let i = 0; i < n; i++)
    if (field.k1[i] * h < 0.15 && field.k1[i] * h > -0.135) remaining[i] = 1;
  const remainingCaps: number[][] = [];
  const finishes: ((result: Scan) => void)[] = [];
  for (let v = 0; v < n; v++) {
    if (!(v % 4096)) scan.check();
    if (!remaining[v]) continue;
    remaining[v] = 0;
    const cap = [v];
    for (const u of cap)
      for (let i = start[u]; i < start[u + 1]; i++) {
        const a = nb[i];
        if (remaining[a]) {
          remaining[a] = 0;
          cap.push(a);
        }
      }
    if (cap.length < 7 || cap.length > 105 || cap.some((u) => reserved.has(u))) continue;
    const fit = rectangle(scan, field, cap);
    if (!fit) {
      remainingCaps.push(cap);
      continue;
    }
    const finish = constrain(scan, fit, profiles, reserved);
    if (finish) finishes.push(finish);
  }
  // Establish complete posts first. Try a longer sweep only on unclaimed
  // ends. Nearby sampling densities can differ from the median for the part.
  for (const cap of remainingCaps) {
    scan.check();
    if (cap.some((u) => reserved.has(u))) continue;
    for (const scale of [1, 0.85, 1.22]) {
      const fit = sweptEnd(scan, field, cap, scale);
      if (!fit) continue;
      const finish = constrain(scan, fit, profiles, reserved);
      if (!finish) continue;
      finishes.push(finish);
      break;
    }
  }
  return (s: Scan) => finishes.forEach((f) => f(s));
}
