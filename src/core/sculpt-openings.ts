import { Box3, Raycaster, ShapeUtils, Triangle, Vector2, Vector3 } from 'three';

interface RimEdge {
  vertex: number;
  to: number;
  face: number;
  normal: Vector3;
}

type Face = [number, number, number];
export const maxRimEdges = 512;
export const maxCoverageTriangles = 4096;

interface Piece {
  triangle: Triangle;
  painted?: boolean;
  children?: [Piece, Piece];
}

export interface Opening {
  rim: RimEdge[];
  points: Vector3[];
  normal: Vector3;
  bounds: Box3;
  triangles: Face[];
  closed: boolean;
  coverage?: { roots: Piece[]; leaves: number };
  covered: Triangle[];
}

/** Track coverage across a stroke. A triangle counts only when all its
 * corners fit, so painting just the rim leaves the middle unfilled. */
export function coverOpening(opening: Opening, center: Vector3, radius: number) {
  const { points, triangles } = opening;
  const r2 = radius * radius;
  const inside = (p: Vector3) => p.distanceToSquared(center) <= r2;
  if (points.every(inside)) return true;
  const coverage = (opening.coverage ??= {
    roots: triangles.map(([a, b, c]) => ({
      triangle: new Triangle(points[a], points[b], points[c]),
    })),
    leaves: triangles.length,
  });
  const painted: Triangle[] = [];
  const nearest = new Vector3();
  function paint(piece: Piece): boolean {
    const { triangle } = piece;
    if (!piece.painted && !piece.children) {
      const { a, b, c } = triangle;
      if (inside(a) && inside(b) && inside(c)) piece.painted = true;
      else {
        if (
          coverage.leaves >= maxCoverageTriangles ||
          !inside(triangle.closestPointToPoint(center, nearest))
        )
          return false;
        const ab = a.distanceToSquared(b),
          bc = b.distanceToSquared(c),
          ca = c.distanceToSquared(a);
        const longest = Math.max(ab, bc, ca);
        if (longest < r2 * 0.04) return false;
        const [p, q, r] = ab === longest ? [a, b, c] : bc === longest ? [b, c, a] : [c, a, b];
        const mid = p.clone().lerp(q, 0.5);
        if (mid.equals(p) || mid.equals(q)) return false;
        piece.children = [
          { triangle: new Triangle(p, mid, r) },
          { triangle: new Triangle(mid, q, r) },
        ];
        coverage.leaves++;
      }
    }
    if (piece.children) {
      const start = painted.length;
      const left = paint(piece.children[0]);
      const right = paint(piece.children[1]);
      if (!left || !right) return false;
      // Merge fully covered halves as the brush advances. A long gap
      // only needs fine subdivision near the edge of the painted area.
      painted.length = start;
      piece.children = undefined;
      piece.painted = true;
      coverage.leaves--;
    }
    painted.push(triangle);
    return true;
  }
  let complete = true;
  for (const piece of coverage.roots) if (!paint(piece)) complete = false;
  opening.covered = painted;
  return complete;
}

/** Reverse the exposed edges so a patch uses each in the opposite
 * direction to the existing face. Only accept simple, unbranched loops. */
export function sculptOpenings(
  edges: Iterable<RimEdge & { from: number }>,
  position: (vertex: number) => Vector3,
  untouched?: ReadonlyMap<number, Opening>,
) {
  const outgoing = new Map<number, RimEdge>();
  const incoming = new Set<number>();
  const ambiguous = new Set<number>();
  for (const edge of edges) {
    if (outgoing.has(edge.from)) ambiguous.add(edge.from);
    if (incoming.has(edge.to)) ambiguous.add(edge.to);
    outgoing.set(edge.from, edge);
    incoming.add(edge.to);
  }
  const openings: Opening[] = [];
  for (const start of outgoing.keys()) {
    const rim: RimEdge[] = [];
    let current = start;
    do {
      const edge = outgoing.get(current);
      if (!edge || ambiguous.has(current)) break;
      outgoing.delete(current);
      rim.push(edge);
      current = edge.to;
    } while (current !== start);
    if (current !== start || rim.length < 3 || rim.length > maxRimEdges) continue;
    const points = rim.map((e) => position(e.vertex));
    // Coverage is subdivided in triangle order. Reuse it only for the
    // same ordered loop with every input to triangulation intact.
    const prior = untouched?.get(rim[0].face);
    if (
      prior?.coverage &&
      !prior.closed &&
      prior.rim.length === rim.length &&
      rim.every((edge, i) => {
        const old = prior.rim[i];
        return (
          untouched?.get(edge.face) === prior &&
          edge.face === old.face &&
          edge.vertex === old.vertex &&
          edge.to === old.to &&
          edge.normal.equals(old.normal) &&
          points[i].equals(prior.points[i])
        );
      })
    ) {
      openings.push(prior);
      continue;
    }
    const patch = triangulate(rim, points);
    if (patch) openings.push(patch);
  }
  return openings;
}

