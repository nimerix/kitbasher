import { BufferAttribute, type BufferGeometry } from 'three';
import { Brush, HalfEdgeMap } from 'three-bvh-csg';
import { geometryKey } from './geometry-transfer';
import { buildSpatialIndex } from './spatial-index';
import { edgeBuckets, weldedPositionIndex } from './mesh-topology';

/** The installed CSG declarations omit these public runtime fields. */
export class NumericHalfEdgeMap extends HalfEdgeMap {
  declare data: Int32Array | null;
  declare useAllAttributes: boolean;
  declare matchDisjointEdges: boolean;
  declare matchedEdges: number;
  declare unmatchedEdges: number;

  override updateFrom(geometry: BufferGeometry) {
    if (
      this.useAllAttributes ||
      this.matchDisjointEdges ||
      geometry.drawRange.start !== 0 ||
      (geometry.drawRange.count !== Infinity &&
        geometry.drawRange.count !== (geometry.index?.count ?? geometry.attributes.position.count))
    )
      return super.updateFrom(geometry);
    const { indices, vertices } = weldedPositionIndex(geometry, 'csg');
    const buckets = edgeBuckets(indices, vertices, 'corners');
    if (!buckets) return super.updateFrom(geometry);
    const data =
      this.data && this.data.length >= indices.length ? this.data : new Int32Array(indices.length);
    data.fill(-1);
    // In each bucket, opposite directed edges match the most recently
    // encountered reverse. Checking both endpoints ignores previous buckets
    // and preserves the library's behavior on repeated and degenerate edges.
    const pending = new Uint32Array(vertices);
    const next = (i: number) => (i % 3 === 2 ? i - 2 : i + 1);
    let matched = 0;
    for (const i of buckets.entries) {
      const a = indices[i],
        b = indices[next(i)],
        high = Math.max(a, b);
      const other = pending[high] - 1;
      if (other >= 0 && indices[other] === b && indices[next(other)] === a) {
        data[i] = other;
        data[other] = i;
        pending[high] = 0;
        matched += 2;
      } else pending[high] = i + 1;
    }
    this.data = data;
    this.matchedEdges = matched;
    this.unmatchedEdges = indices.length - matched;
  }
}

/** BooleanProcessor owns immutable, world-space meshes with one material.
 * Their index, adjacency and group IDs are consumed on this worker only. */
export class PreparedBrush extends Brush {
  private prepared?: string;

  override prepareGeometry() {
    const geometry = this.geometry as BufferGeometry & {
      halfEdges?: HalfEdgeMap;
      groupIndices?: Uint16Array;
    };
    geometry.halfEdges ??= new NumericHalfEdgeMap();
    const corners = geometry.index?.count ?? geometry.attributes.position.count;
    if (
      !corners ||
      corners % 3 ||
      geometry.groups.length > 1 ||
      geometry.drawRange.start !== 0 ||
      (geometry.drawRange.count !== Infinity && geometry.drawRange.count !== corners) ||
      Object.values(geometry.attributes).some((attr) => !(attr instanceof BufferAttribute))
    ) {
      this.prepared = undefined;
      return super.prepareGeometry();
    }
    const key = geometryKey(geometry);
    if (this.prepared === key && geometry.boundsTree && geometry.groupIndices) return;
    geometry.boundsTree = buildSpatialIndex(geometry, { targetLeafSize: 3 });
    geometry.halfEdges.updateFrom(geometry);
    geometry.groupIndices = new Uint16Array(corners / 3);
    this.prepared = key;
  }
}
