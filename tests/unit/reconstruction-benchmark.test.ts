import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { cleanSurface } from '../../src/core/refine-clean';
import {
  cleanDefaults,
  hardSurfaceDefaults,
  reconstructionDefaults,
  type CleanSettings,
} from '../../src/core/refine-clean-settings';
import { cutSphere } from '../helpers/cut-sphere';
import { modelOf } from '../helpers/refine';
import { rippledSphere, rivetedPlate, scannedTube, softStep } from '../helpers/soft-edges';

const runs = Number(process.env.KITBASHER_RECONSTRUCTION_RUNS ?? 0);
const largeRuns = Number(process.env.KITBASHER_LARGE_CLEAN_RUNS ?? 0);
const cleanRuns = Number(process.env.KITBASHER_CLEAN_RUNS ?? 0);

it.skipIf(!runs)(
  'measures full reconstruction of seeded scans and checks repeatability',
  () => {
    const options = { step: 0.055 };
    for (const [kind, geometry] of [
      ['plate', rivetedPlate(options).geometry],
      ['sphere', rippledSphere(3, options)],
      ['tube', scannedTube(false, options).geometry],
    ] as const) {
      benchmark(kind, geometry, { ...cleanDefaults, reconstruction: reconstructionDefaults }, runs);
    }
  },
  600000,
);

it.skipIf(!cleanRuns)(
  'measures Clean, Hard surface, Depth and Square on seeded scans',
  () => {
    const options = { step: 0.035 };
    for (const [name, settings] of [
      ['normal', cleanDefaults],
      ['hard', hardSurfaceDefaults],
      ['depth', { ...cleanDefaults, smooth: 0, sharpen: 0, depth: 1 }],
    ] as const) {
      benchmark('plate-' + name, rivetedPlate(options).geometry, settings, cleanRuns);
      benchmark('sphere-' + name, rippledSphere(3, options), settings, cleanRuns);
    }
    benchmark(
      'step-square',
      softStep(0.3, { ...options, ripple: 0, noise: 0.002 }),
      { ...cleanDefaults, sharpen: 0, square: 1, size: 0.6 },
      cleanRuns,
    );
  },
  600000,
);

it.skipIf(!largeRuns)(
  'measures whole-surface filtering on the 3M-triangle Refine scan',
  () => {
    benchmark('scan-clean', cutSphere(), cleanDefaults, largeRuns);
    benchmark('scan-hard', cutSphere(), hardSurfaceDefaults, largeRuns);
  },
  1800000,
);

function benchmark(
  kind: string,
  geometry: Parameters<typeof modelOf>[0],
  settings: CleanSettings,
  runs: number,
) {
  const { mesh, topology, noise, step } = modelOf(geometry);
  const samples: number[] = [];
  let digest: string | undefined;
  for (let run = 0; run <= runs; run++) {
    const start = performance.now();
    const result = cleanSurface(mesh, topology, noise, step, {
      ...settings,
      triangles: null,
    });
    samples.push(performance.now() - start);
    const hash = createHash('sha256');
    if (settings.square) {
      expect(result.squared).toBeGreaterThan(0);
      hash.update(result.mesh!.crease);
    }
    for (const array of [
      result.moved,
      result.position,
      result.triangles,
      result.corners,
      result.split,
      result.mesh?.position,
      result.mesh?.corners,
      result.creases,
      result.fits,
      result.specks?.triangles,
    ]) {
      if (array) hash.update(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
    }
    const current = hash.digest('hex');
    if (digest) expect(current).toBe(digest);
    digest = current;
  }
  const sorted = samples.slice(1).sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      kind,
      triangles: mesh.triangleCount,
      first: samples[0],
      median: sorted[runs >> 1],
      p95: sorted[Math.ceil(runs * 0.95) - 1],
      digest,
      samples,
    }),
  );
  geometry.dispose();
}
