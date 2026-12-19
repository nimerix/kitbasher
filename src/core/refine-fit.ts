import { Matrix, SingularValueDecomposition } from 'ml-matrix';
import { fitEquations, noiseSamples } from './refine-kernel';
import { solveLinearSystem } from './refine-lu';
import { type RefineMesh, type RefineTopology, vertexNormal } from './refine-mesh';
import { selectInPlace } from './refine-select';
import type { Vec3 } from './types';

export type ShapeKind = 'plane' | 'cylinder' | 'cone' | 'sphere';
/**
 * A sphere or cylinder with a negative radius has normals facing its centre or axis. A cone is the
 * surface at `angle` from `axis` about `apex`; its normals face away from the axis when the angle
 * is below 90 degrees.
 */
export type Shape =
  | { kind: 'plane'; point: Vec3; normal: Vec3 }
  | { kind: 'sphere'; center: Vec3; radius: number }
  | { kind: 'cylinder'; point: Vec3; axis: Vec3; radius: number }
  | { kind: 'cone'; apex: Vec3; axis: Vec3; angle: number };
export interface ShapeFit {
  shape: Shape;
  /** RMS distance of inliers, each counting by its weight when the fit has weights. */
  rms: number;
  /** Fraction of the input points, or of their total weight, within 3 * noise of the shape. */
  support: number;
  /**
   * True when rms <= 2 * noise and at least half of the points (or of the weight) support the fit.
   * Noise is floored at 1e-9 mm so exact data passes at zero noise.
   */
  within: boolean;
}

const tukey = 4.685;
const rounds = 10;
const minimumPoints: Record<ShapeKind, number> = { plane: 3, sphere: 4, cylinder: 5, cone: 6 };
/** Floor of the noise in mm, so exact data keeps its points and passes at zero noise. */
const exact = 1e-9;
/** Medians closer than this, in units of the scaled cloud, are equal to rounding. */
const medianTie = 1e-12;

/** Chance of drawing at least one sample wholly on a surface that holds half of the points. */
const confidence = 0.999;
/** Most points a seed candidate is scored on. */
const scoringPoints = 4096;
/** Share of all points within the noise that ends the seed search before every draw is scored. */
const settling = 0.9;

/** Eigenvalues ascending and their unit eigenvectors (row i for value i) of a symmetric 3x3, consuming the matrix. */
function eigen3(m: Float64Array) {
  const v = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  for (let sweep = 0; sweep < 32; sweep++) {
    const off = m[1] * m[1] + m[2] * m[2] + m[5] * m[5];
    if (off <= 1e-30 * (m[0] * m[0] + m[4] * m[4] + m[8] * m[8])) break;
    // Jacobi rotations (0,1), (0,2), (1,2).
    for (let pair = 0; pair < 3; pair++) {
      const p = pair === 2 ? 1 : 0,
        q = pair === 0 ? 1 : 2;
      const apq = m[p * 3 + q];
      if (apq === 0) continue;
      const theta = (m[q * 3 + q] - m[p * 3 + p]) / (2 * apq);
      const t = (theta < 0 ? -1 : 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1),
        s = t * c;
      for (let k = 0; k < 3; k++) {
        const kp = m[k * 3 + p],
          kq = m[k * 3 + q];
        m[k * 3 + p] = c * kp - s * kq;
        m[k * 3 + q] = s * kp + c * kq;
      }
      for (let k = 0; k < 3; k++) {
        const pk = m[p * 3 + k],
          qk = m[q * 3 + k];
        m[p * 3 + k] = c * pk - s * qk;
        m[q * 3 + k] = s * pk + c * qk;
      }
      for (let k = 0; k < 3; k++) {
        const kp = v[k * 3 + p],
          kq = v[k * 3 + q];
        v[k * 3 + p] = c * kp - s * kq;
        v[k * 3 + q] = s * kp + c * kq;
      }
    }
  }
  let lo = 0,
    mid = 1,
    hi = 2;
  if (m[lo * 4] > m[mid * 4]) [lo, mid] = [mid, lo];
  if (m[mid * 4] > m[hi * 4]) [mid, hi] = [hi, mid];
  if (m[lo * 4] > m[mid * 4]) [lo, mid] = [mid, lo];
  const vector = (i: number): Vec3 => [v[i], v[3 + i], v[6 + i]];
  return {
    values: [m[lo * 4], m[mid * 4], m[hi * 4]],
    vectors: [vector(lo), vector(mid), vector(hi)],
  };
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function normalize(a: number[]): Vec3 {
  const length = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / length, a[1] / length, a[2] / length];
}

/** Two unit vectors perpendicular to unit `a` and to each other. */
function perpendiculars(a: ArrayLike<number>): [Vec3, Vec3] {
  const helper: Vec3 = Math.abs(a[0]) < 0.6 ? [1, 0, 0] : [0, 1, 0];
  const u = normalize([
    a[1] * helper[2] - a[2] * helper[1],
    a[2] * helper[0] - a[0] * helper[2],
    a[0] * helper[1] - a[1] * helper[0],
  ]);
  return [u, [a[1] * u[2] - a[2] * u[1], a[2] * u[0] - a[0] * u[2], a[0] * u[1] - a[1] * u[0]]];
}

/** Reorder the scratch array to find the lower median. */
function medianInPlace(values: Float64Array) {
  return values.length ? selectInPlace(values, (values.length - 1) >> 1) : 0;
}

/**
 * The least value whose own weight and that of every smaller value reach half of `total`; at equal
 * weights the lower median. Reorders `values` and `weights` together.
 */
function weightedMedianInPlace(values: Float64Array, weights: Float64Array, total: number) {
  if (!values.length) return 0;
  const half = total / 2;
  const swap = (i: number, j: number) => {
    const v = values[i],
      w = weights[i];
    values[i] = values[j];
    weights[i] = weights[j];
    values[j] = v;
    weights[j] = w;
  };
  let low = 0,
    high = values.length - 1,
    before = 0;
  while (low < high) {
    const pivot = values[(low + high) >> 1];
    let less = low,
      i = low,
      more = high;
    while (i <= more) {
      if (values[i] < pivot) swap(less++, i++);
      else if (values[i] > pivot) swap(i, more--);
      else i++;
    }
    let below = before;
    for (let k = low; k < less; k++) below += weights[k];
    if (below >= half) {
      high = less - 1;
      continue;
    }
    let through = below;
    for (let k = less; k <= more; k++) through += weights[k];
    if (through >= half) return pivot;
    before = through;
    low = more + 1;
  }
  return values[Math.min(low, high)];
}

/** One murmur-style mixing step of a 32-bit hash. */
function mix(hash: number, word: number) {
  hash = Math.imul(hash ^ word, 0x5bd1e995);
  return hash ^ (hash >>> 13);
}

/**
 * Indices of at most `limit` points, a seeded random selection in a seeded random order. Both come
 * from a hash of each point's own position and normal bits, so the input order cannot change them.
 */
