import { describe, expect, it } from 'vitest';
import { fitBend, solveFit } from '../../src/core/reconstruct/quadratic';

describe('Ribbing tangent fit', () => {
  it('matches the general quadratic fit with unit weights in sampling order', () => {
    const x = Array.from({ length: 220 }, (_, i) => Math.sin(i * 1.4) * 4);
    const y = x.map((u, i) => Math.cos(i * 0.44) + u * 0.38);
    const z = y.map((v, i) => Math.sin(x[i] * 1.25 + v) + v * v * 0.004);
    const rows = x.map((u, i) => [1, u, y[i], u * u, u * y[i], y[i] * y[i]]);
    const fit = fitBend(x, y, z);
    expect(fit).not.toBeNull();
    expect(Array.from(fit!)).toEqual(
      solveFit(
        rows,
        z,
        z.map(() => 1),
      ),
    );
  });

  it('skips a singular patch', () => {
    const line = Array.from({ length: 128 }, (_, i) => i - 64);
    expect(
      fitBend(
        line,
        line.map(() => 0),
        line,
      ),
    ).toBeNull();
  });
});
