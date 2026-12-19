import { describe, expect, it } from 'vitest';
import { Matrix4, PlaneGeometry } from 'three';
import {
  type CleanResult,
  type CleanSettings,
  autoCleanSize,
  cleanDefaults,
  cleanPlan,
  cleanSurface,
  hardSurfaceDefaults,
  maxCleanDepth,
  maxCleanSize,
  minCleanSize,
} from '../../src/core/refine-clean';
import { cleanRefineJob } from '../../src/core/refine-job';
import { type RefineMesh, buildTopology, weldedCorner } from '../../src/core/refine-mesh';
import { squareCorners } from '../../src/core/refine-square';
import { autoRule, cleanDepthMax, cleanSizeRange } from '../../src/components/refine-panel';
import { closedMesh, modelOf } from '../helpers/refine';
import { heightField, rippledSphere, rivetedPlate, softBox, softStep } from '../helpers/soft-edges';

type Model = ReturnType<typeof modelOf>;
const off: CleanSettings = { smooth: 0, sharpen: 0, depth: 0, square: 0, size: null };

/** The model's mesh with a clean applied: new positions and corners, and the result. */
function cleaned(
  model: Model,
  settings: Partial<CleanSettings>,
  triangles: Uint32Array | null = null,
) {
  const result = cleanSurface(model.mesh, model.topology, model.noise, model.step, {
    ...off,
    ...settings,
    triangles,
  });
  const position = model.mesh.position.slice();
  result.moved.forEach((v, i) => {
    for (let a = 0; a < 3; a++) position[v * 3 + a] = result.position[i * 3 + a];
  });
  const corners = model.mesh.corners.slice();
  result.triangles.forEach((t, i) => corners.set(result.corners.subarray(i * 3, i * 3 + 3), t * 3));
  const mesh: RefineMesh = { ...model.mesh, position, corners };
  return { position, corners, mesh, result };
}

/** Each rivet's height over the plate top (y = 0.5), and the RMS height of the plate far from them. */
function plate(position: Float64Array, rivets: { x: number; z: number }[], top = 0.5, yScale = 1) {
  const peaks = rivets.map(() => -Infinity);
  let squares = 0,
    count = 0;
  for (let v = 0; v < position.length / 3; v++) {
    const x = position[v * 3],
      y = position[v * 3 + 1] / yScale,
      z = position[v * 3 + 2];
    if (y < top - 0.2) continue;
    rivets.forEach((r, i) => {
      if (Math.hypot(x - r.x, z - r.z) < 0.15) peaks[i] = Math.max(peaks[i], y - top);
    });
    if (rivets.every((r) => Math.hypot(x - r.x, z - r.z) > 0.8) && Math.abs(x) < 2.6)
      if (Math.abs(z) < 1.6) {
        squares += (y - top) ** 2;
        count++;
      }
  }
  return { peak: Math.min(...peaks), roughness: Math.sqrt(squares / count) };
}

/** Width across x of the part of a step from y 0 to `height` that lies between 10 and 90 %. */
function stepWidth(position: Float64Array, height: number) {
  const xs: number[] = [];
  for (let v = 0; v < position.length / 3; v++) {
    const x = position[v * 3],
      y = position[v * 3 + 1],
      z = position[v * 3 + 2];
    if (Math.abs(z) < 1 && y > 0.1 * height && y < 0.9 * height) xs.push(x);
  }
  xs.sort((a, b) => a - b);
  return xs[Math.floor(xs.length * 0.95)] - xs[Math.floor(xs.length * 0.05)];
}

/** A triangle's normal times twice its area. */
function cross(mesh: RefineMesh, t: number) {
  const p = mesh.position;
  const [a, b, c] = [0, 1, 2].map((k) => weldedCorner(mesh, t, k as 0 | 1 | 2) * 3);
  const u = [0, 1, 2].map((i) => p[b + i] - p[a + i]),
    w = [0, 1, 2].map((i) => p[c + i] - p[a + i]);
  return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
}

/**
 * Triangles of `after` facing away from the source surface around them: the sum of the source
 * normals of the triangles around their corners.
 */