function samplingOrder(points: Float32Array, normals: Float32Array, limit: number) {
  const count = Math.floor(points.length / 3);
  const position = new Uint32Array(points.buffer, points.byteOffset, count * 3);
  const normal = new Uint32Array(normals.buffer, normals.byteOffset, normals.length);
  const keys = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    let hash = 0x2545f491;
    for (let k = 0; k < 3; k++) hash = mix(hash, position[i * 3 + k]);
    for (let k = 0; k < 3; k++) hash = mix(hash, normal[i * 3 + k] ?? 0);
    hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
    hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
    keys[i] = (hash ^ (hash >>> 16)) >>> 0;
  }
  // Up to 4096 samples, a 32-bit hash and 12-bit index are exact as
  // one integer. Numeric sort avoids a comparator for each pair. A hash
  // collision still needs the geometric tie-breakers below.
  const slots = 1 << 12;
  if (count <= limit && count <= slots) {
    const sorted = new Float64Array(count);
    for (let i = 0; i < count; i++) sorted[i] = keys[i] * slots + i;
    sorted.sort();
    const result = new Uint32Array(count);
    let j = 0;
    for (; j < count; j++) {
      const k = sorted[j] & (slots - 1);
      if (j && keys[k] === keys[result[j - 1]]) break;
      result[j] = k;
    }
    if (j === count) return result;
  }
  let indices: number[] = [];
  if (count > limit) {
    // The hashes are uniform, so this bound almost always holds the smallest `limit` of them.
    const guess = ((limit * 1.1 + 64) / count) * 2 ** 32;
    for (let i = 0; i < count; i++) if (keys[i] < guess) indices.push(i);
    if (indices.length < limit) {
      const threshold = selectInPlace(Float64Array.from(keys), limit - 1);
      indices = [];
      for (let i = 0; i < count; i++) if (keys[i] <= threshold) indices.push(i);
    }
  } else for (let i = 0; i < count; i++) indices.push(i);
  indices.sort((a, b) => {
    if (keys[a] !== keys[b]) return keys[a] - keys[b];
    for (let k = 0; k < 3; k++) {
      const d = points[a * 3 + k] - points[b * 3 + k] || normals[a * 3 + k] - normals[b * 3 + k];
      if (d) return d;
    }
    return 0;
  });
  return Uint32Array.from(indices.slice(0, limit));
}

/**
 * Points centred on their mean and scaled to unit RMS radius, so every fit is well conditioned.
 * `prior` holds each point's weight, null when every point counts once; `total` is their sum.
 */
interface Cloud {
  count: number;
  p: Float64Array;
  n: Float64Array;
  centre: Vec3;
  scale: number;
  prior: Float64Array | null;
  total: number;
}

function cloudOf(
  points: Float32Array,
  normals: Float32Array,
  prior: Float64Array | null,
): Cloud | null {
  const count = Math.floor(points.length / 3);
  const centre: Vec3 = [0, 0, 0];
  for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) centre[k] += points[i * 3 + k];
  for (let k = 0; k < 3; k++) centre[k] /= count;
  const p = new Float64Array(count * 3),
    n = new Float64Array(count * 3);
  let spread = 0;
  for (let i = 0; i < count * 3; i++) {
    p[i] = points[i] - centre[i % 3];
    spread += p[i] * p[i];
  }
  const scale = Math.sqrt(spread / count);
  if (!(scale > 0)) return null;
  for (let i = 0; i < count * 3; i++) p[i] /= scale;
  for (let i = 0; i < count; i++) {
    const length = Math.hypot(normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]);
    if (length > 0) for (let k = 0; k < 3; k++) n[i * 3 + k] = normals[i * 3 + k] / length;
  }
  let total = count;
  if (prior) {
    total = 0;
    for (let i = 0; i < count; i++) total += prior[i];
  }
  return { count, p, n, centre, scale, prior, total };
}

/**
 * A model in cloud units: `residuals` writes the distance of every point, `gradient` the outward
 * direction of the distance at a point, and `perturb` prepares one local frame
 * for every trial step from the current state.
 */
interface Model {
  parameters: number;
  residuals(state: Float64Array, out: Float64Array): void;
  gradient(state: Float64Array, i: number): Vec3;
  perturb(state: Float64Array): (step: Float64Array, out?: Float64Array) => Float64Array;
}

/**
 * Tukey biweights from residuals, with a scale of 1.4826 times the median absolute residual,
 * weighted by the cloud's prior when it has one.
 */
function reweight(
  cloud: Cloud,
  residual: Float64Array,
  noise: number,
  weight: Float64Array,
  absolute: Float64Array,
) {
  for (let i = 0; i < residual.length; i++) absolute[i] = Math.abs(residual[i]);
  // The weight buffer is overwritten below. It can hold the median workspace first.
  if (cloud.prior) weight.set(cloud.prior);
  const middle = cloud.prior
    ? weightedMedianInPlace(absolute, weight, cloud.total)
    : selectInPlace(absolute, (absolute.length - 1) >> 1);
  const scale = Math.max(1.4826 * middle, noise);
  const cut = tukey * scale;
  for (let i = 0; i < residual.length; i++) {
    const u = residual[i] / cut;
    weight[i] = Math.abs(u) < 1 ? (1 - u * u) ** 2 : 0;
  }
}

/** The sphere and cylinder fits have four or five columns. Read each
 * sample once to form -J'Wr and the upper triangle of J'WJ, preserving
 * the original multiplication and summation order in each entry. */
function roundNormalEquations(
  jacobian: Float64Array[],
  weight: Float64Array,
  residual: Float64Array,
  normal: Float64Array,
  gradient: Float64Array,
) {
  const [a, b, c, d, e] = jacobian;
  let ga = 0,
    gb = 0,
    gc = 0,
    gd = 0,
    ge = 0;
  let aa = 0,
    ab = 0,
    ac = 0,
    ad = 0,
    ae = 0;
  let bb = 0,
    bc = 0,
    bd = 0,
    be = 0;
  let cc = 0,
    cd = 0,
    ce = 0;
  let dd = 0,
    de = 0;
  let ee = 0;
  for (let i = 0; i < residual.length; i++) {
    const w = weight[i],
      r = residual[i];
    const ai = a[i],
      wa = w * ai;
    const bi = b[i],
      wb = w * bi;
    const ci = c[i],
      wc = w * ci;
    const di = d[i],
      wd = w * di;
    ga += wa * r;
    aa += wa * ai;
    ab += wa * bi;
    ac += wa * ci;
    ad += wa * di;
    gb += wb * r;
    bb += wb * bi;
    bc += wb * ci;
    bd += wb * di;
    gc += wc * r;
    cc += wc * ci;
    cd += wc * di;
    gd += wd * r;
    dd += wd * di;
    if (e) {
      const ei = e[i],
        we = w * ei;
      ge += we * r;
      ae += wa * ei;
      be += wb * ei;
      ce += wc * ei;
      de += wd * ei;
      ee += we * ei;
    }
  }
  if (e) {
    gradient.set([-ga, -gb, -gc, -gd, -ge]);
    // prettier-ignore
    normal.set([
      aa, ab, ac, ad, ae,
      ab, bb, bc, bd, be,
      ac, bc, cc, cd, ce,
      ad, bd, cd, dd, de,
      ae, be, ce, de, ee,
    ]);
  } else {
    gradient.set([-ga, -gb, -gc, -gd]);
    // prettier-ignore
    normal.set([
      aa, ab, ac, ad,
      ab, bb, bc, bd,
      ac, bc, cc, cd,
      ad, bd, cd, dd,
    ]);
  }
}

