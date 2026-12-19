import { smoothingKernel } from './refine-kernel';
import type { RefineMesh, RefineTopology } from './refine-mesh';

/** Smooth's reach in mm from the local edge length: the farthest along the surface a fit reads. */
export const smoothScale = (edge: number) => Math.max(0.9, 15 * edge);

/** Anchors are spaced this fraction of the scale apart along the surface. */
const anchorSpacing = 0.15;
/** A vertex takes the fits of the anchors within twice the spacing of it along the surface. */
const blendReach = 2 * anchorSpacing;

/**
 * Moving least squares. The surface around a vertex is fitted, in the frame of its mean normal, by a
 * least-squares quadric height field, and the vertex moves onto it along that normal. Fits are made
 * at anchor vertices spaced `anchorSpacing * scale` apart; each vertex takes the kernel-weighted
 * mean of its projections onto the quadrics of the anchors within `blendReach * scale` of it, each
 * fitted to the surface within the rest of `scale` of its anchor, so no vertex reads a sample more
 * than `scale` from it. Distances are measured along the surface, over mesh edges. Each round runs
 * on the previous round's result. Neighbourhoods read only `vertices`, the painted surface, and do
 * not walk through a vertex marked in `barrier` (per welded vertex). Returns the final positions of
 * `vertices`, three values each; vertices that are not free keep theirs. `position` replaces the
 * mesh's positions as the starting surface when given. A supplied `indexOf` maps welded vertices
 * to their indices in `vertices`, with -1 for those outside the patch.
 */
export function smoothTargets(
  mesh: RefineMesh,
  topology: RefineTopology,
  vertices: Uint32Array,
  free: Uint8Array,
  scale: number,
  rounds: number,
  barrier: Uint8Array,
  position: Float64Array = mesh.position,
  indexOf?: Int32Array,
): Float32Array {
  const count = vertices.length;
  let current = position;
  const next = new Float64Array(count * 3);
  const fitter = new LocalFit(mesh, topology, vertices, barrier, (1 - blendReach) * scale, indexOf);
  const sum = new Float64Array(count * 3);
  const total = new Float64Array(count);
  const covered = new Uint8Array(count);
  for (let round = 0; round < rounds; round++) {
    fitter.reset(current);
    sum.fill(0);
    total.fill(0);
    covered.fill(0);
    for (let i = 0; i < count; i++)
      if (free[i] && !covered[i]) fitter.anchor(i, scale, free, covered, sum, total);
    for (let i = 0; i < count; i++) {
      const v = vertices[i] * 3;
      for (let a = 0; a < 3; a++)
        next[i * 3 + a] = total[i] > 0 ? sum[i * 3 + a] / total[i] : current[v + a];
    }
    if (round + 1 < rounds) {
      if (round === 0) current = current.slice();
      for (let i = 0; i < count; i++)
        for (let a = 0; a < 3; a++) current[vertices[i] * 3 + a] = next[i * 3 + a];
    }
  }
  return Float32Array.from(next);
}

/** Local quadric fits and the projections onto them, reusing every buffer between anchors. */
class LocalFit {
  private position: Float64Array;
  private readonly start: Uint32Array;
  private readonly neighbours: Uint32Array;
  private readonly length: Float64Array;
  private readonly barrier: Uint8Array;
  private readonly distance: Float64Array;
  private readonly normal: Float64Array;
  private readonly longest: Float64Array;
  private readonly normalDone: Uint8Array;
  private gathered: Uint32Array;
  /** Per gathered vertex: its offset from the centre, and its distance from it along the surface. */
  private offset = new Float64Array(3072);
  private along = new Float64Array(1024);
  private queue: Uint32Array;
  private readonly queued: Uint8Array;
  private readonly search?: (v: number) => number;
  private readonly matrix = new Float64Array(36);
  private readonly rhs = new Float64Array(6);
  /** The last fit: its normal and tangent axes, and its quadric's coefficients in scale units. */
  private readonly frame = new Float64Array(9);
  private readonly coefficients = new Float64Array(6);

