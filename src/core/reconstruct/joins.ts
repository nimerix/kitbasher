import { fairCreases } from './crease-spline';
import { normal, redistribute } from './guard';
import { dot, ease, next, rings, type Scan } from './scan';

const limit = Math.PI / 10;
const cosine = Math.cos(limit);

/** At the end of a fitted edge a single triangle can turn almost through
 * its neighbour. Treat the two as a hinge. Move the four corners along
 * the gradient of the excess angle, sharing motion according to how
 * tightly each vertex is constrained. Leave supported creases alone. */
function relaxHinges(scan: Scan, p: Float64Array, edges: number[], mobility: Float32Array) {
  const { index, opposite, step: h } = scan;
  const g = new Float64Array(12);
  const vertices = new Uint32Array(4);
  return () => {
    let worst = 0;
    for (const e of edges) {
      const back = opposite[e];
      const areaA = normal(p, index, e - (e % 3), g, 6);
      const areaB = normal(p, index, back - (back % 3), g, 9);
      // Keep the four gradient vectors in one double-precision array.
      const c = g[6] * g[9] + g[7] * g[10] + g[8] * g[11];
      if (c >= cosine || !areaA || !areaB) continue;
      vertices[0] = index[e];
      vertices[1] = index[back];
      vertices[2] = index[next(next(e))];
      vertices[3] = index[next(next(back))];
      const a = 3 * vertices[0],
        b = 3 * vertices[1];
      const x = p[b] - p[a],
        y = p[b + 1] - p[a + 1],
        z = p[b + 2] - p[a + 2];
      const d2 = x * x + y * y + z * z;
      if (!d2) continue;
      // The opposite points have inverse altitude as leverage. Split
      // their reaction between the endpoints at the foot of each altitude.
      const length = Math.sqrt(d2);
      const left = 3 * vertices[2],
        right = 3 * vertices[3];
      const u =
        ((p[left] - p[a]) * x + (p[left + 1] - p[a + 1]) * y + (p[left + 2] - p[a + 2]) * z) / d2;
      const dx = p[right] - p[a],
        dy = p[right + 1] - p[a + 1],
        dz = p[right + 2] - p[a + 2];
      const v = (dx * x + dy * y + dz * z) / d2;
      const sign = Math.sign(dx * g[6] + dy * g[7] + dz * g[8]);
      for (let k = 0; k < 3; k++) {
        g[6 + k] *= length / areaA;
        g[9 + k] *= length / areaB;
        g[3 + k] = -u * g[6 + k] - v * g[9 + k];
        g[k] = -g[3 + k] - g[6 + k] - g[9 + k];
      }
      let total = 0;
      for (let i = 0; i < 4; i++) {
        const j = i * 3;
        total += mobility[vertices[i]] * (g[j] * g[j] + g[j + 1] * g[j + 1] + g[j + 2] * g[j + 2]);
      }
      if (!(total > 0)) continue;
      const excess = Math.acos(Math.max(-1, c)) - limit;
      const step = -sign * Math.min(0.68 * h * h, (0.72 * excess) / total);
      worst = Math.max(worst, excess);
      for (let i = 0; i < 4; i++) {
        const w = vertices[i];
        for (let k = 0; k < 3; k++) p[3 * w + k] += mobility[w] * step * g[3 * i + k];
      }
    }
    return worst;
  };
}

/** Repair local angular outliers on the full proposal, before masking and
 * blending. Alternate angle and signed-area projections so spreading a
 * pinched triangle doesn't put a ridge back into its other two edges.
 * The actual blended mesh still goes through all the geometry checks. */
export function settleJoins(
  scan: Scan,
  p: Float64Array,
  pin: Float32Array,
  mobility: Float32Array,
) {
  const normals = new Float64Array(scan.index.length);
  // Start by opening pinched triangles. Otherwise a folded face can
  // masquerade as the continuation of a crease. Rebuild the set of
  // hinges once the path is fair and settle both flanks against it.
  settleAngles(scan, p, pin, mobility.slice(), normals, 8);
  fairCreases(scan, p, pin, mobility, normals);
  settleAngles(scan, p, pin, mobility, normals, 36);
}

function settleAngles(
  scan: Scan,
  p: Float64Array,
  pin: Float32Array,
  mobility: Float32Array,
  normals: Float64Array,
  passes: number,
) {
  const { index, opposite, mesh, check } = scan;
  const canRelax = (e: number) => {
    const back = opposite[e];
    if (back <= e || opposite[back] !== e) return false;
    const a = index[e],
      b = index[back];
    return (mobility[a] > 0 || mobility[b] > 0) && Math.min(pin[a], pin[b]) <= 0.47;
  };
  for (let i = 0; i < index.length; i += 3) normal(p, index, i, normals);
  const candidates: number[] = [];
  const seen = new Uint8Array(mobility.length);
  const add = (v: number) => {
    if (!seen[v]) candidates.push(v);
    seen[v] = 1;
  };
  for (let e = 0; e < index.length; e++) {
    if (!canRelax(e)) continue;
    const back = opposite[e];
    if (dot(normals, e - (e % 3), normals, back - (back % 3)) >= 0.94) continue;
    add(index[e]);
    add(index[back]);
  }
  if (!candidates.length) return;
  check();
  const depth = rings(scan, candidates, 4);
  for (let v = 0; v < mobility.length; v++)
    mobility[v] *= ease((4 - depth[v]) / 3) * Math.max(0.14, ease((0.95 - pin[v]) / 0.8));
  const edges: number[] = [],
    faces: number[] = [];
  const area = new Float64Array(mesh.triangleCount);
  for (let i = 0; i < index.length; i += 3) {
    if (depth[index[i]] >= 4 && depth[index[i + 1]] >= 4 && depth[index[i + 2]] >= 4) continue;
    area[i / 3] = normal(mesh.position, index, i, normals);
    faces.push(i);
    for (let e = i; e < i + 3; e++) {
      if (canRelax(e) && Math.min(depth[index[e]], depth[index[opposite[e]]]) < 3) edges.push(e);
    }
  }
  const relax = relaxHinges(scan, p, edges, mobility);
  for (let pass = 0; pass < passes; pass++) {
    const worst = relax();
    redistribute(scan, p, pin, mobility, normals, area, undefined, faces);
    if (worst < 0.002) break;
  }
}