/** Damped Gauss-Newton on the weighted squared residuals, with a forward-difference Jacobian. */
function prepareRefinement(model: Model, cloud: Cloud) {
  const { count } = cloud;
  const size = model.parameters,
    h = 1e-6;
  const kernel = fitEquations(cloud.p, size);
  let residual = kernel?.current ?? new Float64Array(count),
    trial = kernel?.next ?? new Float64Array(count);
  const jacobian = kernel ? [] : Array.from({ length: size }, () => new Float64Array(count));
  const step = new Float64Array(size);
  const normal = kernel?.normal ?? new Float64Array(size * size),
    gradient = kernel?.gradient ?? new Float64Array(size);
  const damped = new Float64Array(size * size),
    delta = new Float64Array(size);
  // Perturbations share a destination. An accepted step owns its state.
  const probeState = new Float64Array(size === 4 ? 4 : 7);
  function refit(state: Float64Array, weight: Float64Array) {
    kernel?.weights.set(weight);
    const cost = (candidate: Float64Array, r: Float64Array) => {
      if (kernel) return kernel.cost(candidate, r);
      model.residuals(candidate, r);
      let sum = 0;
      for (let i = 0; i < count; i++) sum += weight[i] * r[i] * r[i];
      return sum;
    };
    let current = cost(state, residual),
      damping = 1e-3;
    for (let iteration = 0; iteration < 20; iteration++) {
      const perturb = model.perturb(state);
      for (let j = 0; j < size; j++) {
        step.fill(0);
        step[j] = h;
        const probe = perturb(step, probeState);
        if (kernel) {
          kernel.probe(j, probe);
          continue;
        }
        const column = jacobian[j];
        model.residuals(probe, column);
        for (let i = 0; i < count; i++) column[i] = (column[i] - residual[i]) / h;
      }
      if (kernel) kernel.solve(h, residual);
      else if (size === 4 || size === 5) {
        roundNormalEquations(jacobian, weight, residual, normal, gradient);
      } else {
        for (let a = 0; a < size; a++) {
          const ja = jacobian[a];
          let g = 0;
          for (let i = 0; i < count; i++) g += weight[i] * ja[i] * residual[i];
          gradient[a] = -g;
          for (let b = a; b < size; b++) {
            const jb = jacobian[b];
            let sum = 0;
            for (let i = 0; i < count; i++) sum += weight[i] * ja[i] * jb[i];
            normal[a * size + b] = normal[b * size + a] = sum;
          }
        }
      }
      let improved = false;
      while (damping < 1e8) {
        damped.set(normal);
        for (let i = 0; i < damped.length; i += size + 1)
          damped[i] = normal[i] * (1 + damping) + 1e-12;
        delta.set(gradient);
        if (!solveLinearSystem(damped, delta)) throw new Error('LU matrix is singular');
        const next = delta.every(Number.isFinite) ? perturb(delta) : null;
        const value = next ? cost(next, trial) : Infinity;
        if (next && value <= current) {
          const settled = current - value <= 1e-12 * current;
          state = next;
          current = value;
          [residual, trial] = [trial, residual];
          damping = Math.max(damping / 10, 1e-9);
          improved = !settled;
          break;
        }
        damping *= 10;
      }
      if (!improved) break;
    }
    return state;
  }
  return { refit, release: kernel?.release };
}

interface Fitted {
  state: Float64Array;
  /** True when the normals face against the model's outward direction. */
  inward: boolean;
  weight: Float64Array;
}

type Scorer = Pick<Model, 'residuals' | 'gradient'>;

/** How one kind of shape is measured, started and refitted. */
interface Fitter<M extends Scorer> {
  /** Points a minimal sample needs to define the shape. */
  size: number;
  model(cloud: Cloud): M;
  /** Start states from the points with weight, one for each orientation the normals leave open. */
  starts(cloud: Cloud, weight: Float64Array): (Float64Array | null)[];
  prepare(
    model: M,
    cloud: Cloud,
  ): {
    refit(state: Float64Array, weight: Float64Array): Float64Array | null;
    release?(): void;
  };
}

/** The points at `indices`, in the cloud's own frame. */
function subset(cloud: Cloud, indices: ArrayLike<number>): Cloud {
  const count = indices.length;
  const p = new Float64Array(count * 3),
    n = new Float64Array(count * 3);
  for (let j = 0; j < count; j++)
    for (let k = 0; k < 3; k++) {
      p[j * 3 + k] = cloud.p[indices[j] * 3 + k];
      n[j * 3 + k] = cloud.n[indices[j] * 3 + k];
    }
  let prior: Float64Array | null = null,
    total = count;
  if (cloud.prior) {
    prior = Float64Array.from(indices, (i) => cloud.prior![i]);
    total = 0;
    for (let j = 0; j < count; j++) total += prior[j];
  }
  return { count, p, n, centre: cloud.centre, scale: cloud.scale, prior, total };
}

/** Number of distinct k-subsets of n items. */
function subsets(n: number, k: number) {
  let total = 1;
  for (let i = 0; i < k; i++) total = (total * (n - i)) / (i + 1);
  return total;
}

/**
 * Iteratively reweighted fit started from whichever of the all-point start and minimal samples has
 * the least median absolute residual. Candidates are scored on a fixed subset of the points and samples
 * are drawn from them: enough to find a surface that holds half of them with the chance
 * `confidence`, or every sample when that is fewer, so a minority off the surface cannot move it.
 * Drawing stops early only once a candidate keeps more than `settling` of all points within the
 * noise. A candidate `refused` on the scored points can never be the start. With a prior every
 * count, median and share is of weight, and samples are drawn in proportion to it.
 */
function robust<M extends Scorer>(
  cloud: Cloud,
  noise: number,
  fitter: Fitter<M>,
  scored: Cloud,
  refused: ((cloud: Cloud, candidate: Fitted) => boolean) | null,
): Fitted | null {
  const { count, prior } = cloud;
  const model = fitter.model(cloud);
  const scorer = fitter.model(scored);
  const distance = new Float64Array(scored.count),
    full = scored.count < count ? new Float64Array(count) : null,
    scoredWeight = new Float64Array(scored.count),
    scoredAbsolute = new Float64Array(scored.count);
  const scoredPrior = scored.prior;
  const confirmed = (candidate: Float64Array) => {
    if (!full) return true;
    model.residuals(candidate, full);
    let near = 0;
    for (let i = 0; i < count; i++) if (Math.abs(full[i]) <= noise) near += prior ? prior[i] : 1;
    return near > settling * cloud.total;
  };
  const allowed = (candidate: Float64Array) => {
    if (!refused) return true;
    reweight(scored, distance, noise, scoredWeight, scoredAbsolute);
    return !refused(scored, { state: candidate, inward: false, weight: scoredWeight });
  };
  let state: Float64Array | null = null,
    least = Infinity,
    most = -1,
    settled = false;
  const consider = (candidates: (Float64Array | null)[]) => {
    for (const candidate of candidates) {
      if (!candidate || !candidate.every(Number.isFinite)) continue;
      scorer.residuals(candidate, distance);
      let near = 0,
        below = 0,
        level = 0;
      for (let i = 0; i < scored.count; i++) {
        const w = scoredPrior ? scoredPrior[i] : 1;
        const d = Math.abs(distance[i]);
        distance[i] = d;
        near += Number(d <= noise) * w;
        below += Number(d < least) * w;
        level += Number(d <= least + medianTie) * w;
      }
      // The median is below the least so far only when at least half of the weight is.
      const lower = below >= scored.total / 2;
      // Two samples that each fit their own points exactly tie on the median; more near wins.
      const tied = !lower && level >= scored.total / 2 && near > most;
      const better = lower || tied;
      // Nearly all of the sample alone can be far fewer of the cloud.
      const settles = near > settling * scored.total && confirmed(candidate);
      if (!(better || settles) || !allowed(candidate)) continue;
      if (settles) settled = true;
      if (better) {
        // Both arrays are disposable after this candidate has passed the
        // support checks. No fitted state retains the scoring weights.
        if (scoredPrior) scoredWeight.set(scoredPrior);
        least = scoredPrior
          ? weightedMedianInPlace(distance, scoredWeight, scored.total)
          : medianInPlace(distance);
        most = near;
        state = candidate;
      }
    }
  };
  consider(fitter.starts(cloud, prior ?? new Float64Array(count).fill(1)));
  const { size } = fitter,
    n = scored.count,
    half = Math.ceil(n / 2);
  const ones = new Float64Array(size).fill(1),
    picked = new Uint32Array(size);
  // The minimal samples all have unit weights. Refill their coordinates
  // without rebuilding the point cloud or gathering an unused prior per draw.
  const drawn: Cloud = {
    count: size,
    p: new Float64Array(size * 3),
    n: new Float64Array(size * 3),
    centre: cloud.centre,
    scale: cloud.scale,
    prior: null,
    total: size,
  };
  const sample = () => {
    for (let i = 0; i < size; i++)
      for (let a = 0; a < 3; a++) {
        drawn.p[3 * i + a] = scored.p[3 * picked[i] + a];
        drawn.n[3 * i + a] = scored.n[3 * picked[i] + a];
      }
    consider(fitter.starts(drawn, ones));
  };
  // Running sums of the scored weights, so a draw lands on a point in proportion to its weight.
  const cumulative = scoredPrior ? new Float64Array(n) : null;
  let squares = 0;
  if (scoredPrior)
    for (let i = 0, sum = 0; i < n; i++) {
      cumulative![i] = sum += scoredPrior[i];
      squares += scoredPrior[i] ** 2;
    }
  // Weight worth fewer than `size` equal points can leave too little outside a part-drawn sample.
  const drawable = !scoredPrior || scored.total ** 2 >= size * squares;
  if (n > size) {
    let p = 1;
    for (let i = 0; i < size; i++) p *= Math.max(0, half - i) / (n - i);
    // The 0.999 chance is stated for clouds of at least 4 * size points. When half the cloud
    // cannot hold a minimal sample the chance is 0, and every subset of so small a cloud is tried.
    const draws =
      p <= 0 ? Infinity : p < 1 ? Math.ceil(Math.log(1 - confidence) / Math.log(1 - p)) : 1;
    if (subsets(n, size) <= draws) {
      for (let k = 0; k < size; k++) picked[k] = k;
      for (;;) {
        sample();
        if (settled) break;
        let k = size - 1;
        while (k >= 0 && picked[k] === n - size + k) k--;
        if (k < 0) break;
        picked[k]++;
        for (let j = k + 1; j < size; j++) picked[j] = picked[j - 1] + 1;
      }
    } else if (drawable) {
      let seed = 0x2545f491;
      const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
      const pick = () => {
        if (!cumulative) return Math.floor(random() * n);
        const target = random() * cumulative[n - 1];
        let low = 0,
          high = n - 1;
        while (low < high) {
          const middle = (low + high) >> 1;
          if (cumulative[middle] > target) high = middle;
          else low = middle + 1;
        }
        return low;
      };
      for (let draw = 0; !settled && draw < draws; draw++) {
        for (let filled = 0; filled < size;) {
          const i = pick();
          let j = 0;
          while (j < filled && picked[j] !== i) j++;
          if (j === filled) picked[filled++] = i;
        }
        sample();
      }
    }
  }
  if (!state) return null;
  const solver = fitter.prepare(model, cloud);
  const weight = new Float64Array(count),
    residual = new Float64Array(count),
    absolute = new Float64Array(count);
  for (let round = 0; state && round < rounds; round++) {
    model.residuals(state, residual);
    reweight(cloud, residual, noise, weight, absolute);
    if (prior) for (let i = 0; i < count; i++) weight[i] *= prior[i];
    const previous: Float64Array = state;
    state = solver.refit(previous, weight);
    // The next reweight and fit would have identical inputs.
    if (state?.every((value, i) => Object.is(value, previous[i]))) break;
  }
  solver.release?.();
  const final: Float64Array | null = state;
  if (!final || !final.every(Number.isFinite)) return null;
  model.residuals(final, residual);
  reweight(cloud, residual, noise, weight, absolute);
  if (prior) for (let i = 0; i < count; i++) weight[i] *= prior[i];
  let inliers = 0,
    facing = 0;
  for (let i = 0; i < count; i++) {
    if (weight[i] <= 0) continue;
    inliers++;
    const g = model.gradient(final, i);
    facing +=
      weight[i] * (g[0] * cloud.n[i * 3] + g[1] * cloud.n[i * 3 + 1] + g[2] * cloud.n[i * 3 + 2]);
  }
  if (!inliers) return null;
  return { state: final, inward: facing < 0, weight };
}

