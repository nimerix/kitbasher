import {
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  Matrix4,
  PlaneGeometry,
  TorusGeometry,
  Vector3,
} from 'three';
import { describe, expect, it } from 'vitest';
import { cleanSurface, type CleanInput } from '../../src/core/refine-clean';
import {
  cleanDefaults,
  fitTint,
  reconstructionDefaults,
} from '../../src/core/refine-clean-settings';
import { weldedPositionIndex } from '../../src/core/mesh-topology';
import { foldedFanTest } from '../../src/core/refine-folds';
import {
  cloneRefineMesh,
  moveVertex,
  triangleNormal,
  weldedCorner,
  writeRefinedGeometry,
  type RefineMesh,
} from '../../src/core/refine-mesh';
import { retainRecesses, settlePatchBorders } from '../../src/core/reconstruct/fair';
import { fitFlares } from '../../src/core/reconstruct/flares';
import { fitForms, yieldToEdges } from '../../src/core/reconstruct/forms';
import { fittingFrame } from '../../src/core/reconstruct/frame';
import {
  normal as faceNormal,
  redistribute,
  safePositions,
} from '../../src/core/reconstruct/guard';
import { supportGuides } from '../../src/core/reconstruct/guides';
import { settleJoins } from '../../src/core/reconstruct/joins';
import { polygon } from '../../src/core/reconstruct/polygon';
import { fitPosts } from '../../src/core/reconstruct/posts';
import { fitProfiles, releaseFragments } from '../../src/core/reconstruct/profiles';
import { ridges } from '../../src/core/reconstruct/ridges';
import { projectCurve, reachableArc, rimSector } from '../../src/core/reconstruct/rims';
import { fitRoundEnds } from '../../src/core/reconstruct/round-ends';
import { fitCircle, onCircle, type Circle } from '../../src/core/refine-polyline';
import { dist, dot, measure, next, scanOf } from '../../src/core/reconstruct/scan';
import { fitSlots } from '../../src/core/reconstruct/slots';
import { closedMesh, modelOf } from '../helpers/refine';
import {
  heightField,
  ribbedBend,
  rippledSphere,
  scannedTube,
  rivetedPlate,
  softBox,
  softCylinder,
  softDome,
  speckledSphere,
  roundedLathe,
} from '../helpers/soft-edges';
import {
  bowl,
  bowlRadius,
  shelf,
  mouth,
  foot,
  flareWidth,
  flareHeight,
  samples,
} from '../helpers/soft-socket';

const options: CleanInput = {
  ...cleanDefaults,
  reconstruction: reconstructionDefaults,
  triangles: null,
};
type Model = ReturnType<typeof modelOf>;

function solve(model: Model, settings: Partial<CleanInput> = {}) {
  const { mesh, topology, noise, step } = model;
  const result = cleanSurface(mesh, topology, noise, step, { ...options, ...settings });
  const after = cloneRefineMesh(mesh, false);
  const p = result.position;
  result.moved.forEach((v, i) => moveVertex(after, v, p[3 * i], p[3 * i + 1], p[3 * i + 2]));
  for (const v of result.creases) after.crease[v] = 1;
  return { after, result };
}

function checkNormals(mesh: RefineMesh, after: RefineMesh) {
  const a = new Float32Array(3),
    b = new Float32Array(3);
  let worst = 1;
  for (let t = 0; t < mesh.triangleCount; t++) {
    triangleNormal(mesh, t, a);
    triangleNormal(after, t, b);
    worst = Math.min(worst, dot(a, 0, b, 0));
  }
  expect(worst).toBeGreaterThan(0);
}

/** Height and normal error at triangle centres. Exclude the fixed border
 * and measure against the actual position after any tangential movement. */
function surfaceError(mesh: RefineMesh, height: (x: number, z: number) => number, half = 1.45) {
  let error = 0,
    angle = 0,
    count = 0;
  const normal = new Float32Array(3);
  const delta = 1e-5;
  for (let t = 0; t < mesh.triangleCount; t++) {
    const corners = ([0, 1, 2] as const).map((k) => weldedCorner(mesh, t, k) * 3);
    const [x, y, z] = [0, 1, 2].map(
      (k) => corners.reduce((sum, i) => sum + mesh.position[i + k], 0) / 3,
    );
    if (Math.max(Math.abs(x), Math.abs(z)) > half) continue;
    triangleNormal(mesh, t, normal);
    const nx = (height(x - delta, z) - height(x + delta, z)) / (2 * delta);
    const nz = (height(x, z - delta) - height(x, z + delta)) / (2 * delta);
    const length = Math.hypot(nx, 1, nz);
    const cosine = (nx * normal[0] + normal[1] + nz * normal[2]) / length;
    error += ((y - height(x, z)) / length) ** 2;
    angle += Math.acos(Math.min(1, Math.max(-1, cosine))) ** 2;
    count++;
  }
  return { rms: Math.sqrt(error / count), degrees: (Math.sqrt(angle / count) * 180) / Math.PI };
}

function fitError(mesh: RefineMesh, toLocal: Matrix4) {
  // Measure the closest approach to the known sharp corner in each sector,
  // independent of how many triangles were used or which vertices moved.
  const rim = new Float64Array(72).fill(Infinity);
  const q = new Vector3();
  let sum = 0,
    count = 0;
  for (let v = 0; v < mesh.weldedCount; v++) {
    const { x, y, z } = q.fromArray(mesh.position, v * 3).applyMatrix4(toLocal);
    const sector = Math.floor((Math.atan2(x, z) / (2 * Math.PI) + 1) * rim.length) % rim.length;
    rim[sector] = Math.min(rim[sector], Math.hypot(Math.hypot(x, z) - mouth, y - shelf));
    if (y < -0.49) {
      sum += (q.length() - bowlRadius) ** 2;
      count++;
    }
  }
  return { rim: Math.max(...rim), surface: Math.sqrt(sum / count) };
}

