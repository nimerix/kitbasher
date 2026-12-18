import { Box3, BufferAttribute, BufferGeometry, Plane } from 'three';
import { ExtendedTriangle } from 'three-mesh-bvh';
import { boxQuery } from '../box-query';
import { buildSpatialIndex, refitSpatialIndex } from '../spatial-index';
import { sliverTriangle, vertexNormal } from '../refine-mesh';
import { along, dist, dist2, dot, ease, next, norm, rings, type Scan } from './scan';

/** A source triangle's area vector, independent of the part's handedness. */
export function normal(
  p: Float64Array,
  index: Uint32Array,
  i: number,
  out: Float64Array,
  offset = i,
) {
  const a = 3 * index[i],
    b = 3 * index[i + 1],
    c = 3 * index[i + 2];
  const x = p[b] - p[a],
    y = p[b + 1] - p[a + 1],
    z = p[b + 2] - p[a + 2];
  const u = p[c] - p[a],
    v = p[c + 1] - p[a + 1],
    w = p[c + 2] - p[a + 2];
  const dx = y * w - z * v,
    dy = z * u - x * w,
    dz = x * v - y * u;
  const length = norm(dx, dy, dz),
    inv = 1 / (length || 1);
  out[offset] = dx * inv;
  out[offset + 1] = dy * inv;
  out[offset + 2] = dz * inv;
  return length;
}

/** An already flat panel or cut edge can be mixed into a scanned part.
 * Leave a fan alone when every edge is either coplanar or an abrupt turn
 * and we have at least two coplanar pairs. A single bad triangle is not
 * evidence of a machined edge. */
function holdFacets(
  { mesh, index, opposite, topology: { neighbourStart: start, neighbours } }: Scan,
  normals: Float64Array,
  free: Uint8Array,
) {
  const flat = new Uint32Array(mesh.weldedCount),
    curved = new Uint8Array(mesh.weldedCount);
  for (let i = 0; i < index.length; i++) {
    const j = opposite[i];
    if (j <= i || opposite[j] !== i) continue;
    const a = index[i],
      b = index[next(i)];
    const cosine = dot(normals, i - (i % 3), normals, j - (j % 3));
    if (cosine > 1 - 1e-8) {
      flat[a]++;
      flat[b]++;
    } else if (cosine > 0.86) curved[a] = curved[b] = 1;
  }
  for (let v = 0; v < flat.length; v++) {
    if (curved[v] || !free[v]) continue;
    // At a three-way corner each face can contribute just one triangle.
    let support = flat[v];
    for (let j = start[v]; j < start[v + 1] && support < 2; j++) {
      const u = neighbours[j];
      if (!curved[u] && flat[u] >= 2) support++;
    }
    if (support >= 2) free[v] = 0;
  }
}

/** On nearly collinear scan samples a tiny height error can tip one
 * triangle backwards. Only in fold repair, accept a turn past its old
 * normal if the face grows back into the same smooth sheet. Require
 * three much larger, mutually aligned neighbours and check the actual
 * new normals too. A border, a crease or a second folded face disqualifies it. */
function straightenedSliver(
  { mesh, index, opposite }: Scan,
  i: number,
  p: Float64Array,
  area: Float64Array,
  before: Float64Array,
  after: Float64Array,
  mobility: Float32Array,
) {
  const x = index[i] * 3,
    y = index[i + 1] * 3,
    z = index[i + 2] * 3;
  const old = area[i / 3];
  if (!sliverTriangle(mesh, i / 3, old)) return false;
  const size = normal(p, index, i, after);
  if (
    size <= old ||
    size <= 0.06 * Math.max(dist2(p, x, p, y), dist2(p, y, p, z), dist2(p, z, p, x))
  )
    return false;
  const adjacent: number[] = [];
  for (let e = i; e < i + 3; e++) {
    const back = opposite[e];
    if (!mobility[index[e]] || back < 0 || opposite[back] !== e) return false;
    const j = back - (back % 3);
    if (old >= 0.13 * area[j / 3] || dot(before, i, before, j) >= 0.14) return false;
    if (adjacent.some((k) => dot(before, j, before, k) <= 0.96)) return false;
    normal(p, index, j, after);
    if (dot(after, j, after, i) < 0.96 || dot(before, j, after, i) < 0.92) return false;
    adjacent.push(j);
  }
  return true;
}

/** Correct the few triangles pinched by a moving guide before blending any
 * neighbourhood back to the scan. Project the three corners along the gradient
 * of signed area. Free vertices can move more than the fitted edge itself. */