const at = (cloud: Cloud, i: number): Vec3 => [
  cloud.p[i * 3],
  cloud.p[i * 3 + 1],
  cloud.p[i * 3 + 2],
];

/** Add one weighted outer product. Preserve the multiplication order in each entry. */
function accumulate3(m: Float64Array, x: number, y: number, z: number, w: number) {
  const wx = w * x,
    wy = w * y,
    wz = w * z;
  m[0] += wx * x;
  m[1] += wx * y;
  m[2] += wx * z;
  m[3] += wy * x;
  m[4] += wy * y;
  m[5] += wy * z;
  m[6] += wz * x;
  m[7] += wz * y;
  m[8] += wz * z;
}

/** Weighted principal plane of the points: point (3), unit normal (3). */
function planeThrough({ p, count }: Cloud, weight: Float64Array) {
  let total = 0,
    x = 0,
    y = 0,
    z = 0;
  for (let i = 0; i < count; i++) {
    const w = weight[i];
    total += w;
    x += w * p[i * 3];
    y += w * p[i * 3 + 1];
    z += w * p[i * 3 + 2];
  }
  if (!(total > 0)) return null;
  x /= total;
  y /= total;
  z /= total;
  const covariance = new Float64Array(9);
  for (let i = 0; i < count; i++)
    if (weight[i])
      accumulate3(covariance, p[i * 3] - x, p[i * 3 + 1] - y, p[i * 3 + 2] - z, weight[i]);
  const { values, vectors } = eigen3(covariance);
  if (values[1] <= 1e-10 * values[2]) return null;
  const n = vectors[0];
  return new Float64Array([x, y, z, n[0], n[1], n[2]]);
}

const planeFitter: Fitter<Scorer> = {
  size: 3,
  model: (cloud) => ({
    residuals(state, out) {
      for (let i = 0; i < cloud.count; i++)
        out[i] =
          (cloud.p[i * 3] - state[0]) * state[3] +
          (cloud.p[i * 3 + 1] - state[1]) * state[4] +
          (cloud.p[i * 3 + 2] - state[2]) * state[5];
    },
    gradient: (s) => [s[3], s[4], s[5]],
  }),
  starts: (cloud, weight) => [planeThrough(cloud, weight)],
  prepare: (_, cloud) => ({ refit: (_, weight) => planeThrough(cloud, weight) }),
};

/** Solves the weighted least squares rows . x = rhs; null when the rows do not fix x. */
function leastSquares(
  count: number,
  size: number,
  row: (i: number, out: Float64Array) => number,
  weight: Float64Array,
) {
  const normal = new Float64Array(size * size),
    right = new Float64Array(size);
  const values = new Float64Array(size);
  for (let i = 0; i < count; i++) {
    if (weight[i] <= 0) continue;
    const rhs = row(i, values);
    for (let a = 0; a < size; a++) {
      const w = weight[i] * values[a];
      right[a] += w * rhs;
      for (let b = 0; b < size; b++) normal[a * size + b] += w * values[b];
    }
  }
  const lu = normal.slice();
  if (!solveLinearSystem(lu, right)) return null;
  // |det A| / ‖A‖_F^n is at most the smallest singular value divided by
  // the largest. Use the LU pivots to certify well-conditioned 3x3 and
  // 4x4 starts. Leave four orders of magnitude before the SVD threshold.
  let squared = 0;
  for (let i = 0; i < normal.length; i++) squared += normal[i] * normal[i];
  const norm = Math.sqrt(squared);
  let bound = 1;
  for (let i = 0; i < size; i++) bound *= Math.abs(lu[i * size + i]) / norm;
  if (!(bound > 1e-8 && bound <= 1)) {
    const matrix = Matrix.from1DArray(size, size, normal);
    if (!(new SingularValueDecomposition(matrix).condition < 1e12)) return null;
  }
  return right.every(Number.isFinite) ? right : null;
}

/** State: centre (3), radius. */
const sphereFitter: Fitter<Model> = {
  size: 4,
  model: (cloud) => ({
    parameters: 4,
    perturb:
      (state) =>
      (step, out: Float64Array = new Float64Array(4)) => {
        for (let j = 0; j < 4; j++) out[j] = state[j] + step[j];
        return out;
      },
    residuals(s, out) {
      const p = cloud.p,
        count = cloud.count;
      const cx = s[0],
        cy = s[1],
        cz = s[2];
      const r = s[3];
      for (let i = 0; i < count; i++) {
        const x = p[i * 3] - cx,
          y = p[i * 3 + 1] - cy,
          z = p[i * 3 + 2] - cz;
        out[i] = Math.sqrt(x * x + y * y + z * z) - r;
      }
    },
    gradient: (s, i) => normalize(at(cloud, i).map((v, k) => v - s[k])),
  }),
  starts(cloud, weight) {
    const x = leastSquares(
      cloud.count,
      4,
      (i, row) => {
        const p = at(cloud, i);
        row.set([2 * p[0], 2 * p[1], 2 * p[2], 1]);
        return dot(p, p);
      },
      weight,
    );
    if (!x) return [];
    const radius = Math.sqrt(x[3] + x[0] * x[0] + x[1] * x[1] + x[2] * x[2]);
    return Number.isFinite(radius) ? [Float64Array.from([x[0], x[1], x[2], radius])] : [];
  },
  prepare: prepareRefinement,
};