describe('Reconstruct', () => {
  it.each([true, false])('keeps the dome and ledge distinct, with raised tabs %s', (tabs) => {
    const { geometry, radius, top, angle, width } = softDome(tabs);
    const model = modelOf(geometry);
    const { after } = solve(model);
    const errors = (mesh: RefineMesh, r: number) => {
      const distances = [];
      for (const direction of [0, Math.PI])
        for (const a of [direction - width, direction + width]) {
          const point = [
            r * Math.sin(angle) * Math.cos(a),
            r * Math.sin(angle) * Math.sin(a),
            r * Math.cos(angle),
          ];
          let nearest = Infinity;
          for (let v = 0; v < mesh.weldedCount; v++)
            nearest = Math.min(nearest, dist(mesh.position, v * 3, point, 0));
          distances.push(nearest);
        }
      return distances;
    };
    if (tabs) {
      expect(Math.min(...errors(model.mesh, top))).toBeGreaterThan(0.1);
      expect(Math.max(...errors(after, top), ...errors(after, radius))).toBeLessThan(0.025);
    } else {
      expect(Math.min(...errors(after, top))).toBeGreaterThan(0.29);
    }
    checkNormals(model.mesh, after);
  });
  it.each(['ring', 'branch'])('retains depth through a narrow %s recess', (shape) => {
    const support = (x: number, z: number) => {
      const r = Math.hypot(x, z);
      return shape === 'ring' ? 0.48 * Math.max(0, 1 - r * r) : -0.08 * x * x;
    };
    const offset = (x: number, z: number) =>
      shape === 'ring'
        ? Math.abs(Math.hypot(x, z) - 1.04)
        : Math.min(
            Math.hypot(x, Math.max(0, -z, z - 0.86)),
            Math.abs(z + 0.56 * Math.abs(x)) / 1.146,
          );
    const height = (x: number, z: number) =>
      support(x, z) - 0.18 * Math.exp(-((offset(x, z) / 0.105) ** 2));
    const model = modelOf(heightField(1.7, height, { ripple: 0.004, noise: 0.003 }));
    const { after } = solve(model);
    function depth(mesh: RefineMesh) {
      const p = mesh.position;
      let total = 0,
        count = 0;
      for (let i = 0; i < 3 * mesh.weldedCount; i += 3) {
        const x = p[i],
          z = p[i + 2];
        if (Math.abs(x) > 1.2 || offset(x, z) > 0.04) continue;
        total += support(x, z) - p[i + 1];
        count++;
      }
      expect(count).toBeGreaterThan(30);
      return total / count;
    }
    expect(depth(after)).toBeGreaterThan(0.9 * depth(model.mesh));
    checkNormals(model.mesh, after);
  });
  it('keeps the shoulders of a branching cutout when a guide moves sideways', () => {
    const height = (x: number, z: number) => {
      const stem = Math.hypot(x, Math.min(z, 0));
      const arms = Math.abs(z + 0.55 * Math.abs(x));
      return -0.18 * Math.exp(-((Math.min(arms, stem) / 0.12) ** 2));
    };
    const { mesh, topology, step } = modelOf(
      heightField(1.45, height, { ripple: 0.002, noise: 0.002 }),
    );
    const source = scanOf(mesh, topology, step, () => {});
    const after = cloneRefineMesh(mesh, false);
    // A displaced crease still has the right depth and spread of normals.
    const shoulder: number[] = [];
    for (let i = 0; i < 3 * mesh.weldedCount; i += 3) {
      const x = mesh.position[i],
        z = mesh.position[i + 2];
      after.position[i] += step * Math.exp(-(x * x + z * z) / 0.6);
      if (Math.abs(x) < 0.35 && Math.abs(z) < 0.3 && height(x, z) < -0.06) shoulder.push(i);
    }
    retainRecesses(source, { ...source, mesh: after }, measure(source), 1, new Set());
    expect(shoulder.length).toBeGreaterThan(30);
    const drift = shoulder.reduce(
      (sum, i) => sum + Math.abs(after.position[i] - mesh.position[i]),
      0,
    );
    expect(drift / shoulder.length).toBeLessThan(0.2 * step);
    checkNormals(mesh, after);
  });
  it('recovers a flared wall up to a tilted lip without fitting a second bowl', () => {
    const tilt = 0.075;
    const model = modelOf(bowl(tilt));
    const { after } = solve(model);
    // Compare the middle of the entire wall to the known straight slope
    // in each radial section. A coaxial cone cannot explain both sides.
    function wallError({ position: p, weldedCount }: RefineMesh) {
      let sum = 0,
        count = 0;
      for (let i = 0; i < weldedCount * 3; i += 3) {
        const r = Math.hypot(p[i], p[i + 2]);
        if (r < foot + 0.18 * flareWidth || r > foot + 0.82 * flareWidth) continue;
        const slope = (tilt * p[i]) / r;
        const top = (foot + flareWidth) / Math.hypot(1, slope);
        const width = top - foot,
          rise = flareHeight + top * slope;
        sum += (((p[i + 1] - shelf) * width - (r - foot) * rise) / Math.hypot(width, rise)) ** 2;
        count++;
      }
      expect(count).toBeGreaterThan(1250);
      return Math.sqrt(sum / count);
    }
    expect(wallError(model.mesh)).toBeGreaterThan(0.01);
    expect(wallError(after)).toBeLessThan(0.005);
    expect(fitError(after, new Matrix4()).surface).toBeLessThan(0.005);
    checkNormals(model.mesh, after);
  });

  it('keeps the same sampling bits at a rounding boundary after placing a scan', () => {
    // With unit edges, 1/256 lies exactly halfway between two sampling
    // coordinates. Even one different bit can change a fit's sample order.
    const part = new PlaneGeometry(8, 5, 8, 5).translate(1 / 256, -1 / 256, 3 / 256);
    const coordinates = ({ mesh, topology, step }: Model) =>
      fittingFrame(scanOf(mesh, topology, step, () => {}))!.scan.mesh.position;
    const reference = coordinates(modelOf(part));
    const move = new Matrix4()
      .makeRotationX(0.837)
      .multiply(new Matrix4().makeRotationZ(-1.292))
      .scale(new Vector3(-1.68, 1.68, 1.68))
      .setPosition(73.1, -55.7, 36);
    expect(coordinates(modelOf(part, move))).toEqual(reference);
  });

  it('finds the same features after placing, resizing or reflecting a part', () => {
    const geometry = bowl(0.075);
    const reference = solve(modelOf(geometry));
    // Stretch the stored geometry along two axes, then undo that stretch
    // in the placement. The physical part is still round.
    const scale = 1.68;
    const placement = new Matrix4()
      .makeRotationX(0.837)
      .multiply(new Matrix4().makeRotationZ(-1.292))
      .scale(new Vector3(-scale / 2, 2 * scale, scale))
      .setPosition(73.1, -55.7, 36);
    const placed = modelOf(geometry.clone().scale(2, 0.5, 1), placement);
    const { after, result } = solve(placed);
    expect(result.fits).toBeDefined();
    expect(result.fits).toEqual(reference.result.fits);
    expect(result.creases).toEqual(reference.result.creases);
    const back = new Matrix4().makeScale(0.5, 2, 1).multiply(placement.invert());
    const p = new Vector3();
    let worst = 0;
    for (let i = 0; i < after.position.length; i += 3) {
      p.fromArray(after.position, i).applyMatrix4(back);
      worst = Math.max(worst, dist(p.toArray(), 0, reference.after.position, i));
    }
    expect(worst).toBeLessThan(1e-7);
    checkNormals(placed.mesh, after);
  });

  it('continues a broken shoulder trace only where the underlying wall still turns', () => {
    const { mesh, topology, step } = modelOf(bowl(0.02, true));
    const scan = scanOf(mesh, topology, step, () => {});
    const field = measure(scan);
    // Use the known rings of the indexed fixture. Leave the middle 52
    // degrees out of the outer ridge trace in both runs.
    const ring = (j: number) =>
      Array.from({ length: samples }, (_, i) => mesh.weldOf[1 + j * samples + i]);
    const base = ring(40),
      inner = ring(56),
      outer = ring(67);
    const seat = {
      centre: [0, 0, 0] as [number, number, number],
      axis: [0, 1, 0] as [number, number, number],
      height: shelf,
      radius: bowlRadius,
      rings: [
        { radius: mouth, chain: ring(34), inside: new Set(ring(34)) },
        { radius: foot, chain: base, inside: new Set(base) },
      ],
    };
    const fit = fitCircle(inner.flatMap((v) => [...mesh.position.slice(3 * v, 3 * v + 3)]))!;
    function layers() {
      const profiles = fitProfiles(scan, field, [], true);
      profiles.arcs.push({ fit, path: inner, loop: true });
      for (const v of inner) profiles.pin[v] = 1;
      outer.forEach((v, i) => {
        const offset = Math.abs(i - samples / 2);
        if (offset > 10 && offset < 34) profiles.pin[v] = 1;
      });
      return fitFlares(scan, field, [seat], profiles, new Set());
    }
    expect(layers()).toHaveLength(2);
    for (let v = 0; v < mesh.weldedCount; v++)
      if (mesh.position[3 * v] < -2.36 && Math.abs(mesh.position[3 * v + 2]) < 0.44)
        field.k1[v] = 0;
    expect(layers()).toHaveLength(1);
  });

  it('lets a fitted lip cross a larger primitive without leaving a tooth at either end', () => {
    const { mesh, topology, step } = modelOf(bowl(0.02));
    const scan = scanOf(mesh, topology, step, () => {});
    const profiles = fitProfiles(scan, measure(scan), [], true);
    const { goal, pin } = profiles;
    const row = (i: number, j = 56) => mesh.weldOf[1 + j * samples + i];
    const edge = Array.from({ length: 64 }, (_, i) => row(i));
    const points = edge.flatMap((v) => [...mesh.position.slice(3 * v, 3 * v + 3)]);
    const circle = fitCircle(points)!;
    for (const v of edge) pin[v] = 1;
    const reserved = new Set<number>();
    projectCurve(mesh.position, step, profiles, reserved, circle, edge, 'blend');
    expect(pin[edge[0]]).toBeLessThan(0.1);
    expect(pin[edge.at(-1)!]).toBeLessThan(0.1);
    expect(pin[edge[24]]).toBe(1);
    // The first two traces are isolated. The third meets the fitted edge.
    for (const v of [row(83), row(94), row(95), row(36, 57)]) pin[v] = 1;
    releaseFragments(scan, profiles, reserved);
    expect([pin[row(83)], pin[row(94)], pin[row(95)]]).toEqual([0, 0, 0]);
    expect(pin[row(36, 57)]).toBe(1);
    const v = row(32);
    const radius = Math.hypot(...goal.slice(3 * v, 3 * v + 3)) + step;
    const weight = new Float32Array(mesh.weldedCount).fill(1);
    const form = {
      shape: { kind: 'sphere' as const, center: [0, 0, 0] as [number, number, number], radius },
      support: 1,
      alignment: 0.8,
      vertices: edge,
    };
    yieldToEdges(
      { scan, forms: [form], weight, assigned: new Int32Array(mesh.weldedCount) },
      profiles,
      [edge],
    );
    expect(weight[v]).toBe(0);
    expect(weight[row(32, 57)]).toBe(0);
    expect(weight[row(32, 60)]).toBeGreaterThan(0);
    expect(weight[row(32, 60)]).toBeLessThan(1);
    expect(weight[row(32, 67)]).toBe(1);
  });

  function raisedMark(channel = false) {
    // Four narrow strokes intersect an annulus on a curved face. Round off
    // an initially linear drafted wall, then add irregular sampling and noise.
    const distance = (x: number, z: number) => {
      const r = Math.hypot(x, z);
      const a = Math.hypot(z, Math.max(0, Math.abs(x) - 1.24));
      const b = Math.hypot(x, Math.max(0, Math.abs(z) - 1.24));
      return Math.min(Math.abs(r - 0.65), Math.max(0.62 - r, Math.min(a, b)));
    };
    const base = (x: number, z: number) => -0.05 * x * x - 0.04 * z * z;
    const roll = (d: number, r = 0.035) => r * Math.log1p(Math.exp(d / r));
    const width = 1.57;
    const model = modelOf(
      heightField(
        channel ? width + 0.65 : 1.93,
        (x, z) => {
          const d = distance(x, z);
          const y = base(x, z) + (0.244 * (roll(0.2 - d) - roll(0.14 - d))) / 0.06;
          if (!channel) return y;
          // A 0.19 mm recess around an octagon. The steep inner wall
          // spans just one or two grid cells on the axis-aligned sides.
          const t =
            Math.max(Math.abs(x), Math.abs(z), (Math.abs(x) + Math.abs(z)) * Math.SQRT1_2) - width;
          const down = (roll(t, 0.025) - roll(t - 0.06, 0.025)) / 0.06;
          const up = (roll(t - 0.157, 0.025) - roll(t - 0.31, 0.025)) / 0.153;
          return y - 0.19 * (down - up);
        },
        { step: 0.045, ripple: 0.002, noise: 0.0006, seed: 2, indexed: true },
      ),
    );
    return { model, base, distance, width };
  }

  it('fits both sides of a raised outline without closing its central opening', () => {
    const { model, base, distance } = raisedMark();
    const { after } = solve(model);
    const inspect = ({ position: p, weldedCount: n }: RefineMesh) => {
      const bins = new Float64Array(36).fill(Infinity);
      let middle = 0;
      for (let i = 0; i < 3 * n; i += 3) {
        const x = p[i],
          z = p[i + 2],
          rise = p[i + 1] - base(x, z);
        const sector =
          Math.floor((1 + Math.atan2(x, z) / (2 * Math.PI)) * bins.length) % bins.length;
        const err = Math.hypot(rise - 0.244, distance(x, z) - 0.14);
        bins[sector] = Math.min(bins[sector], err);
        if (Math.hypot(x, z) < 0.25) middle = Math.max(middle, Math.abs(rise));
      }
      return { edge: Math.max(...bins), middle };
    };
    expect(inspect(model.mesh).edge).toBeGreaterThan(0.045);
    expect(inspect(after).edge).toBeLessThan(0.018);
    expect(inspect(after).middle).toBeLessThan(0.004);
    checkNormals(model.mesh, after);
  });

  it('keeps both creases across all sides of a narrow recessed border', () => {
    const { model, base, width } = raisedMark(true);
    const { after } = solve(model);
    const { index } = scanOf(model.mesh, model.topology, model.step, () => {});
    // Intersect the actual triangles with ten planes on each side, so
    // denser vertex sampling cannot improve the score by itself.
    function error({ position: p }: RefineMesh, offset: number) {
      const cuts = new Float64Array(80).fill(Infinity);
      for (let side = 0; side < 8; side++) {
        const angle = (side * Math.PI) / 4,
          c = Math.cos(angle),
          s = Math.sin(angle);
        for (let e = 0; e < index.length; e++) {
          const i = 3 * index[e],
            j = 3 * index[next(e)];
          const a = p[i + 2] * c - p[i] * s,
            b = p[j + 2] * c - p[j] * s;
          if (a >= b || a > 0.45 || b < -0.45) continue;
          for (let k = 0; k < 10; k++) {
            const t = ((k - 4.5) * 0.094 - a) / (b - a);
            if (t < 0 || t > 1) continue;
            const at = (axis: number) => p[i + axis] + t * (p[j + axis] - p[i + axis]);
            const x = at(0),
              z = at(2),
              slot = side * 10 + k;
            const d = Math.hypot(x * c + z * s - width - offset, base(x, z) - at(1) - 0.19);
            cuts[slot] = Math.min(cuts[slot], d);
          }
        }
      }
      return Math.max(...cuts);
    }
    expect(error(model.mesh, 0.06)).toBeGreaterThan(0.045);
    expect(error(model.mesh, 0.157)).toBeGreaterThan(0.035);
    expect(error(after, 0.06)).toBeLessThan(0.015);
    expect(error(after, 0.157)).toBeLessThan(0.023);
    checkNormals(model.mesh, after);
  });

  it('keeps round supports round and fits sides with uneven sample spacing', () => {
    const circle = Array.from({ length: 96 }, (_, i) => {
      const angle = (i * Math.PI) / 48,
        r = 15 + 0.18 * Math.cos(angle * 11);
      return [r * Math.cos(angle), r * Math.sin(angle), 0] as [number, number, number];
    });
    expect(polygon(circle)).toBeUndefined();
    const outline: [number, number, number][] = [];
    for (const sign of [1, -1]) {
      for (let i = 0; i < 32; i++)
        outline.push([sign * (16 - 32 * (i / 32) ** 1.4), sign * (10 + 0.07 * Math.cos(i)), 0]);
      for (let i = 0; i < 20; i++) outline.push([-16 * sign, sign * (10 - i), 0]);
    }
    const { samples: result, corners } = polygon(outline)!;
    expect(corners).toHaveLength(4);
    expect(result).toHaveLength(outline.length);
    for (const [x, y] of result)
      expect(Math.min(Math.abs(Math.abs(x) - 16), Math.abs(Math.abs(y) - 10))).toBeLessThan(0.1);
  });

  it('recovers the lip, rounded ends and floor of a tapered slot in a curved shell', () => {
    const radius = (x: number, z: number) => Math.hypot(Math.max(0, Math.abs(x) - 1.1), z);
    const roof = (x: number) => -0.077 * x * x;
    // A smooth approximation to a linear ramp with a fillet at either end.
    const roll = (t: number) => Math.log1p(Math.exp(12 * t)) / 12;
    const model = modelOf(
      heightField(
        2.1,
        (x, z) => {
          const t = (0.42 - radius(x, z)) / 0.26;
          return roof(x) - 0.47 * (roll(t) - roll(t - 1));
        },
        { step: 0.04, noise: 0.001, ripple: 0.004, seed: 2, indexed: true },
      ),
    );
    const { after } = solve(model);
    for (const level of [0, 1]) {
      const worst = ({ position: p, weldedCount: n }: RefineMesh) => {
        const sectors = new Float64Array(32).fill(Infinity);
        for (let i = 0; i < 3 * n; i += 3) {
          const x = p[i],
            z = p[i + 2];
          const bin =
            Math.floor((Math.atan2(z, x) / (2 * Math.PI) + 1) * sectors.length) % sectors.length;
          const error = Math.hypot(
            radius(x, z) - (0.42 - level * 0.26),
            p[i + 1] - roof(x) + level * 0.47,
          );
          sectors[bin] = Math.min(sectors[bin], error);
        }
        return Math.max(...sectors);
      };
      expect(worst(model.mesh)).toBeGreaterThan(0.025);
      expect(worst(after)).toBeLessThan(0.009);
    }
    checkNormals(model.mesh, after);
  });

  it('does not turn an open channel or a rectangular pocket into a round-ended slot', () => {
    for (const open of [true, false]) {
      const geometry = heightField(
        2.1,
        (x, z) => {
          const r = open ? Math.abs(z) : Math.max(Math.abs(x) - 1.1, Math.abs(z));
          return -0.47 * Math.max(0, Math.min(1, (0.42 - r) / 0.26));
        },
        { step: 0.04, noise: 0.001, ripple: 0.004 },
      );
      const { mesh, topology, step } = modelOf(geometry);
      const scan = scanOf(mesh, topology, step, () => {});
      const field = measure(scan),
        profiles = fitProfiles(scan, field, [], true);
      expect(fitSlots(scan, field, profiles, new Set()).length).toBe(0);
    }
  });

  it('keeps one continuous rim across a step deeper than the movement limit', () => {
    const circle: Circle = {
      centre: [0, 0, 0],
      radius: 4,
      u: [0, 1, 0],
      v: [0, 0, 1],
      rms: 0,
    };
    const h = 0.065;
    const path = Array.from({ length: 101 }, (_, i) => i);
    const p = new Float64Array(
      path.flatMap((i) => {
        const theta = (Math.PI * i) / 100;
        const seam = Math.exp(-((theta / 0.09) ** 2));
        const r = 3.96 - 0.213 * seam;
        return [-0.04 - 0.124 * seam, r * Math.cos(theta), r * Math.sin(theta)];
      }),
    );
    const farthest = (fit: Circle) =>
      Math.max(
        ...path.map((i) => {
          const target = onCircle(fit, [p[3 * i], p[3 * i + 1], p[3 * i + 2]]);
          return dist(target, 0, p, 3 * i);
        }),
      );
    expect(farthest(circle)).toBeGreaterThan(4.1 * h);
    const adjusted = reachableArc(p, h, path, circle);
    expect(farthest(adjusted)).toBeLessThan(3.8 * h);
    expect(onCircle(adjusted, [0, -4, 0])[1]).toBeCloseTo(-4, 8);
    expect(reachableArc(p, h, path, adjusted)).toBe(adjusted);
  });

  it('limits an open lip to the measured sector even when the arc crosses the angle cut', () => {
    const circle: Circle = { centre: [0, 0, 0], radius: 2, u: [1, 0, 0], v: [0, 1, 0], rms: 0 };
    const samples = [2.6, 3, 3.5, 4];
    // The points after the tip continue between both radii and in the
    // plane of the lip. They belong to a different surface.
    const p = new Float64Array(
      [2, 1.6]
        .flatMap((r) => samples.map((a) => [r * Math.sin(a), r * Math.cos(a), 0]))
        .concat(
          [4.05, 4.1, 4.25, 2.5, 2.3, 0].map((a) => [1.8 * Math.sin(a), 1.8 * Math.cos(a), 0]),
        )
        .flat(),
    );
    const edge = Array.from({ length: 8 }, (_, i) => i);
    const weight = rimSector(p, circle, edge, 0.05);
    expect(edge.map(weight)).toEqual(edge.map(() => 1));
    expect(weight(8)).toBeCloseTo(0.5);
    expect(weight(9)).toBeCloseTo(0);
    for (const i of [10, 11, 12, 13]) expect(weight(i)).toBeCloseTo(0);
  });

  it('continues the two edges of an arch to the end walls across a raised seam', () => {
    const radius = 3.2,
      span = 1.17,
      side = 0.48,
      depth = 0.83;
    const geometry = softBox([radius * span, side, depth], 0.15, { step: 0.061, indexed: true });
    const p = geometry.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const angle = p.getX(i) / radius;
      const seam = 0.052 * Math.exp(-((angle - 0.34) ** 2) / 0.0011);
      const r = radius + p.getY(i) + seam;
      p.setXYZ(i, r * Math.sin(angle), r * Math.cos(angle), p.getZ(i) + 0.43 * seam);
    }
    geometry.computeVertexNormals();
    const model = modelOf(geometry);
    const { after } = solve(model);
    const cornerError = (mesh: RefineMesh) => {
      let worst = 0;
      for (const a of [span, -span])
        for (const r of [radius - side, radius + side])
          for (const z of [depth, -depth]) {
            const point = [Math.sin(a) * r, Math.cos(a) * r, z];
            let delta = Infinity;
            for (let v = 0; v < mesh.weldedCount; v++)
              delta = Math.min(delta, dist(mesh.position, 3 * v, point, 0));
            worst = Math.max(worst, delta);
          }
      return worst;
    };
    expect(cornerError(model.mesh)).toBeGreaterThan(0.1);
    expect(cornerError(after)).toBeLessThan(0.03);
    // Check the wall behind both rims. Perfect edges alone can still
    // leave a ripple where the scan step runs through the arch.
    const wallError = ({ position: p, weldedCount }: RefineMesh) => {
      let sum = 0,
        count = 0;
      for (let i = 0; i < weldedCount * 3; i += 3) {
        const offset = Math.abs(Math.hypot(p[i], p[i + 1]) - radius);
        const z = Math.abs(p[i + 2]);
        if (offset < 0.3 || Math.abs(Math.atan2(p[i], p[i + 1])) > 0.83 || z < 0.15 || z > 0.72)
          continue;
        sum += (offset - side) ** 2;
        count++;
      }
      expect(count).toBeGreaterThan(3000);
      return Math.sqrt(sum / count);
    };
    expect(wallError(model.mesh)).toBeGreaterThan(0.01);
    expect(wallError(after)).toBeLessThan(0.003);
    expect(closedMesh(after)).toBe(true);
    checkNormals(model.mesh, after);
  });

  it.each([false, true])(
    'recovers the opening and sphere through a scan step (mirror %s)',
    (mirror) => {
      const transform = new Matrix4()
        .makeRotationX(0.81)
        .scale(new Vector3(mirror ? -2 : 2, 2, 2))
        .setPosition(2, -5, 8);
      const geometry = bowl();
      const model = modelOf(geometry, transform),
        inverse = transform.clone().invert();
      const { after, result } = solve(model);
      const raw = fitError(model.mesh, inverse),
        actual = fitError(after, inverse);
      expect(raw.rim).toBeGreaterThan(0.04);
      expect(actual.rim).toBeLessThan(0.009);
      expect(actual.surface).toBeLessThan(raw.surface * 0.4);
      expect(result.triangles.length).toBe(0);
      expect(result.mesh).toBeNull();
      // Each side of the sharp lip has its own normal. The split applies
      // only to the render vertices, leaving the welded part connected.
      expect(result.creases.length).toBeGreaterThan(90);
      const written = writeRefinedGeometry(geometry, transform, after, model.topology);
      expect(written.getAttribute('position').count).toBeGreaterThan(
        geometry.getAttribute('position').count,
      );
      expect(written.index?.count).toBe(geometry.index?.count);
      expect(weldedPositionIndex(written).vertices).toBe(model.mesh.weldedCount);
      checkNormals(model.mesh, after);
    },
  );

  it('fits a single continuous arc only when both sides of a gap agree', () => {
    const model = modelOf(softCylinder(1.35, 0.9, 0.13));
    const scan = scanOf(model.mesh, model.topology, model.step, () => {});
    const field = measure(scan),
      [path, other] = ridges(scan, field);
    const middle = path.length >> 1;
    const traces = [path.slice(0, middle - 10), path.slice(middle + 10)];
    const fitted = fitProfiles(scan, field, traces, true);
    const { position: p } = model.mesh;
    function nearGap(pin: Float32Array) {
      return pin.some(
        (weight, v) => weight > 0.8 && dist(p, 3 * v, p, 3 * path[middle]) < 3 * model.step,
      );
    }
    expect(nearGap(fitProfiles(scan, field, traces, false).pin)).toBe(false);
    expect(nearGap(fitted.pin)).toBe(true);
    expect(fitted.arcs).toHaveLength(1);
    expect(fitted.arcs[0].fit.radius).toBeCloseTo(1.35, 1);
    expect(nearGap(fitProfiles(scan, field, [traces[0], other.slice(middle + 10)], true).pin)).toBe(
      false,
    );
  });

  it.each([false, true])(
    'follows a swept tube through a seam and preserves a dimple, closed %s',
    (closed) => {
      const { geometry, radius, bend, rise, arc } = scannedTube(closed, {
        step: 0.072,
        noise: 0.002,
        ripple: 0.011,
        indexed: true,
      });
      const model = modelOf(geometry);
      const { after, result } = solve(model);
      // Minimise distance to the *known* helix, including any movement
      // along the surface. Measure the whole join of the closed loop.
      function inspect({ position: p, weldedCount }: RefineMesh) {
        let worst = 0,
          depth = 0;
        for (let i = 0; i < 3 * weldedCount; i += 3) {
          const x = p[i],
            y = p[i + 1],
            z = p[i + 2];
          let t = Math.atan2(y, x);
          if (t < 0) t += 2 * Math.PI;
          if (!closed && (t < arc * 0.14 || t > arc * 0.86)) continue;
          for (let j = 0; j < 4; j++) {
            const u = Math.cos(t),
              v = Math.sin(t);
            t +=
              (bend * (y * u - x * v) + rise * (z - t * rise)) /
              (bend * (x * u + y * v) + rise * rise);
          }
          const d =
            Math.hypot(x - bend * Math.cos(t), y - bend * Math.sin(t), z - rise * t) - radius;
          if (Math.abs(t - arc * 0.7) * bend < 0.7) depth = Math.max(depth, -d);
          else worst = Math.max(worst, Math.abs(d));
        }
        return { worst, depth };
      }
      const before = inspect(model.mesh),
        fitted = inspect(after);
      expect(before.worst).toBeGreaterThan(0.05);
      expect(fitted.worst).toBeLessThan(0.012);
      expect(fitted.depth).toBeGreaterThan(0.9 * before.depth);
      expect(result.fits?.filter((t) => t === fitTint.cylinder).length).toBeGreaterThan(
        0.7 * after.triangleCount,
      );
      if (closed) expect(closedMesh(after)).toBe(true);
      checkNormals(model.mesh, after);
    },
  );

  it.each([1.1, 1.65])('leaves a rounded cable continuous across a %s mm run', (length) => {
    const height = (x: number, z: number) => {
      const d = x - 0.25 * z - 0.065 * Math.sin(3 * z);
      return 0.26 * Math.exp(-0.5 * (d / 0.355) ** 2 - (z / length) ** 6);
    };
    const model = modelOf(
      heightField(1.18, height, { step: 0.064, ripple: 0.004, noise: 0.0027, seed: 5 }),
    );
    const { after, result } = solve(model);
    const error = surfaceError(after, height, 0.82);
    expect(result.creases).toHaveLength(0);
    expect(error.degrees).toBeLessThan(2);
    expect(error.rms).toBeLessThan(0.003);
    checkNormals(model.mesh, after);
  });

  it('releases a long open trace on a cable crown while preserving a closed edge', () => {
    const { mesh, topology, step } = modelOf(new TorusGeometry(1.3, 0.38, 34, 128));
    const scan = scanOf(mesh, topology, step, () => {});
    const field = measure(scan);
    const crown = mesh.weldOf.subarray(0, 128);
    const pin = new Float32Array(mesh.weldedCount);
    for (const v of crown.subarray(0, 64)) pin[v] = 1;
    supportGuides(scan, field, pin, new Set());
    expect(pin.some(Boolean)).toBe(false);
    for (const v of crown) pin[v] = 1;
    supportGuides(scan, field, pin, new Set());
    expect(crown.every((v) => pin[v] === 1)).toBe(true);
  });

  it('keeps a groove continuous through isolated smooth samples and fades its free end', () => {
    const { mesh, topology, step } = modelOf(bowl());
    const scan = scanOf(mesh, topology, step, () => {});
    const field = measure(scan);
    const edge = Array.from({ length: 64 }, (_, i) => mesh.weldOf[1 + 40 * samples + i]);
    const pin = new Float32Array(mesh.weldedCount);
    const rolling = new Uint8Array(mesh.weldedCount);
    edge.forEach((v, i) => {
      field.k1[v] = -0.32 / step;
      pin[v] = 1;
      if (i % 3 === 1) rolling[v] = 1;
    });
    const fixed = new Set([edge[0]]);
    supportGuides(scan, field, pin, fixed, rolling);
    expect(edge.slice(0, -7).every((v) => pin[v] === 1)).toBe(true);
    expect(pin[edge.at(-4)!]).toBeGreaterThan(0);
    expect(pin[edge.at(-4)!]).toBeLessThan(0.1);
    expect(pin[edge.at(-1)!]).toBe(0);
    rolling.fill(1);
    supportGuides(scan, field, pin, fixed, rolling);
    expect(pin[edge[0]]).toBe(1);
    expect(edge.slice(1).every((v) => pin[v] === 0)).toBe(true);
  });

  it('keeps a saddle continuous instead of fitting two cylindrical strips', () => {
    const height = (x: number, z: number) => 0.3 * x * x - 0.16 * z * z + 0.05 * x * z;
    const model = modelOf(heightField(1.94, height, { step: 0.061, ripple: 0.006, noise: 0.0035 }));
    const { after } = solve(model);
    const before = surfaceError(model.mesh, height),
      actual = surfaceError(after, height);
    expect(actual.rms).toBeLessThan(before.rms * 0.65);
    expect(actual.degrees).toBeLessThan(1);
    checkNormals(model.mesh, after);
  });

  it('leaves a parabolic flank off its nearby circular fit', () => {
    const height = (x: number, z: number) =>
      -0.6 * Math.abs(x + 0.4 * z * z) - 0.05 * (z - 0.5) ** 2;
    const { mesh, topology, step } = modelOf(
      heightField(1.94, height, { step: 0.061, ripple: 0.006, noise: 0.0035 }),
    );
    const scan = scanOf(mesh, topology, step, () => {});
    const fit = fitForms(scan, measure(scan), () => {});
    const a = surfaceError(mesh, height),
      b = surfaceError(fit.scan.mesh, height);
    expect(b.rms).toBeLessThan(a.rms * 1.3);
  });

  it('continues a curved shell through a step between offset scans', () => {
    const shell = (x: number, z: number) => -0.133 * x * x - 0.096 * z * z + 0.012 * x * z;
    const scanned = (x: number, z: number) =>
      shell(x, z) -
      0.126 * Math.tanh((x - 0.105 * z) / 0.169) * Math.exp(-((x / 1.65) ** 2) - (z / 1.42) ** 4);
    const model = modelOf(
      heightField(2.05, scanned, { step: 0.061, ripple: 0.004, noise: 0.0035, seed: 12 }),
    );
    const separate = solve(model, { reconstruction: { ...reconstructionDefaults, bridge: false } });
    const { after } = solve(model);
    const before = surfaceError(separate.after, shell, 0.64);
    const actual = surfaceError(after, shell, 0.64);
    expect(actual.rms).toBeLessThan(before.rms * 0.4);
    expect(actual.degrees).toBeLessThan(before.degrees * 0.4);
    checkNormals(model.mesh, after);
  });

  it('keeps a shallow step between parallel panels when bridging is on', () => {
    const edge = (x: number, z: number) => -0.126 * Math.tanh((x - 0.105 * z) / 0.169);
    const model = modelOf(
      heightField(2.05, edge, { step: 0.061, ripple: 0.004, noise: 0.0035, seed: 5 }),
    );
    const { after } = solve(model);
    expect(surfaceError(after, edge, 0.64).rms).toBeLessThan(0.005);
    checkNormals(model.mesh, after);
  });

  it.each([5, 44])('follows a rolling surface through its crests and troughs, seed %i', (seed) => {
    const surfaces = [
      (x: number, z: number) =>
        0.19 * Math.cos(3 * x) * Math.cos(2 * z) + 0.16 * x * x - 0.03 * z * z,
      (x: number, z: number) =>
        0.09 * Math.sin(6.5 * x + 1.8 * z * z) + 0.12 * x * x + 0.044 * z * z,
    ];
    for (const height of surfaces) {
      const model = modelOf(
        heightField(1.94, height, { step: 0.061, ripple: 0.006, noise: 0.0035, seed }),
      );
      const { after } = solve(model);
      const before = surfaceError(model.mesh, height),
        actual = surfaceError(after, height);
      expect(actual.degrees).toBeLessThan(before.degrees * 0.65);
      expect(actual.rms).toBeLessThan(0.0045);
      checkNormals(model.mesh, after);
    }
  });

  it.each([5, 38])(
    'keeps rounded ribs and grooves beside a shallow sphere fit, seed %i',
    (seed) => {
      for (const rise of [0.12, -0.12]) {
        const height = (x: number, z: number) =>
          -0.133 * x * x -
          0.096 * z * z +
          0.012 * x * z +
          rise * Math.exp(-(((x - 0.1 * z) / (rise > 0 ? 0.19 : 0.18)) ** 2));
        const model = modelOf(
          heightField(2.05, height, { step: 0.061, ripple: 0.004, noise: 0.0035, seed }),
        );
        const { after } = solve(model);
        const before = surfaceError(model.mesh, height, 0.64);
        const actual = surfaceError(after, height, 0.64);
        expect(actual.rms).toBeLessThan(0.005);
        expect(actual.degrees).toBeLessThan(before.degrees * 0.72);
        checkNormals(model.mesh, after);
      }
    },
  );

  it.each([
    [0.46, 0.49], // Two separately detected runs overlap.
    [0.67, 0.39],
    [0.92, 0.32], // The broad bend is also a good smooth tube fit.
  ])('follows the ribs around a %s mm cable with pitch %s', (radius, pitch) => {
    const { geometry, arc, bend, height, rib } = ribbedBend(radius, pitch);
    const model = modelOf(geometry);
    const { after } = solve(model);
    let error = 0,
      peak = 0,
      sum = 0,
      total = 0,
      count = 0;
    for (let t = 0; t < after.triangleCount; t++) {
      const ids = ([0, 1, 2] as const).map((k) => 3 * weldedCorner(after, t, k));
      const [x, y, z] = [0, 1, 2].map(
        (k) => ids.reduce((s, i) => s + after.position[i + k], 0) / 3,
      );
      const angle = Math.atan2(y, x);
      if (angle < arc * 0.18 || angle > arc * 0.82) continue;
      const rise = Math.hypot(Math.hypot(x, y) - bend, z) - radius,
        c = rib(angle);
      const d = rise - height * c;
      error += d * d;
      peak = Math.max(peak, Math.abs(d));
      sum += rise * c;
      total += c * c;
      count++;
    }
    expect(Math.sqrt(error / count)).toBeLessThan(0.004);
    expect(peak).toBeLessThan(0.018);
    expect(Math.abs(sum / total - height)).toBeLessThan(0.0025);
    checkNormals(model.mesh, after);
  });

  it('resamples a fitted cable without gaps, flips, lost colors or paint IDs', () => {
    const radius = 0.67,
      pitch = 0.39;
    const { geometry, bend, arc, height } = ribbedBend(radius, pitch);
    const colors = Float32Array.from(
      { length: geometry.getAttribute('position').count * 3 },
      (_, i) => (i % 7) / 7,
    );
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
    geometry.computeVertexNormals();
    const model = modelOf(geometry);
    const { mesh } = model;
    const coarse = solve(model);
    expect(coarse.result.mesh).toBeNull();
    const reconstruction = { ...reconstructionDefaults, subdivide: true };
    const { result } = solve(model, { reconstruction });
    const dense = result.mesh!;
    const added = dense.weldedCount - mesh.weldedCount;
    expect(added).toBeGreaterThan(1000);
    expect(dense.triangleCount - mesh.triangleCount).toBe(2 * added);
    expect(result.split.length).toBe(4 * added);
    expect(result.fits?.length).toBe(dense.triangleCount);
    const parent = new Map<number, number>();
    for (let j = 0; j < result.split.length; j += 2)
      parent.set(result.split[j], result.split[j + 1]);
    expect(parent.size).toBe(2 * added);
    const old = new Float32Array(3),
      normal = old.slice();
    let worst = 1,
      wrong = 0;
    for (let t = 0; t < dense.triangleCount; t++) {
      const source = parent.get(t) ?? t;
      if (source >= mesh.triangleCount || result.fits![t] !== result.fits![source]) wrong++;
      triangleNormal(mesh, source, old);
      triangleNormal(dense, t, normal);
      worst = Math.min(worst, dot(normal, 0, old, 0));
    }
    expect(worst).toBeGreaterThan(0);
    expect(wrong).toBe(0);
    // The ends of the fixture are open. Every new edge must still have
    // two incident faces. Shared colors interpolate once per edge.
    const scan = scanOf(dense, result.topology!, model.step, () => {});
    let loose = 0;
    for (let e = 0; e < scan.index.length; e++)
      if (scan.index[e] >= mesh.weldedCount && scan.opposite[scan.opposite[e]] !== e) loose++;
    expect(loose).toBe(0);
    const written = writeRefinedGeometry(geometry, new Matrix4(), dense, result.topology!);
    expect(written.index!.count).toBe(dense.triangleCount * 3);
    const tint = written.getAttribute('color');
    expect(tint.count).toBe(written.getAttribute('position').count);
    const g = mesh.vertexCount;
    const endpoints = new Set<number>();
    const w = dense.weldOf[g];
    for (
      let j = result.topology!.neighbourStart[w];
      j < result.topology!.neighbourStart[w + 1];
      j++
    ) {
      const v = result.topology!.neighbours[j];
      if (v < mesh.weldedCount) endpoints.add(v);
    }
    const [a, b] = [...endpoints].map((v) => mesh.weldOf.indexOf(v));
    expect(tint.getX(g)).toBeCloseTo((colors[3 * a] + colors[3 * b]) / 2, 6);
    // Use analytic normals at triangle interiors, so simply dividing
    // flat faces into four would not satisfy this check.
    const angleError = (m: RefineMesh) => {
      let sum = 0,
        count = 0;
      for (let t = 0; t < m.triangleCount; t++) {
        const ids = ([0, 1, 2] as const).map((k) => 3 * weldedCorner(m, t, k));
        const [x, y, z] = [0, 1, 2].map((k) => ids.reduce((s, i) => s + m.position[i + k] / 3, 0));
        const angle = Math.atan2(y, x);
        if (angle < 0.18 * arc || angle > 0.82 * arc) continue;
        const r = Math.hypot(x, y),
          d = Math.hypot(r - bend, z);
        const f = (2 * Math.PI * bend) / pitch;
        const slope = (f * height * Math.sin(f * angle)) / r;
        const goal = [
          (((r - bend) * x) / d - y * slope) / r,
          (((r - bend) * y) / d + x * slope) / r,
          z / d,
        ];
        triangleNormal(m, t, normal);
        sum +=
          Math.acos(Math.min(1, Math.max(-1, dot(normal, 0, goal, 0) / Math.hypot(...goal)))) ** 2;
        count++;
      }
      return Math.sqrt(sum / count);
    };
    expect(angleError(dense)).toBeLessThan(0.75 * angleError(coarse.after));
    const triangles = Uint32Array.from({ length: mesh.triangleCount }, (_, i) => i);
    expect(solve(model, { triangles, reconstruction }).result.mesh).toBeNull();
  });

  it('keeps a shallow compound curve and distinguishes a repeated rib from a single seam', () => {
    const support = (x: number, z: number) => -0.127 * x * x - 0.074 * z * z + 0.038 * x * z;
    const across = (x: number, z: number) => 0.877 * x + 0.48 * z;
    const rib = (x: number, z: number) => Math.cos((2 * Math.PI * across(x, z)) / 0.365);
    const samples = { step: 0.061, ripple: 0.001, noise: 0.002 };
    const height = 0.014;
    // Measure on the actual triangle interiors, including interpolation error.
    function relief(mesh: RefineMesh) {
      let weighted = 0,
        total = 0,
        error = 0,
        count = 0;
      for (let t = 0; t < mesh.triangleCount; t++) {
        const ids = ([0, 1, 2] as const).map((k) => 3 * weldedCorner(mesh, t, k));
        const [x, y, z] = [0, 1, 2].map(
          (k) => ids.reduce((s, i) => s + mesh.position[i + k], 0) / 3,
        );
        if (Math.max(Math.abs(x), Math.abs(z)) > 1.3) continue;
        const rise = y - support(x, z),
          c = rib(x, z);
        weighted += rise * c;
        total += c * c;
        error += rise * rise;
        count++;
      }
      return { amplitude: weighted / total, rms: Math.sqrt(error / count) };
    }
    const panel = modelOf(heightField(1.82, (x, z) => support(x, z) + height * rib(x, z), samples));
    const full = solve(panel),
      flat = solve(panel, {
        reconstruction: { ...reconstructionDefaults, detail: 0 },
      });
    expect(Math.abs(relief(full.after).amplitude - height)).toBeLessThan(0.0015);
    expect(relief(flat.after).rms).toBeLessThan(0.002);
    checkNormals(panel.mesh, full.after);

    const seam = modelOf(
      heightField(
        1.82,
        (x, z) => support(x, z) + 0.036 * Math.exp(-((across(x, z) / 0.083) ** 2)),
        samples,
      ),
    );
    const { after } = solve(seam);
    expect(relief(after).rms).toBeLessThan(0.0045);
    expect(Math.abs(relief(after).amplitude)).toBeLessThan(0.001);
    checkNormals(seam.mesh, after);
  });

  it('preserves exact facets and sharp corners', () => {
    const model = modelOf(new BoxGeometry(2, 2, 2, 14, 14, 14), new Matrix4().makeRotationY(0.44));
    const { result } = solve(model);
    expect(result.moved.length).toBe(0);
    expect(result.held).toBe(0);
  });

  it('meets the cylinder wall at both flat ends around the entire circumference', () => {
    const model = modelOf(softCylinder(1.35, 0.9, 0.13));
    const { after } = solve(model);
    const error = ({ position: p, weldedCount }: RefineMesh) => {
      const bins = new Float64Array(64).fill(Infinity);
      for (let v = 0; v < weldedCount; v++) {
        const x = p[v * 3],
          y = p[v * 3 + 1],
          z = p[v * 3 + 2];
        const sector =
          (Math.floor((Math.atan2(x, z) / (2 * Math.PI) + 1) * 32) % 32) + (y > 0 ? 32 : 0);
        bins[sector] = Math.min(
          bins[sector],
          Math.hypot(Math.hypot(x, z) - 1.35, Math.abs(y) - 0.9),
        );
      }
      return Math.max(...bins);
    };
    expect(error(model.mesh)).toBeGreaterThan(0.05);
    expect(error(after)).toBeLessThan(0.008);
    checkNormals(model.mesh, after);
  });

  it('confirms a round end across a seam without capping a recess, boss or taper', () => {
    const r = 1.35;
    for (const kind of ['seam', 'boss', 'recess', 'taper']) {
      const end: [number, number][] =
        kind === 'boss' || kind === 'recess'
          ? [
              [0.4, 0.9],
              [0.4, kind === 'boss' ? 1.08 : 0.7],
              [0, kind === 'boss' ? 1.08 : 0.7],
            ]
          : [[0, 0.9]];
      const g = roundedLathe(
        [
          [0, -1.1],
          [0.7 * r, -1.1],
          [0.7 * r, 0.15],
          [kind === 'taper' ? r + 0.22 : r, 0.15],
          [r, 0.9],
          ...end,
        ],
        0.13,
        { indexed: true, ripple: 0.012, step: 0.06, noise: 0.002, seed: 3 },
      );
      if (kind === 'seam') {
        const p = g.getAttribute('position');
        for (let v = 0; v < p.count; v++) {
          const y = p.getY(v);
          const seam = Math.exp(-((p.getX(v) - 0.125) ** 2) / 0.022) * 0.086 * (p.getZ(v) / r) ** 3;
          p.setY(v, y + Math.max(0, (y - 0.56) / 0.34) * seam);
        }
      }
      const model = modelOf(g);
      const { mesh, topology, step } = model;
      const scan = scanOf(mesh, topology, step, () => {});
      const field = measure(scan);
      const { scan: fitted } = fitForms(scan, field, () => {});
      const measured = measure(fitted);
      const profiles = fitProfiles(fitted, measured, ridges(fitted, measured), true);
      const ends = fitRoundEnds(scan, field, profiles, new Set());
      const rim = ends.flatMap(({ constraints }) =>
        [...constraints].filter(([v, q]) => q.bits === 3 && mesh.position[v * 3 + 1] > 0.65),
      );
      if (kind !== 'seam') {
        expect(rim, kind).toHaveLength(0);
        continue;
      }
      expect(rim.length).toBeGreaterThan(100);
      const { after } = solve(model);
      const p = after.position;
      for (const [v] of rim) {
        const radial = Math.hypot(p[3 * v], p[3 * v + 2]) - r;
        expect(Math.hypot(radial, p[3 * v + 1] - 0.9)).toBeLessThan(0.008);
      }
      checkNormals(mesh, after);
    }
  });

  it('locates both circles of a softened collar and leaves a gradual taper in place', () => {
    const pose = new Matrix4().makeRotationX(-0.82).multiply(new Matrix4().makeRotationZ(0.95));
    const local = pose.clone().invert();
    const small = 0.51,
      large = 0.75;
    for (const step of [0.058, 0.073])
      for (const transition of [0, 0.08, 0.33]) {
        const g = roundedLathe(
          [
            [0, -1.8],
            [large, -1.8],
            [large, -transition],
            [small, transition],
            [small, 1.8],
            [0, 1.8],
          ],
          transition ? 0.123 : 0.11,
          { step, indexed: true, ripple: 0.006, noise: 0.002, seed: 3 },
        );
        const model = modelOf(g, pose);
        const { after } = solve(model);
        // Check the entire circumference. A fit to only the visible half
        // must not pass by finding one close sample on each edge.
        for (const radius of [small, large]) {
          const errors = ({ position, weldedCount }: RefineMesh) => {
            const bins = new Float64Array(32).fill(Infinity);
            const point = new Vector3();
            for (let i = 0; i < weldedCount; i++) {
              const { x, y, z } = point.fromArray(position, 3 * i).applyMatrix4(local);
              const b = Math.floor((Math.atan2(z, x) + Math.PI) * (16 / Math.PI)) % 32;
              bins[b] = Math.min(bins[b], Math.hypot(Math.hypot(x, z) - radius, y));
            }
            return bins;
          };
          expect(Math.min(...errors(model.mesh))).toBeGreaterThan(0.034);
          if (transition > 0.2) expect(Math.min(...errors(after))).toBeGreaterThan(0.085);
          else expect(Math.max(...errors(after))).toBeLessThan(0.01);
        }
        expect(closedMesh(after)).toBe(true);
        checkNormals(model.mesh, after);
      }
  });

  it('distinguishes small rectangular tips from round pegs in arbitrary poses', () => {
    const pose = new Matrix4().makeRotationX(0.69).multiply(new Matrix4().makeRotationZ(-0.88));
    const samples = { step: 0.063, ripple: 0.006, noise: 0.002 };
    for (const w of [0.31, 0.36, 0.39, 0.42, 0.47, 0.49]) {
      for (const fillet of [0.094, 0.135, 0.162]) {
        const { mesh, topology, step } = modelOf(softCylinder(w, 1, fillet, samples), pose);
        const scan = scanOf(mesh, topology, step, () => {});
        const field = measure(scan);
        const claimed = new Set<number>();
        fitPosts(scan, field, fitProfiles(scan, field, [], true), claimed);
        expect(claimed.size).toBe(0);

        const model = modelOf(softBox([w, 1, 0.9 * w], fillet, samples), pose);
        const { after } = solve(model);
        for (const x of [w, -w])
          for (const y of [1, -1])
            for (const z of [0.9 * w, -0.9 * w]) {
              const target = new Vector3(x, y, z).applyMatrix4(pose).toArray();
              let error = Infinity;
              for (let v = 0; v < after.weldedCount; v++)
                error = Math.min(error, dist(target, 0, after.position, v * 3));
              expect(error).toBeLessThan(0.02);
            }
        expect(closedMesh(after)).toBe(true);
        checkNormals(model.mesh, after);
      }
    }
  });

  it('recovers the corners of a bent strip with one steeply angled side', () => {
    const pose = new Matrix4().makeRotationX(0.69).multiply(new Matrix4().makeRotationZ(-0.88));
    for (const step of [0.051, 0.061, 0.071]) {
      const geometry = softBox([0.48, 0.35, 1.24], 0.15, {
        indexed: true,
        ripple: 0.004,
        noise: 0.0015,
        step,
        seed: 2,
      });
      const points = geometry.getAttribute('position');
      for (let i = 0; i < points.count; i++) {
        const x = points.getX(i),
          y = points.getY(i),
          z = 1.24 - points.getZ(i);
        const u = (0.48 + x) / 0.96;
        points.setXYZ(
          i,
          x + z * (0.14 * u - 0.72 * (1 - u)),
          y + 0.175 * z * z - 0.053 * z + 0.067 * x * x,
          -z,
        );
      }
      geometry.computeVertexNormals();
      const model = modelOf(geometry, pose);
      const { after } = solve(model);
      for (const x of [-0.48, 0.48])
        for (const y of [-0.35, 0.35]) {
          const target = new Vector3(x, y + 0.067 * x * x, 0).applyMatrix4(pose).toArray();
          const error = ({ position, weldedCount }: RefineMesh) => {
            let best = Infinity;
            for (let v = 0; v < weldedCount; v++)
              best = Math.min(best, dist(position, 3 * v, target, 0));
            return best;
          };
          expect(error(model.mesh)).toBeGreaterThan(0.08);
          expect(error(after)).toBeLessThan(0.035);
        }
      expect(closedMesh(after)).toBe(true);
      checkNormals(model.mesh, after);
    }
  });

  it('reconstructs all corners of a plate while keeping its rounded relief', () => {
    const { geometry, rivets } = rivetedPlate();
    const model = modelOf(geometry);
    const { after } = solve(model);
    const { after: smoothed } = solve(model, {
      reconstruction: { ...reconstructionDefaults, detail: 0 },
    });
    for (const x of [3, -3])
      for (const y of [0.5, -0.5])
        for (const z of [2, -2]) {
          let error = Infinity;
          for (let v = 0; v < after.weldedCount; v++)
            error = Math.min(error, dist([x, y, z], 0, after.position, v * 3));
          expect(error).toBeLessThan(0.006);
        }
    for (const rivet of rivets) {
      const height = ({ position: p, weldedCount }: RefineMesh) => {
        let peak = 0;
        for (let v = 0; v < weldedCount; v++) {
          if (Math.hypot(p[v * 3] - rivet.x, p[v * 3 + 2] - rivet.z) < rivet.radius)
            peak = Math.max(peak, p[v * 3 + 1] - 0.5);
        }
        return peak;
      };
      expect(Math.abs(height(after) - rivet.height)).toBeLessThan(0.015);
      expect(height(smoothed)).toBeLessThan(height(after) * 0.75);
    }
    expect(closedMesh(after)).toBe(true);
    checkNormals(model.mesh, after);
  });

  it('identifies only detached specks and keeps surviving colors and normals on apply', () => {
    for (const indexed of [false, true]) {
      const g = speckledSphere(indexed);
      const count = g.getAttribute('position').count;
      g.setAttribute(
        'color',
        new Float32BufferAttribute(
          Float32Array.from({ length: count * 3 }, (_, i) => (i % 47) / 46),
          3,
        ),
      );
      const model = modelOf(g);
      const { after, result } = solve(model);
      const n = after.triangleCount;
      expect(result.specks?.count).toBe(2);
      const omitted = result.specks!.triangles;
      expect(omitted).toEqual(
        Uint32Array.from([0, 1, ...Array.from({ length: 12 }, (_, i) => n - 24 + i)]),
      );
      const input = Uint32Array.from({ length: n }, (_, i) => i);
      expect(solve(model, { triangles: input }).result.specks).toBeUndefined();
      const full = writeRefinedGeometry(g, new Matrix4(), after, model.topology);
      const reduced = writeRefinedGeometry(g, new Matrix4(), after, model.topology, omitted);
      expect(full.boundingBox!.max.x).toBe(4);
      expect(reduced.boundingBox!.max.x).toBeCloseTo(1.8, 5);
      expect(!!reduced.index).toBe(indexed);
      expect(modelOf(reduced).mesh.triangleCount).toBe(n - 14);
      expect(closedMesh(modelOf(reduced).mesh)).toBe(true);
      const kept = input.filter((t) => !omitted.includes(t));
      for (const key of ['position', 'normal', 'color']) {
        const a = full.getAttribute(key),
          b = reduced.getAttribute(key);
        let error = 0;
        for (let i = 0; i < kept.length * 3; i++) {
          const c = kept[Math.floor(i / 3)] * 3 + (i % 3);
          const from = full.index?.getX(c) ?? c,
            to = reduced.index?.getX(i) ?? i;
          for (let k = 0; k < 3; k++)
            error = Math.max(error, Math.abs(a.array[3 * from + k] - b.array[3 * to + k]));
        }
        expect(error).toBe(0);
      }
    }
  });

  it('keeps the closed mesh, scales the fit, and ignores hidden filter settings', () => {
    const model = modelOf(rippledSphere(1.2, { step: 0.095 }));
    const p = model.mesh.position.slice();
    const { after: full } = solve(model, { square: 1, sharpen: 0 });
    const { after: half } = solve(model, {
      reconstruction: { ...reconstructionDefaults, strength: 0.5 },
    });
    const { result } = solve(model, { reconstruction: { ...reconstructionDefaults, strength: 0 } });
    expect(result.moved.length).toBe(0);
    const radialError = ({ position: q, weldedCount: n }: RefineMesh) => {
      let sum = 0;
      for (let v = 0; v < n; v++)
        sum += (Math.hypot(q[3 * v], q[3 * v + 1], q[3 * v + 2]) - 1.2) ** 2;
      return Math.sqrt(sum / n);
    };
    expect(radialError(full)).toBeLessThan(radialError(model.mesh) * 0.5);
    expect(radialError(half)).toBeGreaterThan(radialError(full));
    expect(radialError(half)).toBeLessThan(radialError(model.mesh));
    expect(closedMesh(full)).toBe(true);
    expect(model.mesh.position).toEqual(p);
    checkNormals(model.mesh, full);
  });

  it('blends two strengths on one fit and maps only the surfaces that moved', () => {
    const model = modelOf(rippledSphere(1.2, { step: 0.095 }));
    const { mesh } = model;
    const paint: number[] = [];
    for (let t = 0; t < mesh.triangleCount; t++)
      if (([0, 1, 2] as const).every((k) => mesh.position[weldedCorner(mesh, t, k) * 3] > 0))
        paint.push(t);
    const triangles = Uint32Array.from(paint);
    const reconstruction = { ...reconstructionDefaults, outside: 0.28 };
    const { after: full } = solve(model);
    const { after: mixed, result } = solve(model, { triangles, reconstruction });
    expect(result.fits?.length).toBe(mesh.triangleCount);
    expect(result.fits?.filter((v) => v === fitTint.ball).length).toBeGreaterThan(
      mesh.triangleCount * 0.9,
    );
    const { after: local, result: areas } = solve(model, { triangles });
    const { after: protectedPart } = solve(model, {
      triangles,
      reconstruction: { ...reconstruction, strength: 0 },
    });
    const painted = new Set(paint);
    expect(areas.fits?.some((v, t) => v !== 0 && !painted.has(t))).toBe(false);
    let middle = 0;
    for (let v = 0; v < mesh.weldedCount; v++) {
      const i = 3 * v,
        x = mesh.position[i];
      const move = (m: RefineMesh) => dist(m.position, i, mesh.position, i);
      const raw = move(full);
      if (x > 0.75) {
        expect(move(protectedPart)).toBe(0);
        expect(move(mixed)).toBeCloseTo(raw, 5);
      } else if (x < -0.75) {
        expect(move(local)).toBe(0);
        expect(move(mixed)).toBeCloseTo(raw * 0.28, 5);
      } else if (raw > 0.001 && move(mixed) > raw * 0.32 && move(mixed) < raw * 0.95) middle++;
    }
    expect(middle).toBeGreaterThan(20);
    checkNormals(mesh, mixed);
    expect(solve(model, { triangles: new Uint32Array(), reconstruction }).result.moved.length).toBe(
      0,
    );
  });

  it.each([
    { defect: 'raised seam', height: 0.162, width: 0.56, tolerance: 0.004 },
    { defect: 'recessed seam', height: -0.16, width: 0.56, tolerance: 0.004 },
    { defect: 'narrow stroke', height: 0.162, width: 0.29, tolerance: 0.008 },
  ])('rebuilds a $defect from both sides of a curved strip', ({ height, width, tolerance }) => {
    const surface = (x: number, z: number) => -0.13 * x * x - 0.086 * z * z;
    const across = (x: number, z: number) => x - 0.23 * Math.sin(2.7 * z);
    const model = modelOf(
      heightField(
        1.66,
        (x, z) => surface(x, z) + height * Math.exp(-((across(x, z) / 0.128) ** 2)),
        { step: 0.061, ripple: 0.002, noise: 0.001 },
      ),
    );
    const { mesh } = model;
    const p = mesh.position;
    const fixed = new Set<number>(),
      paint: number[] = [];
    for (let t = 0; t < mesh.triangleCount; t++) {
      const ids = ([0, 1, 2] as const).map((k) => weldedCorner(mesh, t, k));
      if (
        ids.every(
          (v) => Math.abs(across(p[3 * v], p[3 * v + 2])) < width && Math.abs(p[3 * v + 2]) < 1.52,
        )
      )
        paint.push(t);
      else for (const v of ids) fixed.add(v);
    }
    const input = {
      triangles: Uint32Array.from(paint),
      reconstruction: { ...reconstructionDefaults, heal: true },
    };
    const { after, result } = solve(model, input);
    const rms = ({ position: q }: RefineMesh) => {
      let error = 0,
        count = 0;
      for (let i = 0; i < mesh.weldedCount * 3; i += 3) {
        if (Math.abs(across(p[i], p[i + 2])) > 0.125 || Math.abs(p[i + 2]) > 1.14) continue;
        error += (q[i + 1] - surface(q[i], q[i + 2])) ** 2;
        count++;
      }
      return Math.sqrt(error / count);
    };
    expect(rms(mesh)).toBeGreaterThan(0.12);
    expect(rms(after)).toBeLessThan(tolerance);
    expect(result.moved.some((v) => fixed.has(v))).toBe(false);
    expect(new Set(result.fits)).toEqual(new Set([0, fitTint.seam]));
    expect(result.creases.length).toBe(0);
    checkNormals(mesh, after);
    if (height < 0) {
      // Clean the rest too. The general fit should see the rejoined
      // surface, not lock onto the two sides of the groove.
      const mixed = solve(model, {
        ...input,
        reconstruction: { ...input.reconstruction, outside: 0.4 },
      });
      expect(rms(mixed.after)).toBeLessThan(0.01);
      expect(mixed.result.moved.some((v) => fixed.has(v))).toBe(true);
      expect(mixed.result.fits?.includes(fitTint.seam)).toBe(true);
      checkNormals(mesh, mixed.after);
    }
  });

  it('requires unpainted support for a stroke and ignores the brush switch on the whole part', () => {
    const model = modelOf(rippledSphere(1.2, { step: 0.095 }));
    const triangles = Uint32Array.from({ length: model.mesh.triangleCount }, (_, i) => i);
    const reconstruction = { ...reconstructionDefaults, heal: true };
    const blank = solve(model, { triangles, reconstruction });
    expect(blank.result.moved.length).toBe(0);
    expect(blank.result.fits).toBeUndefined();
    const full = solve(model, { reconstruction });
    expect(full.result.moved.length).toBeGreaterThan(0);
    expect(full.after.position).toEqual(solve(model).after.position);
    expect(full.result.fits?.includes(fitTint.seam)).toBe(false);
  });

  it('only moves painted interiors and keeps open borders and marked creases fixed', () => {
    const model = modelOf(
      heightField(1.5, (x, z) => 0.05 * Math.cos(x * 12) * Math.cos(z * 5), { step: 0.09 }),
    );
    const { mesh, topology } = model;
    const painted: number[] = [];
    const fixed = new Set<number>();
    for (let t = 0; t < mesh.triangleCount; t++) {
      const ids = [weldedCorner(mesh, t, 0), weldedCorner(mesh, t, 1), weldedCorner(mesh, t, 2)];
      if (ids.every((v) => mesh.position[3 * v] < 0.3)) painted.push(t);
      else for (const v of ids) fixed.add(v);
    }
    for (let v = 0; v < mesh.weldedCount; v++) {
      if (
        topology.triangleStart[v + 1] - topology.triangleStart[v] !==
        topology.neighbourStart[v + 1] - topology.neighbourStart[v]
      )
        fixed.add(v);
      if (Math.abs(mesh.position[3 * v] + 0.5) < 0.055) {
        mesh.crease[v] = 1;
        fixed.add(v);
      }
    }
    const { result } = solve(model, { triangles: Uint32Array.from(painted) });
    expect(result.moved.length).toBeGreaterThan(150);
    expect(result.moved.some((v) => fixed.has(v))).toBe(false);
    expect(result.creases.some((v) => fixed.has(v))).toBe(false);
    expect(solve(model, { triangles: new Uint32Array() }).result.moved.length).toBe(0);
  });

  it('propagates area corrections to previously valid faces in traversal order', () => {
    const { mesh, topology, step } = modelOf(new PlaneGeometry(8, 8, 8, 8));
    let rounds = 0;
    const scan = scanOf(mesh, topology, step, () => rounds++);
    const normals = new Float64Array(scan.index.length);
    const areas = new Float64Array(mesh.triangleCount);
    const faces = Array.from(areas, (_, i) => 3 * i);
    for (const i of faces) areas[i / 3] = faceNormal(mesh.position, scan.index, i, normals);
    const pin = new Float32Array(mesh.weldedCount);
    const mobility = new Float32Array(mesh.weldedCount).fill(1);
    const actual = mesh.position.slice();
    for (let i = 0; i < actual.length; i += 3) {
      if (actual[i] === 0 && actual[i + 1] === 0) {
        actual[i] = 3.7;
        actual[i + 1] = 1.1;
      }
    }
    const reference = actual.slice();
    redistribute(scan, actual, pin, mobility, normals, areas);
    expect(rounds).toBeGreaterThan(1);
    // The local projection always visits all supplied faces for one round.
    for (let pass = 0; pass < 18; pass++)
      redistribute(scan, reference, pin, mobility, normals, areas, undefined, faces);
    expect(actual).toEqual(reference);
  });

  it('keeps a fitted plane flat where the source turned up into a lip', () => {
    const { mesh, topology, step } = modelOf(
      heightField(1, () => 0, { step: 0.08, ripple: 0.001 }),
    );
    const scan = scanOf(mesh, topology, step, () => {});
    let peak = 0;
    const radius = (i: number) => Math.hypot(mesh.position[i], mesh.position[i + 2]);
    for (let i = 0; i < mesh.weldedCount * 3; i += 3) if (radius(i) < radius(peak)) peak = i;
    mesh.position[peak + 1] = 1.95 * step;
    const proposal = mesh.position.slice();
    for (let i = 1; i < mesh.weldedCount * 3; i += 3) proposal[i] = 0;
    const { position } = safePositions(
      scan,
      proposal,
      new Float32Array(mesh.weldedCount),
      new Uint8Array(mesh.weldedCount).fill(1),
      1,
      () => {},
    );
    let error = 0;
    for (let i = 1; i < mesh.weldedCount * 3; i += 3)
      error = Math.max(error, Math.abs(position[i]));
    expect(error).toBeLessThan(1e-7);
  });

  it('limits sideways motion without denting a smooth fitted wall', () => {
    const { mesh, topology, step } = modelOf(
      heightField(1, () => 0, { step: 0.08, ripple: 0.004 }),
    );
    const scan = scanOf(mesh, topology, step, () => {});
    const proposal = mesh.position.slice();
    for (let v = 0; v < mesh.weldedCount; v++) {
      proposal[3 * v] += step * 5.4;
      proposal[3 * v + 1] = step * 0.8;
    }
    const { position } = safePositions(
      scan,
      proposal,
      new Float32Array(mesh.weldedCount),
      new Uint8Array(mesh.weldedCount).fill(1),
      1,
      () => {},
    );
    let error = 0,
      moved = 0;
    for (let i = 0; i < mesh.weldedCount * 3; i += 3) {
      error = Math.max(error, Math.abs(position[i + 1] - proposal[i + 1]));
      moved = Math.max(moved, dist(mesh.position, i, position, i));
    }
    expect(error).toBeLessThan(0.00001);
    expect(moved).toBeCloseTo(4.1 * step, 6);
  });

  it('smooths a shallow dimple at a patch border without flattening a corner or moving fixed details', () => {
    const { mesh, topology, step } = modelOf(new PlaneGeometry(4, 1, 40, 10));
    const scan = scanOf(mesh, topology, step, () => {});
    const pin = new Float32Array(mesh.weldedCount);
    const mobility = new Float32Array(mesh.weldedCount).fill(1);
    const row = [4, 12, 20, 28, 36].map((x) => mesh.weldOf[x + 5 * 41]);
    const [dent, corner, fixed, crease, distant] = row;
    const height = (v: number) => mesh.position[3 * v + 2];
    for (const v of row) mesh.position[3 * v + 2] = v === corner ? step : -0.12 * step;
    mobility[fixed] = 0;
    pin[crease] = 1;
    const before = row.map(height);
    const transition = new Map(row.slice(0, -1).map((v) => [v, mobility[v]]));
    settlePatchBorders(scan, pin, mobility, transition);
    expect(Math.abs(height(dent))).toBeLessThan(0.03 * step);
    expect([corner, fixed, crease, distant].map(height)).toEqual(before.slice(1));
  });

  it('relaxes a sharp join between patches without changing a supported crease or a fixed wall', () => {
    const geometry = new BufferGeometry();
    geometry.setAttribute(
      'position',
      new Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0], 3),
    );
    geometry.setIndex([0, 1, 2, 1, 0, 3]);
    const { mesh, topology, step } = modelOf(geometry);
    const scan = scanOf(mesh, topology, step, () => {});
    const [u, v, a, b] = mesh.weldOf;
    const proposal = mesh.position.slice();
    proposal[3 * u + 2] = proposal[3 * v + 2] = 1;
    const pin = new Float32Array(mesh.weldedCount);
    const mobility = new Float32Array(mesh.weldedCount).fill(1);
    mobility[a] = mobility[b] = 0;
    const actual = proposal.slice();
    pin[u] = pin[v] = 1;
    settleJoins(scan, actual, pin, mobility.slice());
    expect(actual).toEqual(proposal);
    pin.fill(0);
    settleJoins(scan, actual, pin, mobility);
    expect(dist(actual, 3 * a, proposal, 3 * a)).toBe(0);
    expect(dist(actual, 3 * b, proposal, 3 * b)).toBe(0);
    const left = new Float32Array(3),
      right = new Float32Array(3);
    triangleNormal({ ...mesh, position: actual }, 0, left);
    triangleNormal({ ...mesh, position: actual }, 1, right);
    expect(dot(left, 0, right, 0)).toBeGreaterThan(0.94);
    checkNormals(mesh, { ...mesh, position: actual });
  });

  it('straightens a notch along a sharp ridge without rounding its cross section or moving its anchors', () => {
    // A 90 degree edge with two planar flanks and uneven sampling along its length.
    const vertices: number[] = [],
      faces: number[] = [];
    for (let row = 0; row <= 20; row++) {
      for (const x of [-1, 0, 1]) vertices.push(x, -Math.abs(x), row + 0.14 * (row % 2));
      if (!row) continue;
      for (const i of [row * 3 - 3, row * 3 - 2]) faces.push(i, i + 3, i + 1, i + 1, i + 3, i + 4);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
    geometry.setIndex(faces);
    const { mesh, topology, step } = modelOf(geometry);
    const scan = scanOf(mesh, topology, step, () => {});
    const v = (row: number) => mesh.weldOf[row * 3 + 1];
    const pin = new Float32Array(mesh.weldedCount);
    const mobility = new Float32Array(mesh.weldedCount).fill(1);
    for (let row = 0; row <= 20; row++) {
      pin[v(row)] = 1;
      if (row >= 13) mobility[v(row)] = 0;
    }
    const after = mesh.position.slice();
    after[3 * v(10) + 1] = -0.17;
    after[3 * v(11) + 1] = 0.055;
    settleJoins(scan, after, pin, mobility);
    for (let row = 0; row <= 20; row++) {
      const i = 3 * v(row);
      if (!row || row >= 13) expect(dist(after, i, mesh.position, i)).toBe(0);
      expect(Math.abs(after[i + 1])).toBeLessThan(0.05);
      if (row === 20) break;
      const left = new Float32Array(3),
        right = new Float32Array(3);
      triangleNormal({ ...mesh, position: after }, 4 * row + 1, left);
      triangleNormal({ ...mesh, position: after }, 4 * row + 2, right);
      expect(Math.abs(dot(left, 0, right, 0))).toBeLessThan(0.1);
    }
    checkNormals(mesh, { ...mesh, position: after });
  });

  it('admits a lone sliver to fold repair while still holding folds in the surrounding sheet', () => {
    function held(width: number, raised: number, repair: boolean) {
      const geometry = new BufferGeometry();
      geometry.setAttribute(
        'position',
        new Float32BufferAttribute(
          [-1, 0, 0, 1, 0, 0, 0, -width, 0.01, 0, -1, 0, 1, 1, raised, -1, 1, 0],
          3,
        ),
      );
      geometry.setIndex([0, 1, 2, 1, 0, 3, 2, 1, 4, 0, 2, 5]);
      const { mesh, topology } = modelOf(geometry);
      return foldedFanTest(mesh, topology, repair)(mesh.weldOf[1]);
    }
    expect(held(0.02, 0, false)).toBe(true);
    expect(held(0.02, 0, true)).toBe(false);
    expect(held(0.2, 0, true)).toBe(true);
    expect(held(0.02, 0.9, true)).toBe(true);
  });

  it('only straightens a backwards sliver with fold repair and three agreeing neighbours', () => {
    function turn(repair: boolean, raised: number) {
      const geometry = new BufferGeometry();
      geometry.setAttribute(
        'position',
        new Float32BufferAttribute(
          [-1, 0, 0, 1, 0, 0, 0, -0.002, 0.015, 0, -1, 0, 1, 1, raised, -1, 1, 0],
          3,
        ),
      );
      geometry.setIndex([0, 1, 2, 1, 0, 3, 2, 1, 4, 0, 2, 5]);
      const { mesh, topology, step } = modelOf(geometry);
      const scan = scanOf(mesh, topology, step, () => {});
      const proposal = mesh.position.slice();
      proposal.set([0, 0.35, 0], mesh.weldOf[2] * 3);
      const { position } = safePositions(
        scan,
        proposal,
        new Float32Array(6),
        new Uint8Array(6).fill(1),
        1,
        () => {},
        repair,
      );
      const before = new Float32Array(3),
        after = new Float32Array(3);
      triangleNormal(mesh, 0, before);
      triangleNormal({ ...mesh, position }, 0, after);
      return dot(before, 0, after, 0);
    }
    expect(turn(false, 0)).toBeGreaterThan(0);
    expect(turn(true, 0)).toBeLessThan(0);
    expect(turn(true, 0.8)).toBeGreaterThan(0);
  });

  it('backs off a new crossing even when neither face has flipped', () => {
    const geometry = new BufferGeometry();
    geometry.setAttribute(
      'position',
      new Float32BufferAttribute(
        [0, 0, 0, 2, 0, 0, 0, 2, 0, 0.3, 0.3, 0.15, 0.8, 0.3, 0.15, 0.3, 0.8, 0.15],
        3,
      ),
    );
    const { mesh, topology, step } = modelOf(geometry);
    const scan = scanOf(mesh, topology, step, () => {});
    const p = mesh.position.slice();
    p[11] = -0.18;
    const { position, held } = safePositions(
      scan,
      p,
      new Float32Array(6),
      new Uint8Array(6).fill(1),
      1,
      () => {},
    );
    expect(held).toBeGreaterThan(0);
    expect(position[11]).toBeGreaterThan(0);
    expect(position[11]).toBeLessThan(mesh.position[11]);
  });

  it('reports progress and cancels during fitting without writing to the scan', () => {
    const { mesh, topology, step, noise } = modelOf(rippledSphere(1, { step: 0.11 }));
    const p = mesh.position.slice();
    const controller = new AbortController();
    const progress: number[] = [];
    const run = () =>
      cleanSurface(
        mesh,
        topology,
        noise,
        step,
        options,
        (value) => {
          progress.push(value);
          if (value > 0.5) controller.abort();
        },
        controller.signal,
      );
    expect(run).toThrow(expect.objectContaining({ name: 'AbortError' }));
    expect(progress[0]).toBe(0);
    expect(progress.at(-1)).toBeGreaterThan(0.5);
    expect(progress).toEqual(progress.slice().sort((a, b) => a - b));
    expect(mesh.position).toEqual(p);
  });
});
