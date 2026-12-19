import { describe, expect, it, vi } from 'vitest';
import { Matrix4, PlaneGeometry, Triangle, Vector3 } from 'three';
import { detectDefaults, detectFeatures } from '../../src/core/refine-detect';
import {
  finishRefineSession,
  pickSurfaceJob,
  releaseIdleRefineWorker,
} from '../../src/core/refine-job';
import { cloneRefineMesh, foldedTriangles } from '../../src/core/refine-mesh';
import { applyRegion, solveRegion } from '../../src/core/refine-region';
import {
  middleFace,
  pickSurfaces,
  SurfacePicker,
  type SurfaceRequest,
} from '../../src/core/refine-surface';
import { modelOf, pointOn } from '../helpers/refine';
import { trianglesWhere } from '../helpers/refine-detect';
import { heightField, softCylinder } from '../helpers/soft-edges';

const clean = { step: 0.08, ripple: 0, noise: 0, indexed: true };
const ridge = (x: number) => 0.085 * Math.exp(-((x / 0.092) ** 2));
const plate = () => modelOf(heightField(2, (x) => ridge(x), clean));

describe('surface picking', () => {
  it('prefers a close cylinder over a sphere spanning both rounded rims', () => {
    const model = modelOf(softCylinder(3, 1.5, 0.6, { step: 0.2, ripple: 0.04, noise: 0.008 }));
    const picker = new SurfacePicker(model);
    const seed = pointOn(model.mesh, [0, 0, 3]).triangle;
    for (const reach of ['standard', 'wide', 'aggressive'] as const) {
      const match = picker.pick(seed, 'auto', reach)!;
      expect(match.kind).toBe('cylinder');
      expect(match.area).toBeGreaterThan(30);
    }
  });

  it('narrows an automatic blend on a small dome without changing an explicit blend', () => {
    const radius = 0.55,
      rim = 0.11,
      angle = (63 * Math.PI) / 180;
    const x0 = radius * Math.sin(angle),
      x1 = (radius + rim) * Math.sin(angle);
    const center = rim - (radius + rim) * Math.cos(angle);
    const model = modelOf(
      heightField(
        1.6,
        (x, z) => {
          const d = Math.hypot(x, z);
          if (d <= x0) return center + Math.sqrt(radius ** 2 - d ** 2);
          return d < x1 ? rim - Math.sqrt(rim ** 2 - (x1 - d) ** 2) : 0;
        },
        { step: 0.06, seed: 1, ripple: 0.01, noise: 0.003, indexed: true },
      ),
    );
    const { mesh, topology, noise } = model;
    const pick = pointOn(mesh, [0, center + radius, 0]).triangle;
    const [region] = pickSurfaces(model, { pick, kind: 'auto', reach: 'standard' });
    expect(region.shape).toBe('sphere');
    expect(solveRegion(mesh, topology, { ...region, blend: 0.3 }, noise)).toBeNull();
    const solve = solveRegion(mesh, topology, region, noise)!;
    expect(solve.resolved[0]!.blend).toBeLessThan(0.25);
    expect(solve.weight.some((w) => w > 0)).toBe(true);
  });

  it('grows around a round wall but does not creep onto its end caps', () => {
    const model = modelOf(softCylinder(1.4, 1.25, 0.18, { step: 0.08 }));
    const center = trianglesWhere(model.mesh, (x, y) => x > 1.32 && Math.abs(y) < 0.2);
    const seed = middleFace(model.mesh, center);
    const match = new SurfacePicker(model).pick(seed, 'auto', 'standard')!;
    expect(match.kind).toBe('cylinder');
    expect(match.triangles).toContain(seed);
    expect(match.area).toBeGreaterThan(17);
    const caps = new Set(trianglesWhere(model.mesh, (_, y) => Math.abs(y) > 1.21));
    expect(match.triangles.some((t) => caps.has(t))).toBe(false);
    expect(match.triangles.every((t, i) => !i || t > match.triangles[i - 1])).toBe(true);
  });

  it.each([-1, 1])(
    'picks a rounded feature of either orientation on a mirrored part (%i)',
    (side) => {
      const r = 0.9;
      const shape = heightField(
        1.4,
        (x, z) => side * Math.sqrt(Math.max(0, r * r - x * x - z * z)),
        { ...clean, indexed: false, ripple: 0.008, noise: 0.003 },
      );
      const model = modelOf(shape, new Matrix4().makeScale(-1, 1, 1));
      const seed = middleFace(
        model.mesh,
        trianglesWhere(model.mesh, (x, _, z) => Math.hypot(x, z) < 0.22),
      );
      const match = new SurfacePicker(model).pick(seed, 'sphere', 'wide')!;
      const onFeature = new Set(match.triangles);
      const interior = trianglesWhere(
        model.mesh,
        (x, _, z) => Math.hypot(x, z) < r - 2 * clean.step,
      );
      const beyond = trianglesWhere(model.mesh, (x, _, z) => Math.hypot(x, z) > r);
      expect(interior.length).toBeGreaterThan(300);
      expect(interior.every((t) => onFeature.has(t))).toBe(true);
      expect(beyond.some((t) => onFeature.has(t))).toBe(false);
      expect(match.triangles).toContain(seed);
    },
  );

  it('uses a shared edge, not a touching corner or a nearby disconnected skin', () => {
    const model = modelOf(heightField(2, () => 0, clean));
    const scope = new Uint8Array(model.mesh.triangleCount);
    const selected = trianglesWhere(
      model.mesh,
      (x, _, z) => x < -0.5 || x > 0.5 || Math.abs(z) < 0.25,
    );
    for (const t of selected) scope[t] = 1;
    const strip = trianglesWhere(model.mesh, (x) => Math.abs(x) < 0.4);
    for (const t of strip) scope[t] = 0;
    const seed = middleFace(
      model.mesh,
      trianglesWhere(model.mesh, (x) => x < -1),
    );
    const picker = new SurfacePicker(model, undefined, scope);
    const hit = picker.pick(seed, 'plane', 'aggressive')!;
    expect(hit.area).toBeGreaterThan(5);
    const other = new Set(trianglesWhere(model.mesh, (x) => x > 0));
    expect(hit.triangles.every((t) => scope[t] && !other.has(t))).toBe(true);
    for (const bad of [-1, 0.5, Infinity, model.mesh.triangleCount, strip[0]])
      expect(picker.pick(bad, 'auto', 'wide')).toBeNull();
  });

  it('fits through a painted ridge and preserves an identical ridge elsewhere', () => {
    const model = modelOf(heightField(2, (x) => ridge(x) + ridge(x - 1.4), clean));
    const { mesh, topology, noise } = model;
    const pick = trianglesWhere(mesh, (x, _, z) => Math.abs(x) < 0.27 && Math.abs(z) < 1.6);
    const [region] = pickSurfaces(model, { pick, kind: 'plane', reach: 'standard' });
    expect(region.seams?.length).toBeGreaterThan(100);
    expect(region.keepDetail).toBe(true);
    const solve = solveRegion(mesh, topology, region, noise)!;
    const out = cloneRefineMesh(mesh, false);
    const moved = applyRegion(out, solve);
    let peak = 0,
      remaining = 0,
      far = 0;
    for (let v = 0; v < mesh.weldedCount; v++) {
      const j = 3 * v,
        x = mesh.position[j],
        y = mesh.position[j + 1],
        z = mesh.position[j + 2];
      if (Math.abs(z) < 1.1 && Math.abs(x) < 0.1) {
        peak = Math.max(peak, y);
        remaining = Math.max(remaining, Math.abs(out.position[j + 1]));
      }
      if (x > 1.1) far = Math.max(far, Math.abs(y - out.position[j + 1]));
    }
    expect(peak).toBeGreaterThan(0.07);
    expect(remaining).toBeLessThan(0.01);
    expect(far).toBe(0);
    expect(foldedTriangles(out, topology, mesh.position, moved)).toHaveLength(0);
  });

  it('keeps a thin scan triangle from kinking as a raised seam returns to a cylinder', () => {
    const geometry = new PlaneGeometry(4, 4, 32, 32).rotateX(-Math.PI / 2);
    const p = geometry.getAttribute('position');
    const radius = 2.5;
    for (let v = 0; v < p.count; v++) {
      const x = p.getX(v);
      p.setY(v, Math.sqrt(radius ** 2 - x * x) + 0.054 * Math.exp((-x * x) / 0.02));
    }
    // Push the central corner almost onto the diagonal of its grid cell.
    // The two faces start coplanar. Projecting each vertex independently
    // turns the narrow triangle by over 30 degrees without flipping it.
    const center = 16 * 33 + 16;
    const point = (i: number) => new Vector3().fromBufferAttribute(p, i);
    const tip = point(center).lerp(point(center + 1).lerp(point(center + 33), 0.5), 0.99);
    p.setXYZ(center, tip.x, tip.y, tip.z);
    const model = modelOf(geometry);
    const { mesh, topology, noise } = model;
    const pick = trianglesWhere(mesh, (x, _, z) => Math.abs(x) < 0.36 && Math.abs(z) < 1.2);
    const [region] = pickSurfaces(model, { pick, kind: 'cylinder', reach: 'aggressive' });
    const v = mesh.weldOf[center];
    for (const nearSeams of [true, false]) {
      const change = (strength: number) => {
        const solve = solveRegion(
          mesh,
          topology,
          { ...region, nearSeams, strength, blend: 0.32 },
          noise,
        )!;
        const out = cloneRefineMesh(mesh, false);
        const moved = applyRegion(out, solve);
        expect(foldedTriangles(out, topology, mesh.position, moved)).toHaveLength(0);
        return out.position;
      };
      const full = change(1);
      const at = (i: number) => new Vector3().fromArray(full, 3 * mesh.weldOf[center + i]);
      const a = new Triangle(at(0), at(33), at(1)).getNormal(new Vector3());
      const b = new Triangle(at(33), at(34), at(1)).getNormal(new Vector3());
      expect((a.angleTo(b) * 180) / Math.PI).toBeLessThan(10);
      expect(Math.abs(Math.hypot(full[v * 3], full[v * 3 + 1]) - radius)).toBeLessThan(0.005);
      const half = change(0.5);
      expect(half[v * 3 + 1]).toBeCloseTo((full[v * 3 + 1] + mesh.position[v * 3 + 1]) / 2, 6);
    }
  });

  it('limits a correction to the stroke and its falloff, or extends it across the fit', () => {
    const model = modelOf(
      heightField(2, (x, z) => 0.007 * Math.cos(5 * x) * Math.sin(3 * z), clean),
    );
    const { mesh, topology, noise } = model;
    const pick = trianglesWhere(mesh, (x, _, z) => Math.hypot(x, z) < 0.25);
    const [input] = pickSurfaces(model, { pick, kind: 'plane', reach: 'wide' });
    const change = (nearSeams: boolean) => {
      const solve = solveRegion(mesh, topology, { ...input, nearSeams, blend: 0.4 }, noise)!;
      const out = cloneRefineMesh(mesh, false);
      const moved = applyRegion(out, solve);
      expect(moved.length).toBeGreaterThan(40);
      return Math.max(
        ...moved.map((v) =>
          Math.round(100 * Math.hypot(mesh.position[3 * v], mesh.position[3 * v + 2])),
        ),
      );
    };
    expect(input.nearSeams).toBe(true);
    expect(change(true)).toBeLessThan(70);
    expect(change(false)).toBeGreaterThan(140);
  });

  it('increases automatic reach without changing the default or leaving the painted scope', () => {
    const model = plate(),
      { mesh, topology, noise } = model;
    const triangles = trianglesWhere(mesh, (_x, _y, z) => z < 1);
    const scope = new Set(triangles);
    const options = { ...detectDefaults, kind: 'region' as const, triangles, minLength: 0.65 };
    const standard = detectFeatures(mesh, topology, noise, options);
    expect(detectFeatures(mesh, topology, noise, { ...options, surfaceFit: undefined })).toEqual(
      standard,
    );
    const strong = detectFeatures(mesh, topology, noise, { ...options, surfaceFit: 'aggressive' });
    const largest = (items: typeof strong) =>
      Math.max(0, ...items.map((r) => (r.type === 'region' ? r.input.triangles.length : 0)));
    expect(largest(strong)).toBeGreaterThan(largest(standard) * 1.5);
    const seen = new Set<number>();
    for (const r of strong) {
      if (r.type !== 'region') throw new Error('unexpected edge');
      for (const t of r.input.triangles) {
        if (!scope.has(t) || seen.has(t)) throw new Error('outside scope or duplicate face');
        seen.add(t);
      }
    }
  });

  it('keeps the source and brush buffers live across transfers and cancellation', async () => {
    const model = plate(),
      saved = model.mesh.position.slice();
    const pick = trianglesWhere(model.mesh, (x) => Math.abs(x) < 0.25);
    const request: SurfaceRequest = { pick, kind: 'plane', reach: 'aggressive' };
    const controller = new AbortController(),
      progress: number[] = [];
    const result = await pickSurfaceJob(model, request, controller.signal, (f) => progress.push(f));
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      type: 'region',
      input: { treatment: 'flatten', nearSeams: true },
    });
    expect(progress.at(-1)).toBe(1);
    expect(pick.length).toBeGreaterThan(0);
    expect(model.mesh.position).toEqual(saved);
    controller.abort();
    await expect(pickSurfaceJob(model, request, controller.signal, () => {})).rejects.toMatchObject(
      { name: 'AbortError' },
    );
  });

  it('reuses a successful worker with fresh data and releases it on cancellation or idle', async () => {
    const model = plate();
    const workers: PickerWorker[] = [];
    class PickerWorker {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      postMessage = vi.fn();
      terminate = vi.fn();
      constructor() {
        workers.push(this);
      }
      reply() {
        this.onmessage!({ data: { result: [] } });
      }
    }
    const pick = (controller = new AbortController()) =>
      pickSurfaceJob(model, { pick: 1, kind: 'auto', reach: 'wide' }, controller.signal, () => {});
    vi.useFakeTimers();
    vi.stubGlobal('Worker', PickerWorker);
    try {
      const first = pick();
      const [worker] = workers;
      worker.reply();
      await first;
      expect(worker.onmessage).toBeNull();
      const controller = new AbortController();
      const next = pick(controller);
      expect(workers).toHaveLength(1);
      const [a, b] = worker.postMessage.mock.calls;
      expect(b[0].model.mesh.position).not.toBe(a[0].model.mesh.position);
      expect(b[0].model.mesh.position).not.toBe(model.mesh.position);
      vi.advanceTimersByTime(60_000);
      expect(worker.terminate).not.toHaveBeenCalled();
      controller.abort();
      await expect(next).rejects.toMatchObject({ name: 'AbortError' });
      expect(worker.terminate).toHaveBeenCalledOnce();
      const last = pick();
      workers[1].reply();
      await last;
      vi.advanceTimersByTime(10_000);
      finishRefineSession();
      expect(workers[1].postMessage).toHaveBeenLastCalledWith({ type: 'release' });
      expect(workers[1].terminate).not.toHaveBeenCalled();
      vi.advanceTimersByTime(5_000);
      expect(workers[1].terminate).toHaveBeenCalledOnce();

      const final = pick();
      workers[2].reply();
      await final;
      workers[2].postMessage.mockImplementationOnce(() => {
        throw new Error('worker closed');
      });
      finishRefineSession();
      expect(workers[2].terminate).toHaveBeenCalledOnce();
    } finally {
      releaseIdleRefineWorker();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