  constructor(
    private readonly mesh: RefineMesh,
    private readonly topology: RefineTopology,
    private readonly vertices: Uint32Array,
    barrier: Uint8Array,
    private readonly radius: number,
    indexOf?: Int32Array,
  ) {
    this.position = mesh.position;
    // All anchor searches walk the same painted subgraph. Use local indices
    // throughout and preserve the mesh's neighbour order for reproducible fits.
    const count = vertices.length;
    this.normal = new Float64Array(count * 3);
    this.longest = new Float64Array(count);
    this.normalDone = new Uint8Array(count);

    if (!indexOf) {
      indexOf = new Int32Array(mesh.weldedCount).fill(-1);
      for (let i = 0; i < count; i++) indexOf[vertices[i]] = i;
    }
    const { neighbourStart, neighbours } = topology;
    let edges = 0;
    for (let i = 0; i < count; i++) {
      const v = vertices[i];
      edges += neighbourStart[v + 1] - neighbourStart[v];
    }
    const kernel = smoothingKernel(count, edges, radius);
    this.start = kernel?.start ?? new Uint32Array(count + 1);
    this.barrier = kernel?.barrier ?? new Uint8Array(count);
    this.neighbours = kernel?.neighbours ?? new Uint32Array(edges);
    this.distance = kernel?.distance ?? new Float64Array(count).fill(radius);
    this.queued = new Uint8Array(kernel ? 0 : count);
    this.search = kernel?.search;
    this.gathered = kernel?.gathered ?? new Uint32Array(1024);
    this.queue = new Uint32Array(kernel ? 0 : 1024);
    let used = 0;
    for (let i = 0; i < count; i++) {
      const v = vertices[i];
      this.barrier[i] = barrier[v];
      for (let j = neighbourStart[v]; j < neighbourStart[v + 1]; j++) {
        const k = indexOf[neighbours[j]];
        if (k >= 0) this.neighbours[used++] = k;
      }
      this.start[i + 1] = used;
    }
    this.length = kernel?.length ?? new Float64Array(used);
  }

  reset(position: Float64Array) {
    this.position = position;
    this.normalDone.fill(0);
    // Only the distances change between rounds.
    const { vertices, start, neighbours, length } = this;
    for (let i = 0; i < vertices.length; i++) {
      const v = vertices[i] * 3;
      for (let j = start[i]; j < start[i + 1]; j++) {
        const w = vertices[neighbours[j]] * 3;
        const x = position[w] - position[v],
          y = position[w + 1] - position[v + 1],
          z = position[w + 2] - position[v + 2];
        length[j] = Math.sqrt(x * x + y * y + z * z);
      }
    }
  }

  /**
   * Fits the surface within `(1 - blendReach) * scale` of anchor `v`, then adds each free vertex
   * within `blendReach * scale` of it its projection onto the fit, weighted, and marks those within
   * `anchorSpacing * scale` covered.
   */
  anchor(
    v: number,
    scale: number,
    free: Uint8Array,
    covered: Uint8Array,
    sum: Float64Array,
    total: Float64Array,
  ) {
    const count = this.gather(v);
    const fitted = this.fit(count, this.radius, scale);
    const { position, frame, coefficients, gathered, offset, along } = this;
    const at = this.vertices[v] * 3;
    const px = position[at],
      py = position[at + 1],
      pz = position[at + 2];
    const [nx, ny, nz, ux, uy, uz, wx, wy, wz] = frame;
    const [c0, c1, c2, c3, c4, c5] = coefficients;
    const inverse = 1 / scale;
    const near = anchorSpacing * scale,
      far = blendReach * scale;
    for (let g = 0; g < count; g++) {
      const d = along[g];
      const i = gathered[g];
      if (d >= far || !free[i]) continue;
      if (d < near) covered[i] = 1;
      if (!fitted) continue;
      const dx = offset[g * 3],
        dy = offset[g * 3 + 1],
        dz = offset[g * 3 + 2];
      const x = (dx * ux + dy * uy + dz * uz) * inverse,
        y = (dx * wx + dy * wy + dz * wz) * inverse,
        h = (dx * nx + dy * ny + dz * nz) * inverse;
      const lift = (c0 + c1 * x + c2 * y + c3 * x * x + c4 * x * y + c5 * y * y - h) * scale;
      const t = 1 - (d * d) / (far * far);
      const weight = t * t;
      sum[i * 3] += weight * (px + dx + lift * nx);
      sum[i * 3 + 1] += weight * (py + dy + lift * ny);
      sum[i * 3 + 2] += weight * (pz + dz + lift * nz);
      total[i] += weight;
    }
  }

