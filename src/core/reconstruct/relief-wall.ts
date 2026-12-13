import { fitCircle, onCircle, pointAt, stations } from '../refine-polyline';
import type { Vec3 } from '../types';
import type { ReliefPatch, Section } from './relief-section';
import { unit } from './scan';

/** Move the discrete cut to the measured depth in the tangent plane
 * of each wall sample. The mesh is irregular even on a straight wall. */
export function projected({ data }: ReliefPatch, chain: number[], level: number) {
  return chain.map((v) => {
    const { x, y, nx, ny, c, d } = data.get(v)!;
    const scale = ((level - d) * c) / Math.max(0.25, nx * nx + ny * ny);
    return [x + nx * scale, y + ny * scale, 0] as Vec3;
  });
}

/** One continuous outline at the middle of the wall, where the samples
 * have the least rounding. The two edges follow offsets of the same
 * outline, even where a scan step obscures one of them. */
export function wallPath(patch: ReliefPatch, chain: number[], level: number) {
  const points = projected(patch, chain, level).flat();
  const circle = fitCircle(points);
  const s = stations(points, true),
    length = s[s.length - 1],
    n = Math.ceil(2 * length);
  if (n < 16 || n > 4 * chain.length) return;
  const samples: Vec3[] = [];
  for (let j = 0; j < n; j++) {
    if (circle && circle.rms < 0.48 && circle.radius > 2) {
      samples.push(onCircle(circle, pointAt(points, s, (j * length) / n, true)));
      continue;
    }
    // Resample in arc length, so denser pieces of a bend have no extra weight.
    let x = 0,
      y = 0,
      weight = 0;
    for (let k = -7; k <= 7; k++) {
      const w = (1 - (k / 7) ** 2) ** 3;
      const p = pointAt(points, s, ((j + k) * length) / n, true);
      x += p[0] * w;
      y += p[1] * w;
      weight += w;
    }
    samples.push([x / weight, y / weight, 0]);
  }
  const at = (i: number) => samples[(i + n) % n];
  // Use the observed normals for the orientation. An inner loop, and
  // a mesh mirrored in the scene, need no special cases.
  let vote = 0;
  for (let j = 0; j < chain.length; j++) {
    const i = Math.round((s[j] * n) / length),
      a = at(i - 1),
      b = at(i + 1),
      q = patch.data.get(chain[j])!;
    vote += (b[1] - a[1]) * q.nx - (b[0] - a[0]) * q.ny;
  }
  if (Math.abs(vote) < 0.41 * chain.length) return;
  const sign = Math.sign(vote);
  const normals = samples.map((_, i) => {
    const a = at(i - 1),
      b = at(i + 1);
    return unit([sign * (b[1] - a[1]), sign * (a[0] - b[0]), 0]);
  });
  function closest(x: number, y: number) {
    let distance = Infinity,
      index = 0;
    for (let j = 0; j < n; j++) {
      const d = (x - samples[j][0]) ** 2 + (y - samples[j][1]) ** 2;
      if (d < distance) {
        distance = d;
        index = j;
      }
    }
    const p = samples[index],
      normal = normals[index];
    return { index, distance, side: (x - p[0]) * normal[0] + (y - p[1]) * normal[1] };
  }
  function offset(u: number, d: number): [number, number] {
    const i = Math.floor(u),
      a = at(i),
      b = at(i + 1),
      f = u - i;
    const na = normals[i],
      nb = normals[(i + 1) % n];
    const value = (k: number) => (a[k] + na[k] * d) * (1 - f) + (b[k] + nb[k] * d) * f;
    return [value(0), value(1)];
  }
  // Difference measured on a closed loop.
  const step = (delta: number) => delta - n * Math.round(delta / n);
  return { closest, offset, step, n };
}
export type Wall = NonNullable<ReturnType<typeof wallPath>>;
export interface Coordinate {
  wall: Wall;
  u: number;
  d: number;
}

/** Match loops by proximity, checking they follow a single lap before
 * spreading their vertices out along the curve. Two similar-sized holes
 * can change order as the section moves up the wall. */
export function matchLoops(
  patch: ReliefPatch,
  cut: Section,
  walls: Wall[],
  d: number,
  coords: Map<number, Coordinate>,
) {
  if (cut.curves.length !== walls.length) return false;
  const available = new Set(walls);
  for (const chain of cut.curves) {
    const { x, y } = patch.data.get(chain[0])!;
    const wall = [...available].sort(
      (a, b) => a.closest(x, y).distance - b.closest(x, y).distance,
    )[0];
    available.delete(wall);
    const { step, n } = wall;
    let params = chain.map((v) => {
      const r = patch.data.get(v)!;
      return wall.closest(r.x, r.y).index;
    });
    let turn = 0;
    for (let j = 0; j < params.length; j++) {
      const jump = step(params[(j + 1) % params.length] - params[j]);
      if (Math.abs(jump) > 13) return false;
      turn += jump;
    }
    if (turn !== n) return false;
    for (let pass = 0; pass < 5; pass++) {
      params = params.map((u, j) => {
        const a = params[(j + params.length - 1) % params.length],
          b = params[(j + 1) % params.length];
        return (u + 0.3 * (step(a - u) + step(b - u)) + n) % n;
      });
    }
    chain.forEach((v, j) => coords.set(v, { wall, u: params[j], d }));
  }
  return true;
}
