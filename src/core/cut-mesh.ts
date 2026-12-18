import type { CrossSection, Manifold, ManifoldToplevel, Mat4, Mesh64 } from 'manifold-3d';
import { Matrix4, type BufferGeometry } from 'three';
import {
  canPrepareCut,
  faceBounds,
  faceDistance,
  keyOutline,
  type CutFace,
  type CutOptions,
  type CutSection,
} from './cut';
import { mergeSoup } from './cut-merge';
import { binaryGeometry, deserializeGeometry, exceedsDrawLimit } from './geometry';
import { prepareBytes, prepareTriangles, workerMeshBytes } from './worker-mesh';
import type { BinaryGeometry } from './types';

type Progress = (detail: string) => void;

// Manifold objects own WASM storage. Every attempt, including an invalid
// placement, must free its temporary tools.
function temporary<T>(run: (own: <U extends { delete(): void }>(value: U) => U) => T) {
  const owned: { delete(): void }[] = [];
  try {
    return run((value) => {
      owned.push(value);
      return value;
    });
  } finally {
    for (const value of owned.reverse()) value.delete();
  }
}

function readSolid(api: ManifoldToplevel, data: BinaryGeometry) {
  const { positions, indices, colors } = data;
  const count = positions.length / 3;
  const triVerts = indices
    ? indices instanceof Uint32Array
      ? indices
      : new Uint32Array(indices)
    : new Uint32Array(count);
  if (!indices) for (let i = 0; i < count; i++) triVerts[i] = i;
  // Leave the first three property channels for normals. A fourth color channel
  // distinguishes black paint from newly created unpainted faces (all zeros).
  const numProp = colors ? 10 : 3;
  const vertProperties = colors ? new Float32Array(count * numProp) : positions;
  if (colors)
    for (let i = 0; i < count; i++) {
      for (let j = 0; j < 3; j++) {
        vertProperties[i * numProp + j] = positions[i * 3 + j];
        vertProperties[i * numProp + 6 + j] = colors[i * 3 + j];
      }
      vertProperties[i * numProp + 9] = 1;
    }
  try {
    // STL and hard edges duplicate vertices. Merge just the topology, keeping
    // discontinuous vertex colors on the same physical point.
    const merge = indices ? null : mergeSoup(positions);
    const mesh = new api.Mesh({ numProp, vertProperties, triVerts, ...merge });
    return new api.Manifold(merge ? mesh : mesh.merge());
  } catch (err) {
    if (err instanceof api.ManifoldError) {
      throw new Error(
        'Cut model needs a closed, consistently oriented solid. Repair open or non-manifold edges first.',
      );
    }
    throw err;
  }
}

function outputGeometry(solid: Manifold, toLocal: Mat4, colored: boolean) {
  const mesh = temporary((own) => {
    const local = own(solid.transform(toLocal));
    if (!(local.volume() > 0))
      throw new Error('The cut left an empty piece. Move the plane into the model.');
    return own(local.calculateNormals(35)).getMesh();
  });
  const { numVert, vertProperties, numProp } = mesh;
  const positions = new Float32Array(numVert * 3);
  const normals = new Float32Array(numVert * 3);
  const colors = colored ? new Float32Array(numVert * 3) : undefined;
  for (let i = 0; i < numVert; i++) {
    const offset = i * numProp;
    for (let j = 0; j < 3; j++) {
      positions[i * 3 + j] = vertProperties[offset + j];
      normals[i * 3 + j] = vertProperties[offset + j + 3];
      if (colors)
        colors[i * 3 + j] = vertProperties[offset + 9] ? vertProperties[offset + j + 6] : 1;
    }
  }
  const geometry = deserializeGeometry({ positions, indices: mesh.triVerts, normals, colors });
  if (exceedsDrawLimit(geometry)) {
    geometry.dispose();
    throw new Error('The cut mesh is too large to display. Reduce the mesh before cutting.');
  }
  return geometry;
}

function sameKeys(a: CutOptions, b: CutOptions) {
  return (
    a.section === b.section &&
    a.profile === b.profile &&
    a.diameter === b.diameter &&
    a.depth === b.depth &&
    a.clearance === b.clearance &&
    a.reverse === b.reverse &&
    a.centers.length === b.centers.length &&
    a.centers.every(([x, y], i) => x === b.centers[i][0] && y === b.centers[i][1])
  );
}

const missedCut = 'The plane must pass through solid material. Move it farther into the model.';

/** A validated solid in the part's own coordinates, shared by planes in one dialog. */
export class CutSource {
  readonly solid: Manifold;
  readonly colored: boolean;

  constructor(api: ManifoldToplevel, data: BinaryGeometry) {
    this.colored = !!data.colors;
    let solid = readSolid(api, data);
    try {
      temporary((own) => {
        // Fuse overlapping shells, but keep the inward shells that bound cavities.
        const shells = solid.decompose().map(own);
        if (shells.length > 1 && shells.every((s) => s.volume() > 0)) {
          const joined = api.Manifold.union(shells);
          solid.delete();
          solid = joined;
        }
      });
      if (!(solid.volume() > 0))
        throw new Error('The model must enclose a positive volume. Check the face directions.');
      this.solid = solid;
    } catch (error) {
      solid.delete();
      throw error;
    }
  }