/**
 * Unit axis from the normals of the points with weight, each counting by it: the eigenvector of
 * least spread, about their mean when `centred`.
 */
function normalAxis(cloud: Cloud, centred: boolean, weight: Float64Array) {
  const mean = [0, 0, 0];
  let total = 0;
  const used = (i: number) =>
    weight[i] > 0 && (cloud.n[i * 3] !== 0 || cloud.n[i * 3 + 1] !== 0 || cloud.n[i * 3 + 2] !== 0);
  let normals = 0;
  for (let i = 0; i < cloud.count; i++) {
    if (!used(i)) continue;
    normals++;
    total += weight[i];
    for (let k = 0; k < 3; k++) mean[k] += weight[i] * cloud.n[i * 3 + k];
  }
  if (normals < 3) return null;
  for (let k = 0; k < 3; k++) mean[k] = centred ? mean[k] / total : 0;
  const covariance = new Float64Array(9);
  for (let i = 0; i < cloud.count; i++) {
    if (!used(i)) continue;
    const n = cloud.n;
    accumulate3(
      covariance,
      n[i * 3] - mean[0],
      n[i * 3 + 1] - mean[1],
      n[i * 3 + 2] - mean[2],
      weight[i],
    );
  }
  const { values, vectors } = eigen3(covariance);
  if (values[1] <= 1e-10 * values[2]) return null;
  return { axis: vectors[0], mean };
}

/** Tilt the axis and move the reference point in the same local frame. */
function moveAxis(s: Float64Array, cone: boolean) {
  const axis = s.subarray(3, 6);
  const [u, v] = perpendiculars(axis);
  return (step: Float64Array, out: Float64Array = new Float64Array(7)) => {
    for (let k = 0; k < 3; k++) {
      out[k] = s[k] + step[2] * u[k] + step[3] * v[k];
      if (cone) out[k] += step[4] * axis[k];
      out[3 + k] = axis[k] + step[0] * u[k] + step[1] * v[k];
    }
    const length = Math.hypot(out[3], out[4], out[5]);
    for (let k = 0; k < 3; k++) out[3 + k] /= length;
    if (!cone) {
      const along = out[0] * out[3] + out[1] * out[4] + out[2] * out[5];
      for (let k = 0; k < 3; k++) out[k] -= along * out[3 + k];
    }
    out[6] = s[6] + step[cone ? 5 : 4];
    return out;
  };
}

/** State: point on the axis nearest the cloud centre (3), unit axis (3), radius. */
const cylinderFitter: Fitter<Model> = {
  size: 3,
  model: (cloud) => ({
    parameters: 5,
    residuals(s, out) {
      const p = cloud.p,
        count = cloud.count;
      const cx = s[0],
        cy = s[1],
        cz = s[2];
      const a = s[3],
        b = s[4],
        c = s[5],
        r = s[6];
      for (let i = 0; i < count; i++) {
        const x = p[i * 3] - cx,
          y = p[i * 3 + 1] - cy,
          z = p[i * 3 + 2] - cz;
        const h = x * a + y * b + z * c;
        out[i] = Math.sqrt(Math.max(0, x * x + y * y + z * z - h * h)) - r;
      }
    },
    gradient(s, i) {
      const w = at(cloud, i).map((v, k) => v - s[k]);
      const h = dot(w, s.subarray(3, 6));
      return normalize(w.map((v, k) => v - h * s[3 + k]));
    },
    perturb: (s) => moveAxis(s, false),
  }),
  starts(cloud, weight) {
    const start = normalAxis(cloud, false, weight);
    if (!start) return [];
    const { axis } = start;
    const [u, v] = perpendiculars(axis);
    const x = leastSquares(
      cloud.count,
      3,
      (i, row) => {
        const p = at(cloud, i);
        const a = dot(p, u),
          b = dot(p, v);
        row.set([2 * a, 2 * b, 1]);
        return a * a + b * b;
      },
      weight,
    );
    if (!x) return [];
    const radius = Math.sqrt(x[2] + x[0] * x[0] + x[1] * x[1]);
    if (!Number.isFinite(radius)) return [];
    const point = [0, 1, 2].map((k) => x[0] * u[k] + x[1] * v[k]);
    return [Float64Array.from([...point, ...axis, radius])];
  },
  prepare: prepareRefinement,
};

/** State: apex (3), unit axis (3), angle from the axis. */
const coneFitter: Fitter<Model> = {
  size: 3,
  model: (cloud) => ({
    parameters: 6,
    residuals(s, out) {
      const frame = coneFrame(s.subarray(3, 6), s[6]);
      for (let i = 0; i < cloud.count; i++)
        out[i] = coneDistance(
          cloud.p[i * 3] - s[0],
          cloud.p[i * 3 + 1] - s[1],
          cloud.p[i * 3 + 2] - s[2],
          frame,
        );
    },
    gradient(s, i) {
      const w = at(cloud, i).map((v, k) => v - s[k]);
      const frame = coneFrame(s.subarray(3, 6), s[6]);
      const h = w[0] * frame[0] + w[1] * frame[1] + w[2] * frame[2];
      const radial = normalize(w.map((v, k) => v - h * frame[k]));
      const rho = Math.sqrt(Math.max(0, dot(w, w) - h * h));
      if (h * frame[3] + rho * frame[4] < 0)
        return normalize(w.map((v) => (coneDistance(w[0], w[1], w[2], frame) < 0 ? -v : v)));
      return [0, 1, 2].map((k) => frame[3] * radial[k] - frame[4] * frame[k]) as Vec3;
    },
    perturb: (s) => moveAxis(s, true),
  }),
  starts(cloud, weight) {
    const start = normalAxis(cloud, true, weight);
    if (!start) return [];
    // Normals make the angle (90 degrees + half angle) with the axis toward the opening, whichever
    // way they face, so the axis is tried both ways.
    const angle = Math.asin(Math.min(1, Math.abs(dot(start.mean, start.axis))));
    // Every tangent plane passes through the apex.
    const apex = leastSquares(
      cloud.count,
      3,
      (i, row) => {
        row.set(cloud.n.subarray(i * 3, i * 3 + 3));
        return dot(row, at(cloud, i));
      },
      weight,
    );
    if (!apex || !(angle > 0)) return [];
    return [1, -1].map((k) => Float64Array.from([...apex, ...start.axis.map((v) => k * v), angle]));
  },
  prepare: prepareRefinement,
};

const world = (cloud: Cloud, p: ArrayLike<number>): Vec3 => [
  p[0] * cloud.scale + cloud.centre[0],
  p[1] * cloud.scale + cloud.centre[1],
  p[2] * cloud.scale + cloud.centre[2],
];

function shapeOf(
  kind: ShapeKind,
  cloud: Cloud,
  state: Float64Array,
  inward: boolean,
): Shape | null {
  const sign = inward ? -1 : 1;
  const axis = (k = 1): Vec3 => normalize([state[3] * k, state[4] * k, state[5] * k]);
  switch (kind) {
    case 'plane':
      return { kind, point: world(cloud, state), normal: axis(sign) };
    case 'sphere':
      return { kind, center: world(cloud, state), radius: sign * Math.abs(state[3]) * cloud.scale };
    case 'cylinder':
      return {
        kind,
        point: world(cloud, state),
        axis: axis(),
        radius: sign * Math.abs(state[6]) * cloud.scale,
      };
    case 'cone': {
      // (axis, -angle) is the same surface as (-axis, angle); (axis, angle) above 90 degrees is
      // (-axis, 180 - angle) with the sides swapped.
      let flip = state[6] < 0 ? -1 : 1;
      let angle = Math.abs(state[6]) % (2 * Math.PI);
      if (angle > Math.PI) return null;
      if (angle > Math.PI / 2) {
        flip = -flip;
        angle = Math.PI - angle;
        inward = !inward;
      }
      if (!(angle > 1e-6 && angle < Math.PI / 2 - 1e-6)) return null;
      return inward
        ? { kind, apex: world(cloud, state), axis: axis(-flip), angle: Math.PI - angle }
        : { kind, apex: world(cloud, state), axis: axis(flip), angle };
    }
  }
}

