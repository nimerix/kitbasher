import { curveBoxes, fitCurve, type EdgeCurve } from './refine-curve';
import type { RefineProposal } from './refine-detect';
import type { EdgeInput } from './refine-edge';
import type { RefineMesh } from './refine-mesh';
import { RegionOverlap, repeatedRegionShare } from './refine-overlap';
import type { RefineFeature } from './store';

// A repeat follows at least 80% of the guide within 0.15 mm.
const repeatedEdge = 0.15,
  repeatedEdgeShare = 0.8;
const repeatStep = 0.2,
  repeatSamples = 5;
type Line = Pick<EdgeCurve, 'points' | 'closed'>;
type Index = ReturnType<typeof curveBoxes>;

/**
 * Compare the proposals of one Detect reply or one replay at the released handle position.
 * Nothing here survives the comparison. In particular, a later edit must resample its guide.
 */
export class DetectionMatches {
  private readonly regions: RegionOverlap;
  private readonly guides = new Map<EdgeInput['segments'], Line>();
  private readonly indices = new WeakMap<Line, Index>();
  private readonly settings = new Map<RefineProposal, string>();
  // Bound the extra storage even on long scans with many edited guides.
  private sampleBytes = 2 * 1024 * 1024;
  private characters = 1024 * 1024;

  constructor(
    mesh: RefineMesh,
    private readonly solvable: (input: EdgeInput) => boolean,
  ) {
    this.regions = new RegionOverlap(mesh);
  }

  private line(input: EdgeInput) {
    const hit = this.guides.get(input.segments);
    if (hit) return hit;
    const points = drawnSamples(input);
    const line = { points, closed: false };
    if (points.byteLength <= this.sampleBytes) {
      this.guides.set(input.segments, line);
      this.sampleBytes -= points.byteLength;
    }
    return line;
  }

  /** A repeat must cover a single retained feature. Never pool the area of several regions. */
  repeatsKept(proposal: RefineProposal, kept: RefineFeature[]) {
    if (!kept.length) return false;
    if (proposal.type === 'region')
      return kept.some(
        (f) =>
          f.feature.type === 'region' &&
          this.regions.share(proposal.input.triangles, f.feature.input.triangles) >
            repeatedRegionShare,
      );
    const { points } = this.line(proposal.input);
    return kept.some((f) => {
      if (
        f.feature.type === 'edge' &&
        this.solvable(f.feature.input) &&
        this.mostlyNear(points, this.line(f.feature.input))
      )
        return true;
      // The solved curve also counts once an edge has been applied to the surface.
      return f.state === 'accepted' && !!f.curve && this.mostlyNear(points, f.curve);
    });
  }

  private mostlyNear(samples: Float64Array, line: Line) {
    // Short guides cost less to scan directly.
    let index = this.indices.get(line);
    if (!index && line.points.length > 32 * 3) {
      index = curveBoxes(line);
      if (index.boxes.byteLength <= this.sampleBytes) {
        this.indices.set(line, index);
        this.sampleBytes -= index.boxes.byteLength;
      }
    }
    const count = samples.length / 3,
      required = count * repeatedEdgeShare;
    let near = 0;
    for (let i = 0; i < count; i++) {
      if (nearCurve(line, samples[3 * i], samples[3 * i + 1], samples[3 * i + 2], index)) {
        if (++near >= required) return true;
      } else if (near + count - i - 1 < required) return false;
    }
    return near >= required;
  }

  private key(proposal: RefineProposal) {
    const hit = this.settings.get(proposal);
    if (hit !== undefined) return hit;
    // Preserve key order. Triangle IDs are compared directly, outside this string.
    const key = JSON.stringify(
      proposal.type === 'region'
        ? { ...proposal, input: { ...proposal.input, triangles: null } }
        : proposal,
    );
    if (key.length <= this.characters) {
      this.settings.set(proposal, key);
      this.characters -= key.length;
    }
    return key;
  }

  identical(old: RefineProposal, next: RefineProposal) {
    if (old.type !== next.type) return false;
    if (old.type === 'region' && next.type === 'region') {
      const a = old.input.triangles,
        b = next.input.triangles;
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    }
    return this.key(old) === this.key(next);
  }

