import { medianEdgeLength } from '../refine-mesh';
import { along, at, cross, dot, unit, type Scan } from './scan';
import type { Vec3 } from '../types';

/**
 * Shape sampling uses the coordinate bits. A change of placement in the
 * assembly must not choose a different set of samples. Measure the part in
 * its own axes with one median edge as the unit of length. Use an orthogonal
 * frame even for nonuniform scale so we still fit physical circles.
 *
 * Convert displacements back before checking movement, weld clearance,
 * folds and collisions against the exact original world positions.
 */
export function fittingFrame(world: Scan) {
  const { mesh, step } = world;
  const { position: source, placement: e, weldedCount } = mesh;
  const x = unit(at(e, 0));
  const z = unit(cross(x, at(e, 4)));
  const y = cross(z, x);
  if (mesh.flipped) for (let k = 0; k < 3; k++) z[k] *= -1;
  if (dot(y, 0, y, 0) < 0.99) return;
  // Rounding the final quotient alone is unstable at a half step. Recover
  // source float32 values *before* measuring edge lengths. Keep a higher
  // precision or edited value if it differs by more than inverse roundoff.
  const sx = dot(x, 0, e, 0),
    sy = dot(y, 0, e, 4),
    sz = dot(z, 0, e, 8);
  if (!(sx > 0 && sy > 0 && sz > 0)) return;
  const local = (d: number, scale: number) => {
    const value = d / scale;
    const stored = Math.fround(value);
    return Math.abs(d - stored * scale) < step * 1e-10 ? stored : value;
  };
  // Express all three axes in the same units. Remove rotational roundoff
  // from the ratios without undoing any nonuniform scale.
  const ry = Number((sy / sx).toPrecision(12)),
    rz = Number((sz / sx).toPrecision(12));
  const position = new Float64Array(3 * weldedCount);
  for (let i = 0; i < position.length; i += 3) {
    position[i] = local(along(source, i, e, 12, x, 0), sx);
    position[i + 1] = local(along(source, i, e, 12, y, 0), sy) * ry;
    position[i + 2] = local(along(source, i, e, 12, z, 0), sz) * rz;
  }
  // An edited mesh retains its original sampling interval. Only replace
  // that interval when the two measurements agree to within roundoff.
  const median = medianEdgeLength({ ...mesh, position });
  const original = step / sx;
  const h = Math.abs(median - original) < original * 1e-10 ? median : original;
  for (let i = 0; i < position.length; i++)
    position[i] = Math.round((position[i] / h) * 1e7) / 1e7 || 0;
  return {
    scan: {
      ...world,
      mesh: { ...mesh, position, flipped: false, clearance: mesh.clearance / step },
      step: 1,
    },
    worldOffset([dx, dy, dz]: Vec3): Vec3 {
      return x.map((a, k) => step * (dx * a + dy * y[k] + dz * z[k])) as Vec3;
    },
    toWorld(proposal: Float64Array) {
      for (let i = 0; i < position.length; i += 3) {
        const dx = proposal[i] - position[i],
          dy = proposal[i + 1] - position[i + 1],
          dz = proposal[i + 2] - position[i + 2];
        for (let k = 0; k < 3; k++)
          proposal[i + k] = source[i + k] + step * (dx * x[k] + dy * y[k] + dz * z[k]);
      }
    },
  };
}
