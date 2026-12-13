import type { Vec3 } from '../types';
import { measureDome, type Dome } from './dome-fit';
import type { Forms } from './forms';
import type { Profiles } from './profiles';
import { at, dist, ease, type Field, type Scan } from './scan';

// Classify faces, then intersect all labels incident to a vertex. A corner
// belongs to three surfaces. Solving each independently leaves gaps or steps.
const crown = 1,
  dome = 2,
  ledge = 4,
  firstWall = 8;
interface Constraint {
  bits: number;
  gain: number;
  next: Vec3;
}
interface Spherical {
  az: number;
  r: number;
  z: number;
  theta: number;
  rho: number;
}

function coordinates(
  { axes: { a, b, axis, polar }, centre, height, radius, inner, outer, top, lugs }: Dome,
  h: number,
) {
  const end = Math.acos(height / top),
    start = Math.acos(height / radius);
  function read(p: Float64Array | Vec3, i: number): Spherical {
    const q = polar(p, i),
      z = q.z + height;
    return {
      az: Math.atan2(q.x, q.y),
      r: q.r,
      z,
      theta: Math.atan2(q.r, z),
      rho: Math.hypot(q.r, z),
    };
  }
  function classify({ az, r, z, rho, theta }: Spherical) {
    if (r - outer > 0.7 * (z - height)) return crown;
    for (let j = 0; j < lugs.length; j++) {
      const lug = lugs[j],
        delta = az - lug.bearing,
        phi = Math.atan2(Math.sin(delta), Math.cos(delta));
      if (Math.abs(phi) > 0.94 || theta < lug.start - 0.25) continue;
      const wall = [
        (theta - lug.start) * rho,
        (phi - lug.left(theta)) * r,
        (lug.right(theta) - phi) * r,
      ];
      const d = Math.min(...wall),
        base = Math.min(rho - radius, z - height);
      if (d < -base * 0.69) continue;
      if (d > (top - rho) * 0.69 && base > (top - rho) * 0.63) return crown;
      return firstWall << (3 * j + wall.indexOf(d));
    }
    return r - inner > 0.68 * (z - height) ? ledge : dome;
  }
  function project({ theta, az, rho, r }: Spherical, bits: number): Vec3 {
    if (bits & crown) rho = top;
    else if (bits & dome) rho = radius;
    else rho = Math.max(radius + 0.09 * h, Math.min(top - 0.09 * h, rho));
    if (bits & ledge) {
      if (bits & dome) theta = start;
      else if (bits & crown) theta = end;
      else {
        r = Math.max(inner + 0.1 * h, Math.min(outer - 0.1 * h, r));
        rho = Math.hypot(r, height);
        theta = Math.atan2(r, height);
      }
    }
    for (let j = 0; j < lugs.length; j++) {
      const lug = lugs[j],
        mask = firstWall << (3 * j);
      if (bits & mask) theta = lug.start;
      if (bits & (mask << 1)) az = lug.bearing + lug.left(theta);
      else if (bits & (mask << 2)) az = lug.bearing + lug.right(theta);
    }
    const x = rho * Math.sin(theta) * Math.sin(az),
      y = rho * Math.sin(theta) * Math.cos(az),
      z = rho * Math.cos(theta);
    return centre.map((v, k) => v + a[k] * x + b[k] * y + axis[k] * z) as Vec3;
  }
  return { read, classify, project, end };
}

function labelFaces(scan: Scan, fit: Dome, chart: ReturnType<typeof coordinates>) {
  const {
    mesh: { position: p },
    step: h,
    index,
    opposite,
    topology: { triangleStart: ts, trianglesOf: tt },
  } = scan;
  const { points, outer } = fit;
  const label = new Map<number, number>();
  for (const [v, pt] of points) {
    if (pt.r > outer + 10 * h || pt.z < -12 * h) continue;
    for (let i = ts[v]; i < ts[v + 1]; i++) {
      const t = tt[i];
      if (label.has(t)) continue;
      const u = index[3 * t],
        y = index[3 * t + 1],
        w = index[3 * t + 2];
      if (!points.has(u) || !points.has(y) || !points.has(w)) continue;
      const mid = [0, 1, 2].map((k) => (p[3 * u + k] + p[3 * y + k] + p[3 * w + k]) / 3) as Vec3;
      label.set(t, chart.classify(chart.read(mid, 0)));
    }
  }
  // Resolve one-face teeth before snapping. Otherwise all three vertices of
  // a triangle can land on the same edge.
  const near = (e: number) => label.get(Math.floor(opposite[e] / 3));
  for (let pass = 0; pass < 6; pass++)
    for (const t of label.keys()) {
      const a = near(3 * t),
        b = near(3 * t + 1),
        c = near(3 * t + 2);
      if (a && (a === b || a === c)) label.set(t, a);
      else if (b && b === c) label.set(t, b);
    }
  return label;
}

