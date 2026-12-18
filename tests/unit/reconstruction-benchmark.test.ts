import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { cleanSurface } from '../../src/core/refine-clean';
import { cleanDefaults, reconstructionDefaults } from '../../src/core/refine-clean-settings';
import { modelOf } from '../helpers/refine';
import { rippledSphere, rivetedPlate, scannedTube } from '../helpers/soft-edges';

const runs = Number(process.env.KITBASHER_RECONSTRUCTION_RUNS ?? 0);

it.skipIf(!runs)(
  'measures full reconstruction of seeded scans and checks repeatability',
  () => {
    const options = { step: 0.055 };
    for (const [kind, geometry] of [
      ['plate', rivetedPlate(options).geometry],
      ['sphere', rippledSphere(3, options)],
      ['tube', scannedTube(false, options).geometry],
    ] as const) {
      const { mesh, topology, noise, step } = modelOf(geometry);
      const samples: number[] = [];
      let digest: string | undefined;
      for (let run = 0; run <= runs; run++) {
        const start = performance.now();
        const result = cleanSurface(mesh, topology, noise, step, {
          ...cleanDefaults,
          reconstruction: reconstructionDefaults,
          triangles: null,
        });
        samples.push(performance.now() - start);
        const hash = createHash('sha256');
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
  },
  600000,
);
