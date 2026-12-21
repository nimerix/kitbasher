import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  LineBasicMaterial,
  LineLoop,
  Mesh,
  MeshBasicMaterial,
} from 'three';
import { maxCoverageTriangles, maxRimEdges, type Opening } from '../core/sculpt-openings';

/** The tentative patch stays out of picking, scene history and exports. */
export function openingPreview() {
  const group = new Group();
  const edge = new LineLoop(
    new BufferGeometry(),
    new LineBasicMaterial({
      color: '#ce5916',
      toneMapped: false,
      depthWrite: false,
    }),
  );
  const paint = new Mesh(
    new BufferGeometry(),
    new MeshBasicMaterial({
      color: '#ff903c',
      transparent: true,
      opacity: 0.62,
      side: DoubleSide,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const rim = new BufferAttribute(new Float32Array(3 * maxRimEdges), 3).setUsage(DynamicDrawUsage);
  const fill = new BufferAttribute(new Float32Array(9 * maxCoverageTriangles), 3).setUsage(
    DynamicDrawUsage,
  );
  edge.geometry.setAttribute('position', rim);
  paint.geometry.setAttribute('position', fill);
  edge.frustumCulled = paint.frustumCulled = false;
  group.add(edge, paint);
  group.visible = false;
  let current: Opening | undefined;
  let painted: Opening['covered'] | undefined;
  function show(opening?: Opening) {
    group.visible = !!opening && !opening.closed;
    if (!opening || opening.closed) {
      current = undefined;
      painted = undefined;
      return;
    }
    if (opening !== current) {
      current = opening;
      painted = undefined;
      opening.points.forEach((point, i) => point.toArray(rim.array, i * 3));
      rim.needsUpdate = true;
      edge.geometry.setDrawRange(0, opening.points.length);
    }
    if (painted === opening.covered) return;
    painted = opening.covered;
    painted.forEach(({ a, b, c }, i) => {
      a.toArray(fill.array, i * 9);
      b.toArray(fill.array, i * 9 + 3);
      c.toArray(fill.array, i * 9 + 6);
    });
    if (painted.length) {
      fill.clearUpdateRanges();
      fill.addUpdateRange(0, painted.length * 9);
      fill.needsUpdate = true;
    }
    paint.visible = painted.length > 0;
    paint.geometry.setDrawRange(0, painted.length * 3);
  }
  function dispose() {
    group.removeFromParent();
    for (const object of [edge, paint]) {
      object.geometry.dispose();
      object.material.dispose();
    }
  }
  return { group, show, dispose };
}