// Visit only internal diagonals. A pair of faces can change during the
// walk, so leave any further work on those faces for the next pass.
function* diagonals(triangles: Face[], count: number) {
  const seen = new Map<number, { face: Face; index: number; tip: number }>();
  const end = triangles.length;
  for (let i = 0; i < end; i++) {
    const face = triangles[i];
    for (let k = 0; k < 3; k++) {
      const a = face[k],
        b = face[(k + 1) % 3],
        c = face[(k + 2) % 3];
      const previous = seen.get(b * count + a);
      if (!previous) seen.set(a * count + b, { face, index: i, tip: c });
      else if (triangles[previous.index] === previous.face) {
        yield { a, b, c, d: previous.tip, i, j: previous.index };
        if (triangles[i] !== face) break;
      }
    }
  }
}

/** Ear clipping can leave narrow triangles along a curved rim. Flip
 * non-Delaunay diagonals in the projected plane, keeping the rim fixed. */
function improve(points: Vector3[], faces: Face[], normal: Vector3) {
  const u = new Vector3(),
    v = new Vector3(),
    cross = new Vector3();
  const area = (i: number, j: number, k: number) => {
    u.subVectors(points[i], points[k]);
    v.subVectors(points[j], points[k]);
    return cross.crossVectors(u, v).dot(normal);
  };
  const cot = (i: number, j: number, k: number) => {
    const twiceArea = area(i, j, k);
    // A straight rim can produce a zero-area ear with either sign
    // after projection. Its widest angle still needs a diagonal flip.
    return (u.dot(v) - u.dot(normal) * v.dot(normal)) / Math.abs(twiceArea);
  };
  // Resolving a long slot can take one pass per rim edge.
  for (let pass = 0; pass < points.length; pass++) {
    let flipped = false;
    for (const { a, b, c, d, i, j } of diagonals(faces, points.length)) {
      if (!(cot(a, b, c) + cot(b, a, d) < -1e-6)) continue;
      if (area(a, d, c) <= 0 || area(b, c, d) <= 0) continue;
      faces[i] = [a, d, c];
      faces[j] = [b, c, d];
      flipped = true;
    }
    if (!flipped) break;
  }
}

/** Refine only where a straight chord misses the surrounding surface.
 * New points interpolate the two endpoints' attributes. All boundary
 * positions and edges are shared with the original surface verbatim. */
export function shapeOpening(
  opening: Opening,
  offset: (p: Vector3) => number,
  target: number,
  radius: number,
  minEdge: number,
) {
  const { normal } = opening;
  const points = opening.points.slice();
  const triangles = opening.triangles.slice();
  const parents: [number, number][] = [];
  if (points.some((point) => Math.abs(offset(point)) > 0.03 * radius)) return;
  for (let pass = 0; pass < 10 && parents.length < 128; pass++) {
    const previous = points.length;
    for (const { a, b, c, d, i, j } of diagonals(triangles, previous)) {
      if (points[a].distanceToSquared(points[b]) < target * target) continue;
      const mid = points[a].clone().lerp(points[b], 0.5);
      const height = offset(mid);
      if (Math.abs(height) < 0.002 * radius) continue;
      if (!Number.isFinite(height) || Math.abs(height) > 0.5 * radius) return;
      mid.addScaledVector(normal, height);
      if (points.some((p) => p.distanceToSquared(mid) < minEdge * minEdge)) continue;
      const m = points.length;
      points.push(mid);
      parents.push([a, b]);
      triangles[i] = [a, m, c];
      triangles[j] = [b, m, d];
      triangles.push([m, b, c], [m, a, d]);
      if (parents.length === 128) break;
    }
    if (previous === points.length) break;
    improve(points, triangles, normal);
  }
  if (!parents.length) return;
  const n = new Vector3();
  for (const [a, b, c] of triangles) {
    Triangle.getNormal(points[a], points[b], points[c], n);
    if (n.dot(normal) < 0.4) return;
  }
  return { points, triangles, parents };
}

/** Project onto the loop's area-weighted plane for triangulation but keep
 * every original 3D corner. The outer border of a sheet points backwards. */
