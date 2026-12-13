import { BufferGeometry, Float32BufferAttribute } from 'three';

/** A spherical recess, filleted into an annular shelf, with an uneven scanner
 * step across one side. Coordinates are known before adding the fillet. */
export const bowlRadius = 1.35;
export const shelf = -0.19;
export const mouth = Math.sqrt(bowlRadius ** 2 - shelf ** 2);

const theta = Math.acos(0.31 / bowlRadius);
const bevel = (0.31 + shelf) / (1 - Math.cos(theta));
const end = (bowlRadius + bevel) * Math.sin(theta);
export const foot = end + 6 * 0.052;
export const flareWidth = 0.352,
  flareHeight = 0.784;

export const samples = 152;
export function bowl(tilt = 0, shoulder = false) {
  const rows: number[][] = [];
  for (let j = 1; j <= 30; j++) {
    const t = (j * theta) / 30;
    rows.push([bowlRadius * Math.sin(t), -bowlRadius * Math.cos(t)]);
  }
  for (let j = 1; j <= 5; j++) {
    const t = theta * (1 - j / 5);
    rows.push([end - bevel * Math.sin(t), shelf - bevel * (1 - Math.cos(t))]);
  }
  for (let j = 1; j <= 6; j++) rows.push([end + j * 0.052, shelf]);
  if (tilt) {
    for (let j = 1; j <= 16; j++)
      rows.push([foot + (flareWidth * j) / 16, shelf + (flareHeight * j) / 16]);
    for (let j = 1; j <= 11; j++) rows.push([foot + flareWidth + j * 0.061, shelf + flareHeight]);
    if (shoulder)
      for (let j = 1; j <= 7; j++)
        rows.push([foot + flareWidth + 11 * 0.061 + j * 0.057, shelf + flareHeight - j * 0.022]);
  } else for (let j = 1; j <= 8; j++) rows.push([foot + j * 0.043, shelf + j * 0.036]);
  const points = [0, -bowlRadius, 0],
    indices: number[] = [];
  for (let [j, [r, h]] of rows.entries()) {
    for (let i = 0; i < samples; i++) {
      const a = (i * 2 * Math.PI) / samples;
      const seam = 0.056 * Math.exp(-((Math.sin(a) / 0.104) ** 2)) * (Math.cos(a) > 0.1 ? 1 : 0);
      const ripple = 0.013 * Math.sin(7 * a + 0.12 * j) + 0.006 * Math.cos(5 * a - 1.5 * j);
      const bias = (seam + ripple) * Math.min(1, r / 0.42);
      const t = Math.min(1, Math.max(0, (r - foot) / flareWidth));
      const slope = tilt * Math.cos(a);
      const edge = Math.max(foot + flareWidth, r);
      const projected = edge / Math.hypot(1, slope);
      const radius = r + t * (projected - edge) + (bias * r) / bowlRadius;
      points.push(radius * Math.cos(a), h + t * slope * projected + bias, radius * Math.sin(a));
      const v = 1 + j * samples + i,
        u = 1 + j * samples + ((i + 1) % samples);
      if (!j) indices.push(0, u, v);
      else indices.push(v - samples, u - samples, u, v - samples, u, v);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(points, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}
