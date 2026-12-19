import type { BufferGeometry, Matrix3, Matrix4 } from 'three';
import type { Evaluator } from 'three-bvh-csg';
import { GeometryBuilder } from 'three-bvh-csg/src/core/operations/GeometryBuilder.js';
import { packedVectors } from './mesh-arrays';

/** The standard splitter emits its own interpolated vertices. Whole triangles
 * only need to copy the input attributes once per referenced vertex. */
class WholeTriangleBuilder extends GeometryBuilder {
  private forward?: Uint32Array;
  private inverted?: Uint32Array;

  override clearIndexMap() {
    super.clearIndexMap();
    this.forward = this.inverted = undefined;
  }

  override appendIndexFromGeometry(
    geometry: BufferGeometry,
    matrix: Matrix4,
    normalMatrix: Matrix3,
    group: number,
    index: number,
    invert: boolean,
  ) {
    const { attributes } = geometry;
    const count = attributes.position.count;
    // On unindexed meshes every whole corner occurs exactly once. The
    // legacy splitter (0.0.18) always supplies null IDs for its new vertices.
    const ids = !geometry.index
      ? null
      : invert
        ? (this.inverted ??= new Uint32Array(count))
        : (this.forward ??= new Uint32Array(count));
    const { position, normal, color } = this.attributeData;
    const indices = this.groupIndices[0];
    if (!indices) {
      // Let the library create the correctly typed group on the first vertex.
      if (ids) ids[index] = position.length / 3 + 1;
      super.appendIndexFromGeometry(geometry, matrix, normalMatrix, group, index, invert);
      return;
    }
    if (indices.length === indices.array.length) indices.expand();
    const previous = ids?.[index];
    if (previous) {
      indices.array[indices.length++] = previous - 1;
      return;
    }
    const out = position.length;
    if (ids) ids[index] = out / 3 + 1;
    indices.array[indices.length++] = out / 3;
    if (out + 3 > position.array.length) {
      position.expand();
      normal.expand();
      color.expand();
    }
    const at = index * 3;
    const p = attributes.position.array,
      n = attributes.normal.array,
      c = attributes.color.array;
    // Match Vector3.applyMatrix4 and applyNormalMatrix on the baked
    // identity transforms, including signed zero and normalization.
    const x = p[at],
      y = p[at + 1],
      z = p[at + 2];
    position.array[out] = x + 0 * y + 0 * z + 0;
    position.array[out + 1] = 0 * x + y + 0 * z + 0;
    position.array[out + 2] = 0 * x + 0 * y + z + 0;
    const a = n[at],
      b = n[at + 1],
      d = n[at + 2];
    const nx = a + 0 * b + 0 * d,
      ny = 0 * a + b + 0 * d,
      nz = 0 * a + 0 * b + d;
    const scale = (invert ? -1 : 1) / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
    normal.array[out] = nx * scale;
    normal.array[out + 1] = ny * scale;
    normal.array[out + 2] = nz * scale;
    color.array[out] = c[at];
    color.array[out + 1] = c[at + 1];
    color.array[out + 2] = c[at + 2];
    position.length = normal.length = color.length = out + 3;
  }
}

/** Only for the processor's single-output, ungrouped, world-space operations. */
export function prepareBuilder(evaluator: Evaluator, inputs: BufferGeometry[]) {
  const { geometryBuilders } = evaluator as Evaluator & { geometryBuilders?: GeometryBuilder[] };
  if (
    !geometryBuilders ||
    !inputs.every(
      (g) =>
        (!g.index || g.attributes.position.count <= g.index.count * 2) &&
        evaluator.attributes.every(
          (name) => packedVectors(g, name)?.length === g.attributes.position.count * 3,
        ),
    )
  )
    return;
  geometryBuilders.push(new WholeTriangleBuilder());
}