function inverted(model: Model, after: RefineMesh) {
  const { mesh, topology } = model;
  const source = Array.from({ length: mesh.triangleCount }, (_, t) => cross(mesh, t));
  let count = 0;
  for (let t = 0; t < after.triangleCount; t++) {
    const reference = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const v = weldedCorner(after, t, k as 0 | 1 | 2);
      for (let i = topology.triangleStart[v]; i < topology.triangleStart[v + 1]; i++)
        source[topology.trianglesOf[i]].forEach((x, a) => (reference[a] += x));
    }
    const n = cross(after, t);
    if (n[0] * reference[0] + n[1] * reference[1] + n[2] * reference[2] <= 0) count++;
  }
  return count;
}

/** Sum over interior edges of length times the angle between their two triangles' normals. */
function bending(mesh: RefineMesh) {
  const first = new Map<string, number>();
  let sum = 0;
  for (let t = 0; t < mesh.triangleCount; t++)
    for (let k = 0; k < 3; k++) {
      const a = weldedCorner(mesh, t, k as 0 | 1 | 2),
        b = weldedCorner(mesh, t, ((k + 1) % 3) as 0 | 1 | 2);
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      const other = first.get(key);
      if (other === undefined) {
        first.set(key, t);
        continue;
      }
      const [m, n] = [cross(mesh, t), cross(mesh, other)];
      const cos = (m[0] * n[0] + m[1] * n[1] + m[2] * n[2]) / (Math.hypot(...m) * Math.hypot(...n));
      const p = mesh.position;
      sum +=
        Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]) *
        Math.acos(Math.max(-1, Math.min(1, cos)));
    }
  return sum;
}

