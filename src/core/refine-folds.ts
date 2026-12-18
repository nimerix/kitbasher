import { Box3, BufferAttribute, BufferGeometry, Plane, Vector3 } from 'three';
import { ExtendedTriangle } from 'three-mesh-bvh';
import { boxQuery } from './box-query';
import { buildSpatialIndex } from './spatial-index';
import {
  sharedNormalAxes,
  sliverTriangle,
  triangleNormal,
  type RefineMesh,
  type RefineTopology,
} from './refine-mesh';

/** A seam that doubles back on itself can cross without any single face turning over.
 * Test the normals in a fan for a turn over 120 degrees, reusing scratch across fans. */
export function foldedFanTest(
  mesh: RefineMesh,
  { triangleStart, trianglesOf }: RefineTopology,
  allowSliver = false,
) {
  const normal = new Float32Array(3);
  const scratch = new Float64Array(3);
  let fan = new Float32Array(3 * 16);
  // A lone, nearly collinear triangle can face backwards even on a flat
  // scan. Only reconstruction with fold repair has a final check that
  // such a triangle grows back into the sheet with all three neighbours.
  function isolated(from: number, to: number, skip: number) {
    if (to - from < 3 || !sliverTriangle(mesh, trianglesOf[skip])) return false;
    const first = from === skip ? from + 1 : from;
    triangleNormal(mesh, trianglesOf[first], normal, scratch);
    const [x, y, z] = normal;
    for (let i = first + 1; i < to; i++) {
      if (i === skip) continue;
      triangleNormal(mesh, trianglesOf[i], normal, scratch);
      if (x * normal[0] + y * normal[1] + z * normal[2] < 0.94) return false;
    }
    return true;
  }
  return (v: number) => {
    const from = triangleStart[v],
      to = triangleStart[v + 1];
    if (fan.length < (to - from) * 3) fan = new Float32Array((to - from) * 3);
    for (let i = from; i < to; i++) {
      triangleNormal(mesh, trianglesOf[i], normal, scratch);
      const offset = (i - from) * 3;
      for (let j = 0; j < offset; j += 3)
        if (fan[j] * normal[0] + fan[j + 1] * normal[1] + fan[j + 2] * normal[2] < -0.5)
          return !allowSliver || !(isolated(from, to, i) || isolated(from, to, from + j / 3));
      fan.set(normal, offset);
    }
    return false;
  };
}

/** A small overlapping fold is a local defect. Intersecting sheets, broad patches, open
 * boundaries and deliberate creases are left for other tools. The mesh belongs to the caller. */