  /**
   * Walks out from `v` over the surface's edges to the vertices whose shortest path from it is
   * under `radius`, stopping at barrier vertices. Returns the size of `gathered`.
   */
  private walk(v: number) {
    const { barrier, distance, start, neighbours, length, radius, queued } = this;
    distance[v] = 0;
    let { gathered, queue } = this;
    gathered[0] = v;
    let count = 1;
    let head = 0,
      size = 1;
    queue[0] = v;
    queued[v] = 1;
    while (size) {
      const w = queue[head];
      head = (head + 1) & (queue.length - 1);
      size--;
      queued[w] = 0;
      if (w !== v && barrier[w]) continue;
      const d = distance[w];
      for (let j = start[w]; j < start[w + 1]; j++) {
        const k = neighbours[j];
        const next = d + length[j];
        if (next >= distance[k]) continue;
        if (distance[k] === radius) {
          if (count === gathered.length) this.gathered = gathered = grow(gathered, count * 2);
          gathered[count++] = k;
        }
        distance[k] = next;
        if (queued[k]) continue;
        if (size === queue.length) {
          const grown = new Uint32Array(queue.length * 2);
          for (let n = 0; n < size; n++) grown[n] = queue[(head + n) % queue.length];
          this.queue = queue = grown;
          head = 0;
        }
        queue[(head + size) & (queue.length - 1)] = k;
        size++;
        queued[k] = 1;
      }
    }
    return count;
  }

  /** Store offsets and path lengths in the order the search reached each vertex. */
  private gather(v: number) {
    const count = this.search ? this.search(v) : this.walk(v);
    const { position, vertices, gathered, distance, radius } = this;
    if (this.offset.length < count * 3) {
      this.offset = new Float64Array(count * 6);
      this.along = new Float64Array(count * 2);
    }
    // Restore only the touched distances to the cutoff for the next anchor.
    const { offset, along } = this;
    const at = vertices[v] * 3;
    const px = position[at],
      py = position[at + 1],
      pz = position[at + 2];
    for (let g = 0; g < count; g++) {
      const w = vertices[gathered[g]];
      offset[g * 3] = position[w * 3] - px;
      offset[g * 3 + 1] = position[w * 3 + 1] - py;
      offset[g * 3 + 2] = position[w * 3 + 2] - pz;
      along[g] = distance[gathered[g]];
      distance[gathered[g]] = radius;
    }
    return count;
  }

  /**
   * Fits the quadric to the `count` gathered vertices into `frame` and `coefficients`. The frame's
   * normal is the mean of the normals of the gathered vertices whose every neighbour lies within
   * `radius`, so it reads nothing beyond it.
   */
  private fit(count: number, radius: number, scale: number): boolean {
    const { gathered, offset, along, normal, longest } = this;
    let nx = 0,
      ny = 0,
      nz = 0;
    for (let g = 0; g < count; g++) {
      const w = gathered[g];
      if (!this.normalDone[w]) this.computeNormal(w);
      if (along[g] + longest[w] >= radius || (g > 0 && this.barrier[w])) continue;
      nx += normal[w * 3];
      ny += normal[w * 3 + 1];
      nz += normal[w * 3 + 2];
    }
    const length = Math.hypot(nx, ny, nz);
    if (count < 6 || length < 1e-12) return false;
    nx /= length;
    ny /= length;
    nz /= length;
    const helperX = Math.abs(nx) < 0.6 ? 1 : 0,
      helperY = 1 - helperX;
    let ux = -nz * helperY,
      uy = nz * helperX,
      uz = nx * helperY - ny * helperX;
    const ul = Math.hypot(ux, uy, uz);
    ux /= ul;
    uy /= ul;
    uz /= ul;
    const wx = ny * uz - nz * uy,
      wy = nz * ux - nx * uz,
      wz = nx * uy - ny * ux;
    this.frame.set([nx, ny, nz, ux, uy, uz, wx, wy, wz]);
    // Weighted sums of the monomials 1, x, y, x^2, xy, y^2, their products, and with the height.
    let s0 = 0,
      sx = 0,
      sy = 0,
      sxx = 0,
      sxy = 0,
      syy = 0,
      sxxx = 0,
      sxxy = 0,
      sxyy = 0,
      syyy = 0,
      sxxxx = 0,
      sxxxy = 0,
      sxxyy = 0,
      sxyyy = 0,
      syyyy = 0,
      h0 = 0,
      hx = 0,
      hy = 0,
      hxx = 0,
      hxy = 0,
      hyy = 0;
    // Coordinates in units of `scale` keep the normal equations well conditioned.
    const inverse = 1 / scale;
    for (let g = 0; g < count; g++) {
      const dx = offset[g * 3],
        dy = offset[g * 3 + 1],
        dz = offset[g * 3 + 2];
      const x = (dx * ux + dy * uy + dz * uz) * inverse,
        y = (dx * wx + dy * wy + dz * wz) * inverse,
        h = (dx * nx + dy * ny + dz * nz) * inverse;
      const xx = x * x,
        xy = x * y,
        yy = y * y;
      s0++;
      sx += x;
      sy += y;
      sxx += xx;
      sxy += xy;
      syy += yy;
      sxxx += xx * x;
      sxxy += xx * y;
      sxyy += xy * y;
      syyy += yy * y;
      sxxxx += xx * x * x;
      sxxxy += xx * x * y;
      sxxyy += xx * y * y;
      sxyyy += xy * y * y;
      syyyy += yy * y * y;
      h0 += h;
      hx += h * x;
      hy += h * y;
      hxx += h * x * x;
      hxy += h * x * y;
      hyy += h * y * y;
    }
    // prettier-ignore
    this.matrix.set([
      s0, sx, sy, sxx, sxy, syy,
      sx, sxx, sxy, sxxx, sxxy, sxyy,
      sy, sxy, syy, sxxy, sxyy, syyy,
      sxx, sxxx, sxxy, sxxxx, sxxxy, sxxyy,
      sxy, sxxy, sxyy, sxxxy, sxxyy, sxyyy,
      syy, sxyy, syyy, sxxyy, sxyyy, syyyy,
    ]);
    this.rhs.set([h0, hx, hy, hxx, hxy, hyy]);
    return solve6(this.matrix, this.rhs, this.coefficients);
  }

