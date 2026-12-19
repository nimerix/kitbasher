import { EigenvalueDecomposition, Matrix } from 'ml-matrix';
import { Matrix3, Triangle, Vector3 } from 'three';
import { partMatrix, vec } from './geometry';
import { patchFaceOrder, readFace } from './surfaces';
import type { Part, PlaneFrame, SurfacePatch } from './types';

export function worldPlane(part: Part, plane: PlaneFrame) {
  const matrix = partMatrix(part);
  return {
    point: vec(plane.point).applyMatrix4(matrix),
    normal: vec(plane.normal).applyMatrix3(new Matrix3().getNormalMatrix(matrix)).normalize(),
  };
}

/** Exact triangle area moments make the plane independent of scan tessellation. */
export function fitPatchPlane(part: Part, patch: SurfacePatch) {
  const matrix = partMatrix(part),
    triangle = new Triangle(),
    center = new Vector3(),
    normal = new Vector3();
  const faces = patchFaceOrder(
    part.geometry,
    patch.faces,
    'A painted plane contains a missing triangle. Repaint this patch.',
  );
  const normalMatrix = new Matrix3().getNormalMatrix(matrix);
  const orientation = new Vector3(),
    midpoint = new Vector3();
  const transform = () => {
    triangle.a.applyMatrix4(matrix);
    triangle.b.applyMatrix4(matrix);
    triangle.c.applyMatrix4(matrix);
    return triangle.getArea();
  };
  let area = 0;
  for (const face of faces) {
    readFace(part.geometry, face, triangle);
    triangle.getNormal(orientation).applyMatrix3(normalMatrix).normalize();
    const weight = transform();
    if (weight < 1e-12) continue;
    center.addScaledVector(triangle.getMidpoint(midpoint), weight);
    normal.addScaledVector(orientation, weight);
    area += weight;
  }
  if (!area) throw new Error('Paint a patch with measurable area to define a plane.');
  center.divideScalar(area);
  // Center before accumulating covariance to avoid cancellation on distant scan origins.
  // Revisit the faces instead of retaining three vectors per triangle.
  let xx = 0,
    xy = 0,
    xz = 0,
    yy = 0,
    yz = 0,
    zz = 0;
  for (const face of faces) {
    readFace(part.geometry, face, triangle);
    const weight = transform();
    if (weight < 1e-12) continue;
    const a = triangle.a.sub(center),
      b = triangle.b.sub(center),
      c = triangle.c.sub(center);
    const x = a.x + b.x + c.x,
      y = a.y + b.y + c.y,
      z = a.z + b.z + c.z;
    const fraction = weight / (12 * area);
    xx += fraction * (x * x + (a.x * a.x + b.x * b.x + c.x * c.x));
    xy += fraction * (x * y + (a.x * a.y + b.x * b.y + c.x * c.y));
    xz += fraction * (x * z + (a.x * a.z + b.x * b.z + c.x * c.z));
    yy += fraction * (y * y + (a.y * a.y + b.y * b.y + c.y * c.y));
    yz += fraction * (y * z + (a.y * a.z + b.y * b.z + c.y * c.z));
    zz += fraction * (z * z + (a.z * a.z + b.z * b.z + c.z * c.z));
  }
  const covariance = new Matrix([
    [xx, xy, xz],
    [xy, yy, yz],
    [xz, yz, zz],
  ]);
  const eigen = new EigenvalueDecomposition(covariance, { assumeSymmetric: true });
  const order = eigen.realEigenvalues
    .map((value, i) => ({ value: Math.max(0, value), i }))
    .sort((a, b) => a.value - b.value);
  if (order[1].value <= Math.max(1e-14, order[2].value * 1e-10))
    throw new Error('Paint a wider patch; these points do not define a stable plane.');
  if (order[1].value - order[0].value <= Math.max(1e-14, order[2].value * 1e-6))
    throw new Error('Paint a flatter patch; these surfaces do not define a unique plane.');
  const axis = new Vector3(
    ...(eigen.eigenvectorMatrix.getColumn(order[0].i) as [number, number, number]),
  ).normalize();
  if (axis.dot(normal) < 0) axis.negate();
  const local: PlaneFrame = {
    point: center.clone().applyMatrix4(matrix.clone().invert()).toArray(),
    normal: axis
      .clone()
      .applyMatrix3(new Matrix3().getNormalMatrix(matrix).invert())
      .normalize()
      .toArray(),
  };
  return { plane: local, rms: Math.sqrt(order[0].value), area };
}