describe('refine clean', () => {
  it('removes noise from a flat face without changing the part', () => {
    const { geometry, rivets } = rivetedPlate({ noise: 0.01, ripple: 0 });
    const model = modelOf(geometry);
    const before = plate(model.mesh.position, rivets);
    const { position } = cleaned(model, { smooth: 0.5 });
    const after = plate(position, rivets);
    expect(after.roughness).toBeLessThan(0.4 * before.roughness);
    expect(after.peak).toBeGreaterThan(0.85 * before.peak);
    let moved = 0;
    for (let i = 0; i < position.length; i++)
      moved = Math.max(moved, Math.abs(position[i] - model.mesh.position[i]));
    expect(moved).toBeLessThan(0.1);
  });

  it('narrows a softened edge', () => {
    const height = 0.15;
    const model = modelOf(
      heightField(1.5, (x) => (height * (1 + Math.tanh(x / 0.1))) / 2, { noise: 0.003, ripple: 0 }),
    );
    const before = stepWidth(model.mesh.position, height);
    const half = stepWidth(cleaned(model, { sharpen: 0.5 }).position, height);
    const full = stepWidth(cleaned(model, { sharpen: 1 }).position, height);
    expect(half).toBeLessThan(before);
    expect(full).toBeLessThan(0.85 * before);
    expect(full).toBeLessThan(half);
    // The defaults sharpen it on balance, though Smooth alone softens a gentle edge.
    expect(stepWidth(cleaned(model, cleanDefaults).position, height)).toBeLessThan(before);
  });

  it('tightens both lips of a rounded step while smoothing the adjoining faces', () => {
    const model = modelOf(softStep(0.2, { step: 0.05, ripple: 0.008, noise: 0.003 }));
    const profile = (mesh: RefineMesh) => {
      const corners: number[][] = [[], []];
      let squares = 0,
        count = 0;
      for (let i = 0; i < mesh.position.length; i += 3) {
        const x = mesh.position[i],
          y = mesh.position[i + 1],
          z = mesh.position[i + 2];
        if (Math.abs(z) > 1 || Math.abs(y) > 0.3) continue;
        if (Math.abs(x) < 0.3) corners[0].push(Math.hypot(x, y));
        else if (Math.abs(2 - x) < 0.3) corners[1].push(Math.hypot(2 - x, y));
        else if (x > 0.5 && x < 1.5) {
          squares += y * y;
          count++;
        }
      }
      // The nearest strip of samples to each ideal corner, away from the end caps.
      return {
        gap: corners.map((d) => d.sort((a, b) => a - b)[Math.floor(0.08 * d.length)]),
        rms: Math.sqrt(squares / count),
      };
    };
    const before = profile(model.mesh);
    const { mesh } = cleaned(model, cleanDefaults);
    const after = profile(mesh);
    after.gap.forEach((distance, i) => expect(distance).toBeLessThan(0.85 * before.gap[i]));
    expect(after.rms).toBeLessThan(0.85 * before.rms);
    expect(inverted(model, mesh)).toBe(0);
    expect(closedMesh(mesh)).toBe(true);

    const hard = cleaned(model, hardSurfaceDefaults).mesh;
    const finish = profile(hard);
    finish.gap.forEach((distance, i) => expect(distance).toBeLessThan(after.gap[i]));
    expect(finish.rms).toBeLessThan(after.rms);
    expect(inverted(model, hard)).toBe(0);
    expect(closedMesh(hard)).toBe(true);
  });

  it('polishes the faces after aligning the edges, without erasing rivets', () => {
    const { geometry, rivets } = rivetedPlate({ noise: 0.01, ripple: 0 });
    const model = modelOf(geometry);
    const base = { ...hardSurfaceDefaults, polish: 0, repairFolds: false };
    const before = plate(cleaned(model, base).position, rivets);
    const { mesh, position } = cleaned(model, { ...base, polish: 1 });
    const finished = plate(position, rivets);
    expect(finished.roughness).toBeLessThan(before.roughness * 0.9);
    expect(finished.peak).toBeGreaterThan(before.peak * 0.94);
    expect(closedMesh(mesh)).toBe(true);
    expect(inverted(model, mesh)).toBe(0);
  });

  it('evens out skinny triangles within a flat panel without changing its height or border', () => {
    const panel = new PlaneGeometry(12, 12, 12, 12);
    panel.getAttribute('position').setX(84, 0.94);
    const model = modelOf(panel);
    const { mesh, step } = model;
    const v = mesh.weldOf[84];
    const { position, result } = cleaned(model, { polish: 1 });
    const shift = mesh.position[3 * v] - position[3 * v];
    expect(shift).toBeGreaterThan(step / 4);
    expect(shift).toBeLessThanOrEqual(step / 3 + 1e-10);
    for (const i of result.moved) {
      expect(position[i * 3 + 2]).toBe(0);
      expect(Math.abs(mesh.position[i * 3])).toBeLessThan(6);
      expect(Math.abs(mesh.position[i * 3 + 1])).toBeLessThan(6);
    }
  });

  it('uses the paint feather and pinned edges when Polish runs on its own', () => {
    const model = modelOf(softStep(0.19, { step: 0.06, ripple: 0.006, noise: 0.005 }));
    const { mesh, topology } = model;
    const paint = Uint32Array.from(
      Array.from({ length: mesh.triangleCount }, (_, i) => i).filter(
        (t) => mesh.position[weldedCorner(mesh, t, 0) * 3] > 0.8,
      ),
    );
    const inside = new Set(paint);
    const withinPaint = (v: number) =>
      topology.trianglesOf
        .subarray(topology.triangleStart[v], topology.triangleStart[v + 1])
        .every((t) => inside.has(t));
    const pinned = cleaned(model, { polish: 1 }, paint).result.moved[0];
    mesh.crease[pinned] = 1;
    const { result } = cleaned(model, { polish: 1 }, paint);
    const moved = new Set(result.moved);
    expect(moved.size).toBeGreaterThan(0);
    expect(moved.has(pinned)).toBe(false);
    expect([...moved].every(withinPaint)).toBe(true);
  });

  it('leaves the triangles of a thin folded seam in place while cleaning its sides', () => {
    const sheet = new PlaneGeometry(2, 2, 20, 20);
    const p = sheet.getAttribute('position');
    for (let i = 0; i < p.count; i++)
      p.setZ(i, -4 * Math.abs(p.getX(i)) + 0.01 * Math.cos(30 * p.getY(i)));
    const model = modelOf(sheet);
    const { result } = cleaned(model, cleanDefaults);
    expect(result.moved.length).toBeGreaterThan(0);
    for (const v of result.moved)
      expect(Math.abs(model.mesh.position[v * 3])).toBeGreaterThan(0.11);
    const polished = cleaned(model, hardSurfaceDefaults).result;
    expect(polished.moved.length).toBeGreaterThan(0);
    for (const v of polished.moved)
      expect(Math.abs(model.mesh.position[v * 3])).toBeGreaterThan(0.21);
  });

  it('preserves a smooth sphere and uses Size to reach broader bends', () => {
    const sphere = modelOf(rippledSphere(1, { ripple: 0, noise: 0 }));
    const { position } = cleaned(sphere, cleanDefaults);
    let mean = 0;
    for (let i = 0; i < position.length; i += 3)
      mean += Math.hypot(position[i], position[i + 1], position[i + 2]);
    expect(mean / sphere.mesh.weldedCount).toBeCloseTo(1, 3);

    const step = modelOf(softStep(0.25, { ripple: 0, noise: 0 }));
    const gap = (size: number) =>
      squareness(cleaned(step, { sharpen: 0.7, size }).mesh, [[2, 0]]).nearest[0];
    expect(gap(0.65)).toBeLessThan(gap(0.2) * 0.9);
  });

  it('deepens relief up to Size, more for a larger Size', () => {
    const { geometry, rivets } = rivetedPlate({ ripple: 0 });
    const model = modelOf(geometry);
    const before = plate(model.mesh.position, rivets);
    const auto = cleaned(model, { depth: 1 });
    expect(auto.result.size).toBeCloseTo(autoCleanSize(model.step), 12);
    const deeper = plate(auto.position, rivets);
    expect(deeper.peak).toBeGreaterThan(1.1 * before.peak);
    const wide = plate(cleaned(model, { depth: 1, size: 1 }).position, rivets);
    expect(wide.peak).toBeGreaterThan(deeper.peak);
    // The plate around the rivets stays where it was.
    expect(deeper.roughness).toBeLessThan(before.roughness + 0.003);
    expect(plate(cleaned(model, { depth: 2 }).position, rivets).peak).toBeGreaterThan(deeper.peak);
  });

  it('cleans a mirrored, stretched part in world space', () => {
    const { geometry, rivets } = rivetedPlate({ ripple: 0 });
    const model = modelOf(geometry, new Matrix4().makeScale(-1, 2, 1));
    const flipped = rivets.map((r) => ({ x: -r.x, z: r.z }));
    const before = plate(model.mesh.position, flipped, 0.5, 2);
    const { position, mesh } = cleaned(model, { ...cleanDefaults, depth: 1 });
    expect(plate(position, flipped, 0.5, 2).peak).toBeGreaterThan(1.05 * before.peak);
    expect(inverted(model, mesh)).toBe(0);
  });

  it.each([false, true])(
    'turns no triangle over at the strongest settings with Polish and Repair folds %s',
    (finish) => {
      for (const geometry of [rivetedPlate().geometry, softBox([2, 1.5, 1], 0.2)]) {
        const model = modelOf(geometry);
        const { mesh } = cleaned(model, {
          smooth: 1,
          sharpen: 1,
          polish: finish ? 1 : 0,
          repairFolds: finish,
          depth: maxCleanDepth,
          size: maxCleanSize,
        });
        expect(inverted(model, mesh)).toBe(0);
        expect(closedMesh(mesh)).toBe(true);
      }
    },
  );

  it('moves only the painted area, easing in from its border', () => {
    const { geometry } = rivetedPlate({ noise: 0.01, ripple: 0 });
    const model = modelOf(geometry);
    const { mesh } = model;
    const painted: number[] = [];
    for (let t = 0; t < mesh.triangleCount; t++) {
      const centre = [0, 1, 2].map(
        (a) =>
          [0, 1, 2].reduce(
            (sum, k) => sum + mesh.position[weldedCorner(mesh, t, k as 0 | 1 | 2) * 3 + a],
            0,
          ) / 3,
      );
      if (centre[1] > 0.45 && Math.hypot(centre[0] + 1, centre[2]) < 0.8) painted.push(t);
    }
    const inside = new Set<number>(),
      border = new Set<number>();
    const paintedSet = new Set(painted);
    for (const t of painted)
      for (let k = 0; k < 3; k++) inside.add(weldedCorner(mesh, t, k as 0 | 1 | 2));
    for (let t = 0; t < mesh.triangleCount; t++)
      if (!paintedSet.has(t))
        for (let k = 0; k < 3; k++) {
          const v = weldedCorner(mesh, t, k as 0 | 1 | 2);
          if (inside.has(v)) border.add(v);
        }
    const { position, result } = cleaned(
      model,
      { ...cleanDefaults, depth: 1 },
      Uint32Array.from(painted),
    );
    expect(result.moved.length).toBeGreaterThan(inside.size / 3);
    for (const v of result.moved) {
      expect(inside.has(v)).toBe(true);
      expect(border.has(v)).toBe(false);
    }
    // Only triangles between moved vertices turn.
    const moved = new Set(result.moved);
    for (let i = 0; i < result.corners.length; i++)
      expect(moved.has(mesh.weldOf[result.corners[i]])).toBe(true);
    // Everything else keeps its exact position.
    for (let v = 0; v < mesh.weldedCount; v++)
      if (!inside.has(v) || border.has(v))
        for (let a = 0; a < 3; a++) expect(position[v * 3 + a]).toBe(mesh.position[v * 3 + a]);
  });

  it('keeps refined-edge and open-border vertices in place', () => {
    const model = modelOf(heightField(1, (x, z) => 0.05 * Math.sin(4 * x) * Math.cos(3 * z)));
    const { mesh, topology } = model;
    const held = new Set<number>();
    for (let v = 0; v < mesh.weldedCount; v += 7) {
      mesh.crease[v] = 1;
      held.add(v);
    }
    for (let v = 0; v < mesh.weldedCount; v++)
      if (
        topology.triangleStart[v + 1] - topology.triangleStart[v] !==
        topology.neighbourStart[v + 1] - topology.neighbourStart[v]
      )
        held.add(v);
    const { result } = cleaned(model, { ...cleanDefaults, depth: 2 });
    expect(result.moved.length).toBeGreaterThan(0);
    for (const v of result.moved) expect(held.has(v)).toBe(false);
  });

  it('turns triangles to follow a sharpened edge, keeping the mesh closed', () => {
    for (const indexed of [false, true]) {
      const model = modelOf(softBox([2, 1.5, 1], 0.12, { indexed }));
      const { mesh, result } = cleaned(model, { smooth: 0.5, sharpen: 1 });
      expect(result.triangles.length).toBeGreaterThan(0);
      expect(closedMesh(mesh)).toBe(true);
      expect(result.topology).toEqual(buildTopology(mesh));
      expect(inverted(model, mesh)).toBe(0);
      // The turned triangles bend the surface less than the old ones at the same positions.
      expect(bending(mesh)).toBeLessThan(bending({ ...mesh, corners: model.mesh.corners }));
      // Each corner keeps a geometry vertex of its own welded vertex.
      const before = new Set(model.mesh.corners);
      for (const g of result.corners) expect(before.has(g)).toBe(true);
    }
  });

  it.each([false, true])(
    'preserves diagonal choices after fold corrections, duplicated face %s',
    (duplicate) => {
      // A rough patch with short, connected runs of flips. Duplicating one
      // triangle gives a shared edge a third face and changes later choices.
      const patch = new PlaneGeometry(1, 1, 11, 11);
      const positions = patch.getAttribute('position');
      for (let i = 0; i < positions.count; i++)
        positions.setZ(i, 0.12 * (((i * i * 13 + 7 * i + 3) % 43) / 43 - 0.5));
      if (duplicate) {
        const indices = Array.from(patch.index!.array);
        indices.push(...indices.slice(33, 36));
        patch.setIndex(indices);
      }
      const model = modelOf(patch);
      const { result, mesh } = cleaned(model, { ...hardSurfaceDefaults, repairFolds: false });
      expect(result.held).toBe(5);
      // Recorded from the full traversal in the original slot order.
      const flipped = duplicate
        ? [26, 27, 60, 61, 72, 73, 77, 80, 81, 92, 93, 98, 146, 147, 168, 169, 184, 185, 190, 191]
        : [
            26, 27, 32, 33, 54, 55, 60, 61, 72, 73, 76, 77, 80, 81, 92, 93, 98, 99, 146, 147, 168,
            169, 184, 185, 190, 191,
          ];
      expect([...result.triangles]).toEqual(flipped);
      expect(result.topology).toEqual(buildTopology(mesh));
      expect(model.topology).toEqual(buildTopology(model.mesh));
    },
  );

  it('changes nothing when every setting is off', () => {
    const model = modelOf(softBox([1, 1, 1], 0.2));
    expect(cleaned(model, off).result.moved).toHaveLength(0);
  });

  it('stops when cancelled', () => {
    const model = modelOf(softBox([1, 1, 1], 0.2));
    const controller = new AbortController();
    controller.abort();
    expect(() =>
      cleanSurface(
        model.mesh,
        model.topology,
        model.noise,
        model.step,
        { ...cleanDefaults, triangles: null },
        () => {},
        controller.signal,
      ),
    ).toThrow(expect.objectContaining({ name: 'AbortError' }));
  });

  it('runs as a job the same as in-thread', async () => {
    const model = modelOf(softBox([1, 1, 1], 0.2));
    const input = { ...hardSurfaceDefaults, triangles: null };
    const direct = cleanSurface(model.mesh, model.topology, model.noise, model.step, input);
    const progress: number[] = [];
    const job = await cleanRefineJob(model, input, new AbortController().signal, (f) =>
      progress.push(f),
    );
    expect(job.moved).toEqual(direct.moved);
    expect(job.position).toEqual(direct.position);
    expect(job.corners).toEqual(direct.corners);
    expect(job.topology).toEqual(direct.topology);
    expect(progress.at(-1)).toBe(1);
    expect(progress.every((f, i) => i === 0 || f >= progress[i - 1])).toBe(true);
  });

  it('holds Size to its range and matches the panel', () => {
    expect(cleanPlan({ ...cleanDefaults, size: 100 }, 0.06).size).toBe(maxCleanSize);
    expect(cleanPlan({ ...cleanDefaults, size: 0.001 }, 0.06).size).toBe(0.06);
    expect(cleanPlan({ ...cleanDefaults, size: 0.001 }, 0.01).size).toBe(minCleanSize);
    expect(autoRule('size', { step: 0.06, noise: 0.01 })).toBe(autoCleanSize(0.06));
    expect(cleanDepthMax).toBe(maxCleanDepth);
    expect(cleanSizeRange).toEqual({ min: minCleanSize, max: maxCleanSize });
  });
});

