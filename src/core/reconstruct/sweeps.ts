import { fitCircle, onCircle } from '../refine-polyline';
import type { Vec3 } from '../types';
import type { Forms } from './forms';
import { solveFit } from './quadratic';
import { along, at, dist, dot, ease, type Field, type Scan } from './scan';
import { tubeRuns, type Station } from './tube-runs';

/** Smooth centres across several sections before constructing the cubic
 * segments. A local cubic follows a changing bend without shrinking a
 * circular path as an average of neighbouring positions would. */
function spline(path: Station[]) {
  const n = path.length;
  const points = path.map((q, j) => {
    const lo = Math.max(0, Math.min(j - 6, n - 13));
    const window = path.slice(lo, lo + 13);
    const rows = window.map((_, k) => {
      const s = (lo + k - j) / 6;
      return [1, s, s * s, s * s * s];
    });
    const weights = window.map(
      (item, k) => 1 / (1 + 0.2 * ((lo + k - j) / 6) ** 4 + (item.rms / 0.4) ** 2),
    );
    return q.centre.map(
      (x, k) =>
        solveFit(
          rows,
          window.map(({ centre }) => centre[k]),
          weights,
        )?.[0] ?? x,
    );
  });
  const tangents = points.map((p, j) => {
    const lo = Math.max(0, j - 1),
      hi = Math.min(n - 1, j + 1);
    return p.map((_, k) => (points[hi][k] - points[lo][k]) / (hi - lo));
  });
  // Minimise distance to the curve. Starting from the assigned station
  // keeps two nearby branches of a bend separate.
  return (p: Float64Array, i: number, s: number, normal: Vec3) => {
    let distance = 0;
    for (let pass = 0; pass < 6; pass++) {
      const j = Math.min(Math.floor(s), n - 2),
        t = s - j;
      const a = points[j],
        b = points[j + 1],
        c = tangents[j],
        e = tangents[j + 1];
      let length = 0,
        dp = 0,
        dd = 0;
      for (let k = 0; k < 3; k++) {
        const u = 3 * (b[k] - a[k]) - 2 * c[k] - e[k],
          v = 2 * (a[k] - b[k]) + c[k] + e[k];
        const delta = p[i + k] - a[k] - t * (c[k] + t * (u + t * v));
        normal[k] = delta;
        const speed = c[k] + t * (2 * u + 3 * v * t);
        dp += delta * speed;
        dd += speed * speed - delta * (2 * u + 6 * v * t);
        length += delta * delta;
      }
      distance = Math.sqrt(length);
      const advance = dp / Math.max(1e-12, dd);
      if (Math.abs(advance) < 0.00001 || pass === 5) break;
      s = Math.max(0, Math.min(n - 1, s + Math.max(-1, Math.min(1, advance))));
    }
    for (let k = 0; k < 3; k++) normal[k] /= distance || 1;
    return { s, distance };
  };
}

function centreline(path: Station[], step: number, h: number, closed: boolean) {
  const circle = fitCircle(path.flatMap((q) => q.centre));
  if (
    circle &&
    circle.rms < 0.14 * h &&
    circle.radius > 1.5 * path[0].radius &&
    path.every(({ centre }) => dist(centre, 0, onCircle(circle, centre), 0) < 0.42 * h)
  ) {
    return (p: Float64Array, i: number, index: number, normal: Vec3) => {
      const { centre, axis } = path[index];
      const s = index + along(p, i, centre, 0, axis, 0) / step;
      const origin = onCircle(circle, at(p, i));
      const distance = dist(p, i, origin, 0);
      for (let k = 0; k < 3; k++) normal[k] = (p[i + k] - origin[k]) / (distance || 1);
      return { s, distance };
    };
  }
  if (!closed) return spline(path);
  // Look through the join in both directions when smoothing a closed bend.
  const periodic = spline([...path.slice(-7), ...path, ...path.slice(0, 7)]);
  return (p: Float64Array, i: number, index: number, normal: Vec3) => {
    const { s, distance } = periodic(p, i, index + 7, normal);
    return { s: s - 7, distance };
  };
}

/** Replace competing short cylinders with a single swept circle.
 * Keep a fade at both ends and around deep marks, and use the original
 * normals and offsets to tell a shallow scan seam from a recess. */
export function fitSweeps(scan: Scan, field: Field, forms: Forms) {
  const {
    mesh: { position: p },
    step: h,
    topology: { neighbourStart: start, neighbours: nb },
  } = scan;
  const normal: Vec3 = [0, 0, 0];
  const vertices = new Set<number>();
  const patches: {
    locate: ReturnType<typeof centreline>;
    radius: number;
    samples: { v: number; s: number; weight: number; keep: number }[];
  }[] = [];
  for (const { path, radius, step, closed } of tubeRuns(scan, field, forms.forms)) {
    if (path[Math.floor(path.length / 2)].vertices.some((v) => vertices.has(v))) continue;
    const locate = centreline(path, step, h, closed);
    const band = new Map<number, { distance: number; index: number; depth: number }>();
    path.forEach(({ vertices: ring, centre }, index) => {
      for (const v of ring) {
        if (vertices.has(v)) continue;
        const distance = dist(p, 3 * v, centre, 0);
        if (distance < (band.get(v)?.distance ?? Infinity))
          band.set(v, { distance, index, depth: 0 });
      }
    });
    const samples = [];
    const fitted = forms.scan.mesh.position;
    for (const [v, { index, depth }] of band) {
      if (!(samples.length % 4096)) scan.check();
      const i = v * 3,
        { s, distance } = locate(p, i, index, normal);
      const cosine = dot(field.ns, i, normal, 0);
      const error = Math.abs(distance - radius) / h;
      if (error > Math.min((radius * 0.55) / h, 7) || cosine < 0.18) continue;
      const end = closed ? 1 : ease((Math.min(s, path.length - 1 - s) * step) / (8 * h));
      const weight = end * ease((2.2 - error) / 1.06) * ease((cosine - 0.78) / 0.16);
      const keep = end * ease((error - 1.2) / 1.8);
      if (weight > 0 || keep > 0) {
        const replace = Math.max(keep, weight);
        forms.weight[v] *= 1 - replace;
        for (let k = 0; k < 3; k++)
          fitted[i + k] +=
            replace * (p[i + k] - fitted[i + k]) + weight * (radius - distance) * normal[k];
        if (weight > 0.5) vertices.add(v);
        samples.push({ v, s: index, weight, keep });
      }
      if (depth >= 5 || (!closed && (s < 1 || s > path.length - 2))) continue;
      for (let k = start[v]; k < start[v + 1]; k++) {
        const u = nb[k];
        if (!vertices.has(u) && !band.has(u))
          band.set(u, {
            distance: Infinity,
            index: Math.max(0, Math.min(path.length - 1, Math.round(s))),
            depth: depth + 1,
          });
      }
    }
    patches.push({ locate, radius, samples });
  }
  function finish(result: Scan, detail: number) {
    const q = result.mesh.position;
    for (const { locate, radius, samples } of patches) {
      scan.check();
      for (const { v, s, weight, keep } of samples) {
        const i = v * 3;
        if (weight) {
          const { distance } = locate(q, i, s, normal);
          for (let k = 0; k < 3; k++) q[i + k] += weight * (radius - distance) * normal[k];
        }
        if (keep)
          for (let k = 0; k < 3; k++) q[i + k] += 0.9 * detail * keep * (p[i + k] - q[i + k]);
      }
    }
  }
  return { vertices, finish };
}
