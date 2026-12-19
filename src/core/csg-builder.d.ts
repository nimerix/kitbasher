/** Runtime extension point in the pinned three-bvh-csg 0.0.18. */
declare module 'three-bvh-csg/src/core/operations/GeometryBuilder.js' {
  import type { BufferGeometry, Matrix3, Matrix4 } from 'three';
  interface Data<T> {
    array: T;
    length: number;
    expand(): void;
  }
  export class GeometryBuilder {
    attributeData: Record<string, Data<Float32Array>>;
    groupIndices: Data<Uint32Array>[];
    clearIndexMap(): void;
    appendIndexFromGeometry(
      geometry: BufferGeometry,
      matrix: Matrix4,
      normalMatrix: Matrix3,
      group: number,
      index: number,
      invert: boolean,
    ): void;
  }
}
