import { flareArcs, type FlareArc } from './flare-arcs';
import { frame, type Frame } from './radial';
import type { Profiles } from './profiles';
import { projectCurve, traceArc } from './rims';
import { at, cross, dot, ease, type Field, type Scan } from './scan';
import type { Seat } from './seats';

function flank(radius: number, lower: FlareArc | undefined, upper: FlareArc) {
  return (x: number, y: number) => {
    const { r, z } = lower?.atBearing(x, y) ?? { r: radius, z: 0 };
    const end = upper.atBearing(x, y);
    const dr = end.r - r,
      dz = end.z - z,
      length = Math.hypot(dr, dz);
    return { r, z, dr: dr / (length || 1), dz: dz / (length || 1), length };
  };
}

interface Flare {
  axes: Frame;
  edge: ReturnType<typeof flank>;
  inside: number[];
  weight: Map<number, number>;
  path: number[];
}

/** Connect two supported edges by a ruled surface. Require measured slopes
 * and offsets to agree and a connected strip of triangles between the two
 * paths. This also keeps a partial bevel from spreading to the other side. */
export function fitFlares(
  scan: Scan,
  field: Field,
  seats: Seat[],
  profiles: Profiles,
  reserved: Set<number>,
) {
  const {
    mesh: { position: p },
    step: h,
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const layers: Flare[] = [];
  for (const seat of seats) {
    const axes = frame(seat);
    const data = flareArcs(scan, seat, field, profiles, axes);
    if (!data) continue;
    const { arcs, samples, ring } = data;
    let base = ring.chain;
    for (let j = 0; j < arcs.length; j++) {
      const hi = arcs[j],
        lo = arcs[j - 1],
        normal = cross(hi.fit.u, hi.fit.v);
      const path =
        hi.loop ??
        traceArc(scan, hi.fit, normal, Math.sign(dot(normal, 0, seat.axis, 0)), -1, hi.vertices);
      if (!path || path.some((v) => reserved.has(v))) break;
      const blocked = new Set([...base, ...path]);
      const edge = flank(ring.radius, lo, hi);
      const weight = new Map<number, number>();
      let total = 0,
        agree = 0;
      for (const { v, x, y, z, r, nr, nz } of samples) {
        const span = Math.min(hi.coverage(x, y), lo?.coverage(x, y) ?? Math.PI);
        if (span < 0 || blocked.has(v) || reserved.has(v)) continue;
        const { r: r0, z: z0, dr, dz, length } = edge(x, y);
        if (length < 3 * h || dr < 0) continue;
        const t = (r - r0) * dr + (z - z0) * dz,
          error = Math.abs((r - r0) * dz - (z - z0) * dr);
        if (t < -h * 1.5 || t > length + h * 1.5 || error > 3.1 * h) continue;
        if (t > h && t < length - h) {
          total++;
          if (error < 1.1 * h && nz * dr - nr * dz > 0.64) agree++;
        }
        weight.set(v, ease((span * ring.radius) / (h * 6)));
      }
      if (total < 60 || agree < 0.65 * total) break;
      const inside: number[] = [],
        used = new Set(base);
      for (const v of used)
        for (let k = start[v]; k < start[v + 1]; k++) {
          const u = nb[k];
          if (!used.has(u) && weight.has(u)) {
            used.add(u);
            inside.push(u);
          }
        }
      let reached = 0;
      for (const v of path)
        for (let k = start[v]; k < start[v + 1]; k++) {
          if (used.has(nb[k])) {
            reached++;
            break;
          }
        }
      if (inside.length < 60 || reached < 0.6 * path.length) break;
      for (const v of inside) profiles.pin[v] *= 1 - weight.get(v)!;
      for (const v of path)
        for (let k = start[v]; k < start[v + 1]; k++) {
          const u = nb[k];
          if (!blocked.has(u) && !reserved.has(u)) profiles.pin[u] = 0;
        }
      projectCurve(p, h, profiles, reserved, hi.fit, path, hi.loop ? 'closed' : 'blend');
      for (const v of inside) reserved.add(v);
      layers.push({ axes, edge, inside, weight, path });
      base = path;
    }
  }
  return layers;
}

/** Relax spacing within the measured strip, then put each vertex on its
 * own straight generator. Neither boundary has to be coaxial with the cup. */
export function finishFlares(result: Scan, layers: Flare[], { goal, pin }: Profiles) {
  const {
    mesh: { position: p },
    step: h,
    topology: { neighbourStart: start, neighbours: nb },
  } = result;
  // A neighbouring fitted form can move an already measured lip during
  // fairing. Reattach the boundary before settling the strip between lips.
  for (const { path } of layers)
    for (const v of path) {
      const w = ease((pin[v] - 0.25) / 0.6);
      for (let j = 3 * v; j < 3 * v + 3; j++) p[j] += w * (goal[j] - p[j]);
    }
  for (const {
    inside,
    weight,
    edge,
    axes: { polar, a, b, axis },
  } of layers) {
    const before = inside.map((v) => at(p, 3 * v));
    for (let t = 0; t < 18; t++)
      for (const v of inside) {
        const i = v * 3,
          d = start[v + 1] - start[v];
        for (let k = 0; k < 3; k++) {
          let sum = 0;
          for (let j = start[v]; j < start[v + 1]; j++) sum += p[3 * nb[j] + k];
          p[i + k] += 0.46 * (sum / d - p[i + k]);
        }
        const { x, y, r, z } = polar(p, i);
        const { r: r0, z: z0, dr, dz, length } = edge(x, y);
        if (length < h) continue;
        const f = Math.max(0.1 * h, Math.min(length - 0.1 * h, (r - r0) * dr + (z - z0) * dz));
        for (let k = 0; k < 3; k++)
          p[i + k] += (f * dr + r0 - r) * (x * a[k] + y * b[k]) + (f * dz + z0 - z) * axis[k];
      }
    inside.forEach((v, j) => {
      const w = weight.get(v)!;
      for (let k = 0; k < 3; k++) p[v * 3 + k] = before[j][k] + w * (p[v * 3 + k] - before[j][k]);
    });
  }
}