function constrain(scan: Scan, fit: Dome, { pin, goal }: Profiles, reserved: Set<number>) {
  const {
    mesh: { position: p },
    step: h,
    topology: { neighbours: nb, neighbourStart: start, triangleStart: ts, trianglesOf: tt },
  } = scan;
  const chart = coordinates(fit, h),
    { read, project, end } = chart;
  const { points, outer, radius, top } = fit;
  const label = labelFaces(scan, fit, chart);
  const constraints = new Map<number, Constraint>();
  for (const v of points.keys()) {
    if (reserved.has(v)) continue;
    let bits = 0;
    for (let j = ts[v]; j < ts[v + 1]; j++) bits |= label.get(tt[j]) ?? 0;
    if (!bits || (bits & crown && bits & dome)) continue;
    const q = read(p, 3 * v),
      { rho, theta, r } = q;
    let gain = ease((outer + 4.4 * h - r) / (3.7 * h)) * ease((end + 0.4 - theta) / 0.16);
    if (bits === crown)
      gain = ease((end + 0.57 - theta) / 0.32) * ease((outer + 10 * h - r) / (3 * h));
    if (bits === dome) gain *= ease((2.85 - (rho - radius) / h) / 2);
    if (!gain) continue;
    const next = project(q, bits);
    if (bits !== crown) gain *= ease((5 - dist(next, 0, p, 3 * v) / h) / 1.21);
    if (gain > 0.00001) constraints.set(v, { bits, gain, next });
  }
  const distance = new Map<number, number>();
  for (const [v, { bits, gain, next }] of constraints) {
    if (gain >= 0.05) {
      const edge = (bits & (bits - 1)) !== 0;
      if (edge) for (let k = 0; k < 3; k++) goal[v * 3 + k] += gain * (next[k] - goal[v * 3 + k]);
      pin[v] += gain * (Number(edge) - pin[v]);
      reserved.add(v);
    }
    if (bits === crown)
      for (let k = start[v]; k < start[v + 1]; k++) if (!constraints.has(nb[k])) distance.set(v, 1);
  }
  for (const [v, d] of distance) {
    if (d >= 8) break;
    for (let k = start[v]; k < start[v + 1]; k++)
      if (constraints.get(nb[k])?.bits === crown && !distance.has(nb[k]))
        distance.set(nb[k], d + 1);
  }
  for (const [v, d] of distance) constraints.get(v)!.gain *= ease(d / 8);
  // Settle the vertex spacing on the measured surfaces. The outer flank
  // blends into its support beyond the ledge, away from the tab corners.
  return (result: Scan) => {
    const p = result.mesh.position,
      before = new Map<number, Vec3>();
    for (const [v, { bits, gain }] of constraints)
      if (bits !== crown && gain < 1) before.set(v, at(p, 3 * v));
    for (let round = 0; round < 52; round++) {
      if (!(round % 8)) result.check();
      for (const [v, { bits, gain }] of constraints) {
        const i = 3 * v,
          d = start[v + 1] - start[v];
        for (let k = 0; k < 3; k++) {
          let sum = 0;
          for (let j = start[v]; j < start[v + 1]; j++) sum += p[nb[j] * 3 + k];
          p[i + k] += (sum / d - p[i + k]) * 0.54 * (bits === crown ? gain : 1);
        }
        const q = read(p, i);
        const amount =
          bits === crown
            ? ease((end + 0.03 - q.theta) / 0.07) * ease((4 - (q.rho - top) / h) / 2.2) * gain
            : 1;
        if (!amount) continue;
        const next = project(q, bits);
        for (let k = 0; k < 3; k++) p[i + k] += amount * (next[k] - p[i + k]);
      }
    }
    for (const [v, old] of before) {
      const { gain } = constraints.get(v)!;
      for (let k = 0; k < 3; k++) p[v * 3 + k] = old[k] + gain * (p[v * 3 + k] - old[k]);
    }
  };
}

export function fitDomes(
  scan: Scan,
  field: Field,
  forms: Forms,
  profiles: Profiles,
  reserved: Set<number>,
) {
  const finish = [] as Array<(result: Scan) => void>;
  for (const { shape, alignment, support, vertices } of forms.forms) {
    if (
      shape.kind !== 'sphere' ||
      shape.radius < scan.step * 9 ||
      alignment < 0.42 ||
      alignment > 0.826 ||
      support < 0.58
    )
      continue;
    scan.check();
    const fit = measureDome(scan, field, vertices, shape.center, shape.radius);
    if (fit) finish.push(constrain(scan, fit, profiles, reserved));
  }
  return (result: Scan) => finish.forEach((f) => f(result));
}
