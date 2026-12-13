import type { Vec3 } from '../types';
import { enclosed } from './contour';
import { polygon } from './polygon';
import type { Profiles } from './profiles';
import { fitChannels } from './relief-channel';
import { crowns, reliefPatch, section, type ReliefPatch, type Section } from './relief-section';
import { matchLoops, projected, wallPath, type Coordinate, type Wall } from './relief-wall';
import { dist, ease, type Field, type Scan } from './scan';

/** A distinct step beyond a raised mark sometimes outlines a polygonal
 * backing plate. Only constrain it if every side fits and the plate actually
 * encloses the entire mark. Otherwise finish at the foot of the relief. */
function backing(scan: Scan, patch: ReliefPatch, foot: Section, protectedArea: Set<number>) {
  const cut = section(scan, patch, patch.depth * 1.25);
  if (!cut || cut.curves.length !== 1 || cut.area.size > 3 * foot.area.size) return;
  for (const v of foot.area) if (!cut.area.has(v) || cut.edge.has(v)) return;
  for (const v of cut.area) if (protectedArea.has(v)) return;
  const chain = cut.curves[0];
  const normal = chain.reduce((sum, v) => sum + patch.data.get(v)!.c, 0) / chain.length;
  if (normal > 0.7 || normal < 0.1) return;
  const outline = polygon(projected(patch, chain, cut.level));
  if (!outline) return;
  return { cut, chain, ...outline };
}

/** Propagate wall coordinates between the upper and lower loops. Averaging
 * XYZ directly cuts across inside bends. Average height and arc length on
 * each wall instead. Reject a sheet that connects two different loops. */
function wallInterior(
  { topology: { neighbourStart: start, neighbours: nb } }: Scan,
  coords: Map<number, Coordinate>,
  top: Section,
  foot: Section,
) {
  const queue = [...coords.keys()],
    boundary = queue.length;
  for (let j = 0; j < queue.length; j++) {
    const v = queue[j],
      a = coords.get(v)!;
    for (let k = start[v]; k < start[v + 1]; k++) {
      const u = nb[k];
      if (!foot.area.has(u) || top.area.has(u)) continue;
      const b = coords.get(u);
      if (!b) {
        coords.set(u, { ...a });
        queue.push(u);
      } else if (b.wall !== a.wall) return false;
    }
  }
  for (let t = 0; t < 24; t++) {
    for (let j = boundary; j < queue.length; j++) {
      const v = queue[j],
        r = coords.get(v)!,
        { step, n } = r.wall;
      let du = 0,
        dd = 0,
        count = 0;
      for (let k = start[v]; k < start[v + 1]; k++) {
        const b = coords.get(nb[k]);
        if (!b) continue;
        if (b.wall !== r.wall) return false;
        du += step(b.u - r.u);
        dd += b.d - r.d;
        count++;
      }
      if (!count) return false;
      r.u = (r.u + (0.81 * du) / count + n) % n;
      r.d += (0.81 * dd) / count;
    }
  }
  return true;
}

