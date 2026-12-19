import { BufferAttribute, BufferGeometry, Matrix3, Matrix4, Triangle, Vector3 } from 'three';
import { pointQuery } from './point-query';
import { buildSpatialIndex } from './spatial-index';
import { partMatrix, rigidMatrix } from './geometry';
import { completedSurfacePairs, patchFaceOrder, readFace } from './surfaces';
import type { AssemblyOperation, Part, SurfacePatch } from './types';

type Sample = { point: Vector3; normal: Vector3 };
type Patch = {
  geometry: BufferGeometry;
  query: ReturnType<typeof pointQuery>;
  normals: Float64Array;
  samples: Sample[];
  center: Vector3;
  normal: Vector3;
  area: number;
};
type Pair = { source: Patch; target: Patch; normalLength: number };
const sampleCount = 96;

/** Area-stratified samples avoid giving denser scan tessellation more influence. */
function buildPatch(part: Part, patch: SurfacePatch): Patch {
  const matrix = partMatrix(part),
    normalMatrix = new Matrix3().getNormalMatrix(matrix);
  const faces = patchFaceOrder(
    part.geometry,
    patch.faces,
    'A painted patch contains a missing triangle. Repaint this pair.',
  );
  const positions = new Float32Array(faces.length * 9);
  const normals = new Float64Array(faces.length * 3);
  const areas = new Float64Array(faces.length);
  const center = new Vector3(),
    normal = new Vector3();
  const triangle = new Triangle(),
    midpoint = new Vector3(),
    faceNormal = new Vector3();
  const world = (face: number) => {
    readFace(part.geometry, face, triangle);
    triangle.getNormal(faceNormal).applyMatrix3(normalMatrix).normalize();
    triangle.a.applyMatrix4(matrix);
    triangle.b.applyMatrix4(matrix);
    triangle.c.applyMatrix4(matrix);
  };
  let count = 0,
    area = 0;
  for (const face of faces) {
    world(face);
    const weight = triangle.getArea();
    if (weight < 1e-12) continue;
    area += weight;
    center.addScaledVector(triangle.getMidpoint(midpoint), weight);
    normal.addScaledVector(faceNormal, weight);
    faces[count] = face;
    areas[count] = area;
    const j = count * 3;
    normals[j] = faceNormal.x;
    normals[j + 1] = faceNormal.y;
    normals[j + 2] = faceNormal.z;
    const k = count * 9;
    const { a, b, c } = triangle;
    positions[k] = a.x;
    positions[k + 1] = a.y;
    positions[k + 2] = a.z;
    positions[k + 3] = b.x;
    positions[k + 4] = b.y;
    positions[k + 5] = b.z;
    positions[k + 6] = c.x;
    positions[k + 7] = c.y;
    positions[k + 8] = c.z;
    count++;
  }
  if (!count) throw new Error('Paint a patch with a measurable surface area on each part.');
  center.divideScalar(area);
  normal.normalize();
  const geometry = new BufferGeometry().setAttribute(
    'position',
    new BufferAttribute(positions.subarray(0, count * 9), 3),
  );
  const tree = buildSpatialIndex(geometry);
  const samples: Sample[] = [];
  let face = 0;
  for (let i = 0; i < sampleCount; i++) {
    const position = ((i + 0.5) / sampleCount) * area;
    while (areas[face] < position) face++;
    // Sample before rounding the world coordinates to the float32 query mesh.
    world(faces[face]);
    const u = Math.sqrt(((i + 1) * 0.7548776662466927) % 1),
      v = ((i + 1) * 0.5698402909980532) % 1;
    const point = triangle.a
      .clone()
      .multiplyScalar(1 - u)
      .addScaledVector(triangle.b, u * (1 - v))
      .addScaledVector(triangle.c, u * v);
    samples.push({ point, normal: faceNormal.clone() });
  }
  return { geometry, query: pointQuery(tree), normals, samples, center, normal, area };
}

function buildPairs(source: Part, target: Part, operation: AssemblyOperation) {
  const complete = completedSurfacePairs(operation.surfacePairs);
  if (complete.length < 3)
    throw new Error('Paint at least three complete pairs of contact surfaces.');
  if (complete.length !== operation.surfacePairs.length)
    throw new Error('Finish or remove the incomplete surface pair before fitting.');
  return complete.map((pair) => {
    if (pair.source!.partId !== source.id || pair.target!.partId !== target.id)
      throw new Error('Every surface pair must use the same moving and target parts.');
    const a = buildPatch(source, pair.source!),
      b = buildPatch(target, pair.target!);
    return {
      source: a,
      target: b,
      normalLength: Math.max(Math.sqrt(Math.min(a.area, b.area)) * 0.3, 0.01),
    };
  });
}

function nearest(patch: Patch, point: Vector3) {
  const hit = patch.query.closest(point)!;
  return {
    point: hit.point,
    normal: new Vector3().fromArray(patch.normals, hit.faceIndex * 3),
  };
}