export function redistribute(
  scan: Scan,
  p: Float64Array,
  pin: Float32Array,
  mobility: Float32Array,
  original: Float64Array,
  area: Float64Array,
  repaired?: (i: number) => boolean,
  localFaces?: number[],
) {
  const { index, check } = scan;
  const gradient = new Float64Array(9),
    weights = new Float64Array(3),
    adjacent = new Float64Array(3);
  function onSheet(i: number, x: number, y: number, z: number, length: number) {
    let agree = 0;
    for (let k = i; k < i + 3; k++) {
      const e = scan.opposite[k];
      if (e < 0 || scan.opposite[e] !== k) continue;
      normal(p, index, e - (e % 3), adjacent, 0);
      if (x * adjacent[0] + y * adjacent[1] + z * adjacent[2] > 0.999 * length) agree++;
    }
    return agree >= 2;
  }
  // A local pass alternates with an angle correction on the same faces.
  // On the full surface a few pinched faces can need many rounds.
  // A previously valid projection depends only on its three vertices.
  const latest = localFaces ? undefined : new Uint8Array(mobility.length);
  const limit = localFaces?.length ?? index.length / 3;
  for (let round = 0; round < (localFaces ? 1 : 18); round++) {
    check();
    let count = 0;
    for (let t = 0; t < limit; t++) {
      const i = localFaces ? localFaces[t] : 3 * t;
      const v0 = index[i],
        v1 = index[i + 1],
        v2 = index[i + 2];
      if (latest && latest[v0] < round && latest[v1] < round && latest[v2] < round) continue;
      const x = 3 * v0,
        y = 3 * v1,
        z = 3 * v2;
      const b = p[y] - p[x],
        c = p[y + 1] - p[x + 1],
        d = p[y + 2] - p[x + 2];
      const e = p[z] - p[x],
        f = p[z + 1] - p[x + 1],
        g = p[z + 2] - p[x + 2];
      const ax = c * g - d * f,
        ay = d * e - b * g,
        az = b * f - c * e;
      let nx = original[i],
        ny = original[i + 1],
        nz = original[i + 2];
      const length = norm(ax, ay, az);
      let current = nx * ax + ny * ay + nz * az;
      let minimum = Math.max(0.2 * area[i / 3], 0.28 * length);
      if (current >= minimum || !area[i / 3]) continue;
      // A failed projection can also depend on adjacent triangles via
      // repaired and onSheet. Revisit it even when its corners stayed put.
      if (latest) latest[v0] = latest[v1] = latest[v2] = round + 1;
      if (repaired?.(i)) continue;
      // A triangle moved from a rounded edge to a flat face can have
      // small projected area just because it turned. When its neighbours
      // confirm the new plane, spread its corners within that plane.
      if (current > 0.2 * length && onSheet(i, ax, ay, az, length)) {
        current = length;
        minimum = 0.2 * area[i / 3];
        if (current >= minimum) continue;
        nx = ax / length;
        ny = ay / length;
        nz = az / length;
      }
      let total = 0;
      for (let a = 0; a < 3; a++) {
        const v = index[i + a],
          j = 3 * index[i + ((a + 1) % 3)],
          k = 3 * index[i + ((a + 2) % 3)];
        const dx = p[j] - p[k],
          dy = p[j + 1] - p[k + 1],
          dz = p[j + 2] - p[k + 2];
        const s = a * 3;
        gradient[s] = dy * nz - dz * ny;
        gradient[s + 1] = dz * nx - dx * nz;
        gradient[s + 2] = dx * ny - dy * nx;
        weights[a] = mobility[v] * (1 - 0.91 * pin[v]);
        total += weights[a] * dot(gradient, s, gradient, s);
      }
      if (!total) continue;
      count++;
      for (let a = 0; a < 3; a++) {
        const v = index[i + a];
        if (!weights[a]) continue;
        const scale = Math.min(0.34, ((minimum - current) * 1.25 * weights[a]) / total);
        for (let k = 0; k < 3; k++) p[3 * v + k] += gradient[3 * a + k] * scale;
      }
    }
    if (!count) break;
  }
}

/** Use the live, indexed geometry. A crossing is new only if two non-neighbour
 * triangles pass through one another here but did not already do so in the
 * source. Coplanar faces and touching endpoints are deliberately excluded. */
