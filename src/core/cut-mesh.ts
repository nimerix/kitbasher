import type { Manifold, ManifoldToplevel, Mat4 } from 'manifold-3d';
import { Matrix4 } from 'three';
import { keyOutline, type CutFace, type CutKeys } from './cut';
import { deserializeGeometry, exceedsDrawLimit } from './geometry';
import type { BinaryGeometry } from './types';

type Progress = (detail: string) => void;

// Manifold objects own WASM storage. Keep only the two plain sides and their source
// while editing keys. Every attempt, including an invalid placement, frees its tools.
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
    const mesh = new api.Mesh({ numProp, vertProperties, triVerts });
    return new api.Manifold(mesh.merge());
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
  geometry.computeBoundingBox();
  return geometry;
}

const missedCut = 'The plane must pass through solid material. Move it farther into the model.';

/** One plane per worker. The solid and both capped sides stay in cut coordinates
 * between previews, so changing a key never cuts an already keyed result. */
export class CutMesh {
  private readonly source: Manifold;
  private readonly sides: [Manifold, Manifold];
  private readonly toLocal: Mat4;
  private readonly colored: boolean;
  readonly face: CutFace;

  constructor(
    private readonly api: ManifoldToplevel,
    data: BinaryGeometry,
    localToCut: Mat4,
    progress?: Progress,
  ) {
    const transform = new Matrix4().fromArray(localToCut);
    if (!localToCut.every(Number.isFinite) || !transform.determinant())
      throw new Error('Choose a valid cut plane and a part with nonzero scale.');
    this.toLocal = transform.invert().toArray();
    this.colored = !!data.colors;
    progress?.('Checking the solid');
    this.source = temporary((own) => {
      const input = own(readSolid(api, data));
      const shells = input.decompose().map(own);
      // Many imported parts contain overlapping closed shells. Join them before
      // cutting. Inward shells bound cavities and must stay with their outer shell.
      const solid =
        shells.length > 1 && shells.every((s) => s.volume() > 0)
          ? own(api.Manifold.union(shells))
          : input;
      if (!(solid.volume() > 0))
        throw new Error('The model must enclose a positive volume. Check the face directions.');
      return solid.transform(localToCut);
    });
    try {
      progress?.('Cutting and closing both faces');
      this.face = temporary((own) => own(this.source.slice(0)).toPolygons());
      if (!this.face.length) throw new Error(missedCut);
      const [positive, negative] = this.source.splitByPlane([0, 0, 1], 0);
      this.sides = [negative, positive];
      if (this.sides.some((side) => !(side.volume() > 0))) throw new Error(missedCut);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  dispose() {
    this.sides?.forEach((s) => s.delete());
    this.source.delete();
  }

  preview(keys?: CutKeys, progress?: Progress) {
    return temporary((own) => {
      let [a, b] = this.sides;
      if (keys?.centers.length) {
        const { centers, diameter, depth, clearance, reverse } = keys;
        if (
          ![diameter, depth, clearance].every(Number.isFinite) ||
          diameter <= 0 ||
          depth <= 0 ||
          clearance < 0
        )
          throw new Error('Use a positive diameter and depth, and a clearance of zero or more.');
        const { Manifold } = this.api;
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
          const guard = own(envelope.translate([x, y, 0]));
          if (sockets.some((other) => !own(guard.intersect(other)).isEmpty()))
            throw new Error(`Key ${i + 1} overlaps another socket. Space the keys farther apart.`);
          // A center ray or the 2D face alone misses thin walls, enclosed voids
          // and tapered surfaces. Check the whole expanded socket against the source.
          if (!own(guard.subtract(this.source)).isEmpty())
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