  dispose() {
    this.solid.delete();
  }
}

/** One plane at a time. The solid and both capped sides stay in cut coordinates
 * between previews, so changing a key never cuts an already keyed result. */
export class CutMesh {
  private readonly source: Manifold;
  private readonly sides: [Manifold, Manifold];
  private readonly toLocal: Mat4;
  private readonly colored: boolean;
  readonly face: CutFace;
  private tentative?: { keys: CutOptions; pieces: readonly [BufferGeometry, BufferGeometry] };
  private surface?: Pick<Mesh64, 'triVerts' | 'vertProperties' | 'numProp'>;
  private readonly components: Manifold[][] = [[], []];
  private readonly targets: (CutSection & { part: Manifold })[] = [];

  get sections(): CutSection[] {
    return this.targets.map(({ side, face }) => ({ side, face }));
  }

  constructor(
    private readonly api: ManifoldToplevel,
    data: BinaryGeometry | CutSource,
    localToCut: Mat4,
    progress?: Progress,
  ) {
    const transform = new Matrix4().fromArray(localToCut);
    if (!localToCut.every(Number.isFinite) || !transform.determinant())
      throw new Error('Choose a valid cut plane and a part with nonzero scale.');
    this.toLocal = transform.invert().toArray();
    if (!(data instanceof CutSource)) progress?.('Checking the solid');
    const source = data instanceof CutSource ? data : new CutSource(api, data);
    this.colored = source.colored;
    try {
      this.source = source.solid.transform(localToCut);
    } finally {
      if (source !== data) source.dispose();
    }
    try {
      progress?.('Cutting and closing both faces');
      const [positive, negative] = this.source.splitByPlane([0, 0, 1], 0);
      this.sides = [negative, positive];
      if (this.sides.some((side) => !(side.volume() > 0))) throw new Error(missedCut);
      this.face = temporary((own) => {
        // A slice includes coplanar bottom faces. Intersect the views from
        // both directions to exclude shelves and parts just touching the plane.
        const upper = own(this.source.slice(0));
        const lower = own(own(this.source.mirror([0, 0, 1])).slice(0));
        const face = own(upper.intersect(lower));
        const outline = face.toPolygons();
        if (!outline.length) throw new Error(missedCut);
        if (outline.length > 1 && face.decompose().map(own).length > 1) {
          progress?.('Finding pieces that can be detached separately');
          this.findSections(face);
        }
        return outline;
      });
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  /** A plane through two legs can detach just one. A loop or a hollow
   * body can have several outlines but still be connected on both sides. */
  private findSections(face: CrossSection) {
    for (const side of [0, 1] as const) {
      const parts = this.sides[side].decompose();
      this.components[side] = parts;
      // An enclosed void is a separate, inward shell. Never detach it
      // or leave it behind when moving its outer shell.
      if (parts.length < 2 || parts.some((p) => p.volume() <= 0)) continue;
      const candidates = parts.flatMap((part) => {
        const outline = temporary((keep) => {
          const upright = side ? part : keep(part.mirror([0, 0, 1]));
          const section = keep(keep(upright.slice(0)).intersect(face));
          return section.toPolygons();
        });
        if (!outline.length) return [];
        return [{ part, outline, bounds: faceBounds(outline) }];
      });
      if (candidates.length < 2) continue;
      candidates.sort((a, b) => a.bounds.left - b.bounds.left || b.bounds.top - a.bounds.top);
      for (const { part, outline } of candidates) {
        this.targets.push({ side, face: outline, part });
      }
    }
  }

  dispose() {
    this.tentative?.pieces.forEach((geometry) => geometry.dispose());
    this.tentative = undefined;
    this.surface = undefined;
    this.components.forEach((parts) => parts.forEach((p) => p.delete()));
    this.sides?.forEach((s) => s.delete());
    this.source.delete();
  }

  /** With no surface in the entire guard box, winding is constant throughout
   * the box. Any possible contact, even with an enclosed void, still takes
   * the full solid subtraction. Use the merged solid in cut coordinates. */
  private insideSolid(guard: Manifold) {
    const solid = this.source;
    if (!this.surface) {
      const count = solid.numTri();
      // Keep small cuts cheap and bound the extra vertex and index storage.
      const bytes = solid.numPropVert() * (solid.numProp() + 3) * 8 + count * 12;
      if (count < 4096 || count > prepareTriangles || bytes > prepareBytes) return false;
      const { triVerts, vertProperties, numProp } = solid.getMesh64();
      this.surface = { triVerts, vertProperties, numProp };
    }
    const { min, max } = guard.boundingBox();
    const bounds = solid.boundingBox();
    const scale = Math.max(1, ...bounds.min.map(Math.abs), ...bounds.max.map(Math.abs));
    const pad = 32 * solid.getPrecision() * scale;
    const [left, bottom, back] = min.map((v) => v - pad);
    const [right, top, front] = max.map((v) => v + pad);
    const { triVerts: tri, vertProperties: p, numProp: stride } = this.surface;
    for (let i = 0; i < tri.length; i += 3) {
      const a = tri[i] * stride,
        b = tri[i + 1] * stride,
        c = tri[i + 2] * stride;
      if (p[a + 2] < back && p[b + 2] < back && p[c + 2] < back) continue;
      if (p[a + 2] > front && p[b + 2] > front && p[c + 2] > front) continue;
      if (p[a] < left && p[b] < left && p[c] < left) continue;
      if (p[a] > right && p[b] > right && p[c] > right) continue;
      if (p[a + 1] < bottom && p[b + 1] < bottom && p[c + 1] < bottom) continue;
      if (p[a + 1] > top && p[b + 1] > top && p[c + 1] > top) continue;
      return false;
    }
    return (
      solid.windingNumber([
        [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
      ])[0] === 1
    );
  }

  /** Keep a single small tentative result with its plane. */
  preparePreview(keys: CutOptions) {
    if (this.tentative || !canPrepareCut(this.source.numTri(), keys)) return;
    const copy = structuredClone(keys);
    const pieces = this.preview(copy);
    const bytes = pieces.reduce((sum, part) => sum + workerMeshBytes(binaryGeometry(part)), 0);
    if (bytes > prepareBytes) pieces.forEach((part) => part.dispose());
    else this.tentative = { keys: copy, pieces };
  }

  preview(keys?: CutOptions, progress?: Progress) {
    const ready = this.tentative;
    if (ready) {
      this.tentative = undefined;
      if (keys && sameKeys(ready.keys, keys)) return ready.pieces;
      ready.pieces.forEach((geometry) => geometry.dispose());
    }
    return temporary((own) => {
      let [a, b] = this.sides;
      const section = keys?.section === undefined ? undefined : this.targets[keys.section];
      const { Manifold } = this.api;
      if (keys?.section !== undefined) {
        if (!section) throw new Error('Choose a section on the current cut plane.');
        progress?.('Keeping the other sections connected');
        const target = section.part;
        const rest = this.components[section.side].filter((p) => p !== target);
        const body = own(Manifold.union([section.side ? a : b, ...rest]));
        [a, b] = section.side ? [body, target] : [target, body];
      }
      if (keys?.centers.length) {
        const { centers, diameter, depth, clearance, reverse } = keys;
        if (
          ![diameter, depth, clearance].every(Number.isFinite) ||
          diameter <= 0 ||
          depth <= 0 ||
          clearance < 0
        )
          throw new Error('Use a positive diameter and depth, and a clearance of zero or more.');
        const pegs: Manifold[] = [];
        const sockets: Manifold[] = [];
        // Start tools just inside the peg side, so joining never relies on
        // coincident caps. Require a small positive skin beyond the socket.
        const skin = 0.01;
        const tool = (gap: number, length: number) => {
          const body = own(Manifold.extrude(keyOutline(keys, gap), length + skin));
          return own(body.translate([0, 0, reverse ? -length : -skin]));
        };
        const peg = tool(0, depth);
        const socket = tool(clearance, depth + clearance);
        const envelope = tool(clearance + skin, depth + clearance + skin);
        for (const [i, [x, y]] of centers.entries()) {
          progress?.(`Checking key ${i + 1} of ${centers.length}`);
          if (!Number.isFinite(x) || !Number.isFinite(y))
            throw new Error('Choose a point on the cut face.');
          if (section && faceDistance(section.face, x, y) <= 0)
            throw new Error(`Move key ${i + 1} onto the selected section or remove it.`);
          const guard = own(envelope.translate([x, y, 0]));
          if (sockets.some((other) => !own(guard.intersect(other)).isEmpty()))
            throw new Error(`Key ${i + 1} overlaps another socket. Space the keys farther apart.`);
          // A center ray or the 2D face alone misses thin walls, enclosed voids
          // and tapered surfaces. Check the whole expanded socket against the source.
          if (!this.insideSolid(guard) && !own(guard.subtract(this.source)).isEmpty())
            throw new Error(
              `Key ${i + 1} would break through the surface. Move it inward, reduce its size or switch sides.`,
            );
          pegs.push(own(peg.translate([x, y, 0])));
          sockets.push(own(socket.translate([x, y, 0])));
        }
        progress?.('Joining keys and cutting sockets');
        const male = own(Manifold.union([reverse ? b : a, ...pegs]));
        const female = own(Manifold.difference([reverse ? a : b, ...sockets]));
        [a, b] = reverse ? [female, male] : [male, female];
      }
      progress?.('Preparing the two pieces');
      const first = outputGeometry(a, this.toLocal, this.colored);
      try {
        const second = outputGeometry(b, this.toLocal, this.colored);
        return [first, second] as const;
      } catch (error) {
        first.dispose();
        throw error;
      }
    });
  }
}
