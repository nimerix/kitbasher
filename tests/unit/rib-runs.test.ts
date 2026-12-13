import { BufferGeometry, Float32BufferAttribute } from 'three';
import { describe, expect, it } from 'vitest';
import { ribRuns } from '../../src/core/reconstruct/rib-runs';
import { type Signal } from '../../src/core/reconstruct/rib-path';
import { scanOf } from '../../src/core/reconstruct/scan';
import { modelOf } from '../helpers/refine';

/** Two visible arcs sharing the same pitch and direction. The strip
 * between them is weak but connected, as on a partial scan of a crossing.
 * A single phase field reaches both sides. */
function beside(length: number, height = 0.021) {
  const patch: Signal[] = [],
    positions: number[] = [],
    faces: number[] = [];
  const width = 21;
  for (const side of [false, true]) {
    const n = side ? length : 82;
    const start = patch.length;
    for (let j = 0; j <= n; j++) {
      const row = start + j * width;
      const x = (j - n / 2) * 0.061;
      // This origin and pitch put the first normalized sample just below -1.
      const angle = (2 * Math.PI * x) / 0.324 + 32.12;
      const r = (side ? 0.53 : 0.55) + (side ? height : 0.021) * Math.cos(angle);
      for (let k = 0; k < width; k++) {
        const a = 2.32 * (k / (width - 1) - 0.5);
        const v = row + k;
        const weight = k > 1 && k < width - 2 ? 4 : 0.4;
        positions.push(x, (side ? 1.15 : 0) + r * Math.sin(a), r * Math.cos(a));
        patch.push({
          v,
          angle,
          weight,
          direction: [1, 0, 0],
          normal: [0, Math.sin(a), Math.cos(a)],
        });
        if (j < n && k < width - 1)
          faces.push(v, v + width, v + 1, v + 1, v + width, v + width + 1);
      }
      if (side && j < n) {
        const i = ((82 - n) / 2 + j + 1) * width - 1;
        faces.push(i, i + width, row, row, i + width, row + width);
      }
    }
  }
  const g = new BufferGeometry().setIndex(faces);
  g.setAttribute('position', new Float32BufferAttribute(positions, 3));
  const model = modelOf(g);
  const scan = scanOf(model.mesh, model.topology, model.step, () => {});
  for (const x of patch) x.v = model.mesh.weldOf[x.v];
  return ribRuns(scan, patch);
}

describe('touching runs of ribs', () => {
  it.each([32, 56, 82])('resolves the second run with %i rows exposed', (n) => {
    const runs = beside(n);
    expect(runs).toHaveLength(2);
    for (const [i, { fit }] of runs.entries()) {
      expect(fit.radius).toBeCloseTo(i ? 0.53 : 0.55, 4);
      expect(fit.path[1]).toBeCloseTo(i ? 1.15 : 0, 4);
      expect(fit.amp).toBeCloseTo(0.021, 4);
    }
  });

  it('rejects a short neighboring pattern of incompatible depth', () => {
    const runs = beside(40, 0.035);
    expect(runs).toHaveLength(1);
    expect(runs[0].fit.radius).toBeCloseTo(0.55, 4);
  });
});
