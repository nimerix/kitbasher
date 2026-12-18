import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { importModels } from '../../src/core/files';
import { binaryGeometry, triangleCount } from '../../src/core/geometry';

const runs = Number(process.env.KITBASHER_IMPORT_RUNS ?? 0);

function obj(attributes: boolean) {
  const width = 401;
  const lines: string[] = [];
  for (let i = 0; i < width * 301; i++) {
    const x = i % width;
    const y = Math.floor(i / width);
    lines.push(`v ${x}.125 ${y}.25 ${(i % 73) - 36}.5${attributes ? ' 0.25 0.5 0.75' : ''}\n`);
    if (attributes) lines.push('vn 0.6 0 0.8\n');
  }
  const vertex = (i: number) => (attributes ? `${i}//${i}` : String(i));
  for (let i = 1; i <= width * 300; i++) {
    if (i % width === 0) continue;
    const a = vertex(i);
    const b = vertex(i + 1);
    const c = vertex(i + width);
    const d = vertex(i + width + 1);
    lines.push(`f ${a} ${b} ${c}\nf ${b} ${d} ${c}\n`);
  }
  return new File([lines.join('')], attributes ? 'colors.obj' : 'grid.obj');
}

function groups() {
  const vertices = 'v 0 0 0\nv 1 0 0\nv 0 1 0\n';
  const objects = Array.from({ length: 1500 }, (_, i) => `o Piece ${i}\nf 1 2 3\n`);
  return new File([vertices, ...objects], 'objects.obj');
}

function ascii() {
  const lines = ['solid sheet\n'];
  for (let i = 0; i < 100000; i++)
    lines.push(
      `facet normal 0.0 0.0 1.0\n  outer loop\n    vertex ${i}.25 0.0 -0.033\n    vertex ${i}.75 0.0 -0.033\n    vertex ${i}.25 1.0 -0.033\n  endloop\nendfacet\n`,
    );
  lines.push('endsolid sheet');
  return new File([lines.join('')], 'ascii.stl');
}

function binary(collapsed: boolean) {
  const count = 1000000;
  const view = new DataView(new ArrayBuffer(84 + count * 50));
  view.setUint32(80, count, true);
  for (let i = 0; i < count; i++) {
    const start = 84 + i * 50;
    view.setFloat32(start + 8, 1, true);
    view.setFloat32(start + 12, i, true);
    view.setFloat32(start + 24, collapsed && i % 1000 === 0 ? i : i + 0.5, true);
    view.setFloat32(start + 36, i, true);
    view.setFloat32(start + 40, 1, true);
  }
  return new File([view.buffer], collapsed ? 'collapsed.stl' : 'binary.stl');
}

it.skipIf(!runs)(
  'times large file imports and fingerprints every output attribute',
  async () => {
    for (const [make, triangles] of [
      [() => obj(false), 240000],
      [() => obj(true), 240000],
      [groups, 1500],
      [ascii, 100000],
      [() => binary(false), 1000000],
      [() => binary(true), 999000],
    ] as const) {
      const file = make();
      const samples: number[] = [];
      let digest: string | undefined;
      for (let i = 0; i <= runs; i++) {
        const start = performance.now();
        const parts = await importModels([file], { units: 'mm', up: 'z', center: true });
        samples.push(performance.now() - start);
        expect(parts.reduce((n, part) => n + triangleCount(part.geometry), 0)).toBe(triangles);
        const hash = createHash('sha256');
        for (const part of parts) {
          for (const array of Object.values(binaryGeometry(part.geometry)))
            if (array) hash.update(array);
          part.geometry.dispose();
        }
        const result = hash.digest('hex');
        if (digest) expect(result).toBe(digest);
        digest = result;
      }
      const sorted = samples.slice(1).sort((a, b) => a - b);
      console.log(
        JSON.stringify({
          file: file.name,
          bytes: file.size,
          digest,
          first: samples[0],
          median: sorted[runs >> 1],
          p95: sorted[Math.ceil(runs * 0.95) - 1],
          samples,
        }),
      );
    }
  },
  120000,
);