  /** Area-weighted normal of `w` and its longest edge at the current positions, cached. */
  private computeNormal(i: number) {
    const w = this.vertices[i];
    const { normal, position, mesh, longest } = this;
    const { triangleStart, trianglesOf, neighbourStart, neighbours } = this.topology;
    const { corners, weldOf } = mesh;
    let x = 0,
      y = 0,
      z = 0;
    for (let i = triangleStart[w]; i < triangleStart[w + 1]; i++) {
      const t = trianglesOf[i] * 3;
      const a = weldOf[corners[t]] * 3,
        b = weldOf[corners[t + 1]] * 3,
        c = weldOf[corners[t + 2]] * 3;
      const e1x = position[b] - position[a],
        e1y = position[b + 1] - position[a + 1],
        e1z = position[b + 2] - position[a + 2];
      const e2x = position[c] - position[a],
        e2y = position[c + 1] - position[a + 1],
        e2z = position[c + 2] - position[a + 2];
      x += e1y * e2z - e1z * e2y;
      y += e1z * e2x - e1x * e2z;
      z += e1x * e2y - e1y * e2x;
    }
    const length = (mesh.flipped ? -1 : 1) * (Math.hypot(x, y, z) || 1);
    normal[i * 3] = x / length;
    normal[i * 3 + 1] = y / length;
    normal[i * 3 + 2] = z / length;
    let edge = 0;
    for (let j = neighbourStart[w]; j < neighbourStart[w + 1]; j++) {
      const k = neighbours[j] * 3;
      const ex = position[k] - position[w * 3],
        ey = position[k + 1] - position[w * 3 + 1],
        ez = position[k + 2] - position[w * 3 + 2];
      edge = Math.max(edge, ex * ex + ey * ey + ez * ez);
    }
    longest[i] = Math.sqrt(edge);
    this.normalDone[i] = 1;
  }
}

/** Solves the 6 x 6 system into `x` by Gaussian elimination with pivoting; false if singular. */
function solve6(a: Float64Array, b: Float64Array, x: Float64Array) {
  const n = 6;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++)
      if (Math.abs(a[r * n + col]) > Math.abs(a[pivot * n + col])) pivot = r;
    if (Math.abs(a[pivot * n + col]) < 1e-12) return false;
    if (pivot !== col) {
      for (let c = 0; c < n; c++) {
        const t = a[col * n + c];
        a[col * n + c] = a[pivot * n + c];
        a[pivot * n + c] = t;
      }
      const t = b[col];
      b[col] = b[pivot];
      b[pivot] = t;
    }
    for (let r = col + 1; r < n; r++) {
      const f = a[r * n + col] / a[col * n + col];
      if (f === 0) continue;
      for (let c = col; c < n; c++) a[r * n + c] -= f * a[col * n + c];
      b[r] -= f * b[col];
    }
  }
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let c = r + 1; c < n; c++) s -= a[r * n + c] * x[c];
    x[r] = s / a[r * n + r];
  }
  return x.every(Number.isFinite);
}

function grow<T extends Uint32Array | Float64Array>(array: T, length: number): T {
  const grown = new (array.constructor as new (length: number) => T)(length);
  grown.set(array);
  return grown;
}