/**
 * Robust fit that ignores points standing off the surface. Null when the points cannot define the
 * shape. With `weights`, each point counts by its weight wherever the fit counts points, and points
 * of zero weight are left out before it starts; the points scored are picked as without weights
 * from those that remain.
 */
export function fitShape(
  points: Float32Array,
  normals: Float32Array,
  kind: ShapeKind,
  noise: number,
  weights: Float64Array | null = null,
): ShapeFit | null {
  if (!weights) return fitKind(prepareFit(points, normals), kind, noise);
  const used: number[] = [];
  let largest = 0;
  weights.forEach((w, i) => {
    if (!(w > 0)) return;
    used.push(i);
    largest = Math.max(largest, w);
  });
  if (used.length < minimumPoints[kind]) return null;
  // Scaled to a largest weight of 1, so equal weights are exactly the unweighted fit.
  const prior = Float64Array.from(used, (i) => weights[i] / largest);
  let sum = 0,
    squares = 0;
  for (const w of prior) {
    sum += w;
    squares += w * w;
  }
  // Too small: worth fewer than the kind's minimum of equal points, by (sum w)^2 / sum w^2.
  if (!(sum * sum >= minimumPoints[kind] * squares)) return null;
  const kept = new Float32Array(used.length * 3),
    keptNormals = new Float32Array(used.length * 3);
  for (let j = 0; j < used.length; j++)
    for (let a = 0; a < 3; a++) {
      kept[j * 3 + a] = points[used[j] * 3 + a];
      keptNormals[j * 3 + a] = normals[used[j] * 3 + a];
    }
  return fitKind(prepareFit(kept, keptNormals, prior), kind, noise);
}

/** All candidate shapes use the same scale, normalized directions and
 * deterministic sample. Only the model and its fitting scratch vary. */
function prepareFit(
  points: Float32Array,
  normals: Float32Array,
  prior: Float64Array | null = null,
) {
  const cloud = cloudOf(points, normals, prior);
  if (!cloud) return null;
  const order = samplingOrder(points, normals, scoringPoints);
  return { points, cloud, scored: subset(cloud, order) };
}

function fitKind(
  data: ReturnType<typeof prepareFit>,
  kind: ShapeKind,
  noise: number,
): ShapeFit | null {
  if (!data || data.cloud.count < minimumPoints[kind]) return null;
  const { points, cloud, scored } = data;
  const { prior } = cloud;
  const floor = Math.max(noise, exact);
  const scaled = floor / cloud.scale;
  const fitter: Fitter<Scorer> = {
    plane: planeFitter,
    sphere: sphereFitter,
    cylinder: cylinderFitter,
    cone: coneFitter,
  }[kind];
  const refused = (points: Cloud, candidate: Fitted) =>
    kind !== 'plane' &&
    flatness(points, kind, candidate) < scaled &&
    !normalsResolve(points, kind, candidate);
  const fitted = robust(cloud, scaled, fitter, scored, kind === 'plane' ? null : refused);
  if (!fitted) return null;
  const shape = shapeOf(kind, cloud, fitted.state, fitted.inward);
  if (!shape || refused(cloud, fitted)) return null;
  let sum = 0,
    kept = 0,
    near = 0;
  for (let i = 0; i < cloud.count; i++) {
    const w = prior ? prior[i] : 1;
    const d = shapeDistance(shape, points[i * 3], points[i * 3 + 1], points[i * 3 + 2]);
    // Counted against the noise itself: the weights' own scale always keeps at least half.
    if (Math.abs(d) <= 3 * floor) near += w;
    if (fitted.weight[i] <= 0) continue;
    sum += w * d * d;
    kept += w;
  }
  const rms = Math.sqrt(sum / kept);
  const support = near / cloud.total;
  return { shape, rms, support, within: rms <= 2 * floor && support >= 0.5 };
}

/**
 * RMS distance of the inliers, projected onto a curved fit, from their own best plane: below the
 * noise the points do not define the curvature, and the fit would only chase it.
 */
function flatness(cloud: Cloud, kind: ShapeKind, fitted: Fitted) {
  const local = shapeOf(kind, { ...cloud, centre: [0, 0, 0], scale: 1 }, fitted.state, false);
  if (!local) return Infinity;
  const projected = new Float32Array(3);
  const sum = [0, 0, 0],
    products = new Float64Array(9);
  let count = 0;
  for (let i = 0; i < cloud.count; i++) {
    if (fitted.weight[i] <= 0) continue;
    const w = cloud.prior ? cloud.prior[i] : 1;
    projectToShape(local, cloud.p[i * 3], cloud.p[i * 3 + 1], cloud.p[i * 3 + 2], projected);
    count += w;
    for (let r = 0; r < 3; r++) {
      sum[r] += w * projected[r];
    }
    accumulate3(products, projected[0], projected[1], projected[2], w);
  }
  const covariance = products.map((v, k) => v - (sum[Math.floor(k / 3)] * sum[k % 3]) / count);
  return Math.sqrt(Math.max(0, eigen3(covariance).values[0]) / count);
}

/**
 * True when the measured normals of the inliers follow a curved fit's own normals far more closely
 * than its normals spread over the points: the normals resolve the curvature the positions cannot.
 */
function normalsResolve(cloud: Cloud, kind: ShapeKind, fitted: Fitted) {
  const local = shapeOf(kind, { ...cloud, centre: [0, 0, 0], scale: 1 }, fitted.state, false)!;
  const fittedNormals = new Float64Array(cloud.count * 4);
  const products = new Float64Array(9);
  const g = new Float64Array(3);
  let used = 0,
    error = 0;
  for (let i = 0; i < cloud.count; i++) {
    const j = 3 * i;
    const nx = cloud.n[j],
      ny = cloud.n[j + 1],
      nz = cloud.n[j + 2];
    if (fitted.weight[i] <= 0 || (nx === 0 && ny === 0 && nz === 0)) continue;
    if (!(normalAt(local, cloud.p[j], cloud.p[j + 1], cloud.p[j + 2], g, 1e-6) > 0)) continue;
    const w = cloud.prior ? cloud.prior[i] : 1;
    accumulate3(products, g[0], g[1], g[2], w);
    error += w * Math.acos(Math.min(1, Math.abs(g[0] * nx + g[1] * ny + g[2] * nz))) ** 2;
    fittedNormals[used++] = g[0];
    fittedNormals[used++] = g[1];
    fittedNormals[used++] = g[2];
    fittedNormals[used++] = w;
  }
  if (!used) return false;
  const [x, y, z] = eigen3(products).vectors[2];
  let spread = 0;
  for (let i = 0; i < used; i += 4) {
    const alignment = fittedNormals[i] * x + fittedNormals[i + 1] * y + fittedNormals[i + 2] * z;
    spread += fittedNormals[i + 3] * Math.acos(Math.min(1, Math.abs(alignment))) ** 2;
  }
  return error < spread / 4;
}

/**
 * Among the fits within noise, those keeping at least 0.9 of the largest support compete: the
 * plane first, then the better of sphere and of cylinder or cone (a cone over a cylinder only at
 * under half its rms). With none within, the lowest rms of all.
 */
export function fitAuto(points: Float32Array, normals: Float32Array, noise: number): ShapeFit {
  const result = chooseFit(points, normals, noise, 'final');
  if (!result) throw new Error('These points do not define a surface.');
  return result;
}

/** Region growth compares three shapes and requires a fit within noise.
 * Test the more expensive cone once growth stops. */
export function openFit(points: Float32Array, normals: Float32Array, noise: number) {
  return chooseFit(points, normals, noise, 'growing');
}

