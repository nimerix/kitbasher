import { Matrix4 } from 'three';
import { solveEdge } from '../../src/core/refine-edge';
import { buildRefineModel, refineModelInput } from '../../src/core/refine-model';
import { describe, expect, it } from 'vitest';
import {
  type EdgeCurve,
  closestOnCurve,
  curveProjector,
  curveTangent,
  drawnCurve,
  fitCurve,
  joinCurves,
  tangentSampler,
} from '../../src/core/refine-curve';
import {
  cornersOf,
  fineMeshSpline,
  fineMeshSplinePoints,
  largestGap,
  maxDistance,
  nearestRectangleCorner,
  noisyArc,
  noisyLine,
  noisyWave,
  rectangleSides,
  rms,
  waveDistance,
} from '../helpers/refine';

/** An open curve through the given points, as it is, with its lengths. */
function curveThrough(points: number[]): EdgeCurve {
  const count = points.length / 3;
  const lengths = new Float64Array(count);
  for (let i = 1; i < count; i++)
    lengths[i] =
      lengths[i - 1] +
      Math.hypot(
        points[i * 3] - points[i * 3 - 3],
        points[i * 3 + 1] - points[i * 3 - 2],
        points[i * 3 + 2] - points[i * 3 - 1],
      );
  return {
    points: Float64Array.from(points),
    lengths,
    corner: new Uint8Array(count),
    closed: false,
  };
}

/** Exact samples 0.05 apart on the circle of `radius` in the XZ plane, from angle `from` to `to`. */
function arcSamples(radius: number, from: number, to: number) {
  const count = Math.ceil((radius * Math.abs(to - from)) / 0.05);
  const points: number[] = [];
  for (let i = 0; i <= count; i++) {
    const angle = from + ((to - from) * i) / count;
    points.push(radius * Math.cos(angle), 0, radius * Math.sin(angle));
  }
  return Float64Array.from(points);
}

/** Distance from a point to the infinite line through two points. */
function lineDistance(p: ArrayLike<number>, a: ArrayLike<number>, b: ArrayLike<number>) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const w = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  const f = (w[0] * d[0] + w[1] * d[1] + w[2] * d[2]) / dd;
  return Math.hypot(w[0] - d[0] * f, w[1] - d[1] * f, w[2] - d[2] * f);
}

/** Distance from a point to the segment between two points. */
function segmentDistance(p: ArrayLike<number>, a: ArrayLike<number>, b: ArrayLike<number>) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const w = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  const f = Math.min(1, Math.max(0, (w[0] * d[0] + w[1] * d[1] + w[2] * d[2]) / dd));
  return Math.hypot(w[0] - d[0] * f, w[1] - d[1] * f, w[2] - d[2] * f);
}

/** Length of a curve including its closing span. */
function totalLength(curve: EdgeCurve) {
  const count = curve.lengths.length,
    p = curve.points;
  const closing = curve.closed
    ? Math.hypot(p[0] - p[count * 3 - 3], p[1] - p[count * 3 - 2], p[2] - p[count * 3 - 1])
    : 0;
  return curve.lengths[count - 1] + closing;
}