function crossingTest({ mesh, index, step, check }: Scan, p: Float64Array) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(p, 3));
  geometry.setIndex(new BufferAttribute(index, 1));
  const tree = buildSpatialIndex(geometry, { targetLeafSize: 6, setBoundingBox: false });
  const query = boxQuery(tree);
  const face = new ExtendedTriangle(),
    tri = new ExtendedTriangle(),
    before = new ExtendedTriangle(),
    otherBefore = new ExtendedTriangle();
  const primary = new Plane(),
    secondary = new Plane(),
    box = new Box3();
  const read = (tri: ExtendedTriangle, points: Float64Array, t: number) => {
    tri.a.fromArray(points, 3 * index[3 * t]);
    tri.b.fromArray(points, 3 * index[3 * t + 1]);
    tri.c.fromArray(points, 3 * index[3 * t + 2]);
    tri.needsUpdate = true;
  };
  const eps = step * 1e-8;
  const spans = (plane: Plane, triangle: ExtendedTriangle) => {
    const x = plane.distanceToPoint(triangle.a),
      y = plane.distanceToPoint(triangle.b),
      z = plane.distanceToPoint(triangle.c);
    return Math.min(x, y, z) < -eps && Math.max(x, y, z) > eps;
  };
  const existed = (i: number, j: number) => {
    read(before, mesh.position, i);
    read(otherBefore, mesh.position, j);
    before.getPlane(secondary);
    if (!spans(secondary, otherBefore)) return false;
    otherBefore.getPlane(secondary);
    return spans(secondary, before) && before.intersectsTriangle(otherBefore);
  };
  return (active: Uint8Array, refit: boolean, flag: (t: number) => void) => {
    if (refit) refitSpatialIndex(tree);
    // Reuse a single visitor for every active triangle in this pass.
    let t = 0,
      x = 0,
      y = 0,
      z = 0;
    const visit = (j: number) => {
      if (j <= t && active[j]) return false;
      for (let k = 3 * j; k < 3 * j + 3; k++)
        if (index[k] === x || index[k] === y || index[k] === z) return false;
      read(tri, p, j);
      if (!spans(primary, tri)) return false;
      tri.getPlane(secondary);
      if (spans(secondary, face) && face.intersectsTriangle(tri) && !existed(t, j)) {
        flag(t);
        flag(j);
      }
      return false;
    };
    for (; t < mesh.triangleCount; t++) {
      if ((t & 8191) === 0) check();
      if (!active[t]) continue;
      x = index[t * 3];
      y = index[t * 3 + 1];
      z = index[t * 3 + 2];
      read(face, p, t);
      face.getPlane(primary);
      box.makeEmpty().expandByPoint(face.a).expandByPoint(face.b).expandByPoint(face.c);
      query(box, visit);
    }
  };
}
/** Guard the actual blended result, including the feathered boundary of the
 * paint. A safe full-strength reconstruction can still fold at half strength. */
