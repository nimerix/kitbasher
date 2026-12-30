import type { EdgeInput } from './refine-edge';

// Keep room for the map itself within the worker's 2 MiB allowance.
const maxEntries = 1024;
const maxCharacters = 256 * 1024;
const maxPoints = 128;

// Detect emits plain records. Extra settings, including future ones, must
// go through the solver until they are explicitly included in the key.
function plain(value: object, fields: number) {
  return (
    !!value &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Reflect.ownKeys(value).length === fields
  );
}

// Finite numbers round-trip through decimal strings except for negative zero.
const signed = (value: number) => (Object.is(value, -0) ? '-0' : value);

function guideKey(input: EdgeInput) {
  if (!plain(input, 5)) return;
  const { segments, closed, joints, width, strength } = input;
  if (
    !Array.isArray(segments) ||
    segments.length !== 1 ||
    !plain(segments[0], 2) ||
    typeof closed !== 'boolean' ||
    !Array.isArray(joints) ||
    joints.length !== Number(closed) ||
    (closed && joints[0] !== 'smooth' && joints[0] !== 'sharp') ||
    (width !== null && (!Number.isFinite(width) || width <= 0)) ||
    !Number.isFinite(strength) ||
    strength < 0 ||
    strength > 1
  )
    return;

  const { kind, points } = segments[0];
  if (
    (kind !== 'line' && kind !== 'arc' && kind !== 'spline') ||
    (closed && kind !== 'arc') ||
    !Array.isArray(points) ||
    points.length > maxPoints ||
    points.length < (kind === 'arc' ? 3 : 2)
  )
    return;
  const key = [kind, closed ? joints[0] : 'open', width ?? 'auto', signed(strength)];
  for (const point of points) {
    if (
      !plain(point, 2) ||
      !Number.isSafeInteger(point.triangle) ||
      point.triangle < 0 ||
      !Array.isArray(point.position) ||
      point.position.length !== 3
    )
      return;
    key.push(signed(point.triangle));
    for (const coordinate of point.position) {
      if (!Number.isFinite(coordinate)) return;
      key.push(signed(coordinate));
    }
  }
  return key.join(',');
}

/** Pass/fail decisions for one immutable worker scan. No guides or solves are retained. */
export class EdgeChecks {
  private readonly decisions = new Map<string, boolean>();
  private characters = 0;

  check(input: EdgeInput, solve: () => boolean): boolean {
    const key = guideKey(input);
    if (key === undefined) return solve();
    const known = this.decisions.get(key);
    if (known !== undefined) return known;
    const result = solve();
    if (this.decisions.size < maxEntries && this.characters + key.length <= maxCharacters) {
      this.decisions.set(key, result);
      this.characters += key.length;
    }
    return result;
  }
}