function design(scan: Scan, patch: ReliefPatch, protectedArea: Set<number>) {
  const {
    mesh: { position: p },
    step: h,
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const { depth, base, point, data } = patch;
  const mid = section(scan, patch, 0.46 * depth);
  if (!mid) return;
  const walls: Wall[] = [];
  for (const curve of mid.curves) {
    const wall = wallPath(patch, curve, mid.level);
    if (!wall) return;
    walls.push(wall);
  }
  const slope = [...mid.edge].map((v) => data.get(v)!.c).sort((a, b) => a - b);
  const tilt = slope[Math.floor(slope.length / 2)];
  if (tilt < -0.08 || tilt > 0.67) return;
  // A footprint based on height alone can bridge a shallow valley
  // between two strokes. Include distance outside the intact wall.
  const plate = section(scan, patch, 0.25 * depth);
  if (!plate) return;
  for (const r of patch.samples) {
    if (r.d < mid.level * 0.8 || r.d > depth + 4) continue;
    let best = Infinity,
      side = 0;
    for (const wall of walls) {
      const hit = wall.closest(r.x, r.y);
      if (hit.distance < best) {
        best = hit.distance;
        side = hit.side;
      }
    }
    const excess = side - (r.d - mid.level) * 0.36;
    r.t += Math.min(1.2 * Math.max(0, excess - 0.02), (r.d - 0.8 * mid.level) * 2.6);
  }
  const foot = section(scan, patch, 0.82 * depth);
  if (!foot || foot.area.size < 1.18 * plate.area.size || foot.area.size > 5 * plate.area.size)
    return;
  for (const v of plate.area) if (!foot.area.has(v) || foot.edge.has(v)) return;
  for (const v of foot.area) if (protectedArea.has(v)) return;
  const top = -0.14;
  const coords = new Map<number, Coordinate>();
  if (
    !matchLoops(patch, plate, walls, top, coords) ||
    !matchLoops(patch, foot, walls, base, coords)
  )
    return;
  const pins = new Set(coords.keys());
  if (!wallInterior(scan, coords, plate, foot)) return;
  // Restore the measured taper conservatively. The average slope includes
  // the scanner's rounding at both edges, especially on very short walls.
  const draft = Math.min(0.27, Math.max(0.06, tilt * 0.45));
  const xy = new Map<number, [number, number]>(),
    goals = new Map<number, Vec3>();
  for (const [v, { wall, u, d }] of coords) {
    const pt = wall.offset(u, (d - mid.level) * draft);
    xy.set(v, pt);
    goals.set(v, point(...pt, d));
  }
  for (const r of patch.samples) r.t = r.d;
  const border = backing(scan, patch, foot, protectedArea);
  if (border) {
    const { chain, samples } = border;
    chain.forEach((v, j) => {
      const [x, y] = samples[j];
      xy.set(v, [x, y]);
      goals.set(v, point(x, y, base));
      pins.add(v);
    });
  }
  const { edge, area } = border?.cut ?? foot;
  let surface = area;
  // A letter or raised ring can surround a piece of the supporting
  // surface. Include it only if samples inside actually follow that surface.
  if (!border && foot.curves.length > 1) {
    const complete = enclosed(scan, new Set(foot.curves[0]), patch.pole, (v) => {
      if (foot.area.has(v)) return true;
      const r = data.get(v);
      return !!r && !protectedArea.has(v) && Math.abs(r.d - depth) < 1.3 && r.c > 0.36;
    });
    if (complete && complete.size > area.size) surface = complete;
  }
  const faces = [];
  for (const v of surface) {
    if (xy.has(v)) continue;
    if (foot.area.has(v) && !plate.area.has(v)) return;
    const { x, y } = data.get(v)!;
    xy.set(v, [x, y]);
    faces.push(v);
  }
  for (let pass = 0; pass < 24; pass++) {
    for (const v of faces) {
      const count = start[v + 1] - start[v];
      let x = 0,
        y = 0;
      for (let k = start[v]; k < start[v + 1]; k++) {
        const other = xy.get(nb[k]);
        if (!other) return;
        x += other[0];
        y += other[1];
      }
      const pt = xy.get(v)!;
      pt[0] += 0.46 * (x / count - pt[0]);
      pt[1] += 0.46 * (y / count - pt[1]);
    }
  }
  for (const v of faces) goals.set(v, point(...xy.get(v)!, plate.area.has(v) ? top : base));
  for (const [v, q] of goals) if (!(dist(p, 3 * v, q, 0) < 3.95 * h)) return;
  return { edge, pins, goals, border };
}
/** Prefer a supported pair of outlines to sharpening through the centre
 * of a stroke. Keep all estimates local until the complete fit succeeds. */
export function fitRelief(
  scan: Scan,
  field: Field,
  { pin, goal }: Profiles,
  protectedArea: Set<number>,
) {
  const {
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const plans = [];
  for (const crown of crowns(scan, field)) {
    if (crown.group.some((v) => protectedArea.has(v))) continue;
    const patch = reliefPatch(scan, field, crown);
    if (!patch) continue;
    scan.check();
    const plan = design(scan, patch, protectedArea);
    if (!plan) continue;
    const { edge, pins, goals, border } = plan;
    for (const [v, q] of goals) {
      protectedArea.add(v);
      pin[v] = pins.has(v) ? 1 : 0;
      goal.set(q, v * 3);
    }
    // Release any old ridge estimates across the same bevel.
    const list = [...edge],
      seen = new Set(goals.keys());
    let left = 0;
    const halo = [];
    for (let j = 0; j < (border ? 13 : 3); j++) {
      const end = list.length;
      for (let k = left; k < end; k++) {
        const v = list[k];
        for (let i = start[v]; i < start[v + 1]; i++) {
          const u = nb[i];
          if (seen.has(u) || protectedArea.has(u)) continue;
          seen.add(u);
          list.push(u);
          if (j < 5) pin[u] = 0;
          if (border) halo.push({ v: u, weight: ease((10 - j) / 10) });
        }
      }
      left = end;
    }
    plans.push({ goals, halo, border, patch, pin, protectedArea });
  }
  return plans;
}

export function finishRelief(scan: Scan, plans: ReturnType<typeof fitRelief>) {
  const {
    mesh: { position: p },
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  for (const { goals, halo, border, patch, pin, protectedArea } of plans) {
    for (const [v, q] of goals) p.set(q, v * 3);
    if (!border) continue;
    // Fade the spacing adjustment over the whole bevel. A hard stop
    // after a fixed number of rings leaves teeth in the concave bend.
    const band = halo.filter(({ v }) => !protectedArea.has(v));
    for (let t = 0; t < 6; t++) {
      for (const { v, weight } of band) {
        if (!weight || pin[v] > 0.25) continue;
        for (let i = 0; i < 3; i++) {
          let x = 0;
          for (let j = start[v]; j < start[v + 1]; j++) x += p[3 * nb[j] + i];
          p[3 * v + i] += weight * 0.52 * (x / (start[v + 1] - start[v]) - p[3 * v + i]);
        }
      }
    }
    fitChannels(scan, patch, border.corners, border.cut.edge, band, pin);
  }
}