function triangulate(rim: RimEdge[], points: Vector3[]): Opening | undefined {
  const origin = points[0];
  const normal = new Vector3();
  const a = new Vector3(),
    b = new Vector3();
  for (let i = 1; i < points.length - 1; i++)
    normal.add(a.subVectors(points[i], origin).cross(b.subVectors(points[i + 1], origin)));
  const area = normal.length();
  if (!(area > 0)) return;
  normal.normalize();
  let support = 0;
  for (const edge of rim) {
    const dot = normal.dot(edge.normal);
    if (dot < -0.25 || !edge.normal.lengthSq()) return;
    support += dot;
  }
  if (support < -1e-6) return;
  const u = Math.abs(normal.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
  u.cross(normal).normalize();
  const v = new Vector3().crossVectors(normal, u);
  const contour = points.map((p) => {
    const d = a.subVectors(p, origin);
    return new Vector2(d.dot(u), d.dot(v));
  });
  const triangles = ShapeUtils.triangulateShape(contour, []) as Face[];
  if (triangles.length !== points.length - 2) return;
  improve(points, triangles, normal);
  let covered = 0;
  for (const [i, j, k] of triangles) {
    const cross = a.subVectors(points[j], points[i]).cross(b.subVectors(points[k], points[i]));
    const projected = cross.dot(normal);
    if (!(projected > area * 1e-10 && projected > 0.4 * cross.length())) return;
    covered += projected;
  }
  if (Math.abs(covered - area) > 1e-6 * area) return;
  return {
    rim,
    points,
    normal,
    triangles,
    bounds: new Box3().setFromPoints(points),
    closed: false,
    covered: [],
  };
}

/** Inset just the intersection tests. The patch must touch its rim, but
 * a separate surface in the opening would intersect the new faces. */
export function openingGuard(points: Vector3[], triangles: Face[]) {
  const bounds = new Box3().setFromPoints(points);
  const center = new Vector3();
  const faces = triangles.map(([i, j, k]) => {
    const triangle = new Triangle().set(points[i], points[j], points[k]);
    triangle.getMidpoint(center);
    for (const point of [triangle.a, triangle.b, triangle.c]) point.lerp(center, 1e-7);
    return { triangle, box: new Box3().setFromPoints([triangle.a, triangle.b, triangle.c]) };
  });
  const otherBox = new Box3();
  const epsilon = 32 * Number.EPSILON * Math.max(bounds.min.length(), bounds.max.length());
  const normal = new Vector3(),
    axis = new Vector3();
  const edges = () => [new Vector3(), new Vector3(), new Vector3()];
  const left = edges(),
    right = edges();
  function crosses(p: Triangle, q: Triangle) {
    function separated(direction: Vector3) {
      const a = direction.dot(p.a),
        b = direction.dot(p.b),
        c = direction.dot(p.c);
      const x = direction.dot(q.a),
        y = direction.dot(q.b),
        z = direction.dot(q.c);
      const tolerance = epsilon * direction.manhattanLength();
      return (
        Math.min(a, b, c) > Math.max(x, y, z) + tolerance ||
        Math.min(x, y, z) > Math.max(a, b, c) + tolerance
      );
    }
    // Include the in-plane edge axes so a nearly coplanar pair still
    // distinguishes adjacent rim faces from overlapping sheets.
    function separatedByFace(t: Triangle, edges: Vector3[]) {
      t.getNormal(normal);
      if (separated(normal)) return true;
      edges[0].subVectors(t.b, t.a);
      edges[1].subVectors(t.c, t.b);
      edges[2].subVectors(t.a, t.c);
      for (const edge of edges) if (separated(axis.crossVectors(normal, edge))) return true;
      return false;
    }
    if (separatedByFace(p, left) || separatedByFace(q, right)) return false;
    for (const a of left)
      for (const b of right) if (separated(axis.crossVectors(a, b))) return false;
    return true;
  }
  const intersects = (other: Triangle) => {
    otherBox.makeEmpty().expandByPoint(other.a).expandByPoint(other.b).expandByPoint(other.c);
    return (
      bounds.intersectsBox(otherBox) &&
      faces.some(({ triangle, box }) => box.intersectsBox(otherBox) && crosses(triangle, other))
    );
  };
  return { bounds, intersects };
}

/** The missing triangles are pickable only by Spot heal. They never
 * enter the scene or affect occlusion for other tools. */
export function pickOpening(openings: Opening[], caster: Raycaster, orientation: number) {
  const { ray, near, far } = caster;
  let best = far;
  let hit;
  const point = new Vector3();
  for (const opening of openings) {
    if (opening.closed || !ray.intersectsBox(opening.bounds)) continue;
    const { points, triangles, rim } = opening;
    for (const [i, j, k] of triangles) {
      const a = points[i],
        b = points[j],
        c = points[k];
      if (!ray.intersectTriangle(a, b, c, false, point)) continue;
      const distance = point.distanceTo(ray.origin);
      if (distance < near || distance > best) continue;
      const normal = Triangle.getNormal(a, b, c, new Vector3()).multiplyScalar(orientation);
      if (normal.dot(ray.direction) >= 0) continue;
      best = distance;
      hit = { point: point.clone(), face: rim[i].face, normal, opening };
    }
  }
  return hit ?? null;
}