describe('refine curves', () => {
  it('reuses segment tangents without smoothing across sharp joints or open ends', () => {
    for (const closed of [true, false]) {
      const curve = curveThrough([0, 0, 0, 1, 2, 3, 2, 2, 4, 5, 2, 1, 4, 3, 0]);
      curve.closed = closed;
      curve.corner[2] = 1;
      const sample = tangentSampler(curve);
      const at = new Float64Array(3),
        expected = new Float64Array(3);
      for (const s of [...curve.lengths, -2, 4.1, 3, 2.7, 111, ...curve.lengths].reverse()) {
        curveTangent(curve, s, expected);
        sample(s, at);
        expect(at).toEqual(expected);
      }
    }
  });

  it('fits a straight line through noisy samples', () => {
    const c = fitCurve('line', noisyLine([0, 0, 0], [10, 0, 0], 0.02), 2, 0.05);
    expect(maxDistance(c.points, (_x, y, z) => Math.hypot(y, z))).toBeLessThan(0.005);
    expect(c.lengths[c.lengths.length - 1]).toBeCloseTo(10, 1);
    expect(largestGap(c)).toBeLessThanOrEqual(0.05 * (1 + 1e-4));
  });

  it('fits an arc and a full circle', () => {
    const quarter = fitCurve('arc', noisyArc(5, 0, Math.PI / 2, 0.02), 3, 0.05);
    expect(
      maxDistance(quarter.points, (x, y, z) => Math.abs(Math.hypot(x, z) - 5) + Math.abs(y)),
    ).toBeLessThan(0.01);
    expect(quarter.closed).toBe(false);
    const end = quarter.points.length - 3;
    expect(Math.hypot(quarter.points[0] - 5, quarter.points[2])).toBeLessThan(0.01);
    expect(Math.hypot(quarter.points[end], quarter.points[end + 2] - 5)).toBeLessThan(0.01);
    expect(quarter.lengths[quarter.lengths.length - 1]).toBeCloseTo((5 * Math.PI) / 2, 1);
    const full = fitCurve('arc', noisyArc(5, 0, Math.PI * 2, 0.02), 3, 0.05);
    expect(full.closed).toBe(true);
    expect(largestGap(full)).toBeLessThanOrEqual(0.05 * (1 + 1e-4));
  });

  it('fits far from the origin', () => {
    const samples = noisyArc(5, 0, Math.PI / 2, 0.02).map((v, i) => v + [200, -150, 300][i % 3]);
    const quarter = fitCurve('arc', samples, 3, 0.05);
    expect(
      maxDistance(
        quarter.points,
        (x, y, z) => Math.abs(Math.hypot(x - 200, z - 300) - 5) + Math.abs(y + 150),
      ),
    ).toBeLessThan(0.01);
  });

  it('gives a spline more freedom with more controls', () => {
    const wave = noisyWave(0.02);
    expect(rms(fitCurve('spline', wave, 12, 0.05), waveDistance)).toBeLessThan(
      rms(fitCurve('spline', wave, 4, 0.05), waveDistance),
    );
    expect(rms(fitCurve('spline', wave, 12, 0.05), waveDistance)).toBeLessThan(0.02);
  });

  it('joins four lines into a closed rectangle with exact corners', () => {
    const sides = rectangleSides(4, 3, 0.02).map((s) => fitCurve('line', s, 2, 0.05));
    const loop = joinCurves(
      sides,
      ['line', 'line', 'line', 'line'],
      ['sharp', 'sharp', 'sharp', 'sharp'],
      true,
      0.05,
    );
    expect(loop.closed).toBe(true);
    expect(cornersOf(loop)).toHaveLength(4);
    for (const c of cornersOf(loop)) expect(nearestRectangleCorner(c, 4, 3)).toBeLessThan(0.01);
    expect(largestGap(loop)).toBeLessThanOrEqual(0.05 * (1 + 1e-4));
  });

  it('joins a line to an arc smoothly without a corner', () => {
    // A slot end: a line along z = 1, a half circle of radius 1 through (1, 0, 0), a line back
    // along z = -1. Each piece stops short of the tangent points.
    const curves = [
      fitCurve('line', noisyLine([-5, 0, 1], [-0.3, 0, 1], 0.02), 2, 0.05),
      fitCurve('arc', noisyArc(1, Math.PI / 2 - 0.3, -Math.PI / 2 + 0.3, 0.02), 3, 0.05),
      fitCurve('line', noisyLine([-0.3, 0, -1], [-5, 0, -1], 0.02), 2, 0.05),
    ];
    const slot = joinCurves(curves, ['line', 'arc', 'line'], ['smooth', 'smooth'], false, 0.05);
    expect(slot.closed).toBe(false);
    expect(slot.corner.every((sharp) => sharp === 0)).toBe(true);
    expect(largestGap(slot)).toBeLessThanOrEqual(0.05 * (1 + 1e-4));
    const slotDistance = (x: number, y: number, z: number) =>
      (x <= 0 ? Math.min(Math.abs(z - 1), Math.abs(z + 1)) : Math.abs(Math.hypot(x, z) - 1)) +
      Math.abs(y);
    expect(maxDistance(slot.points, slotDistance)).toBeLessThan(0.01);
  });

  it('finds the closest point and station', () => {
    const c = fitCurve('line', noisyLine([0, 0, 0], [10, 0, 0], 0.02), 2, 0.05);
    const out = new Float32Array(3);
    expect(closestOnCurve(c, 3, 1, 0, out)).toBeCloseTo(3, 1);
    expect(Math.hypot(out[0] - 3, out[1], out[2])).toBeLessThan(0.01);
  });

  it('finds the closest point on the closing span of a closed curve', () => {
    const full = fitCurve('arc', noisyArc(5, 0, Math.PI * 2, 0), 3, 0.05);
    const count = full.lengths.length;
    const last = full.points.subarray(count * 3 - 3);
    const [mx, my, mz] = [0, 1, 2].map((axis) => (last[axis] + full.points[axis]) / 2);
    const out = new Float32Array(3);
    const station = closestOnCurve(full, mx * 1.1, my, mz * 1.1, out);
    expect(station).toBeGreaterThan(full.lengths[count - 1]);
    expect(station).toBeLessThan(totalLength(full));
    expect(Math.hypot(out[0] - mx, out[1] - my, out[2] - mz)).toBeLessThan(1e-4);
  });

  it('gives tangents along the curve and wraps stations on a closed curve', () => {
    const full = fitCurve('arc', noisyArc(5, 0, Math.PI * 2, 0), 3, 0.05);
    const out = new Float32Array(3);
    const wrapped = new Float32Array(3);
    curveTangent(full, 1.3, out);
    curveTangent(full, 1.3 + totalLength(full), wrapped);
    expect(Math.hypot(out[0], out[1], out[2])).toBeCloseTo(1, 5);
    for (let axis = 0; axis < 3; axis++) expect(wrapped[axis]).toBeCloseTo(out[axis], 3);
    const point = new Float32Array(3);
    const station = closestOnCurve(full, 5 * Math.cos(0.26), 0, 5 * Math.sin(0.26), point);
    curveTangent(full, station, out);
    const radial = [point[0] / 5, point[1] / 5, point[2] / 5];
    expect(Math.abs(out[0] * radial[0] + out[1] * radial[1] + out[2] * radial[2])).toBeLessThan(
      0.01,
    );
  });

  it('draws a chord, a circle through three points and a Catmull-Rom spline', () => {
    const chord = drawnCurve('line', new Float32Array([0, 0, 0, 2, 0, 0, 4, 1, 0]), 0.05);
    expect(chord.lengths[chord.lengths.length - 1]).toBeCloseTo(Math.hypot(4, 1), 4);
    const arc = drawnCurve('arc', new Float32Array([5, 0, 0, 0, 0, 5, -5, 0, 0]), 0.05);
    expect(
      maxDistance(arc.points, (x, y, z) => Math.abs(Math.hypot(x, z) - 5) + Math.abs(y)),
    ).toBeLessThan(1e-4);
    expect(arc.lengths[arc.lengths.length - 1]).toBeCloseTo(5 * Math.PI, 2);
    const through = new Float32Array(3);
    closestOnCurve(arc, 0, 0, 5, through);
    expect(Math.hypot(through[0], through[1], through[2] - 5)).toBeLessThan(1e-3);
    const controls = new Float32Array([0, 0, 0, 1, 1, 0, 2, 0, 0, 3, 1, 0]);
    const spline = drawnCurve('spline', controls, 0.05);
    const out = through;
    for (let i = 0; i < 4; i++) {
      const [x, y, z] = controls.subarray(i * 3, i * 3 + 3);
      closestOnCurve(spline, x, y, z, out);
      expect(Math.hypot(out[0] - x, out[1] - y, out[2] - z)).toBeLessThan(1e-3);
    }
    expect(largestGap(spline)).toBeLessThanOrEqual(0.05 * (1 + 1e-4));
  });

  it('fits collinear samples given as an arc with their line', () => {
    for (const noise of [0, 0.02]) {
      const c = fitCurve('arc', noisyLine([0, 0, 0], [6, 0, 0], noise), 3, 0.05);
      expect(maxDistance(c.points, (_x, y, z) => Math.hypot(y, z))).toBeLessThan(0.01);
      expect(Math.abs(c.lengths[c.lengths.length - 1] - 6)).toBeLessThan(0.05);
    }
  });

  it('keeps a 350 degree arc open and a closed circle closed through joining', () => {
    const sweep = (350 * Math.PI) / 180;
    const open = fitCurve('arc', noisyArc(5, 0, sweep, 0.02), 3, 0.05);
    expect(open.closed).toBe(false);
    expect(Math.abs(totalLength(open) / (5 * sweep) - 1)).toBeLessThan(0.01);
    const circle = fitCurve('arc', noisyArc(5, 0, Math.PI * 2, 0.02), 3, 0.05);
    expect(circle.closed).toBe(true);
    const joined = joinCurves([circle], ['arc'], [], true, 0.05);
    expect(joined.closed).toBe(true);
    expect(joined.points.length / 3).toBeGreaterThan(3);
    expect(Math.abs(totalLength(joined) / totalLength(circle) - 1)).toBeLessThan(0.01);
  });

  it('keeps sparse splines on their samples', () => {
    const sparse = new Float32Array([0, 0, 0, 0.1, 0.06, 0, 0.25, 0, 0, 2, 0.03, 0]);
    const c = fitCurve('spline', sparse, 4, 0.05);
    expect(c.lengths[c.lengths.length - 1]).toBeLessThan(2.2);
    for (let i = 1; i < c.points.length; i += 3) {
      expect(c.points[i]).toBeGreaterThanOrEqual(-0.06);
      expect(c.points[i]).toBeLessThanOrEqual(0.12);
    }
    const out = new Float32Array(3);
    for (const samples of [
      new Float32Array([0, 0, 0, 1, 0.05, 0, 2, 0, 0]),
      new Float32Array([0, 0, 0, 2, 0.5, 0]),
    ]) {
      const fitted = fitCurve('spline', samples, 4, 0.05);
      for (let i = 0; i < samples.length; i += 3) {
        const [x, y, z] = samples.subarray(i, i + 3);
        closestOnCurve(fitted, x, y, z, out);
        expect(Math.hypot(out[0] - x, out[1] - y, out[2] - z)).toBeLessThan(1e-4);
      }
    }
  });

  it('joins lines at a shallow intersection far beyond their ends', () => {
    const lines = [
      fitCurve('line', noisyLine([0, 0, 0], [1, 0, 0], 0), 2, 0.05),
      fitCurve('line', noisyLine([8, 0.2, 0], [9, 0.3, 0], 0), 2, 0.05),
    ];
    const joined = joinCurves(lines, ['line', 'line'], ['sharp'], false, 0.05);
    const [joint] = cornersOf(joined);
    expect(Math.hypot(joint[0] - 6, joint[1], joint[2])).toBeLessThan(0.01);
  });

  it('joins a spline to a line touching it far along', () => {
    // Crests 2 pi apart, lower the farther they are from x = 42.04, so only that one touches.
    const samples: number[] = [];
    for (let i = 0; i <= 1000; i++) {
      const x = i * 0.05;
      samples.push(x, (1 - 0.0005 * Math.abs(x - 42.04)) * Math.cos(x - 42.04), 0);
    }
    const spline = fitCurve('spline', new Float32Array(samples), 60, 0.05);
    const p = spline.points;
    let top = 0;
    for (let i = 0; i < p.length / 3; i++)
      if (Math.abs(p[i * 3] - 42.04) < 0.5 && p[i * 3 + 1] > p[top * 3 + 1]) top = i;
    const contact = p.subarray(top * 3, top * 3 + 3);
    const [cx, cy, cz] = contact;
    const line = fitCurve('line', noisyLine([cx, cy, cz], [cx + 10, cy, cz], 0), 2, 0.05);
    const joined = joinCurves([spline, line], ['spline', 'line'], ['sharp'], false, 0.05);
    const [joint] = cornersOf(joined);
    expect(Math.hypot(joint[0] - cx, joint[1] - cy, joint[2] - cz)).toBeLessThan(0.01);
  });

  it('retains the preferred run on an exact tie across search leaves', () => {
    // Both ends are one unit away. Only the second run's bounding sphere
    // covers the origin, so its end wins even if the first leaf is visited first.
    const points = Array(8).fill([1, 0, 0]).flat();
    points.push(2, 0, 0, 2, 2, 0, -2, 2, 0, -2, 0, 0, -1, 0, 0);
    const c = curveThrough(points);
    const out = new Float64Array(3);
    expect(closestOnCurve(c, 0, 0, 0, out)).toBe(10);
    expect([...out]).toEqual([-1, 0, 0]);
    c.closed = true;
    expect(closestOnCurve(c, 0, 0, 0, out)).toBe(11);
    expect([...out]).toEqual([0, 0, 0]);
  });

  it('keeps the earliest station at a crossing and finds a distant closing segment', () => {
    const points = [-1, -1, 0, 1, 1, 0];
    for (let i = 1; i <= 90; i++) points.push(1, i, 0);
    points.push(-1, 1, 0, 1, -1, 0, 3, -1, 0);
    const c = curveThrough(points);
    const out = new Float64Array(3);
    expect(closestOnCurve(c, 0, 0, 0, out)).toBe(Math.hypot(1, 1));
    expect([...out]).toEqual([0, 0, 0]);
    c.closed = true;
    expect(closestOnCurve(c, 0, -1, 0, out)).toBe(c.lengths.at(-1)! + 3);
    expect([...out]).toEqual([0, -1, 0]);
  });

  it('preserves crossing ties and closing segments across a batch of projections', () => {
    for (const count of [1, 8, 9, 19, 290]) {
      const points: number[] = [];
      for (let i = 0; i < count; i++) points.push((i * 3) % 7, (i * 5) % 11, i % 2);
      for (const closed of [true, false]) {
        const curve = { ...curveThrough(points), closed };
        const project = curveProjector(curve);
        const actual = new Float64Array(3),
          expected = new Float64Array(3);
        for (let i = 0; i < 48; i++) {
          const x = (i % 16) / 2,
            y = ((i * 5) % 17) / 2;
          expect(project(x, y, 0, actual)).toBe(closestOnCurve(curve, x, y, 0, expected));
          expect(actual).toEqual(expected);
        }
      }
    }
  });

  it('notices a curve reversed in place after a lookup', () => {
    const c = fitCurve('line', noisyLine([0, 0, 0], [50, 0, 0], 0), 2, 0.05);
    const out = new Float32Array(3);
    closestOnCurve(c, 0, 0.01, 0, out);
    const count = c.points.length / 3;
    for (let i = 0; i < count / 2; i++)
      for (let axis = 0; axis < 3; axis++) {
        const [a, b] = [i * 3 + axis, (count - 1 - i) * 3 + axis];
        [c.points[a], c.points[b]] = [c.points[b], c.points[a]];
      }
    for (const end of [0, count - 1]) {
      const [x, y, z] = c.points.subarray(end * 3, end * 3 + 3);
      closestOnCurve(c, x, y + 0.01, z, out);
      expect(Math.hypot(out[0] - x, out[1] - y, out[2] - z)).toBeLessThan(1e-4);
    }
  });

  it('keeps degenerate controls and one-point curves', () => {
    const repeated = new Float32Array([0, 0, 0, 0, 0, 0, 4, 0, 0]);
    for (const c of [drawnCurve('arc', repeated, 0.05), fitCurve('arc', repeated, 3, 0.05)]) {
      expect(c.points.length).toBeGreaterThan(0);
      expect(c.points.every(Number.isFinite)).toBe(true);
      expect(c.lengths[c.lengths.length - 1]).toBeCloseTo(4, 4);
    }
    const single = fitCurve('line', new Float32Array([1, 2, 3]), 2, 0.05);
    const joined = joinCurves([single], ['line'], [], false, 0.05);
    expect(Array.from(joined.points)).toEqual([1, 2, 3]);
  });

  it('keeps points within step far from the origin', () => {
    const c = fitCurve('line', noisyLine([300, 0, 0], [305, 0, 0], 0), 2, 0.05);
    expect(largestGap(c)).toBeLessThanOrEqual(0.05 * (1 + 1e-9));
  });

  it('keeps an arc open when its largest gap beats three times the median gap', () => {
    const samples = new Float64Array(
      [0, 20, 50, 130].flatMap((degrees) => {
        const angle = (degrees * Math.PI) / 180;
        return [5 * Math.cos(angle), 0, 5 * Math.sin(angle)];
      }),
    );
    const arc = fitCurve('arc', samples, 3, 0.05);
    expect(arc.closed).toBe(false);
    const expected = (5 * 130 * Math.PI) / 180;
    expect(Math.abs(totalLength(arc) / expected - 1)).toBeLessThan(0.02);
  });

  it('joins lines at shallow angles where they intersect', () => {
    for (const degrees of [5, 2, 1]) {
      const slope = Math.tan((degrees * Math.PI) / 180);
      const lines = [
        fitCurve('line', noisyLine([0, 0, 0], [1, 0, 0], 0), 2, 0.05),
        fitCurve('line', noisyLine([8, 2 * slope, 0], [9, 3 * slope, 0], 0), 2, 0.05),
      ];
      const joined = joinCurves(lines, ['line', 'line'], ['sharp'], false, 0.05);
      const [joint] = cornersOf(joined);
      expect(Math.hypot(joint[0] - 6, joint[1], joint[2])).toBeLessThan(0.01);
    }
  });

  it('joins a line and a circle at the intersection nearer the nominal joint', () => {
    const radians = (degrees: number) => (degrees * Math.PI) / 180;
    const cases: [number, number, number, [number, number, number]][] = [
      [-8, 150, 250, [-4, 0, 3]],
      [2, 30, -60, [4, 0, 3]],
    ];
    for (const [end, from, to, expected] of cases) {
      const line = fitCurve('line', Float64Array.of(-10, 0, 3, end, 0, 3), 2, 0.05);
      const arc = fitCurve('arc', arcSamples(5, radians(from), radians(to)), 3, 0.05);
      const joined = joinCurves([line, arc], ['line', 'arc'], ['sharp'], false, 0.05);
      const [joint] = cornersOf(joined);
      expect(
        Math.hypot(joint[0] - expected[0], joint[1] - expected[1], joint[2] - expected[2]),
      ).toBeLessThan(1e-6);
    }
  });

  it('prefers a true intersection to a small gap nearer the nominal joint', () => {
    const line = fitCurve('line', Float64Array.of(-3, 0, 0, 1.5, 0, 0), 2, 0.05);
    // Comes within 5e-8 of the line at x = 1.02, then crosses it at x = 0.98.
    const spline = curveThrough([
      1.1, 0.05, 0, 1.02, 5e-8, 0, 1, 0.02, 0, 0.96, -0.02, 0, 0.5, -1, 0,
    ]);
    const joined = joinCurves([line, spline], ['line', 'spline'], ['sharp'], false, 0.05);
    const [joint] = cornersOf(joined);
    expect(Math.hypot(joint[0] - 0.98, joint[1], joint[2])).toBeLessThan(1e-6);
  });

  it('bridges parallel lines without moving them', () => {
    const first = fitCurve('line', noisyLine([0, 0, 0], [4, 0, 0], 0), 2, 0.05);
    const second = fitCurve('line', noisyLine([5, 1, 0], [9, 1, 0], 0), 2, 0.05);
    const joined = joinCurves([first, second], ['line', 'line'], ['sharp'], false, 0.05);
    const ends = (c: EdgeCurve) => [
      c.points.subarray(0, 3),
      c.points.subarray(c.points.length - 3),
    ];
    const [a0, a1] = ends(first);
    const [b0, b1] = ends(second);
    const [joint] = cornersOf(joined);
    const middle = [4.5, 0.5, 0];
    expect(
      Math.hypot(joint[0] - middle[0], joint[1] - middle[1], joint[2] - middle[2]),
    ).toBeLessThan(1e-9);
    // Along the first line, then the bridge between the lines, then along the second line.
    const bridge = [
      [4.5, 0, 0],
      [4.5, 1, 0],
    ];
    let stage = 0;
    const p = joined.points;
    expect(Array.from(p.subarray(0, 3))).toEqual(Array.from(a0));
    expect(Array.from(p.subarray(p.length - 3))).toEqual(Array.from(b1));
    for (let i = 0; i < p.length / 3; i++) {
      const point = p.subarray(i * 3, i * 3 + 3);
      if (stage === 0 && lineDistance(point, a0, a1) >= 1e-9) stage = 1;
      if (stage === 1 && segmentDistance(point, bridge[0], bridge[1]) >= 1e-9) stage = 2;
      if (stage === 2) expect(lineDistance(point, b0, b1)).toBeLessThan(1e-9);
    }
    expect(largestGap(joined)).toBeLessThanOrEqual(0.05 * (1 + 1e-9));
  });

  it('joins a single point into one point when closed', () => {
    const single = fitCurve('line', Float64Array.of(1, 2, 3), 2, 0.05);
    const joined = joinCurves([single], ['line'], ['sharp'], true, 0.05);
    expect(Array.from(joined.points)).toEqual([1, 2, 3]);
  });

  it('keeps gaps within a fine step far from the origin', () => {
    const step = 2 ** -14;
    const c = fitCurve('line', noisyLine([300, 0, 0], [305, 0, 0], 0), 2, step);
    expect(largestGap(c)).toBeLessThanOrEqual(step * (1 + 1e-9));
  });

  it('returns a single open curve unchanged', () => {
    const curves: [EdgeCurve, 'line' | 'arc' | 'spline'][] = [
      [fitCurve('arc', arcSamples(5, 0, Math.PI / 2), 3, 0.05), 'arc'],
      [fitCurve('line', noisyLine([0, 0, 0], [4, 1, 0], 0), 2, 0.05), 'line'],
      [fitCurve('spline', noisyWave(0), 8, 0.05), 'spline'],
    ];
    for (const [curve, kind] of curves) {
      const joined = joinCurves([curve], [kind], [], false, 0.05);
      expect(joined.closed, kind).toBe(false);
      expect(joined.points.length, kind).toBe(curve.points.length);
      for (let i = 0; i < curve.points.length; i++)
        expect(Math.abs(joined.points[i] - curve.points[i]), kind).toBeLessThanOrEqual(1e-12);
      expect(largestGap(joined), kind).toBeLessThanOrEqual(0.05 * (1 + 1e-9));
    }
  });

  it('joins a skew line at the point where it passes through a circle', () => {
    // Nearly tangent and nearly in the circle's plane, so it also passes close to the circle nearby.
    const [angle, tilt, yaw] = [0.872, 8e-5, -0.007];
    const through = [5 * Math.cos(angle), 0, 5 * Math.sin(angle)];
    const [tangent, radial] = [
      [-Math.sin(angle), 0, Math.cos(angle)],
      [Math.cos(angle), 0, Math.sin(angle)],
    ];
    const d = [0, 1, 2].map(
      (k) =>
        Math.cos(tilt) * (Math.cos(yaw) * tangent[k] + Math.sin(yaw) * radial[k]) +
        (k === 1 ? Math.sin(tilt) : 0),
    );
    const along = (t: number) => through.map((v, k) => v + d[k] * t);
    const line = fitCurve('line', Float64Array.from([...along(-3.86), ...along(-1.86)]), 2, 0.05);
    const arc = fitCurve('arc', arcSamples(5, 0.3, 1.4), 3, 0.05);
    const joined = joinCurves([line, arc], ['line', 'arc'], ['sharp'], false, 0.05);
    const [joint] = cornersOf(joined);
    expect(
      Math.hypot(joint[0] - through[0], joint[1] - through[1], joint[2] - through[2]),
    ).toBeLessThan(1e-9);
  });

  it('joins a spline in the plane of a circle where it crosses the circle', () => {
    // Weaves across the circle several times within one degree of it.
    const points = [4, -3, 2, 1, -2, 3].flatMap((offset, k) => {
      const [angle, radius] = [2 + 0.003 * k, 5 + offset * 1e-5];
      return [radius * Math.cos(angle), 0, radius * Math.sin(angle)];
    });
    const spline = curveThrough(points);
    const arc = fitCurve('arc', arcSamples(5, 0.3, 1.4), 3, 0.05);
    const joined = joinCurves([spline, arc], ['spline', 'arc'], ['sharp'], false, 0.05);
    const [joint] = cornersOf(joined);
    expect(Math.abs(Math.hypot(joint[0], joint[2]) - 5) + Math.abs(joint[1])).toBeLessThan(1e-9);
    let nearest = Infinity;
    for (let k = 0; k + 5 < points.length; k += 3)
      nearest = Math.min(
        nearest,
        segmentDistance(joint, points.slice(k, k + 3), points.slice(k + 3, k + 6)),
      );
    expect(nearest).toBeLessThan(1e-9);
  });

  it('joins two arcs of one circle at the nominal joint on the circle', () => {
    const first = fitCurve('arc', arcSamples(5, 0, 1), 3, 0.05);
    const second = fitCurve('arc', arcSamples(5, 1.3, 2.5), 3, 0.05);
    const joined = joinCurves([first, second], ['arc', 'arc'], ['sharp'], false, 0.05);
    const [joint] = cornersOf(joined);
    const end = first.points.subarray(first.points.length - 3),
      start = second.points.subarray(0, 3);
    const nominal = [0, 1, 2].map((k) => (end[k] + start[k]) / 2);
    const scale = 5 / Math.hypot(nominal[0], nominal[2]);
    const expected = [nominal[0] * scale, 0, nominal[2] * scale];
    expect(
      Math.hypot(joint[0] - expected[0], joint[1] - expected[1], joint[2] - expected[2]),
    ).toBeLessThan(1e-9);
  });

  it('joins two collinear lines at the nominal joint on their line', () => {
    const d = [0.8, 0.36, 0.48];
    const along = (t: number) => d.map((v) => 1 + v * t);
    const first = fitCurve('line', Float64Array.from([...along(0), ...along(2)]), 2, 0.05);
    const second = fitCurve('line', Float64Array.from([...along(3), ...along(5)]), 2, 0.05);
    const joined = joinCurves([first, second], ['line', 'line'], ['sharp'], false, 0.05);
    const [joint] = cornersOf(joined);
    const [a, b] = [first.points.subarray(0, 3), first.points.subarray(first.points.length - 3)];
    const start = second.points.subarray(0, 3);
    const nominal = [0, 1, 2].map((k) => (b[k] + start[k]) / 2);
    const direction = [0, 1, 2].map((k) => b[k] - a[k]);
    const f =
      [0, 1, 2].reduce((sum, k) => sum + (nominal[k] - a[k]) * direction[k], 0) /
      [0, 1, 2].reduce((sum, k) => sum + direction[k] ** 2, 0);
    const expected = [0, 1, 2].map((k) => a[k] + direction[k] * f);
    expect(
      Math.hypot(joint[0] - expected[0], joint[1] - expected[1], joint[2] - expected[2]),
    ).toBeLessThan(1e-9);
  });

  it('lands exactly on the intersection of a line and a circle nearer the nominal joint', () => {
    const radians = (degrees: number) => (degrees * Math.PI) / 180;
    const cases: [number, number, number, [number, number, number]][] = [
      [-8, 150, 250, [-4, 0, 3]],
      [2, 30, -60, [4, 0, 3]],
    ];
    for (const [end, from, to, expected] of cases) {
      const line = fitCurve('line', Float64Array.of(-10, 0, 3, end, 0, 3), 2, 0.05);
      const arc = fitCurve('arc', arcSamples(5, radians(from), radians(to)), 3, 0.05);
      const joined = joinCurves([line, arc], ['line', 'arc'], ['sharp'], false, 0.05);
      const [joint] = cornersOf(joined);
      expect(
        Math.hypot(joint[0] - expected[0], joint[1] - expected[1], joint[2] - expected[2]),
      ).toBeLessThan(1e-9);
    }
  });

  it('resamples a very long line and refuses one too long for its step', () => {
    const long = fitCurve('line', Float64Array.of(0, 0, 0, 1048576, 0, 0), 2, 0.25);
    expect(long.points.length / 3).toBe(4194305);
    expect(() => fitCurve('line', Float64Array.of(0, 0, 0, 2000000, 0, 0), 2, 0.25)).toThrow(
      new RangeError('This guide is too long for its step.'),
    );
  }, 10000);
});

it('refuses a millimetre spline on a fine mesh before sampling it', () => {
  const model = buildRefineModel(
    refineModelInput(fineMeshSpline(), new Matrix4().makeScale(0.001, 0.001, 0.001)),
  );
  const points = fineMeshSplinePoints(model.mesh);
  const start = performance.now();
  expect(() =>
    solveEdge(
      model.mesh,
      model.topology,
      {
        segments: [{ kind: 'spline', points }],
        joints: [],
        width: null,
        closed: false,
        strength: 1,
      },
      model.noise,
    ),
  ).toThrow('This guide is too long');
  expect(performance.now() - start).toBeLessThan(5000);
});

it('caps a guide polyline at the display density even on a fine mesh', () => {
  const curve = drawnCurve('spline', [0, 0, 0, 1, 0.3, 0, 2, -0.3, 0, 3, 0, 0], 0.0005, 512);
  expect(curve.lengths.length).toBeLessThanOrEqual(513);
  expect([...curve.points.slice(0, 3)]).toEqual([0, 0, 0]);
  expect(curve.points.at(-3)).toBeCloseTo(3, 12);
});
