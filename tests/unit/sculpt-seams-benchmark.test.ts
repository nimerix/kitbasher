import { createHash } from 'node:crypto';
import { Matrix4, PlaneGeometry, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { SculptMesh } from '../../src/core/sculpt-mesh';

const runs = Number(process.env.KITBASHER_SCULPT_SEAM_RUNS ?? 0);

// As on an imported STL, neighboring faces share positions but have
// separate corners. Start with different protection on each side.
it.skipIf(!runs)(
  'times wide mask and draw strokes across unindexed seams',
  () => {
    const side = 256;
    const source = new PlaneGeometry(100, 100, side, side).toNonIndexed();
    const mask = Float32Array.from(
      { length: source.attributes.position.count },
      (_, i) => (i % 7) / 16,
    );
    const times: Record<string, number[]> = {};
    let digest: string | undefined;
    for (let run = 0; run <= runs; run++) {
      const draft = new SculptMesh(source, new Matrix4(), mask);
      draft.prepare();
      for (const brush of ['mask', 'draw'] as const) {
        const job = draft.dabWork({
          brush,
          point: new Vector3(),
          normal: new Vector3(0, 0, 1),
          face: side * side + side,
          radius: 80,
          strength: 0.2,
          detail: 0,
          minEdge: 0.04,
          falloff: 'soft',
        });
        const start = performance.now();
        let longest = 0;
        for (;;) {
          const slice = performance.now();
          let result;
          do {
            result = job.next();
          } while (!result.done && performance.now() < slice + 6);
          longest = Math.max(longest, performance.now() - slice);
          if (result.done) {
            const elapsed = performance.now() - start;
            expect(result.value).toBe(true);
            if (run) {
              (times[brush] ??= []).push(elapsed);
              (times[brush + 'LongestSlice'] ??= []).push(longest);
            }
            break;
          }
        }
      }
      const changed = draft.finish()!;
      const hash = createHash('sha256').update(draft.getMask());
      for (const key of ['position', 'normal']) {
        const values = changed.getAttribute(key).array;
        hash.update(new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
      }
      const value = hash.digest('hex');
      if (digest) expect(value).toBe(digest);
      digest = value;
      changed.dispose();
      draft.geometry.dispose();
    }
    console.log(JSON.stringify({ triangles: source.attributes.position.count / 3, times, digest }));
    source.dispose();
  },
  120_000,
);