function correspondences(pairs: Pair[], matrix: Matrix4, offset: number) {
  const inverse = matrix.clone().invert(),
    normalMatrix = new Matrix3().getNormalMatrix(matrix);
  const placed = new Vector3();
  return pairs.map((pair) => {
    const matches: { source: Sample; target: Sample; error: number }[] = [];
    for (const sample of pair.source.samples) {
      placed.copy(sample.point).applyMatrix4(matrix);
      const match = nearest(pair.target, placed);
      const target = {
        point: match.point.addScaledVector(match.normal, offset),
        normal: match.normal,
      };
      matches.push({ source: sample, target, error: placed.distanceToSquared(target.point) });
    }
    for (const sample of pair.target.samples) {
      const target = {
        point: sample.point.clone().addScaledVector(sample.normal, offset),
        normal: sample.normal,
      };
      const match = nearest(pair.source, placed.copy(target.point).applyMatrix4(inverse));
      const source = { point: match.point, normal: match.normal };
      matches.push({
        source,
        target,
        error: placed.copy(source.point).applyMatrix4(matrix).distanceToSquared(target.point),
      });
    }
    return { ...pair, matches, normalMatrix };
  });
}

function metrics(matches: ReturnType<typeof correspondences>, operation: AssemblyOperation) {
  let squared = 0,
    normalSquared = 0,
    count = 0;
  const normal = new Vector3(),
    expected = new Vector3();
  for (const pair of matches)
    for (const match of pair.matches) {
      squared += match.error;
      normal.copy(match.source.normal).applyMatrix3(pair.normalMatrix).normalize();
      expected.copy(match.target.normal).multiplyScalar(operation.flipNormal ? -1 : 1);
      normalSquared += normal.distanceToSquared(expected) * pair.normalLength ** 2;
      count++;
    }
  return { rms: Math.sqrt(squared / count), score: (squared + (normalSquared * 2) / 3) / count };
}

/** Symmetric, pair-restricted ICP on the actual painted triangles, with mating normals. */
export function surfaceAlignment(source: Part, target: Part, operation: AssemblyOperation) {
  const pairs = buildPairs(source, target, operation);
  try {
    const sourceCenters = pairs.map((pair) => pair.source.center),
      targetCenters = pairs.map((pair) =>
        pair.target.center.clone().addScaledVector(pair.target.normal, operation.offset),
      );
    const seeds: Matrix4[] = [];
    try {
      seeds.push(rigidMatrix(sourceCenters, targetCenters));
    } catch {
      /* Surface normals can resolve a line of patch centers. */
    }
    const a: Vector3[] = [],
      b: Vector3[] = [];
    pairs.forEach((pair, i) => {
      a.push(
        sourceCenters[i],
        ...[-1, 1].map((sign) =>
          sourceCenters[i].clone().addScaledVector(pair.source.normal, sign * pair.normalLength),
        ),
      );
      b.push(
        targetCenters[i],
        ...[-1, 1].map((sign) =>
          targetCenters[i]
            .clone()
            .addScaledVector(
              pair.target.normal,
              sign * pair.normalLength * (operation.flipNormal ? -1 : 1),
            ),
        ),
      );
    });
    try {
      seeds.push(rigidMatrix(a, b));
    } catch {
      /* Report an actionable registration error below. */
    }
    if (!seeds.length)
      throw new Error(
        'Spread your painted pairs across different areas or face directions to define a stable fit.',
      );
    const initial = correspondences(pairs, seeds[0], operation.offset);
    let best = { matrix: seeds[0], ...metrics(initial, operation) };
    // All pairs contribute the same number of matches at each step.
    // Refill the offset point buffers in stable error order.
    const from: Vector3[] = [],
      to: Vector3[] = [];
    for (const seed of seeds) {
      let matrix = seed;
      let current = seed === seeds[0] ? initial : correspondences(pairs, seed, operation.offset);
      for (let iteration = 0; iteration < 35; iteration++) {
        let n = 0;
        for (const pair of current) {
          // Trim only the refinement correspondences; the reported RMS includes every sample.
          const matches = pair.matches.sort((a, b) => a.error - b.error);
          const keep = Math.ceil(matches.length * 0.9);
          for (let i = 0; i < keep; i++) {
            const { source, target } = matches[i];
            from[n] = source.point;
            to[n++] = target.point;
            for (let sign = -1; sign <= 1; sign += 2) {
              const amount = sign * pair.normalLength;
              (from[n] ??= new Vector3()).copy(source.point).addScaledVector(source.normal, amount);
              (to[n] ??= new Vector3())
                .copy(target.point)
                .addScaledVector(target.normal, operation.flipNormal ? -amount : amount);
              n++;
            }
          }
        }
        const next = rigidMatrix(from, to);
        // Score all samples before trimming these same matches for the next solve.
        current = correspondences(pairs, next, operation.offset);
        const result = metrics(current, operation);
        if (result.score < best.score) best = { matrix: next, ...result };
        const change = next.elements.reduce(
          (max, value, i) => Math.max(max, Math.abs(value - matrix.elements[i])),
          0,
        );
        matrix = next;
        if (change < 1e-6) break;
      }
    }
    return best;
  } finally {
    pairs.forEach((pair) => {
      pair.source.geometry.dispose();
      pair.target.geometry.dispose();
    });
  }
}

/** Measure the achieved, constrained placement instead of reporting an unconstrained promise. */
export function surfaceResidual(source: Part, target: Part, operation: AssemblyOperation) {
  const pairs = buildPairs(source, target, operation);
  try {
    return metrics(correspondences(pairs, new Matrix4(), operation.offset), operation).rms;
  } finally {
    pairs.forEach((pair) => {
      pair.source.geometry.dispose();
      pair.target.geometry.dispose();
    });
  }
}
