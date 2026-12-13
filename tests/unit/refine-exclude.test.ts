import { Matrix4, PlaneGeometry } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { describe, expect, it } from 'vitest';
import { cleanSurface } from '../../src/core/refine-clean';
import { cleanDefaults, reconstructionDefaults } from '../../src/core/refine-clean-settings';
import { exclusionWeights } from '../../src/core/refine-exclude';
import { triangleArea, weldedCorner, type RefineMesh } from '../../src/core/refine-mesh';
import { modelOf } from '../helpers/refine';
import { ribbedBend, rippledSphere, speckledSphere } from '../helpers/soft-edges';

function faces(mesh: RefineMesh, include: (x: number, y: number, z: number) => boolean) {
  const list: number[] = [];
  for (let t = 0; t < mesh.triangleCount; t++) {
    if (
      ([0, 1, 2] as const).every((k) => {
        const i = 3 * weldedCorner(mesh, t, k),
          p = mesh.position;
        return include(p[i], p[i + 1], p[i + 2]);
      })
    )
      list.push(t);
  }
  return Uint32Array.from(list);
}

function solve(
  { mesh, topology, step, noise }: ReturnType<typeof modelOf>,
  excluded?: Uint32Array,
  feather = 0.5,
) {
  const result = cleanSurface(mesh, topology, noise, step, {
    ...cleanDefaults,
    triangles: null,
    excluded,
    repairFolds: true,
    reconstruction: { ...reconstructionDefaults, feather, subdivide: true },
  });
  const p = result.mesh?.position ?? mesh.position.slice();
  result.moved.forEach((v, i) => p.set(result.position.subarray(3 * i, 3 * i + 3), 3 * v));
  return { p, result };
}

describe('Excluded paint', () => {
  it('follows the sheet in millimetres across unequal edges without leaking to a close surface', () => {
    const g = new PlaneGeometry(2, 1, 20, 12);
    const { mesh, topology } = modelOf(
      mergeGeometries([g, g.clone().translate(0, 0, 0.01)]),
      new Matrix4().makeScale(2, 0.7, 1),
    );
    const mask = faces(mesh, (x, _, z) => x <= 0 && z === 0);
    const w = exclusionWeights(mesh, topology, mask, 1);
    for (let v = 0; v < w.length; v++) {
      const x = mesh.position[3 * v],
        z = mesh.position[3 * v + 2];
      const t = z === 0 ? Math.min(1, Math.max(0, x)) : 1;
      expect(w[v]).toBeCloseTo(t * t * (3 - 2 * t), 5);
    }
  });

  it.each([1, 2])(
    'retains every painted corner and interpolates back to the same whole-part fit (seed %i)',
    (seed) => {
      const model = modelOf(rippledSphere(1.2, { step: 0.095, seed }));
      const { mesh, topology } = model;
      const mask = faces(mesh, (x) => x >= 0);
      const full = solve(model).p;
      const narrow = solve(model, mask, 0.33);
      const wide = solve(model, mask, 0.8);
      const weights = exclusionWeights(mesh, topology, mask, 0.8);
      let between = 0,
        different = 0,
        far = 0,
        worst = 0,
        adjusted = 0;
      const exact = mesh.position;
      const blended = { ...mesh, position: wide.p };
      const fitted = { ...mesh, position: full };
      const { triangleStart, trianglesOf } = topology;
      for (let v = 0; v < mesh.weldedCount; v++) {
        const w = weights[v];
        if (w > 0 && w < 1) between++;
        if (w === 1) far++;
        let error = 0;
        for (let j = 3 * v; j < 3 * v + 3; j++) {
          if (!w) expect(wide.p[j]).toBe(exact[j]);
          const expected = exact[j] + w * (full[j] - exact[j]);
          error = Math.max(error, Math.abs(expected - wide.p[j]));
          if (Math.abs(narrow.p[j] - wide.p[j]) > 0.001) different++;
        }
        // The final guard can redistribute a triangle near its minimum
        // area. Everywhere else the result must follow the exact falloff.
        if (error > 1e-6) {
          const incident = trianglesOf.subarray(triangleStart[v], triangleStart[v + 1]);
          expect(
            incident.some(
              (t) =>
                Math.min(triangleArea(fitted, t), triangleArea(blended, t)) <
                0.22 * triangleArea(mesh, t),
            ),
          ).toBe(true);
          adjusted++;
        }
        worst = Math.max(worst, error);
      }
      expect(between).toBeGreaterThan(100);
      expect(different).toBeGreaterThan(100);
      expect(far).toBeGreaterThan(100);
      expect(adjusted).toBeLessThan(mesh.weldedCount * 0.005);
      expect(worst).toBeLessThan(0.03 * model.step);
      expect(mask.some((t) => wide.result.fits?.[t])).toBe(false);
      expect(
        solve(
          model,
          faces(mesh, () => true),
        ).result.moved,
      ).toHaveLength(0);
      expect(solve(model, new Uint32Array()).p).toEqual(full);
    },
  );

  it('leaves protected cable triangles intact while subdividing unpainted ribs', () => {
    const model = modelOf(ribbedBend(0.67, 0.39).geometry);
    const { mesh } = model;
    const mask = faces(mesh, (_, y) => y < 2.3);
    const { p, result } = solve(model, mask);
    const after = result.mesh!;
    expect(mask.length).toBeGreaterThan(500);
    expect(after.triangleCount).toBeGreaterThan(mesh.triangleCount + 500);
    const parents = new Set(result.split.filter((_, i) => i % 2 === 1));
    let changed = 0;
    for (const t of mask) {
      if (parents.has(t) || result.fits?.[t]) changed++;
      for (const k of [0, 1, 2] as const) {
        const v = weldedCorner(mesh, t, k);
        if (weldedCorner(after, t, k) !== v || after.crease[v] !== mesh.crease[v]) changed++;
        for (let j = 3 * v; j < 3 * v + 3; j++) if (p[j] !== mesh.position[j]) changed++;
      }
    }
    expect(changed).toBe(0);
  });

  it('does not offer to discard a protected detached island', () => {
    const model = modelOf(speckledSphere(true));
    const specks = solve(model).result.specks!;
    expect(specks.count).toBe(2);
    expect(solve(model, specks.triangles.slice(0, 1)).result.specks?.count).toBe(1);
    expect(solve(model, specks.triangles).result.specks).toBeUndefined();
  });
});