/** The mesh a clean left, cut or not, with the source triangle each of its triangles came from. */
function after(model: Model, result: CleanResult) {
  if (!result.mesh) {
    const { mesh } = cleanedMesh(model, result);
    return { mesh, parent: (t: number) => t };
  }
  const parents = new Map<number, number>();
  for (let i = 0; i < result.split.length; i += 2)
    parents.set(result.split[i], result.split[i + 1]);
  return { mesh: result.mesh, parent: (t: number) => parents.get(t) ?? t };
}

function cleanedMesh(model: Model, result: CleanResult) {
  const position = model.mesh.position.slice();
  result.moved.forEach((v, i) => {
    for (let a = 0; a < 3; a++) position[v * 3 + a] = result.position[i * 3 + a];
  });
  const corners = model.mesh.corners.slice();
  result.triangles.forEach((t, i) => corners.set(result.corners.subarray(i * 3, i * 3 + 3), t * 3));
  return { mesh: { ...model.mesh, position, corners } as RefineMesh };
}

/** Triangles that face against the source triangle they came from. */
function turned(model: Model, result: CleanResult) {
  const { mesh, parent } = after(model, result);
  let count = 0;
  for (let t = 0; t < mesh.triangleCount; t++) {
    const was = cross(model.mesh, parent(t)),
      now = cross(mesh, t);
    if (was[0] * now[0] + was[1] * now[1] + was[2] * now[2] <= 0) count++;
  }
  return count;
}

