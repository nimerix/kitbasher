import { SphereGeometry } from 'three';

/**
 * A 50 mm sphere cut by the planes x = 20 and y = 20, every edge rounded, rippled and noisy,
 * as about 3 million unindexed triangles: each sphere direction is pushed out to the solid's
 * surface along it.
 */
export function cutSphere() {
  const sphere = new SphereGeometry(1, 1500, 1001);
  sphere.deleteAttribute('uv');
  const geometry = sphere.toNonIndexed();
  sphere.dispose();
  const position = geometry.getAttribute('position');
  const soft = 0.4;
  // Smooth minimum of the distances to the three boundaries along the direction.
  const reach = (d: number[]) => {
    const limits = [50, d[0] > 0 ? 20 / d[0] : Infinity, d[1] > 0 ? 20 / d[1] : Infinity];
    const least = Math.min(...limits);
    const sum = limits.reduce((s, t) => s + Math.exp(-(t - least) / soft), 0);
    return least - soft * Math.log(sum);
  };
  for (let i = 0; i < position.count; i++) {
    const d = [position.getX(i), position.getY(i), position.getZ(i)];
    const length = Math.hypot(d[0], d[1], d[2]);
    // Noise hashed from the direction, so the copies of one vertex move alike and stay welded.
    const noise =
      ((Math.sin(d[0] * 12.9898 + d[1] * 78.233 + d[2] * 37.719) * 43758.5453) % 1) - 0.5;
    const r =
      reach(d.map((x) => x / length)) +
      0.02 * Math.sin(d[0] * 40) * Math.sin(d[2] * 40) +
      0.008 * noise;
    position.setXYZ(i, (d[0] / length) * r, (d[1] / length) * r, (d[2] / length) * r);
  }
  geometry.deleteAttribute('normal');
  geometry.computeVertexNormals();
  return geometry;
}