  /** Both must cover each other. A fragment cannot inherit the selection. */
  private sameDetection(old: RefineProposal, next: RefineProposal) {
    if (old.type === 'region' || next.type === 'region')
      return (
        old.type === 'region' &&
        next.type === 'region' &&
        this.regions.share(next.input.triangles, old.input.triangles) > repeatedRegionShare &&
        this.regions.share(old.input.triangles, next.input.triangles) > repeatedRegionShare
      );
    if (!this.solvable(old.input) || !this.solvable(next.input)) return false;
    const a = this.line(old.input),
      b = this.line(next.input);
    return this.mostlyNear(b.points, a) && this.mostlyNear(a.points, b);
  }

  /** Give identical proposals first choice, then nearby matches, taking each successor once. */
  counterparts(replaced: RefineFeature[], found: RefineFeature[]) {
    const taken = new Set<string>();
    const heir = new Map<string, RefineFeature>();
    for (const match of ['identical', 'sameDetection'] as const)
      for (const old of replaced) {
        if (heir.has(old.id)) continue;
        const next = found.find((f) => !taken.has(f.id) && this[match](old.feature, f.feature));
        if (!next) continue;
        taken.add(next.id);
        heir.set(old.id, next);
      }
    return heir;
  }
}

/** Sample the whole guide by distance, including disconnected segments without bridging them. */
function drawnSamples(input: EdgeInput) {
  const lines = input.segments.map(
    ({ kind, points }) =>
      fitCurve(
        kind,
        points.flatMap((p) => p.position),
        points.length,
        repeatStep / 4,
      ).points,
  );
  let length = 0,
    spans = 0;
  for (const line of lines)
    for (let i = 3; i < line.length; i += 3) {
      length += spanLength(line, i);
      spans++;
    }
  if (!spans)
    return Float64Array.from(input.segments.flatMap((s) => s.points.flatMap((p) => p.position)));
  const count = Math.max(repeatSamples, Math.ceil(length / repeatStep) + 1);
  const samples = new Float64Array(3 * count);
  let start = 0,
    index = 0;
  for (const line of lines)
    for (let i = 3; i < line.length; i += 3) {
      const span = spanLength(line, i);
      const end = start + span;
      spans--;
      while (index < count) {
        const s = (index * length) / (count - 1);
        if (spans && end < s) break;
        const t = span > 0 ? Math.min(1, Math.max(0, (s - start) / span)) : 0;
        for (let k = 0; k < 3; k++) {
          const a = line[i - 3 + k];
          samples[3 * index + k] = a + t * (line[i + k] - a);
        }
        index++;
      }
      start = end;
    }
  return samples;
}

function spanLength(p: Float64Array, i: number) {
  return Math.hypot(p[i] - p[i - 3], p[i + 1] - p[i - 2], p[i + 2] - p[i - 1]);
}

/** Any qualifying span suffices, including the closing span of an accepted curve. */
function nearCurve(line: Line, x: number, y: number, z: number, index?: Index, node = 1): boolean {
  const { points, closed } = line;
  if (points.length === 3)
    return Math.hypot(x - points[0], y - points[1], z - points[2]) <= repeatedEdge;
  let start = 0,
    end = closed ? points.length : points.length - 3;
  if (index) {
    const { boxes, leaves, width, maxStep } = index;
    const i = node * 6;
    // Each box contains the span starts. Bound (point - start) - t * step
    // in that order, even when adding a step to a large coordinate rounds.
    if (
      boxes[i] - x - maxStep > repeatedEdge ||
      x - boxes[i + 3] - maxStep > repeatedEdge ||
      boxes[i + 1] - y - maxStep > repeatedEdge ||
      y - boxes[i + 4] - maxStep > repeatedEdge ||
      boxes[i + 2] - z - maxStep > repeatedEdge ||
      z - boxes[i + 5] - maxStep > repeatedEdge
    )
      return false;
    if (node < leaves)
      return (
        nearCurve(line, x, y, z, index, 2 * node) || nearCurve(line, x, y, z, index, 2 * node + 1)
      );
    start = (node - leaves) * width * 3;
    end = Math.min(end, start + width * 3);
  }
  for (let a = start; a < end; a += 3) {
    const b = a + 3 === points.length ? 0 : a + 3;
    const dx = points[b] - points[a],
      dy = points[b + 1] - points[a + 1],
      dz = points[b + 2] - points[a + 2];
    const qx = x - points[a],
      qy = y - points[a + 1],
      qz = z - points[a + 2];
    const length = dx * dx + dy * dy + dz * dz;
    const t = length > 0 ? Math.max(0, Math.min(1, (qx * dx + qy * dy + qz * dz) / length)) : 0;
    if (Math.hypot(qx - t * dx, qy - t * dy, qz - t * dz) <= repeatedEdge) return true;
  }
  return false;
}
