import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { quat, radians, vec } from './geometry';
import type { Part, SceneDocument } from './types';

export interface CutPlane {
  axis: 'X' | 'Y' | 'Z';
  pitch: number;
  yaw: number;
  offset: number;
}

export type CutPoint = [number, number];
export type CutFace = CutPoint[][];

export interface CutSection {
  side: 0 | 1;
  face: CutFace;
}

export interface CutLayout {
  face: CutFace;
  sections: CutSection[];
}

export interface CutKeys {
  centers: CutPoint[];
  profile: 'D' | 'round';
  diameter: number;
  depth: number;
  clearance: number;
  reverse: boolean;
}

export interface CutOptions extends CutKeys {
  /** Detach one connected piece, or cut every section of the plane. */
  section?: number;
}

/** Keep work done on focus or pointer entry below the full cutter limits. */
export function canPrepareCut(triangles: number, keys?: CutOptions) {
  return triangles <= 100_000 && (!keys || keys.centers.length <= 16);
}

export const defaultPlane: CutPlane = { axis: 'Y', pitch: 0, yaw: 0, offset: 0 };

/** A shared frame for the plane in the viewport, its face editor and the solid operation.
 * In this frame Z is the signed distance from the cut in world mm. Keep the scene
 * translation out of the math so moving the part far from the origin costs no precision. */
export function cutFrame(part: Pick<Part, 'geometry' | 'scale' | 'quaternion'>, plane: CutPlane) {
  if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
  const box = part.geometry.boundingBox!;
  const center = box.getCenter(new Vector3());
  const rotation = new Quaternion()
    .setFromEuler(
      new Euler(plane.axis === 'Y' ? -Math.PI / 2 : 0, plane.axis === 'X' ? Math.PI / 2 : 0, 0),
    )
    .multiply(
      new Quaternion().setFromEuler(new Euler(radians(plane.pitch), radians(plane.yaw), 0, 'YXZ')),
    );
  const normal = new Vector3(0, 0, 1).applyQuaternion(rotation);
  const world = new Matrix4()
    .makeRotationFromQuaternion(quat(part.quaternion))
    .scale(vec(part.scale));
  const localToCut = new Matrix4()
    .makeRotationFromQuaternion(rotation.clone().invert())
    .multiply(world);
  // A nominal 90° turn leaves cos(π/2) ≈ 2e-16 in the matrix. That can
  // turn a coplanar shelf into a half-face in a zero-height slice.
  for (let column = 0; column < 3; column++) {
    const tolerance = Math.abs(part.scale[column]) * 1e-14;
    for (let i = column * 4; i < column * 4 + 3; i++)
      if (Math.abs(localToCut.elements[i]) < tolerance) localToCut.elements[i] = 0;
  }
  const translation = new Matrix4().makeTranslation(-center.x, -center.y, -center.z);
  const centered = world.multiply(translation);
  localToCut.multiply(translation);
  const size = box.clone().applyMatrix4(localToCut).getSize(new Vector3());
  localToCut.elements[14] -= plane.offset;
  return { centered, rotation, normal, localToCut, size };
}

/** The same polygon is drawn in the face editor and extruded for printing.
 * Offset every edge, including the flat of the D, by the specified per-wall gap. */
export function keyOutline(keys: Pick<CutKeys, 'profile' | 'diameter'>, gap = 0): CutPoint[] {
  const radius = keys.diameter / 2;
  const points: CutPoint[] = [];
  // Keep the 240° arc below the chord at half the radius for a one-way fit.
  const [start, end] = keys.profile === 'D' ? [150, 390] : [0, 354];
  for (let degrees = start; degrees <= end; degrees += 6) {
    const angle = radians(degrees);
    points.push([radius * Math.cos(angle), radius * Math.sin(angle)]);
  }
  if (!gap) return points;
  const normals = points.map(([x, y], i) => {
    const [u, v] = points[(i + 1) % points.length];
    const length = Math.hypot(u - x, v - y);
    return [(v - y) / length, (x - u) / length];
  });
  return points.map(([x, y], i) => {
    const [ax, ay] = normals[(i + points.length - 1) % points.length];
    const [bx, by] = normals[i];
    const scale = gap / (1 + ax * bx + ay * by);
    return [x + (ax + bx) * scale, y + (ay + by) * scale];
  });
}

export function hasAssemblyLinks(scene: SceneDocument, part: Part) {
  return !!(
    part.pins?.length ||
    part.snaps?.length ||
    part.anchors?.length ||
    scene.joints.some((j) => j.childId === part.id || j.parentId === part.id) ||
    scene.constraints?.some((c) => c.sourceId === part.id || c.targetId === part.id)
  );
}

export function faceBounds(face: CutFace) {
  let left = Infinity,
    right = -Infinity,
    bottom = Infinity,
    top = -Infinity;
  for (const loop of face)
    for (const [x, y] of loop) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      bottom = Math.min(bottom, y);
      top = Math.max(top, y);
    }
  return { left, bottom, right, top, width: right - left, height: top - bottom };
}

/** Distance to the nearest outline, negative in holes and outside. This is
 * only a suggestion for an initial point. The worker checks the full depth. */
export function faceDistance(face: CutFace, x: number, y: number) {
  let inside = false,
    best = Infinity;
  for (const loop of face) {
    let [a, b] = loop[loop.length - 1];
    for (const [u, v] of loop) {
      const dx = u - a,
        dy = v - b;
      if (b > y !== v > y && x < a + ((y - b) * dx) / dy) inside = !inside;
      const length = dx * dx + dy * dy;
      const t = length ? Math.max(0, Math.min(1, ((x - a) * dx + (y - b) * dy) / length)) : 0;
      best = Math.min(best, (x - a - t * dx) ** 2 + (y - b - t * dy) ** 2);
      a = u;
      b = v;
    }
  }
  return (inside ? 1 : -1) * Math.sqrt(best);
}

/** A keyboard-accessible starting point away from edges, existing keys and holes. */
export function suggestKey(face: CutFace, keys: CutKeys) {
  const { left, bottom, width, height } = faceBounds(face);
  const radius = keys.diameter / 2 + keys.clearance;
  let center: CutPoint = [left + width / 2, bottom + height / 2],
    space = -Infinity;
  const consider = (x: number, y: number) => {
    let room = faceDistance(face, x, y);
    for (const [u, v] of keys.centers) room = Math.min(room, Math.hypot(u - x, v - y) - radius);
    if (room > space + 1e-6) {
      space = room;
      center = [x, y];
    }
  };
  consider(...center);
  for (let i = 1; i < 20; i++)
    for (let j = 1; j < 20; j++) consider(left + (width * i) / 20, bottom + (height * j) / 20);
  return { center, space };
}