function chooseFit(
  points: Float32Array,
  normals: Float32Array,
  noise: number,
  stage: 'growing' | 'final',
) {
  const open = stage === 'growing';
  const data = prepareFit(points, normals);
  const fit = (kind: ShapeKind) => fitKind(data, kind, noise);
  const plane = fit('plane');
  // No fit keeps more than every point, so a plane keeping over 0.9 of them always wins.
  if (plane?.within && plane.support > 0.9) return plane;
  const cylinder = fit('cylinder');
  const cone = open ? null : fit('cone');
  const sphere = fit('sphere');
  const all = [plane, cylinder, cone, sphere];
  const best = (fits: (ShapeFit | null)[]) =>
    fits.reduce<ShapeFit | null>((a, b) => (b && (!a || b.rms < a.rms) ? b : a), null);
  const most = Math.max(0, ...all.map((fit) => (fit?.within ? fit.support : 0)));
  const near = (fit: ShapeFit | null) => (fit?.within && fit.support >= 0.9 * most ? fit : null);
  if (near(plane)) return plane!;
  const [tube, taper] = [near(cylinder), near(cone)];
  const round = taper && (!tube || taper.rms < tube.rms / 2) ? taper : tube;
  return best([round, near(sphere)]) ?? (open ? null : best(all));
}

function cylinderRadius(x: number, y: number, z: number, axis: Vec3) {
  const along = x * axis[0] + y * axis[1] + z * axis[2];
  return Math.sqrt(Math.max(0, x * x + y * y + z * z - along * along));
}

/** Signed distance, positive on the side the fitted points' normals face. */
export function shapeDistance(shape: Shape, x: number, y: number, z: number): number {
  switch (shape.kind) {
    case 'plane': {
      const { point: p, normal: n } = shape;
      return (x - p[0]) * n[0] + (y - p[1]) * n[1] + (z - p[2]) * n[2];
    }
    case 'sphere': {
      const c = shape.center;
      return (
        Math.sign(shape.radius) *
        (Math.hypot(x - c[0], y - c[1], z - c[2]) - Math.abs(shape.radius))
      );
    }
    case 'cylinder': {
      const { point: p, axis: a } = shape;
      const dx = x - p[0],
        dy = y - p[1],
        dz = z - p[2];
      const rho = cylinderRadius(dx, dy, dz, a);
      return Math.sign(shape.radius) * (rho - Math.abs(shape.radius));
    }
    case 'cone': {
      const { apex: p } = shape;
      return coneDistance(x - p[0], y - p[1], z - p[2], coneFrame(shape.axis, shape.angle));
    }
  }
}

/** Axis, cosine and sine of a cone; (axis, -angle) is the same nappe as (-axis, angle). */
function coneFrame(axis: ArrayLike<number>, angle: number) {
  const k = angle < 0 ? -1 : 1;
  return Float64Array.of(
    k * axis[0],
    k * axis[1],
    k * axis[2],
    Math.cos(k * angle),
    Math.sin(k * angle),
  );
}

/** Signed distance of the offset `w` from a cone's apex to the cone's one nappe. */
function coneDistance(wx: number, wy: number, wz: number, frame: Float64Array) {
  const cos = frame[3],
    sin = frame[4];
  const h = wx * frame[0] + wy * frame[1] + wz * frame[2];
  const rho = Math.sqrt(Math.max(0, wx * wx + wy * wy + wz * wz - h * h));
  const along = h * cos + rho * sin;
  const side = rho * cos - h * sin;
  // Behind the apex the nearest surface point is the apex itself.
  if (along >= 0) return side;
  return (side < 0 ? -1 : 1) * Math.hypot(wx, wy, wz);
}

export function projectToShape(
  shape: Shape,
  x: number,
  y: number,
  z: number,
  out: Float32Array | Float64Array,
  offset = 0,
): void {
  const write = (px: number, py: number, pz: number) => {
    out[offset] = px;
    out[offset + 1] = py;
    out[offset + 2] = pz;
  };
  switch (shape.kind) {
    case 'plane': {
      const d = shapeDistance(shape, x, y, z);
      const n = shape.normal;
      return write(x - d * n[0], y - d * n[1], z - d * n[2]);
    }
    case 'sphere': {
      const c = shape.center;
      const w = [x - c[0], y - c[1], z - c[2]];
      const length = Math.hypot(w[0], w[1], w[2]);
      const k = length > 0 ? Math.abs(shape.radius) / length : 0;
      if (!k) return write(c[0] + Math.abs(shape.radius), c[1], c[2]);
      return write(c[0] + w[0] * k, c[1] + w[1] * k, c[2] + w[2] * k);
    }
    case 'cylinder': {
      const { point: p, axis: a } = shape;
      const dx = x - p[0],
        dy = y - p[1],
        dz = z - p[2];
      const h = dx * a[0] + dy * a[1] + dz * a[2];
      let rx = dx - h * a[0],
        ry = dy - h * a[1],
        rz = dz - h * a[2];
      const rho = Math.hypot(rx, ry, rz);
      if (rho > 0) {
        rx /= rho;
        ry /= rho;
        rz /= rho;
      } else [rx, ry, rz] = perpendiculars(a)[0];
      const r = Math.abs(shape.radius);
      return write(p[0] + h * a[0] + r * rx, p[1] + h * a[1] + r * ry, p[2] + h * a[2] + r * rz);
    }
    case 'cone': {
      const { apex: p, axis: a, angle } = shape;
      const w = [x - p[0], y - p[1], z - p[2]];
      const h = dot(w, a);
      const radial = w.map((v, k) => v - h * a[k]);
      const rho = Math.hypot(radial[0], radial[1], radial[2]);
      const direction = rho > 0 ? radial.map((v) => v / rho) : perpendiculars(a)[0];
      const cos = Math.cos(angle),
        sin = Math.sin(angle);
      const t = Math.max(0, h * cos + rho * sin);
      return write(
        p[0] + t * (cos * a[0] + sin * direction[0]),
        p[1] + t * (cos * a[1] + sin * direction[1]),
        p[2] + t * (cos * a[2] + sin * direction[2]),
      );
    }
  }
}

/** Relative size below which a pivot of the quadric's QR adds no term the points support. */
const pivotTolerance = 1e-6;

/**
 * Residual sum of squares of the least squares fit of `z` by the richest model the six columns of
 * `a` (column-major, `rows` per column: 1, x, y, x^2, xy, y^2) support. Householder QR pivots the
 * plane terms first and then the quadratic terms by size, and stops at the first pivot below
 * `pivotTolerance` of the first. Overwrites `a` and `z`; NaN when even a plane is unsupported or
 * no residual is left.
 */
function heightResidual(a: Float64Array, z: Float64Array, rows: number) {
  let first = 0,
    rank = 0;
  for (let k = 0; k < 6; k++) {
    let pivot = k,
      largest = -1;
    for (let c = k; c <= (k < 3 ? k : 5); c++) {
      let sum = 0;
      for (let r = k; r < rows; r++) sum += a[c * rows + r] ** 2;
      if (sum > largest) ((largest = sum), (pivot = c));
    }
    const size = Math.sqrt(largest);
    if (k === 0) first = size;
    if (!(size > pivotTolerance * first)) break;
    if (pivot !== k)
      for (let r = 0; r < rows; r++) {
        const t = a[k * rows + r];
        a[k * rows + r] = a[pivot * rows + r];
        a[pivot * rows + r] = t;
      }
    // Householder reflection taking column k below the diagonal to zero.
    const head = a[k * rows + k];
    const alpha = head > 0 ? -size : size;
    a[k * rows + k] = head - alpha;
    const length = largest - head * head + (head - alpha) ** 2;
    const reflect = (column: Float64Array, offset: number) => {
      let projection = 0;
      for (let r = k; r < rows; r++) projection += a[k * rows + r] * column[offset + r];
      const f = (2 * projection) / length;
      for (let r = k; r < rows; r++) column[offset + r] -= f * a[k * rows + r];
    };
    for (let c = k + 1; c < 6; c++) reflect(a, c * rows);
    reflect(z, 0);
    rank = k + 1;
  }
  if (rank < 3 || rows <= rank) return NaN;
  let squared = 0;
  for (let r = rank; r < rows; r++) squared += z[r] * z[r];
  return squared;
}

