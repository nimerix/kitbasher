declare module 'three-mesh-bvh/src/core/utils/intersectUtils.js' {
  import type { Ray } from 'three';
  export function intersectsNodeBounds(
    offset: number,
    bounds: Float32Array,
    ray: Ray,
    near: number,
    far: number,
  ): boolean;
}
