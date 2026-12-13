import type { Vec3 } from '../types';
import { along, cross, unit } from './scan';

/** Use a measured circle as a reference, without forcing subsequent bevels to
 * share its centre or plane. x,y describe the bearing in its plane. */
export function frame({ axis, centre, height }: { axis: Vec3; centre: Vec3; height: number }) {
  const a = unit(cross(axis, Math.abs(axis[1]) < 0.91 ? [0, 1, 0] : [1, 0, 0])),
    b = cross(axis, a);
  const origin = axis.map((n, k) => centre[k] + height * n) as Vec3;
  function polar(p: Float64Array | Vec3, i: number) {
    const x = along(p, i, origin, 0, a, 0),
      y = along(p, i, origin, 0, b, 0);
    const r = Math.hypot(x, y),
      z = along(p, i, origin, 0, axis, 0);
    return { x: x / (r || 1), y: y / (r || 1), r, z };
  }
  return { origin, a, b, axis, polar };
}
export type Frame = ReturnType<typeof frame>;