const maximumSamples = 2000;

/** Rings spanning about 0.4 mm at an edge length of `step`, so noise is read at one real scale. */
export const noiseRings = (step: number) => Math.min(24, Math.max(4, Math.round(0.4 / step)));

/**
 * Surface roughness at the scale of `rings` rings: the median over sampled vertices of the RMS
 * residual of a quadric height field fitted to each vertex's neighbourhood, so curvature is
 * absorbed and ripple and noise remain. A neighbourhood too narrow for the quadric drops the terms
 * it cannot support, down to a plane.
 */
export function estimateNoise(
  mesh: RefineMesh,
  topology: RefineTopology,
  vertices?: Uint32Array,
  rings = 6,
): number {
  const eligible = vertices ? vertices.length : mesh.weldedCount;
  const samples = Math.min(eligible, maximumSamples);
  const fitted = vertices ? null : noiseSamples(mesh, topology, samples, rings, pivotTolerance);
  if (fitted) return medianInPlace(fitted);
  const stride = eligible / Math.max(samples, 1);
  const { position, weldedCount } = mesh;
  const { neighbourStart, neighbours } = topology;
  // Neighbourhoods can overlap heavily. A normal depends only on this
  // immutable input and uses the same float32 rounding in every sample.
  const reuse =
    weldedCount <= samples * (3 * rings * (rings + 1) + 1) && weldedCount * 13 <= 32 * 1024 * 1024;
  const normals = new Float32Array(reuse ? weldedCount * 3 : 0);
  const known = new Uint8Array(reuse ? weldedCount : 0);
  const residuals = new Float64Array(samples);
  const stamp = new Uint32Array(weldedCount);
  let gathered = new Uint32Array(256);
  const normal = new Float32Array(3),
    cross = new Float64Array(3);
  let design = new Float64Array(256 * 6),
    heights = new Float64Array(256);
  let used = 0;
  for (let s = 0; s < samples; s++) {
    const i = Math.floor(s * stride);
    const seed = vertices ? vertices[i] : i;
    const mark = s + 1;
    stamp[seed] = mark;
    gathered[0] = seed;
    let count = 1,
      ringStart = 0;
    for (let ring = 0; ring < rings; ring++) {
      const ringEnd = count;
      for (let g = ringStart; g < ringEnd; g++) {
        const v = gathered[g];
        for (let j = neighbourStart[v]; j < neighbourStart[v + 1]; j++) {
          const w = neighbours[j];
          if (stamp[w] === mark) continue;
          stamp[w] = mark;
          if (count === gathered.length) {
            const grown = new Uint32Array(count * 2);
            grown.set(gathered);
            gathered = grown;
          }
          gathered[count++] = w;
        }
      }
      ringStart = ringEnd;
    }
    // A plane needs more than three points to leave a residual; rank is checked by the QR.
    if (count <= 3) continue;
    let nx = 0,
      ny = 0,
      nz = 0,
      cx = 0,
      cy = 0,
      cz = 0;
    for (let g = 0; g < count; g++) {
      const v = gathered[g];
      if (reuse && known[v]) {
        nx += normals[v * 3];
        ny += normals[v * 3 + 1];
        nz += normals[v * 3 + 2];
      } else {
        vertexNormal(mesh, topology, v, normal, cross);
        nx += normal[0];
        ny += normal[1];
        nz += normal[2];
        if (reuse) {
          known[v] = 1;
          normals[v * 3] = normal[0];
          normals[v * 3 + 1] = normal[1];
          normals[v * 3 + 2] = normal[2];
        }
      }
      cx += position[v * 3];
      cy += position[v * 3 + 1];
      cz += position[v * 3 + 2];
    }
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-9) continue;
    const n: Vec3 = [nx / length, ny / length, nz / length];
    const [u, w] = perpendiculars(n);
    cx /= count;
    cy /= count;
    cz /= count;
    let spread = 0;
    for (let g = 0; g < count; g++) {
      const v = gathered[g] * 3;
      spread += (position[v] - cx) ** 2 + (position[v + 1] - cy) ** 2 + (position[v + 2] - cz) ** 2;
    }
    // Local coordinates are scaled to unit RMS radius so the pivots compare like with like.
    const scale = Math.sqrt(spread / count) || 1;
    if (design.length < count * 6) {
      design = new Float64Array(count * 12);
      heights = new Float64Array(count * 2);
    }
    for (let g = 0; g < count; g++) {
      const v = gathered[g] * 3;
      const dx = position[v] - cx,
        dy = position[v + 1] - cy,
        dz = position[v + 2] - cz;
      const x = (dx * u[0] + dy * u[1] + dz * u[2]) / scale;
      const y = (dx * w[0] + dy * w[1] + dz * w[2]) / scale;
      design[g] = 1;
      design[count + g] = x;
      design[2 * count + g] = y;
      design[3 * count + g] = x * x;
      design[4 * count + g] = x * y;
      design[5 * count + g] = y * y;
      heights[g] = (dx * n[0] + dy * n[1] + dz * n[2]) / scale;
    }
    const squared = heightResidual(design, heights, count);
    if (!Number.isFinite(squared)) continue;
    residuals[used++] = Math.sqrt(squared / count) * scale;
  }
  return medianInPlace(residuals.subarray(0, used));
}

/** Unit normal of `shape` where the point projects, on the side `shapeDistance` counts positive. */
export function shapeNormal(
  shape: Shape,
  x: number,
  y: number,
  z: number,
  out: Float64Array,
): void {
  normalAt(shape, x, y, z, out, 1e-5);
}

/** The two callers differentiate at different scales. Subtract twice the step from the
 * forward sample to retain the exact rounding of the original central difference. */
function normalAt(shape: Shape, x: number, y: number, z: number, out: Float64Array, h: number) {
  const a = x + h,
    b = y + h,
    c = z + h;
  // A round surface needs six distances in the same frame. Share the
  // unperturbed coordinates, but add each offset before subtracting the origin.
  if (shape.kind === 'sphere') {
    const p = shape.center;
    const dx = x - p[0],
      dy = y - p[1],
      dz = z - p[2];
    const sign = Math.sign(shape.radius),
      radius = Math.abs(shape.radius);
    const distance = (x: number, y: number, z: number) => sign * (Math.hypot(x, y, z) - radius);
    out[0] = distance(a - p[0], dy, dz) - distance(a - 2 * h - p[0], dy, dz);
    out[1] = distance(dx, b - p[1], dz) - distance(dx, b - 2 * h - p[1], dz);
    out[2] = distance(dx, dy, c - p[2]) - distance(dx, dy, c - 2 * h - p[2]);
  } else if (shape.kind === 'cylinder') {
    const p = shape.point,
      axis = shape.axis;
    const dx = x - p[0],
      dy = y - p[1],
      dz = z - p[2];
    const sign = Math.sign(shape.radius),
      radius = Math.abs(shape.radius);
    const distance = (x: number, y: number, z: number) =>
      sign * (cylinderRadius(x, y, z, axis) - radius);
    out[0] = distance(a - p[0], dy, dz) - distance(a - 2 * h - p[0], dy, dz);
    out[1] = distance(dx, b - p[1], dz) - distance(dx, b - 2 * h - p[1], dz);
    out[2] = distance(dx, dy, c - p[2]) - distance(dx, dy, c - 2 * h - p[2]);
  } else {
    out[0] = shapeDistance(shape, a, y, z) - shapeDistance(shape, a - 2 * h, y, z);
    out[1] = shapeDistance(shape, x, b, z) - shapeDistance(shape, x, b - 2 * h, z);
    out[2] = shapeDistance(shape, x, y, c) - shapeDistance(shape, x, y, c - 2 * h);
  }
  const length = Math.hypot(out[0], out[1], out[2]);
  if (length > 0) for (let k = 0; k < 3; k++) out[k] /= length;
  return length;
}