export function repairScanFolds(
  mesh: RefineMesh,
  topology: RefineTopology,
  painted: Uint32Array | null,
  step: number,
  check: () => void,
  excluded?: Uint32Array,
) {
  const { position: p, triangleCount, weldedCount, corners, weldOf } = mesh;
  const { triangleStart, trianglesOf, neighbourStart, neighbours } = topology;
  const mask = painted
    ? new Uint8Array(triangleCount)
    : excluded?.length
      ? new Uint8Array(triangleCount).fill(1)
      : null;
  if (mask && painted) for (const t of painted) mask[t] = 1;
  if (mask && excluded) for (const t of excluded) mask[t] = 0;
  const around = (v: number) => trianglesOf.subarray(triangleStart[v], triangleStart[v + 1]);
  const adjacent = (v: number) => neighbours.subarray(neighbourStart[v], neighbourStart[v + 1]);
  const doublesBack = foldedFanTest(mesh, topology);
  const suspect = new Uint8Array(triangleCount);
  if (!(step > 0)) return 0;
  // Only use the snapshot for this first scan. Later checks in oneFold
  // read the live positions after repairs to earlier patches.
  const aligned = mask ? null : sharedNormalAxes(mesh, check);
  for (let v = 0; v < weldedCount; v++) {
    if ((v & 8191) === 0) check();
    if (aligned?.[v] || (mask && !around(v).some((t) => mask[t])) || !doublesBack(v)) continue;
    for (const u of adjacent(v)) for (const t of around(u)) suspect[t] = 1;
  }
  if (!suspect.includes(1)) return 0;

  // Indirect indexing keeps triangle IDs stable. The tree reads the live positions but its
  // bounds stay at the input. Widen later queries by the maximum allowed displacement.
  const index = new Uint32Array(triangleCount * 3);
  for (let c = 0; c < index.length; c++) index[c] = weldOf[corners[c]];
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(p, 3));
  geometry.setIndex(new BufferAttribute(index, 1));
  check();
  const tree = buildSpatialIndex(geometry, { setBoundingBox: false });
  const query = boxQuery(tree);
  const box = new Box3(),
    other = new ExtendedTriangle(),
    face = new ExtendedTriangle(),
    plane = new Plane();
  const vertices = (t: number) => index.subarray(t * 3, t * 3 + 3);
  const read = (t: number, target = face) => {
    target.a.fromArray(p, index[3 * t] * 3);
    target.b.fromArray(p, index[3 * t + 1] * 3);
    target.c.fromArray(p, index[3 * t + 2] * 3);
    target.needsUpdate = true;
    return target;
  };
  const maxMove = 1.5 * step;
  const epsilon = step * 1e-7;
  const collisions = (t: number, visit?: (other: number) => void) => {
    read(t);
    box.makeEmpty().expandByPoint(face.a).expandByPoint(face.b).expandByPoint(face.c);
    if (visit) face.getPlane(plane);
    else box.expandByScalar(maxMove);
    const a = index[3 * t],
      b = index[3 * t + 1],
      c = index[3 * t + 2];
    return query(box, (u) => {
      if (visit && u < t && suspect[u]) return false;
      for (let k = u * 3; k < u * 3 + 3; k++)
        if (index[k] === a || index[k] === b || index[k] === c) return false;
      read(u, other);
      if (visit) {
        // Only repair actual crossings. Coincident surfaces and point contacts are ambiguous.
        const x = plane.distanceToPoint(other.a),
          y = plane.distanceToPoint(other.b),
          z = plane.distanceToPoint(other.c);
        if (Math.min(x, y, z) >= -epsilon || Math.max(x, y, z) <= epsilon) return false;
      }
      if (!face.intersectsTriangle(other)) return false;
      if (!visit) return true;
      visit(u);
      return false;
    });
  };

  const pairs = new Map<number, number[]>();
  const add = (t: number, u: number) => {
    const list = pairs.get(t);
    if (list) list.push(u);
    else pairs.set(t, [u]);
  };
  for (let t = 0; t < triangleCount; t++) {
    if ((t & 8191) === 0) check();
    if (suspect[t])
      collisions(t, (u) => {
        add(t, u);
        add(u, t);
      });
  }

  // Two folds can touch across a narrow trough. Only consider them together
  // when both sides double back and a short surface path joins them. Do not
  // use a spatial gap as evidence that two sheets belong together.
  function oneFold(move: Set<number>) {
    const unseen = new Set(move);
    const groups: Set<number>[] = [];
    for (const seed of unseen) {
      if (groups.length === 2) return false;
      const group = new Set([seed]);
      for (const v of group) {
        unseen.delete(v);
        for (const u of adjacent(v)) if (unseen.has(u)) group.add(u);
      }
      groups.push(group);
    }
    if (groups.length === 1) return true;
    for (const group of groups) {
      if (![...group].some(doublesBack)) return false;
      // At most two rings on each side, with no path through a crease or open border.
      for (let i = 0; i < 2; i++)
        for (const v of [...group])
          for (const u of adjacent(v)) {
            if (!mesh.crease[u] && around(u).length === adjacent(u).length) group.add(u);
            if (group.size > 128) return false;
          }
    }
    return [...groups[0]].some((v) => groups[1].has(v));
  }

  // Relax just the crossed vertices. An entire connected patch must pass
  // validation before any of its changes can stick.
  let repaired = 0;
  const seen = new Set<number>();
  for (const start of pairs.keys()) {
    if (seen.has(start)) continue;
    check();
    const patch = new Set([start]);
    const move = new Set<number>(),
      affected = new Set<number>();
    for (const t of patch) {
      seen.add(t);
      for (const u of pairs.get(t)!) patch.add(u);
      for (const v of vertices(t)) {
        if (move.has(v)) continue;
        move.add(v);
        for (const u of around(v)) affected.add(u);
        for (const w of adjacent(v)) for (const u of around(w)) if (pairs.has(u)) patch.add(u);
      }
    }
    if (move.size > 32 || !oneFold(move)) continue;
    if (mask && [...affected].some((t) => !mask[t])) continue;
    if ([...move].some((v) => mesh.crease[v] || around(v).length !== adjacent(v).length)) continue;
    const original = new Map<number, Vector3>();
    const changes = new Map<number, Vector3>();
    for (const v of move) original.set(v, new Vector3().fromArray(p, 3 * v));
    let before = 0;
    for (const t of affected) before += read(t).getArea();
    // A deep fold can still overlap after one step. Continue only until the
    // first valid result, bounding total travel from the original positions
    // so the spatial query still encloses every moved triangle.
    const point = new Vector3();
    let valid = false;
    for (let pass = 0; pass < 6; pass++) {
      for (const v of move) {
        const mean = new Vector3();
        for (const u of adjacent(v)) mean.add(point.fromArray(p, 3 * u));
        mean.multiplyScalar(1 / adjacent(v).length);
        const next = new Vector3().fromArray(p, 3 * v).lerp(mean, pass ? 0.4 : 0.6);
        const old = original.get(v)!;
        const distance = next.distanceTo(old);
        if (distance > maxMove) next.lerp(old, 1 - maxMove / distance);
        changes.set(v, next);
      }
      for (const [v, next] of changes) next.toArray(p, 3 * v);
      let after = 0;
      for (const t of affected) {
        const { a, b, c } = read(t);
        const area = face.getArea();
        const sum = a.distanceToSquared(b) + b.distanceToSquared(c) + c.distanceToSquared(a);
        if (4 * Math.sqrt(3) * area <= 0.035 * sum || collisions(t)) {
          after = Infinity;
          break;
        }
        after += area;
      }
      if (after < before) {
        valid = true;
        break;
      }
    }
    if (!valid) {
      for (const [v, old] of original) old.toArray(p, 3 * v);
      continue;
    }
    for (const v of move) mesh.touched[v] = 1;
    for (const t of patch) for (const other of pairs.get(t)!) if (other > t) repaired++;
  }
  return repaired;
}