export function safePositions(
  scan: Scan,
  proposal: Float64Array,
  pin: Float32Array,
  free: Uint8Array,
  strength: number | Float32Array,
  report: (fraction: number) => void,
  repairFolds = false,
  boundary: 'feather' | 'fitted' = 'feather',
) {
  const {
    mesh: { position: source, weldedCount: n, triangleCount, clearance },
    step: h,
    index,
    topology,
    check,
  } = scan;
  const { triangleStart, trianglesOf } = topology;
  const p = source.slice(),
    before = new Float64Array(index.length),
    after = before.slice(),
    area = new Float64Array(triangleCount);
  for (let i = 0; i < index.length; i += 3) {
    area[i / 3] = normal(source, index, i, before);
    if (!area[i / 3]) free[index[i]] = free[index[i + 1]] = free[index[i + 2]] = 0;
  }
  // A deliberately replaced stroke already joins the fixed border at its
  // measured slope. A second fade leaves a ridge on narrow strokes.
  let margin: Uint8Array | undefined;
  if (boundary === 'feather') {
    const fixed: number[] = [];
    holdFacets(scan, before, free);
    for (let v = 0; v < n; v++) if (!free[v]) fixed.push(v);
    margin = rings(scan, fixed, 5);
  }
  const mobility = new Float32Array(n);
  const cap = 4.1 * h;
  const target = { ...scan.mesh, position: proposal },
    normalAt = new Float32Array(3);
  for (let v = 0; v < n; v++) {
    if (!free[v]) continue;
    const i = v * 3,
      d = dist(proposal, i, source, i);
    if (!Number.isFinite(d)) continue;
    mobility[v] =
      (typeof strength === 'number' ? strength : strength[v]) * (margin ? ease(margin[v] / 5) : 1);
    // The spacing pass may slide a sample a long way along a smooth
    // surface. If that uses up the movement budget, shorten the slide
    // first. Scaling the normal correction as well leaves a small dent.
    if (d > cap && pin[v] < 0.3) {
      vertexNormal(target, topology, v, normalAt);
      const rise = along(proposal, i, source, i, normalAt, 0);
      if (Math.abs(rise) < 0.8 * cap && dot(normalAt, 0, normalAt, 0) > 0.99) {
        const slide = Math.sqrt((cap * cap - rise * rise) / (d * d - rise * rise));
        for (let k = 0; k < 3; k++) {
          const delta = proposal[i + k] - source[i + k];
          p[i + k] =
            source[i + k] + mobility[v] * (slide * delta + (1 - slide) * rise * normalAt[k]);
        }
        continue;
      }
    }
    const w = mobility[v] * Math.min(1, cap / d);
    for (let k = i; k < i + 3; k++) p[k] = source[k] + (proposal[k] - source[k]) * w;
  }
  check();
  const repaired = repairFolds
    ? (i: number) => straightenedSliver(scan, i, p, area, before, after, mobility)
    : undefined;
  redistribute(scan, p, pin, mobility, before, area, repaired);
  const active = new Uint8Array(triangleCount);
  const mark = (v: number) => {
    for (let j = triangleStart[v]; j < triangleStart[v + 1]; j++) active[trianglesOf[j]] = 1;
  };
  for (let v = 0; v < n; v++) {
    if (!mobility[v]) continue;
    const i = 3 * v,
      limit = cap * mobility[v],
      d = dist(p, i, source, i);
    if (d > limit)
      for (let k = i; k < i + 3; k++) p[k] = source[k] + (p[k] - source[k]) * (limit / d);
    if (d > 0) mark(v);
  }
  report(0.22);
  if (!active.includes(1)) return { position: source, held: 0, creases: new Uint32Array() };
  const flagged = new Set<number>(),
    held = new Set<number>();
  const unchanged = () => ({
    position: source,
    held: free.reduce((count, v) => count + v, 0),
    creases: new Uint32Array(),
  });
  const flag = (t: number) => {
    for (let k = 3 * t; k < 3 * t + 3; k++) if (mobility[index[k]]) flagged.add(index[k]);
  };
  function validFaces() {
    // Check against the original at every iteration. Include adjacent fans:
    // turning an entire crease inside out need not reverse either face.
    for (let i = 0; i < index.length; i += 3) {
      const length = normal(p, index, i, after);
      const x = index[i] * 3,
        y = index[i + 1] * 3,
        z = index[i + 2] * 3;
      if (
        (!(dot(before, i, after, i) > 0.17) && !repaired?.(i)) ||
        !(length > area[i / 3] * 0.12) ||
        Math.min(dist2(p, x, p, y), dist2(p, y, p, z), dist2(p, z, p, x)) < clearance * clearance
      )
        flag(i / 3);
    }
    for (let v = 0; v < n; v++) {
      const first = triangleStart[v],
        end = triangleStart[v + 1];
      for (let j = first + 1; j < end; j++) {
        const x = trianglesOf[j],
          i = x * 3;
        const nx = after[i],
          ny = after[i + 1],
          nz = after[i + 2];
        for (let k = first; k < j; k++) {
          const y = trianglesOf[k],
            q = y * 3;
          if (
            nx * after[q] + ny * after[q + 1] + nz * after[q + 2] < -0.85 &&
            dot(before, i, before, q) > -0.85
          ) {
            flag(x);
            flag(y);
          }
        }
      }
    }
    return !flagged.size;
  }
  function reduce(retain: number, width: number) {
    const distance = rings(scan, [...flagged], width);
    for (let v = 0; v < n; v++) {
      if (!mobility[v] || distance[v] === width) continue;
      if (!distance[v]) held.add(v);
      const keep = retain + (1 - retain) * ease(distance[v] / width);
      mobility[v] *= keep;
      for (let i = 3 * v; i < 3 * v + 3; i++)
        p[i] = keep ? source[i] + (p[i] - source[i]) * keep : source[i];
      mark(v);
    }
    flagged.clear();
  }
  // Only the changed neighbourhoods need another spatial query after a correction.
  let crossings: ReturnType<typeof crossingTest> | undefined;
  for (let pass = 0; pass < 12; pass++) {
    check();
    for (let i = 0; !validFaces(); i++) {
      if (i >= 12) return unchanged();
      reduce(i < 6 ? 0.5 : 0, 5);
      check();
    }
    report(0.28 + 0.7 * (1 - 1 / (pass + 1)));
    crossings ??= crossingTest(scan, p);
    crossings(active, !!pass, flag);
    if (!flagged.size) {
      // The preview and write-back share normal fans. Split them only along
      // supported edges where the final geometry actually turns. Averaging
      // across a sharp lip makes the highlight follow the irregular triangles.
      const sharp = new Set<number>();
      for (let e = 0; e < index.length; e++) {
        const back = scan.opposite[e];
        if (back <= e || scan.opposite[back] !== e) continue;
        const a = index[e],
          b = index[next(e)];
        if (Math.min(pin[a], pin[b], mobility[a], mobility[b]) < 0.45) continue;
        if (dot(after, e - (e % 3), after, back - (back % 3)) < 0.98) {
          sharp.add(a);
          sharp.add(b);
        }
      }
      return { position: p, held: held.size, creases: Uint32Array.from(sharp) };
    }
    active.fill(0);
    reduce(pass < 3 ? 0.35 : 0, 6);
  }
  // Pathological inputs can exhaust the retry budget. Never publish a result
  // that did not pass the final validation.
  return unchanged();
}
