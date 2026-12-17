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

export interface CutKeys {
  centers: CutPoint[];
  profile: 'D' | 'round';
  diameter: number;
  depth: number;
  clearance: number;
  reverse: boolean;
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
  const centered = new Matrix4()
    .makeRotationFromQuaternion(quat(part.quaternion))
    .scale(vec(part.scale))
    .multiply(new Matrix4().makeTranslation(-center.x, -center.y, -center.z));
  const localToCut = new Matrix4()
    .makeRotationFromQuaternion(rotation.clone().invert())
    .multiply(centered);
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
    part.anchors?.length ||
    scene.joints.some((j) => j.childId === part.id || j.parentId === part.id) ||
    scene.constraints?.some((c) => c.sourceId === part.id || c.targetId === part.id)
  );
}