/** The L profile softStep rounds: its distance in x and y from a point, and its corners. */
const profile = [
  [-2, -1.5],
  [2, -1.5],
  [2, 0],
  [0, 0],
  [0, 1.5],
  [-2, 1.5],
];
function fromProfile(x: number, y: number) {
  let best = Infinity;
  profile.forEach(([ax, ay], i) => {
    const [bx, by] = profile[(i + 1) % profile.length];
    const dx = bx - ax,
      dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  });
  return best;
}

/** Furthest any vertex in the middle of the extrusion lies from the sharp profile, and how near
 * a vertex comes to each of the two given corners. */
function squareness(mesh: RefineMesh, corners: number[][]) {
  let worst = 0;
  const nearest = corners.map(() => Infinity);
  const p = mesh.position;
  for (let v = 0; v < mesh.weldedCount; v++) {
    if (Math.abs(p[v * 3 + 2]) > 1) continue;
    worst = Math.max(worst, fromProfile(p[v * 3], p[v * 3 + 1]));
    corners.forEach(([x, y], i) => {
      nearest[i] = Math.min(nearest[i], Math.hypot(p[v * 3] - x, p[v * 3 + 1] - y));
    });
  }
  return { worst, nearest };
}

describe('refine clean square', () => {
  // An outside corner of the L and its one inside corner.
  const corners = [
    [2, 0],
    [0, 0],
  ];

  it('keeps an independent working mesh when no corner can be fitted', () => {
    for (const geometry of [
      new PlaneGeometry(4, 4, 100, 100),
      softBox([1, 1, 1], 0.2, { ripple: 0, noise: 0 }),
    ]) {
      const { mesh, topology, noise, step } = modelOf(geometry);
      const progress: number[] = [];
      const result = squareCorners(
        mesh,
        topology,
        noise,
        step,
        {
          strength: 1,
          reach: 0.6,
          free: geometry instanceof PlaneGeometry ? null : new Uint8Array(mesh.weldedCount),
        },
        (p) => progress.push(p),
      );
      expect(progress.at(-1)).toBe(1);
      expect(result.moved).toBe(0);
      expect(result.held).toBe(0);
      expect(result.edge).toHaveLength(0);
      expect(result.children.size).toBe(0);
      expect(result.topology).toBe(topology);
      for (const field of ['position', 'corners', 'crease'] as const) {
        expect(result.mesh[field]).toEqual(mesh[field]);
        expect(result.mesh[field].buffer).not.toBe(mesh[field].buffer);
      }
      geometry.dispose();
    }
  });

  it('rebuilds rounded edges outside and inside as sharp corners', () => {
    const model = modelOf(softStep(0.3, { ripple: 0 }));
    const before = squareness(model.mesh, corners);
    expect(before.worst).toBeGreaterThan(0.08);
    const result = cleanSurface(model.mesh, model.topology, model.noise, model.step, {
      ...off,
      smooth: 0.5,
      square: 1,
      triangles: null,
    });
    expect(result.mesh).not.toBeNull();
    expect(result.squared).toBeGreaterThan(0);
    const { mesh } = after(model, result);
    expect(mesh.triangleCount).toBeGreaterThan(model.mesh.triangleCount);
    const now = squareness(mesh, corners);
    expect(now.worst).toBeLessThan(0.015);
    for (const [i, distance] of now.nearest.entries()) {
      expect(before.nearest[i]).toBeGreaterThan(0.1);
      expect(distance).toBeLessThan(0.01);
    }
    expect(closedMesh(mesh)).toBe(true);
    expect(result.topology).toEqual(buildTopology(mesh));
    expect(turned(model, result)).toBe(0);
    // The new edges are creases, so later steps hold them and shading keeps them sharp.
    let creased = 0;
    for (let v = 0; v < mesh.weldedCount; v++) creased += mesh.crease[v];
    expect(creased).toBe(result.squared);
  });

  it('squares a box, edges and corners', () => {
    const half = [1.5, 1, 1];
    const model = modelOf(softBox(half as [number, number, number], 0.25, { ripple: 0 }));
    const result = cleanSurface(model.mesh, model.topology, model.noise, model.step, {
      ...off,
      smooth: 0.5,
      square: 1,
      triangles: null,
    });
    const { mesh } = after(model, result);
    const p = mesh.position;
    // Distance from the sharp box's surface, and how near a vertex comes to each corner.
    let worst = 0;
    const nearest = new Array(8).fill(Infinity);
    for (let v = 0; v < mesh.weldedCount; v++) {
      const q = [0, 1, 2].map((a) => Math.abs(p[v * 3 + a]) - half[a]);
      const outside = Math.hypot(...q.map((x) => Math.max(x, 0)));
      worst = Math.max(worst, Math.abs(outside + Math.min(Math.max(...q), 0)));
      for (let c = 0; c < 8; c++) {
        const corner = [0, 1, 2].map((a) => (c & (1 << a) ? half[a] : -half[a]));
        nearest[c] = Math.min(
          nearest[c],
          Math.hypot(...[0, 1, 2].map((a) => p[v * 3 + a] - corner[a])),
        );
      }
    }
    expect(worst).toBeLessThan(0.03);
    for (const distance of nearest) expect(distance).toBeLessThan(0.05);
    expect(closedMesh(mesh)).toBe(true);
    expect(turned(model, result)).toBe(0);
  });

  it('leaves a part with no faces meeting at 90 degrees as it is', () => {
    const model = modelOf(rippledSphere(1, { ripple: 0 }));
    const result = cleanSurface(model.mesh, model.topology, model.noise, model.step, {
      ...off,
      square: 1,
      triangles: null,
    });
    expect(result.mesh).toBeNull();
    expect(result.squared).toBe(0);
    expect(result.moved).toHaveLength(0);
  });

  it('squares a mirrored part the same way', () => {
    const model = modelOf(softStep(0.3, { ripple: 0 }), new Matrix4().makeScale(-1, 1, 1));
    const result = cleanSurface(model.mesh, model.topology, model.noise, model.step, {
      ...off,
      smooth: 0.5,
      square: 1,
      triangles: null,
    });
    const { mesh } = after(model, result);
    const mirrored = { ...mesh, position: mesh.position.map((x, i) => (i % 3 === 0 ? -x : x)) };
    expect(squareness(mirrored, corners).worst).toBeLessThan(0.015);
    expect(turned(model, result)).toBe(0);
  });

  it.each([false, true])('squares only the painted area with Hard surface %s', (hard) => {
    const model = modelOf(softStep(0.3, { ripple: 0 }));
    const { mesh: source } = model;
    const painted: number[] = [];
    for (let t = 0; t < source.triangleCount; t++) {
      let z = 0;
      for (let k = 0; k < 3; k++)
        z += source.position[weldedCorner(source, t, k as 0 | 1 | 2) * 3 + 2];
      if (z / 3 > 0) painted.push(t);
    }
    const inPaint = new Set<number>();
    for (const t of painted)
      for (let k = 0; k < 3; k++) inPaint.add(weldedCorner(source, t, k as 0 | 1 | 2));
    const result = cleanSurface(model.mesh, model.topology, model.noise, model.step, {
      ...(hard ? hardSurfaceDefaults : { ...off, smooth: 0.5 }),
      square: 1,
      triangles: Uint32Array.from(painted),
    });
    const { mesh } = after(model, result);
    for (let v = 0; v < source.weldedCount; v++)
      if (!inPaint.has(v))
        for (let a = 0; a < 3; a++)
          expect(mesh.position[v * 3 + a]).toBe(source.position[v * 3 + a]);
    // The painted half is square, the rest as rounded as it was.
    let paintedWorst = 0,
      restWorst = 0;
    for (let v = 0; v < mesh.weldedCount; v++) {
      const z = mesh.position[v * 3 + 2];
      const d = fromProfile(mesh.position[v * 3], mesh.position[v * 3 + 1]);
      if (z > 0.5 && z < 1.5) paintedWorst = Math.max(paintedWorst, d);
      if (z < -0.5 && z > -1.5) restWorst = Math.max(restWorst, d);
    }
    expect(paintedWorst).toBeLessThan(0.015);
    expect(restWorst).toBeGreaterThan(0.08);
  });

  it('runs as a job the same as in-thread', async () => {
    const model = modelOf(softStep(0.3, { ripple: 0 }));
    const input = { ...cleanDefaults, square: 1, triangles: null };
    const direct = cleanSurface(model.mesh, model.topology, model.noise, model.step, input);
    const progress: number[] = [];
    const job = await cleanRefineJob(model, input, new AbortController().signal, (f) =>
      progress.push(f),
    );
    expect(progress.at(-1)).toBe(1);
    expect(progress.every((f, i) => i === 0 || f >= progress[i - 1])).toBe(true);
    expect(job.mesh!.position).toEqual(direct.mesh!.position);
    expect(job.mesh!.corners).toEqual(direct.mesh!.corners);
    expect(job.mesh!.crease).toEqual(direct.mesh!.crease);
    expect(job.split).toEqual(direct.split);
    expect(job.topology).toEqual(direct.topology);
  });
});
