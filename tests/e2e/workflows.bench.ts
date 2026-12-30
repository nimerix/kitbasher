import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { strToU8, zipSync } from 'fflate';
import { SphereGeometry, type Mesh } from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { softBox } from '../helpers/soft-edges';
import { lightingScene } from './helpers/lighting';
import type { BinarySceneHeader, Part, SceneDocument, Vec3 } from '../../src/core/types';
import type { InspectionResult } from '../../src/core/inspection-types';
import type { RefineProposal } from '../../src/core/refine-detect';

function report(samples: Record<string, number[]>) {
  const percentiles = Object.fromEntries(
    Object.entries(samples).map(([name, times]) => {
      const sorted = [...times].sort((a, b) => a - b);
      return [
        name,
        {
          median: sorted[Math.floor(times.length / 2)],
          p95: sorted[Math.ceil(times.length * 0.95) - 1],
        },
      ];
    }),
  );
  console.log(JSON.stringify({ percentiles, samples }));
}

test('moves and selects parts through the rendered frame', async ({ page }) => {
  test.setTimeout(180_000);
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(async ({ editor, commit, gl, part }) => {
    const { BoxGeometry }: typeof import('three') = (window as any).__lightingTest.three;
    const geometry = new BoxGeometry(2, 2, 2);
    const parts = Array.from({ length: 500 }, (_, i): Part => ({
      ...editor().scene.parts[0],
      geometry,
      id: String(i),
      name: 'Copy ' + i,
      position: [(i % 25) * 3, Math.floor(i / 25) * 3, 0],
      scale: [1, 1, 1],
      quaternion: [0, 0, 0, 1],
      locked: false,
      visible: true,
    }));
    editor().setScene({ name: 'Copies', joints: [], parts });
    editor().setView({ clip: { ...editor().view.clip, enabled: false } });
    const ids = parts.map((p) => p.id);
    editor().selectParts(ids);
    await commit();
    await commit();
    const samples: Record<string, number[]> = {};
    const pixel = new Uint8Array(4);
    const measure = async (name: string, update: () => void, warmup: boolean) => {
      const start = performance.now();
      update();
      await commit();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      if (!warmup) (samples[name] ??= []).push(performance.now() - start);
    };
    for (let i = 0; i <= 21; i++) {
      const patches = parts.map((p) => ({
        id: p.id,
        patch: { position: [p.position[0], p.position[1], i + 1] as Vec3 },
      }));
      await measure('move500Frame', () => editor().transformMany(patches, i === 0), i === 0);
      if (part('499').matrixWorld.elements[14] !== i + 1)
        throw Error('Frame did not contain the move');
      await measure('selectOneFrame', () => editor().select(String(i)), i === 0);
      await measure('select500Frame', () => editor().selectParts(ids), i === 0);
    }
    return { samples, selected: document.querySelectorAll('.part-row.selected').length };
  });
  expect(result.selected).toBe(500);
  report(result.samples);
});

test('drags large selections with one hard pin through the rendered frame', async ({ page }) => {
  test.setTimeout(180_000);
  const scene = await lightingScene(page, 'sample');
  const samples = await scene.evaluate(async ({ editor, commit, gl, part, root }) => {
    const { BoxGeometry }: typeof import('three') = (window as any).__lightingTest.three;
    const geometry = new BoxGeometry(2, 2, 2);
    const samples: Record<string, number[]> = {};
    const controls = root.controls as unknown as import('three-stdlib').OrbitControls;
    for (const count of [500, 2_000]) {
      const columns = count === 500 ? 25 : 50;
      const middle = Math.floor(count / 2) + Math.floor(columns / 2);
      const parts = Array.from({ length: count }, (_, i): Part => ({
        id: String(i),
        name: 'Copy ' + i,
        geometry,
        // Keep one visible mover out of the instanced draw to verify its own render.
        color: i === middle ? '#42a5bf' : '#d98b52',
        source: 'Box',
        position: [(i % columns) * 3, Math.floor(i / columns) * 3, 0],
        quaternion: [0, 0, 0, 1],
        scale: [1, 1, 1],
        locked: false,
        visible: true,
      }));
      parts[0].pins = [
        { id: 'pin', point: [0, 0, 0], target: [0, 0, 0], kind: 'hard', priority: 50 },
      ];
      editor().setScene({ name: 'Pinned copies', parts, joints: [] });
      editor().setView({ clip: { enabled: true, overlap: 0.1 } });
      editor().selectParts(parts.map((p) => p.id));
      editor().setTool('translate');
      await commit();
      await commit();
      controls.target.fromArray(parts[middle].position);
      root.camera.position
        .set(0.2, 0.3, 1)
        .multiplyScalar(5 * columns)
        .add(controls.target);
      root.camera.lookAt(controls.target);
      controls.update();
      controls.enabled = false;
      const id = String(middle);
      await commit(id);
      const check = (z: number) => {
        const current = editor().scene.parts;
        if (
          current.length !== count ||
          current.some(
            (p, i) =>
              p.id !== parts[i].id ||
              p.position[0] !== parts[i].position[0] ||
              p.position[1] !== parts[i].position[1] ||
              p.position[2] !== (i === 0 ? 0 : z),
          ) ||
          part('0').matrixWorld.elements[14] !== 0 ||
          part(id).matrixWorld.elements[14] !== z
        )
          throw Error('The selection or its hard pin moved incorrectly');
      };
      const drag = {};
      for (let run = 0; run <= 7; run++) {
        const patches = parts.map(({ id, position: [x, y] }) => ({
          id,
          patch: { position: [x, y, run + 1] as Vec3 },
        }));
        const start = performance.now();
        const record = (metric: string) =>
          (samples['pinned' + count + metric + (run ? '' : 'First')] ??= []).push(
            performance.now() - start,
          );
        editor().transformMany(patches, run === 0, true, false, undefined, undefined, false, drag);
        record('Move');
        await commit(id);
        record('Frame');
        check(run + 1);
        if (run === 7) {
          const release = performance.now();
          editor().transformMany(patches, false, true, true, undefined, parts, false, drag);
          await commit(id);
          samples['pinned' + count + 'Release'] = [performance.now() - release];
          check(run + 1);
        }
      }
      editor().undo();
      await commit(id);
      check(0);
      editor().redo();
      await commit(id);
      check(8);
      if (gl.getError() !== gl.NO_ERROR) throw Error('Failed to render pinned selection');
    }
    return samples;
  });
  report(samples);
});

test('pans across crowded pin callouts in the viewport', async ({ page }) => {
  test.setTimeout(180_000);
  // Compare the final layout, independent of elapsed time between animation frames.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    localStorage.setItem(
      'kitbasher.preferences',
      JSON.stringify({ version: 1, markers: { style: 'callout' } }),
    );
  });
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(async ({ root, editor, commit, draw, gl }) => {
    const { BoxGeometry }: typeof import('three') = (window as any).__lightingTest.three;
    const controls = root.controls as unknown as import('three-stdlib').OrbitControls;
    const samples: Record<string, number[]> = {};
    const layouts: Record<string, string> = {};
    const pixel = new Uint8Array(4);
    const plate = new BoxGeometry(120, 90, 2);
    await document.fonts.ready;
    for (const [columns, rows] of [
      [4, 3],
      [10, 5],
      [10, 10],
      [20, 10],
    ]) {
      const count = columns * rows;
      const id = 'plate-' + count;
      const pins = Array.from({ length: count }, (_, i) => {
        const point: Vec3 = [
          ((i % columns) / (columns - 1) - 0.5) * 110,
          (Math.floor(i / columns) / (rows - 1) - 0.5) * 80,
          1,
        ];
        return { id: String(i), kind: 'hard' as const, priority: 50, point, target: point };
      });
      const part: Part = {
        id,
        name: 'Pinned plate',
        source: 'Box',
        geometry: plate,
        pins,
        position: [0, 0, 0],
        quaternion: [0, 0, 0, 1],
        scale: [1, 1, 1],
        locked: false,
        visible: true,
        color: '#7295bf',
      };
      editor().setScene({ name: 'Callouts', parts: [part], joints: [] });
      await commit();
      const projection = root.camera.projectionMatrix.elements;
      const depth = 1 + Math.max(68 * projection[0], 50 * projection[5]);
      const pan = (x: number) => {
        controls.target.set(x, 0, 0);
        root.camera.position.set(x, 0, depth);
        root.camera.lookAt(controls.target);
        controls.update();
        draw();
      };
      controls.enabled = false;
      pan(0);
      editor().select(id);
      await commit();
      const labels = Array.from(
        document.querySelectorAll<HTMLElement>('.annotation-label.anchor-marker'),
      );
      const lines = Array.from(document.querySelectorAll('.annotation-leader'));
      if (labels.length !== count || lines.length !== count) throw Error('Missing pin callouts');
      const frames: string[] = [];
      const times: number[] = [];
      for (let frame = 0; frame <= 15; frame++) {
        const start = performance.now();
        pan((frame + 1) / 4);
        // Flush label styles and the main canvas before ending the sample.
        const rect = labels[0].getBoundingClientRect();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        const elapsed = performance.now() - start;
        if (frame) times.push(elapsed);
        if (!rect.width || labels.some((label) => label.style.visibility !== 'visible'))
          throw Error('A pin label left the viewport');
        if (!lines.some((line) => line.getAttribute('points'))) throw Error('Missing leaders');
        const layout = JSON.stringify(
          labels.map((label, i) => [
            label.textContent,
            label.style.transform,
            lines[i].getAttribute('points'),
          ]),
        );
        if (layout === frames.at(-1)) throw Error('Callouts did not follow the camera');
        frames.push(layout);
      }
      samples['pan' + count + 'Callouts'] = times;
      const hash = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(frames.join('\n')),
      );
      layouts[id] = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join(
        '',
      );
    }
    return { samples, layouts, error: gl.getError() };
  });
  expect(result.error).toBe(0);
  console.log(JSON.stringify(result.layouts));
  report(result.samples);
});

test('finds and fills a scan opening after a mask stroke splits nearby faces', async ({ page }) => {
  test.setTimeout(180_000);
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(async ({ root }) => {
    const {
      BufferAttribute,
      Matrix4,
      Mesh,
      PlaneGeometry,
      MeshBVH,
      SculptMesh,
      clearSculptIncidence,
    }: typeof import('three') &
      typeof import('three-mesh-bvh') &
      typeof import('../../src/core/sculpt-mesh') = (window as any).__workflows;
    const samples: Record<string, number[]> = {};
    const repairs: Record<string, string> = {};
    const matrix = new Matrix4();
    const ray = root.raycaster;
    ray.ray.direction.set(0, 0, -1);
    for (const n of [120, 500, 700]) {
      // Cut a 2 mm square out of a sheet with a 0.2 mm grid.
      const sheet = new PlaneGeometry(n / 5, n / 5, n, n);
      const index = sheet.index!.array;
      let k = 0;
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          if (Math.max(Math.abs(x + 0.5 - n / 2), Math.abs(y + 0.5 - n / 2)) < 5) continue;
          const start = (y * n + x) * 6;
          for (let i = start; i < start + 6; i++) index[k++] = index[i];
        }
      sheet.setIndex(new BufferAttribute(index.slice(0, k), 1));
      ray.ray.origin.set(6.01, 0.07, 4);
      const surface = ray.intersectObject(new Mesh(sheet), false)[0];
      if (!surface.face || surface.faceIndex == null) throw Error('Missing sheet');
      ray.ray.origin.set(0, 0, 4);
      const signatures = new Set<string>();
      for (let run = 0; run <= 7; run++) {
        const record = (step: string, start: number) => {
          (samples[step + n + (run ? '' : 'First')] ??= []).push(performance.now() - start);
        };
        clearSculptIncidence();
        const cold = performance.now();
        const mask = new SculptMesh(sheet, matrix);
        mask.prepare();
        record('maskPrepare', cold);
        const mark = performance.now();
        mask.dab({
          brush: 'mask',
          strength: 0.6,
          falloff: 'soft',
          detail: 0.7,
          minEdge: 0.025,
          radius: 0.22,
          point: surface.point,
          face: surface.faceIndex,
          normal: surface.face.normal,
        });
        const source = mask.finish();
        const weights = mask.getMask();
        record('maskCommit', mark);
        if (!source?.index || source.index.count <= k || !weights.some((w) => w > 0))
          throw Error('Mask did not split the surface');
        // Model a ready picking index, as on a scan opened in the editor.
        source.boundsTree = new MeshBVH(source, { indirect: true });
        const start = performance.now();
        const draft = new SculptMesh(source, matrix, weights);
        const hit = draft.pickOpening(ray);
        record('spotPick', start);
        if (!hit || hit.opening.rim.length !== 40 || hit.opening.triangles.length !== 38)
          throw Error('Missing square opening');
        if (
          !draft.dab({
            ...hit,
            brush: 'heal',
            strength: 1,
            falloff: 'soft',
            detail: 0.5,
            minEdge: 0.05,
            radius: 1.5,
          })
        )
          throw Error('Spot heal did not fill the opening');
        const repaired = draft.finish();
        record('spotRepair', start);
        if (
          !repaired?.index ||
          repaired.index.count !== source.index.count + 38 * 3 ||
          draft.pickOpening(ray)
        )
          throw Error('Incomplete repair');
        const hashes = [];
        for (const array of [
          repaired.index.array,
          repaired.attributes.position.array,
          repaired.attributes.normal.array,
          draft.getMask(),
        ]) {
          const digest = await crypto.subtle.digest('SHA-256', array.slice().buffer);
          hashes.push(
            Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join(''),
          );
        }
        signatures.add(hashes.join(':'));
        for (const mesh of [mask.geometry, source, draft.geometry, repaired]) mesh.dispose();
      }
      if (signatures.size !== 1) throw Error('Different results for the same stroke');
      repairs['spot' + n] = [...signatures][0];
      sheet.dispose();
    }
    return { samples, repairs };
  });
  console.log(JSON.stringify(result.repairs));
  report(result.samples);
});

test('saves, restores and exchanges full models in Chrome', async ({ page }) => {
  test.setTimeout(240_000);
  const scene = await lightingScene(page, 'sample');
  // Startup and the sample fixture can each write to the same recovery slot.
  await expect(page.locator('.busy-overlay')).toHaveCount(0);
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  const result = await scene.evaluate(async ({ editor }) => {
    const { BoxGeometry }: typeof import('three') = (window as any).__lightingTest.three;
    const api: typeof import('../../src/core/recovery') &
      typeof import('../../src/core/scene-file') &
      typeof import('fflate') &
      typeof import('../../src/core/files') = (window as any).__workflows;
    const samples: Record<string, number[]> = {};
    const copies = (count: number, segments: number, shared: boolean): SceneDocument => {
      const base = new BoxGeometry(10, 10, 10, segments, segments, segments);
      const parts = Array.from({ length: count }, (_, i): Part => ({
        ...editor().scene.parts[0],
        geometry: shared ? base : base.clone(),
        id: String(i),
        name: 'Part ' + i,
        scale: [1, 1, 1],
        quaternion: [0, 0, 0, 1],
        position: [i * 12, 0, 0],
      }));
      return { name: 'Copies', parts, joints: [] };
    };
    const sizes: Record<string, number> = {};
    for (let run = 0; run <= 7; run++) {
      const measure = async <T>(name: string, action: () => T | Promise<T>) => {
        const start = performance.now();
        const value = await action();
        const time = performance.now() - start;
        if (run) (samples[name] ??= []).push(time);
        else if (name.startsWith('glb') || name.startsWith('3mf') || name.startsWith('stl'))
          samples[name + 'First'] = [time];
        return value;
      };
      const many = copies(200, 3, false);
      await measure('saveLocal', () => api.saveRecovery(many));
      await measure('saveLocalAgain', () => api.saveRecovery(many));
      const recovered = await measure('recoverLocal', () => api.readRecovery());
      const file = await measure('save200', () => api.sceneFileBlob(many));
      const reopened = await measure('open200', () => api.readSceneFile(file));
      if (
        reopened.parts.length !== 200 ||
        recovered?.scene.parts[199]?.geometry.uuid !== many.parts[199].geometry.uuid
      )
        throw Error('Scene recovery lost a part');
      const models = copies(8, 30, true);
      for (const format of ['glb', '3mf'] as const) {
        const model = await measure(format + 'Write', async () =>
          format === 'glb'
            ? api.exportGlb(models, models.parts)
            : (await (api.export3mfAsync ?? api.export3mf)(models, models.parts)).slice(),
        );
        sizes[format] = model.byteLength;
        const input = new File([model], 'models.' + format);
        const parts = await measure(format + 'Read', () =>
          api.importModels([input], { units: 'auto', up: 'auto', center: false }),
        );
        if (parts.length !== 8 || Math.abs(parts[7].position[0] - 84) > 0.001)
          throw Error('Round trip changed placement for ' + format);
      }
      const archive = await measure('stlArchive', () =>
        (api.exportStlArchiveAsync ?? api.exportStlArchive)(models.parts),
      );
      sizes.stlArchive = archive.byteLength;
      if (!run || run === 7) {
        const entries = Object.values(api.unzipSync(archive));
        if (entries.length !== 8) throw Error('Missing print files');
        for (const [index, entry] of entries.entries()) {
          const expected = new Uint8Array(api.exportStl([models.parts[index]]));
          if (entry.length !== expected.length || entry.some((byte, i) => byte !== expected[i]))
            throw Error('STL bytes changed in the archive');
        }
      }
    }
    return { samples, sizes };
  });
  console.log(JSON.stringify(result.sizes));
  report(result.samples);
});

test('imports a plain external 3MF through the rendered frame', async ({ page }) => {
  // Generate independently of the Kitbasher writer, outside the timed path.
  const sphere = mergeVertices(
    new SphereGeometry(20, 256, 201).deleteAttribute('normal').deleteAttribute('uv'),
  );
  const positions = sphere.attributes.position;
  const index = sphere.index!.array;
  const lines = [
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
    '<resources><object type="model" id="42" name="Globe"><mesh>',
    '<vertices>',
  ];
  for (let v = 0; v < positions.count; v++)
    lines.push(
      `  <vertex x="${positions.getX(v)}" y="${positions.getY(v)}" z="${positions.getZ(v)}" />`,
    );
  lines.push('</vertices>', '<triangles>');
  for (let i = 0; i < index.length; i += 3)
    lines.push(`  <triangle v1="${index[i]}" v2="${index[i + 1]}" v3="${index[i + 2]}" />`);
  lines.push(
    '</triangles>',
    '</mesh></object></resources>',
    '<build><item objectid="42"/></build></model>',
  );
  sphere.dispose();
  const bytes = zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" Target="/3D/3dmodel.model"/></Relationships>',
    ),
    '3D/3dmodel.model': strToU8(lines.join('\n')),
  });
  await page.route('**/globe.3mf', (route) => route.fulfill({ body: Buffer.from(bytes) }));
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(async ({ editor, commit, drawMesh, gl, part }) => {
    const api: typeof import('../../src/core/files') = (window as any).__workflows;
    const file = new File([await (await fetch('/globe.3mf')).blob()], 'globe.3mf');
    const samples: Record<string, number[]> = {};
    const signatures = new Set<string>();
    for (let run = 0; run <= 7; run++) {
      editor().setScene({ name: 'Import', parts: [], joints: [] });
      await commit();
      const start = performance.now();
      const record = (name: string) =>
        (samples[name + (run ? '' : 'First')] ??= []).push(performance.now() - start);
      const parts = await api.importModels([file], { units: 'auto', up: 'auto', center: true });
      record('external3mfImport');
      const { id, geometry, name, position, quaternion, scale, color } = parts[0];
      if (parts.length !== 1 || name !== 'Globe' || geometry.index?.count !== 307200)
        throw Error('3MF import changed the model');
      editor().addParts(parts);
      while (!part(id)) await new Promise<void>((done) => requestAnimationFrame(() => done()));
      const mesh = part(id);
      if (mesh.geometry !== geometry) throw Error('Missing imported mesh');
      drawMesh(mesh);
      record('external3mfFrame');
      const hashes = [];
      for (const { array } of [
        geometry.index,
        geometry.attributes.position,
        geometry.attributes.normal,
      ]) {
        const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength).slice();
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
        hashes.push(Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join(''));
      }
      signatures.add(JSON.stringify([position, quaternion, scale, color, ...hashes]));
    }
    if (signatures.size !== 1) throw Error('Inconsistent 3MF imports');
    return { samples, signature: [...signatures][0], error: gl.getError() };
  });
  expect(result.error).toBe(0);
  console.log(JSON.stringify({ external3mf: result.signature }));
  report(result.samples);
});

test('bakes proximity previews through worker transfer and readback', async ({ page }) => {
  test.setTimeout(180_000);
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(async () => {
    const { BoxGeometry }: typeof import('three') = (window as any).__lightingTest.three;
    const {
      Matrix4,
      bakeProximityInWorker,
    }: typeof import('three') & typeof import('../../src/core/proximity-job') = (window as any)
      .__workflows;
    const samples: Record<string, number[]> = {};
    const fields: Record<string, string> = {};
    for (const segments of [1, 128]) {
      const geometry = new BoxGeometry(60, 40, 30, segments, segments, segments);
      const sources = [{ geometry, matrix: new Matrix4() }];
      for (const gpu of [false, true]) {
        const name = (segments === 1 ? 'coarse' : 'dense') + (gpu ? 'Gpu' : 'Cpu');
        for (let run = 0; run <= 7; run++) {
          const start = performance.now();
          const { backend, field } = await bakeProximityInWorker(sources, 2, undefined, undefined, {
            gpu,
          });
          (samples[name + (run ? '' : 'First')] ??= []).push(performance.now() - start);
          if (!field || !field.data.length) throw Error('Missing distance field');
          const digest = await crypto.subtle.digest('SHA-256', field.data.slice());
          const hash =
            backend +
            ':' +
            Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
          if (run && fields[name] !== hash) throw Error('Distance field changed between runs');
          fields[name] = hash;
        }
      }
      geometry.dispose();
    }
    return { fields, samples };
  });
  console.log(JSON.stringify(result.fields));
  report(result.samples);
});

test('inspects a pair and a large assembly through the rendered result', async ({ page }) => {
  test.setTimeout(180_000);
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(async ({ editor, commit, drawMesh, root }) => {
    const { BoxGeometry }: typeof import('three') = (window as any).__lightingTest.three;
    const samples: Record<string, number[]> = {};
    const template = editor().scene.parts[0];
    const geometry = new BoxGeometry(10, 10, 10);
    // Time from the same edit to a fresh worker reply and to the rendered band.
    // Every distance is different, so a cached answer cannot stand in for a job.
    const replies: { at: number; result: InspectionResult }[] = [];
    const signatures: string[] = [];
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (String(url).includes('inspection.worker'))
          this.addEventListener('message', ({ data }) => {
            if (data.result) replies.push({ at: performance.now(), result: data.result });
          });
      }
    };
    const tick = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const inspect = async (
      name: string,
      update: () => void,
      pairs: number,
      distance: number,
      warmup: boolean,
    ) => {
      const start = performance.now();
      update();
      while (true) {
        await tick();
        const status = document.querySelector('.inspection-status');
        if (
          status?.textContent?.includes(`${pairs} ${pairs === 1 ? 'pair' : 'pairs'} checked`) &&
          status.textContent.includes(`1 within ${distance} mm`) &&
          status.textContent.includes('200 mm³ pairwise overlap')
        )
          break;
        if (performance.now() - start > 15000)
          throw Error(status?.textContent ?? 'Missing inspection result');
      }
      await tick();
      await tick();
      const overlay = root.scene.getObjectByName('nearby:0') as Mesh | undefined;
      if (!overlay) throw Error('Missing inspection overlay');
      drawMesh(overlay);
      const elapsed = performance.now() - start;
      const reply = replies.shift();
      if (!reply || replies.length || reply.at < start)
        throw Error('Expected one fresh inspection');
      const { surfaces, overlaps, checkedPairs, warnings } = reply.result;
      const band = surfaces.find((s) => s.id === '0');
      if (
        !band ||
        band.positions !== overlay.geometry.attributes.position.array ||
        !band.positions.length ||
        checkedPairs !== pairs ||
        warnings.length ||
        overlaps.length !== 1
      )
        throw Error('Incomplete or stale inspection result');
      const suffix = warmup ? 'First' : '';
      (samples[name + suffix] ??= []).push(elapsed);
      (samples[name + 'Reply' + suffix] ??= []).push(reply.at - start);
      // Verify the geometry outside both timed intervals.
      for (const layer of [...surfaces, ...overlaps]) {
        const digest = await crypto.subtle.digest('SHA-256', layer.positions.slice());
        signatures.push(Array.from(new Uint8Array(digest)).join('.'));
      }
    };
    for (const count of [2, 100]) {
      const parts = Array.from({ length: count }, (_, i): Part => ({
        ...template,
        geometry,
        id: String(i),
        name: 'Box ' + i,
        position: [i === 1 ? 8 : i * 20, 0, 0],
        quaternion: [0, 0, 0, 1],
        scale: [1, 1, 1],
        locked: false,
        visible: true,
      }));
      editor().setScene({ name: 'Interference', parts, joints: [] });
      await commit();
      const pairs = (count * (count - 1)) / 2;
      const settings = editor().view.inspection;
      for (let i = 0; i <= 7; i++) {
        const distance = (50 + i) / 100;
        const change = (d: number) =>
          editor().setView({
            inspection: { ...settings, enabled: true, scope: 'all', distance: d },
          });
        await inspect('inspect' + count, () => change(distance), pairs, distance, i === 0);
        await inspect('recheck' + count, () => change(distance + 1), pairs, distance + 1, i === 0);
        editor().setView({ inspection: { ...settings, enabled: false } });
        await commit();
      }
    }
    return { samples, signatures };
  });
  const inspectionDigest = createHash('sha256')
    .update(JSON.stringify(result.signatures))
    .digest('hex');
  console.log(JSON.stringify({ inspectionDigest }));
  report(result.samples);
});

test('previews and applies painted contact and flush fits', async ({ page }) => {
  test.setTimeout(180_000);
  const scene = await lightingScene(page, 'sample');
  const samples = await scene.evaluate(async ({ editor, commit, gl, root }) => {
    const { PlaneGeometry }: typeof import('three') = (window as any).__workflows;
    const { useEditor } = (window as any).__lightingTest as {
      useEditor: typeof import('../../src/core/store').useEditor;
    };
    const samples: Record<string, number[]> = {};
    const template = editor().scene.parts[0];
    const side = 160;
    const geometry = new PlaneGeometry(40, 40, side, side);
    const pixel = new Uint8Array(4);
    const patches = Array.from({ length: 4 }, () => [] as number[]);
    for (let i = 0; i < side * side; i++)
      patches[Number(i % side >= side / 2) + 2 * Number(i >= (side * side) / 2)].push(
        2 * i,
        2 * i + 1,
      );
    const surfacePairs = patches.map((faces, i) => ({
      id: String(i),
      source: { partId: 'a', faces },
      target: { partId: 'b', faces },
    }));
    const draw = async () => {
      await commit();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    };
    for (const surfaceMethod of ['contact', 'flush'] as const) {
      for (let i = 0; i <= 7; i++) {
        const parts = ['a', 'b'].map((id, index): Part => ({
          ...template,
          geometry,
          id,
          name: 'Panel ' + id,
          position: [0, 0, index ? 0 : 2 + i / 10],
          quaternion: [0, 0, 0, 1],
          scale: [1, 1, 1],
          locked: false,
          visible: true,
        }));
        editor().setScene({ name: 'Panels', parts, joints: [] });
        editor().setView({ clip: { ...editor().view.clip, enabled: false } });
        await commit();
        const start = performance.now();
        useEditor.setState({
          tool: 'align',
          operation: {
            ...editor().operation,
            mode: 'surface',
            sourceId: 'a',
            targetId: 'b',
            surfaceMethod,
            surfacePairs,
            flipNormal: false,
            offset: 0,
          },
        });
        await draw();
        const observed = performance.now();
        if (!document.querySelector('.assembly-inspector')?.textContent?.includes('0.000 mm'))
          throw Error('Missing fit residual');
        if (surfaceMethod === 'flush' && !root.scene.getObjectByName('flush-preview:a'))
          throw Error('Missing flush preview');
        const apply = performance.now();
        editor().applyAlignment();
        const end = performance.now();
        await draw();
        if (editor().tool !== 'select' || Math.abs(editor().scene.parts[0].position[2]) > 0.001)
          throw Error('Fit failed');
        if (i) {
          (samples[surfaceMethod + 'Preview'] ??= []).push(observed - start);
          (samples[surfaceMethod + 'Apply'] ??= []).push(end - apply);
          (samples[surfaceMethod + 'ApplyFrame'] ??= []).push(performance.now() - apply);
        }
      }
    }
    return samples;
  });
  report(samples);
});

test('packs and opens dense scans in Chrome', async ({ page }) => {
  test.setTimeout(180_000);
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(async ({ editor }) => {
    const {
      PlaneGeometry,
      sceneFileBlob,
      readSceneFile,
    }: typeof import('three') & typeof import('../../src/core/scene-file') = (window as any)
      .__workflows;
    const scan = new PlaneGeometry(100, 100, 512, 512).toNonIndexed();
    scan.deleteAttribute('uv');
    const { position } = scan.attributes;
    const color = position.clone();
    for (let i = 0; i < position.count; i++) {
      position.setZ(i, Math.sin(position.getX(i)) * Math.cos(position.getY(i)));
      color.setXYZ(i, (Math.floor(i / 3) % 31) / 31, 0.5, 0.25);
    }
    scan.computeVertexNormals();
    const samples: Record<string, number[]> = {};
    const sizes: Record<string, number> = {};
    for (const kind of ['scan', 'colored']) {
      if (kind === 'colored') scan.setAttribute('color', color);
      for (let run = 0; run <= 9; run++) {
        // Change the mesh identity so every timed save actually packs its attributes.
        const geometry = new PlaneGeometry().setIndex(null);
        geometry.deleteAttribute('uv');
        for (const [key, attr] of Object.entries(scan.attributes)) geometry.setAttribute(key, attr);
        const part = { ...editor().scene.parts[0], geometry };
        const model = { name: kind, parts: [part], joints: [] };
        const start = performance.now();
        const file = await sceneFileBlob(model);
        const packed = performance.now();
        const opened = await readSceneFile(file);
        const restored = opened.parts[0].geometry;
        if (!restored.boundingBox) restored.computeBoundingBox();
        const end = performance.now();
        const repeat = await sceneFileBlob(model);
        const saved = performance.now();
        if (run) {
          (samples[kind + 'Save'] ??= []).push(packed - start);
          (samples[kind + 'Open'] ??= []).push(end - packed);
          (samples[kind + 'Resave'] ??= []).push(saved - end);
        }
        if (repeat.size !== file.size) throw Error('Changed file size on repeat save');
        if (!run || run === 9) {
          const expected = new Uint8Array(await file.arrayBuffer());
          const actual = new Uint8Array(await repeat.arrayBuffer());
          for (let i = 0; i < actual.length; i++)
            if (expected[i] !== actual[i]) throw Error('Changed scene byte at ' + i);
        }
        if (run && file.size !== sizes[kind]) throw Error('Inconsistent file size');
        sizes[kind] = file.size;
        for (const [name, attr] of Object.entries(scan.attributes)) {
          const output = restored.getAttribute(name);
          if (attr.count !== output.count) throw Error('Missing corners');
          for (let i = 0; i < attr.array.length; i++) {
            if (!Object.is(attr.array[i], output.array[i]))
              throw Error('Changed ' + name + ' at ' + i);
          }
        }
        geometry.dispose();
        restored.dispose();
      }
    }
    scan.dispose();
    return { samples, sizes };
  });
  console.log(JSON.stringify(result.sizes));
  report(result.samples);
});

test('exports dense meshes and repeated parts to GLB and Blender', async ({ page }) => {
  test.setTimeout(240_000);
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(async ({ editor }) => {
    const { BoxGeometry }: typeof import('three') = (window as any).__lightingTest.three;
    const api: typeof import('../../src/core/files') & typeof import('fflate') = (window as any)
      .__workflows;
    const samples: Record<string, number[]> = {};
    const sizes: Record<string, number> = {};
    const digests: Record<string, string> = {};
    for (const kind of ['indexed', 'scan', 'copies']) {
      const segments = kind === 'copies' ? 5 : 200;
      const indexed = new BoxGeometry(10, 10, 10, segments, segments, segments);
      const geometry = kind === 'scan' ? indexed.toNonIndexed() : indexed;
      if (kind === 'scan') {
        geometry.deleteAttribute('uv');
        const position = geometry.attributes.position;
        for (let i = 0; i < position.count; i++) {
          position.setZ(
            i,
            position.getZ(i) + Math.sin(position.getX(i)) * Math.cos(position.getY(i)),
          );
        }
        geometry.computeVertexNormals();
      }
      const parts = Array.from({ length: kind === 'copies' ? 500 : 1 }, (_, i): Part => ({
        ...editor().scene.parts[0],
        geometry,
        id: String(i),
        name: 'Part ' + i,
        scale: [1, 1, 1],
        quaternion: [0, 0, 0, 1],
        position: [i * 12, 0, 0],
        color: i % 2 === 0 ? '#ed7d35' : '#fafafa',
      }));
      const model = { name: kind, parts, joints: [] };
      for (let run = 0; run <= 7; run++) {
        const measure = async <T>(key: string, action: () => Promise<T>) => {
          const start = performance.now();
          const result = await action();
          (samples[kind + key + (run ? '' : 'First')] ??= []).push(performance.now() - start);
          return result;
        };
        const glb = await measure('Glb', () => api.exportGlb(model, parts));
        const digest = await crypto.subtle.digest('SHA-256', glb);
        const hash = Array.from(new Uint8Array(digest), (b) =>
          b.toString(16).padStart(2, '0'),
        ).join('');
        if (run && digests[kind] !== hash) throw Error('Non-repeatable GLB');
        digests[kind] = hash;
        sizes[kind + 'Glb'] = glb.byteLength;
        const file = new File([glb], kind + '.glb');
        const restored = await measure('Read', () =>
          api.importModels([file], { units: 'auto', up: 'auto', center: false }),
        );
        const last = restored.at(-1)!;
        if (
          restored.length !== parts.length ||
          last.geometry.attributes.position.count !== geometry.attributes.position.count ||
          Math.abs(last.position[0] - (parts.length - 1) * 12) > 0.001 ||
          last.color !== parts.at(-1)!.color
        )
          throw Error('GLB round trip changed the model');
        const zip = await measure('Blender', () => api.exportBlenderPackage(model, parts));
        sizes[kind + 'Blender'] = zip.byteLength;
        if (!run || run === 7) {
          const extracted = api.unzipSync(zip);
          const contents = extracted['assembly.glb'];
          if (
            !contents ||
            !extracted['import_assembly.py'] ||
            !extracted['README.txt'] ||
            contents.length !== glb.byteLength
          )
            throw Error('Missing Blender data');
          const bytes = new Uint8Array(glb);
          for (let i = 0; i < contents.length; i++)
            if (contents[i] !== bytes[i]) throw Error('Blender archive changed GLB contents');
        }
        new Set(restored.map((p) => p.geometry)).forEach((g) => g.dispose());
      }
      geometry.dispose();
      if (geometry !== indexed) indexed.dispose();
    }
    return { digests, sizes, samples };
  });
  console.log(JSON.stringify({ digests: result.digests, sizes: result.sizes }));
  report(result.samples);
});

test('changes the cut plane and previews keyed pieces in the solid worker', async ({ page }) => {
  test.setTimeout(180_000);
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(async () => {
    const { SphereGeometry }: typeof import('three') = (window as any).__lightingTest.three;
    const { CutJob, Matrix4 }: typeof import('../../src/core/cut-job') & typeof import('three') = (
      window as any
    ).__workflows;
    const samples: Record<string, number[]> = {};
    const digests: Record<string, string> = {};
    const geometry = new SphereGeometry(22, 256, 128).toNonIndexed();
    const plane = (offset: number) =>
      new Matrix4().makeRotationY(0.33).setPosition(0, 0, offset).toArray();
    for (let run = 0; run <= 7; run++) {
      const record = (key: string, since: number) => {
        (samples[key + (run ? '' : 'First')] ??= []).push(performance.now() - since);
      };
      const start = performance.now();
      let job = new CutJob(geometry, plane(2.1));
      try {
        const layout = await job.run(() => {});
        record('setPlane', start);
        if (!('face' in layout) || layout.face.length !== 1) throw Error('Invalid face');
        const setting = performance.now();
        // Older builds discard both the worker and the input on Back.
        const reusable = job as typeof job & {
          setPlane?: (matrix: ReturnType<typeof plane>) => void;
        };
        if (reusable.setPlane) reusable.setPlane(plane(3.5));
        else {
          job.dispose();
          job = new CutJob(geometry, plane(3.5));
        }
        const changed = await job.run(() => {});
        record('changePlane', setting);
        if (!('face' in changed) || JSON.stringify(layout.face) === JSON.stringify(changed.face))
          throw Error('Stale face');
        // Exercise both a single adjustment and several sockets across a wide face.
        const placements: [string, [number, number][]][] = [
          [
            'twoKeys',
            [
              [-6, 0],
              [6, 0],
            ],
          ],
          [
            'moveKey',
            [
              [-6, 0],
              [6, 3],
            ],
          ],
          [
            'eightKeys',
            [
              [-10, -7],
              [-3, 0],
              [4, 0],
              [11, 0],
              [-10, 5],
              [-3, 6],
              [4, 7],
              [10, 7],
            ],
          ],
        ];
        for (const [name, centers] of placements) {
          const since = performance.now();
          const result = await job.run(() => {}, {
            diameter: 4,
            depth: 3,
            clearance: 0.2,
            profile: 'D',
            reverse: false,
            centers,
          });
          record(name, since);
          if (!('pieces' in result)) throw Error('Missing pieces');
          const hashes: string[] = [];
          for (const piece of result.pieces) {
            for (const attribute of [
              piece.index!,
              piece.attributes.position,
              piece.attributes.normal,
            ]) {
              const buffer = attribute.array;
              const digest = await crypto.subtle.digest(
                'SHA-256',
                new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength).slice(),
              );
              hashes.push(
                Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join(''),
              );
            }
            piece.dispose();
          }
          const hash = await crypto.subtle.digest(
            'SHA-256',
            new TextEncoder().encode(hashes.join('')),
          );
          const signature = Array.from(new Uint8Array(hash), (x) =>
            x.toString(16).padStart(2, '0'),
          ).join('');
          if (run && digests[name] !== signature) throw Error('Cut result varied across runs');
          digests[name] = signature;
        }
        job.dispose();
        // Include a same-task click and a simulated 250 ms of plane adjustment.
        // Keep total elapsed time separate from time after the button press.
        for (const delay of [0, 250]) {
          const begin = performance.now();
          job = new CutJob(geometry, plane(0));
          job.prepare?.();
          if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
          const since = performance.now();
          if (job.setPlane) job.setPlane(plane(2.1));
          else {
            job.dispose();
            job = new CutJob(geometry, plane(2.1));
          }
          const confirmed = await job.run(() => {});
          record(delay ? 'adjustedClick' : 'immediateClick', since);
          record(delay ? 'adjustedTotal' : 'immediateTotal', begin);
          if (
            !('face' in confirmed) ||
            JSON.stringify(layout.face) !== JSON.stringify(confirmed.face)
          )
            throw Error('Prepared cut used an old plane');
          if (!delay) job.dispose();
        }
      } finally {
        job.dispose();
      }
    }
    geometry.dispose();
    return { samples, digests };
  });
  console.log(JSON.stringify({ digests: result.digests }));
  report(result.samples);
});

test('flattens a ridge in Refine through the rendered preview and restores the stroke', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(async ({ editor, root, part, commit, drawMesh }) => {
    const { BufferAttribute, PlaneGeometry }: typeof import('three') = (window as any).__workflows;
    const grid = new PlaneGeometry(32, 20, 320, 200);
    const vertices = grid.attributes.position;
    for (let i = 0; i < vertices.count; i++) {
      const x = vertices.getX(i),
        y = vertices.getY(i);
      vertices.setZ(i, 0.12 * Math.exp(-6 * y * y) + 0.01 * Math.sin(5 * x + 3 * y));
    }
    grid.computeVertexNormals();
    const scan: Part = {
      ...editor().scene.parts[0],
      id: 'ridge',
      name: 'Ridge',
      geometry: grid.toNonIndexed(),
      position: [0, 0, 0],
      quaternion: [0, 0, 0, 1],
      scale: [1, 1, 1],
      locked: false,
      visible: true,
    };
    grid.dispose();
    editor().setScene({ name: 'Flatten', parts: [scan], joints: [] });
    editor().select(scan.id);
    await commit(scan.id);
    const start = performance.now();
    if (!editor().startRefine()) throw Error('Unable to enter Refine');
    while (editor().refine?.stage !== 'ready' || !editor().refine?.preview?.boundsTree) {
      if (!editor().refine || performance.now() - start > 30_000)
        throw Error('Missing Refine picking index');
      await commit();
    }
    editor().setRefineMode('brush');
    editor().setRefineBrush({ kind: 'flatten', strength: 0.7 });
    editor().setRefineBrushRadius(1.7);
    await commit(scan.id);
    const mesh = part(scan.id);
    const preview = editor().refine!.preview!;
    const tree = preview.boundsTree;
    const points = preview.attributes.position;
    if (
      mesh.geometry !== preview ||
      !(points instanceof BufferAttribute) ||
      points.count !== 384_000
    )
      throw Error('Unexpected Refine preview');
    const signature = async () => {
      const geometry = editor().refine!.preview!;
      const hashes = [];
      for (const name of ['position', 'normal']) {
        const array = geometry.attributes[name].array;
        const hash = await crypto.subtle.digest('SHA-256', array.slice().buffer);
        hashes.push(Array.from(new Uint8Array(hash)).join('.'));
      }
      return hashes.join(':');
    };
    const original = await signature();
    const ray = root.raycaster;
    ray.firstHitOnly = true;
    ray.ray.direction.set(0, 0, -1);
    const samples: Record<string, number[]> = {};
    const hits: number[] = [];
    const history = editor().refine!.undo.length;
    let edited = '';
    // Repeat the same stroke from the original surface. Keep the first
    // stroke's individual dab timings separate from repeat release costs.
    for (let round = 0; round < 8; round++) {
      const strokeStart = performance.now();
      for (let i = 0; i <= 21; i++) {
        ray.ray.origin.set(-7.31 + i * 0.7, 0.037, 5);
        const before = points.version;
        const began = performance.now();
        const hit = ray.intersectObject(mesh, false)[0];
        if (hit?.faceIndex == null) throw Error('Missed the ridge');
        const point = { triangle: hit.faceIndex, position: hit.point.toArray() };
        if (i === 0) editor().beginRefineStroke(point);
        else editor().moveRefineStroke(point);
        const patched = performance.now();
        if (
          editor().refine!.preview !== preview ||
          preview.boundsTree !== tree ||
          points.version === before
        )
          throw Error('Missing in-place Refine update');
        drawMesh(mesh);
        if (round) continue;
        const elapsed = performance.now() - began;
        const suffix = i ? '' : 'First';
        (samples['flattenDab' + suffix] ??= []).push(patched - began);
        (samples['flattenDabFrame' + suffix] ??= []).push(elapsed);
        hits.push(hit.faceIndex, hit.point.z);
      }
      const release = performance.now();
      editor().endRefineStroke();
      const ended = performance.now();
      const suffix = round ? '' : 'First';
      (samples['flattenRelease' + suffix] ??= []).push(ended - release);
      await commit(scan.id);
      (samples['flattenStrokeFrame' + suffix] ??= []).push(performance.now() - strokeStart);
      const result = await signature();
      if (original === result || editor().refine!.undo.length !== history + 1)
        throw Error('Expected one completed stroke');
      if (round && result !== edited) throw Error('Repeated strokes produced different meshes');
      edited = result;
      editor().undoRefine();
      await commit(scan.id);
      if ((await signature()) !== original) throw Error('Undo did not restore the scan');
    }
    editor().redoRefine();
    await commit(scan.id);
    if ((await signature()) !== edited) throw Error('Redo did not restore the stroke');
    return { samples, edited, hits };
  });
  const flattenDigest = createHash('sha256')
    .update(JSON.stringify([result.edited, result.hits]))
    .digest('hex');
  console.log(JSON.stringify({ flattenDigest }));
  report(result.samples);
});

test('repeats Refine Detect on edited edges and regions through the rendered frame', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const scene = await lightingScene(page, 'sample');
  const block = softBox([2, 1.5, 1], 0.3);
  const input = block.attributes.position.array;
  if (block.index || !(input instanceof Float32Array)) throw Error('Expected a flat block mesh');
  const data = Buffer.from(input.buffer, input.byteOffset, input.byteLength).toString('base64');
  block.dispose();
  const result = await scene.evaluate(async ({ editor, commit, part }, data) => {
    const { BufferAttribute, Mesh }: typeof import('three') = (window as any).__workflows;
    const { useEditor }: typeof import('../../src/core/store') = (window as any).__lightingTest;
    // Four separate shells in one part, from one seeded scan.
    const source = new Float32Array(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer);
    const positions = new Float32Array(4 * source.length);
    for (let i = 0; i < 4; i++) {
      const offset = i * source.length;
      positions.set(source, offset);
      for (let j = offset; j < offset + source.length; j += 3) {
        positions[j] += (i % 3) * 5;
        positions[j + 1] += Math.floor(i / 3) * 4;
      }
    }
    const geometry = new Mesh().geometry;
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.computeVertexNormals();
    const scan: Part = {
      ...editor().scene.parts[0],
      id: 'blocks',
      name: 'Rounded blocks',
      geometry,
      position: [0, 0, 0],
      quaternion: [0, 0, 0, 1],
      scale: [1, 1, 1],
      locked: false,
      visible: true,
    };
    editor().setScene({ name: 'Detect', parts: [scan], joints: [] });
    editor().select(scan.id);
    await commit(scan.id);
    const original = editor().scene;
    const deadline = performance.now() + 30_000;
    if (!editor().startRefine()) throw Error('Unable to enter Refine');
    while (editor().refine?.stage !== 'ready' || !editor().refine?.preview?.boundsTree) {
      if (!editor().refine || performance.now() > deadline) throw Error('Missing Refine scan');
      await commit();
    }
    editor().setRefineMode('detect');
    await commit(scan.id);
    const { model, preview } = editor().refine!;
    const triangles = model!.mesh.triangleCount;
    if (triangles !== 115_376 || positions.length !== triangles * 9)
      throw Error('Unexpected number of triangles in the scan');

    // Hash ordered proposals, excluding the session-specific IDs assigned by the store.
    const fingerprint = async (proposals: RefineProposal[]) => {
      const bytes = new TextEncoder().encode(JSON.stringify(proposals));
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
    };
    const detectPayloadDigests: Record<string, string> = {};
    const detect = async (minLength = 1.5) => {
      let reply = 0,
        published = 0;
      let proposals: RefineProposal[] = [];
      let restore = () => {};
      const post = Worker.prototype.postMessage;
      const unsubscribe = useEditor.subscribe(({ refine }, previous) => {
        if (previous.refine?.detect.running && refine && !refine.detect.running)
          published = performance.now();
      });
      // The job can terminate its worker before another listener sees the reply.
      // Wrap its own handler for this request, including on a pooled worker.
      Worker.prototype.postMessage = function (this: Worker, message) {
        if (message?.type === 'detect' && this.onmessage) {
          const receive = this.onmessage;
          const timed = (event: MessageEvent) => {
            const at = performance.now();
            if (Array.isArray(event.data?.result)) {
              reply = at;
              proposals = event.data.result;
            }
            receive.call(this, event);
          };
          this.onmessage = timed;
          restore = () => {
            if (this.onmessage === timed) this.onmessage = receive;
          };
        }
        Reflect.apply(post, this, arguments);
      };
      const start = performance.now();
      let frame: number;
      try {
        await editor().detectRefine();
        await commit(scan.id);
        frame = performance.now();
      } finally {
        Worker.prototype.postMessage = post;
        restore();
        unsubscribe();
      }
      if (reply < start || published < reply || published > frame)
        throw Error('Expected a fresh Detect reply and publication of all proposals');
      // A narrower search changes the worker result even though all edited features stay.
      // Check the payload only after the rendered frame, including each return to 1.5 mm.
      const narrow = minLength === 2;
      if (
        editor().refine?.detect.minLength !== minLength ||
        proposals.length !== (narrow ? 48 : 72) ||
        proposals.filter((f) => f.type === 'edge').length !== (narrow ? 32 : 48) ||
        proposals.filter((f) => f.type === 'region').length !== (narrow ? 16 : 24)
      )
        throw Error('Unexpected Detect proposals at ' + minLength + ' mm');
      const digest = await fingerprint(proposals);
      const key = minLength + 'mm';
      detectPayloadDigests[key] ??= digest;
      if (detectPayloadDigests[key] !== digest)
        throw Error('Detect returned different proposals at ' + minLength + ' mm');
      return {
        detectReply: reply - start,
        detectPublish: published - reply,
        detectRedraw: frame - reply,
        detectFrame: frame - start,
      };
    };
    await detect();
    const initial = editor().refine!.features;
    const edges = initial.filter((f) => f.feature.type === 'edge').length;
    const regions = initial.filter((f) => f.feature.type === 'region').length;
    const ids = initial.map((f) => f.id);
    if (edges !== 48 || regions !== 24 || new Set(ids).size !== 72)
      throw Error('Expected 48 distinct edges and 24 regions');
    editor().selectRefine(ids);
    editor().setRefineEdge({ strength: 0.8 });
    editor().setRefineRegion({ strength: 0.8 });
    await commit(scan.id);
    const edited = editor().refine!.features.slice();
    const check = () => {
      const { scene, refine } = editor();
      if (
        scene !== original ||
        scene.parts[0].geometry !== geometry ||
        refine?.source !== geometry ||
        refine.model !== model ||
        refine.preview !== preview ||
        part(scan.id).geometry !== preview ||
        !refine.draftSkipped ||
        refine.draft
      )
        throw Error('Detect changed the scan or its preview');
      if (
        refine.features.length !== ids.length ||
        refine.selected.length !== ids.length ||
        refine.features.some(
          (f, i) =>
            f !== edited[i] ||
            f.id !== ids[i] ||
            refine.selected[i] !== f.id ||
            f.origin !== 'detected' ||
            f.state !== 'pending' ||
            !f.edited ||
            f.feature.input.strength !== 0.8,
        )
      )
        throw Error('Detect changed the edited proposals or selection');
    };
    const editedDigest = () => fingerprint(editor().refine!.features.map((f) => f.feature));
    check();
    const detectDigest = await editedDigest();
    const samples: Record<string, number[]> = {};
    for (let run = 0; run <= 7; run++) {
      const times = await detect();
      check();
      if (run) for (const [key, value] of Object.entries(times)) (samples[key] ??= []).push(value);
    }
    if ((await editedDigest()) !== detectDigest) throw Error('The edited feature inputs changed');
    for (let run = 0; run < 7; run++) {
      for (const minLength of [2, 1.5]) {
        editor().setRefineDetect({ minLength });
        const { detectFrame } = await detect(minLength);
        check();
        const key = minLength === 2 ? 'detectNarrowFrame' : 'detectRestoreFrame';
        (samples[key] ??= []).push(detectFrame);
      }
    }
    if ((await editedDigest()) !== detectDigest)
      throw Error('Changing minimum length altered edits');
    editor().cancelRefine();
    return { triangles, edges, regions, detectDigest, detectPayloadDigests, samples };
  }, data);
  const { samples, ...summary } = result;
  console.log(JSON.stringify(summary));
  report(samples);
});

test('reconstructs a scan and adjusts the strength of the same pass', async ({ page }) => {
  test.setTimeout(180_000);
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(async ({ editor, commit, gl }) => {
    const { SphereGeometry }: typeof import('three') = (window as any).__lightingTest.three;
    const geometry = new SphereGeometry(12, 192, 96);
    const point = geometry.attributes.position;
    for (let j = 0; j < point.count; j++) {
      const x = point.getX(j),
        y = point.getY(j),
        z = point.getZ(j);
      const r = 1 + 0.006 * Math.sin(x * 3) * Math.cos(y * 4) * Math.sin(z * 3);
      point.setXYZ(j, x * r, y * r, z * r);
    }
    geometry.computeVertexNormals();
    const part: Part = {
      ...editor().scene.parts[0],
      geometry,
      id: 'scan',
      name: 'Scan',
      position: [0, 0, 0],
      scale: [1, 1, 1],
      quaternion: [0, 0, 0, 1],
      locked: false,
      visible: true,
    };
    const first: Record<string, number> = {},
      samples: Record<string, number[]> = {};
    const pixel = new Uint8Array(4);
    let digest = '';
    for (let run = 0; run <= 7; run++) {
      editor().setScene({ name: 'Scan', parts: [part], joints: [] });
      editor().select('scan');
      await commit();
      const record = (key: string, start: number) => {
        const time = performance.now() - start;
        if (run) (samples[key] ??= []).push(time);
        else first[key] = time;
      };
      const finish = async (key: string, start: number) => {
        await commit();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        record(key, start);
      };
      const ready = async (start: number) => {
        while (editor().refine?.stage !== 'ready') {
          if (!editor().refine || performance.now() - start > 15000)
            throw Error('Refine failed to prepare the scan');
          await commit();
        }
      };
      const begin = performance.now();
      if (!editor().startRefine()) throw Error('Unable to enter Refine');
      await ready(begin);
      editor().setRefineMode('clean');
      await finish('enterRefine', begin);
      const start = editor().refine!.model!.mesh.position;
      let full = 0;
      for (const strength of [1, 0.5]) {
        editor().setRefineClean({
          reconstruction: {
            strength,
            outside: 0,
            feather: 0.5,
            bridge: true,
            detail: 1,
            heal: false,
            subdivide: false,
          },
        });
        const before = performance.now();
        await editor().cleanRefine(strength === 1 ? 'add' : 'update');
        await finish(strength === 1 ? 'reconstruct' : 'adjustFit', before);
        const { model, undo } = editor().refine!;
        if (undo.length !== 1) throw Error('Expected a single editable pass');
        const positions = model!.mesh.position;
        let movement = 0;
        for (let j = 0; j < positions.length; j++) movement += Math.abs(start[j] - positions[j]);
        if (strength === 1) full = movement;
        else {
          if (!(movement > 0 && movement < full)) throw Error('No change in fit strength');
          const hash = await crypto.subtle.digest('SHA-256', positions.slice().buffer);
          const current = Array.from(new Uint8Array(hash), (v) =>
            v.toString(16).padStart(2, '0'),
          ).join('');
          if (digest && current !== digest) throw Error('The adjusted geometry changed');
          digest = current;
        }
      }
      const before = performance.now();
      if (!editor().applyRefine()) throw Error('Unable to apply the fit');
      await finish('applyFit', before);
      // Apply displays the result and prepares a new editable session. Don't
      // let the next fixture cancel preparation before it completes.
      await ready(before);
      if (editor().refine!.source !== editor().scene.parts[0].geometry)
        throw Error('Refine prepared a different scan');
      record('applyReady', before);
    }
    return { samples, first, digest };
  });
  console.log(JSON.stringify({ first: result.first, digest: result.digest }));
  report(result.samples);
});
test('orbits and points at repeated parts in the workbench', async ({ page }) => {
  test.setTimeout(120_000);
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(async ({ root, editor, commit, draw, gl, part }) => {
    const { BoxGeometry }: typeof import('three') = (window as any).__lightingTest.three;
    const controls = root.controls as unknown as import('three-stdlib').OrbitControls;
    const samples: Record<string, number[]> = {};
    const pixel = new Uint8Array(4);
    const canvas = root.gl.domElement;
    const rect = canvas.getBoundingClientRect();
    const measure = (label: string, n: number, step: (i: number) => void) => {
      const batch = () => {
        const start = performance.now();
        for (let i = 0; i < n; i++) step(i);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        return (performance.now() - start) / n;
      };
      batch();
      batch();
      samples[label] = Array.from({ length: 15 }, batch);
    };
    const geometry = new BoxGeometry(2, 2, 2);
    const copies = editor().scene.parts[0];
    const stats: { triangles: number; calls: number }[] = [];
    for (const count of [500, 2000]) {
      const width = Math.ceil(Math.sqrt(count));
      const parts = Array.from({ length: count }, (_, i): Part => ({
        ...copies,
        id: String(i),
        geometry,
        name: 'Copy ' + i,
        position: [((i % width) - width / 2) * 3, 0, (Math.floor(i / width) - width / 2) * 3],
        scale: [1, 1, 1],
        quaternion: [0, 0, 0, 1],
        locked: false,
        visible: true,
      }));
      editor().setScene({ name: 'Copies', joints: [], parts });
      editor().selectParts([]);
      await commit();
      await commit();
      controls.target.set(0, 0, 0);
      root.camera.position.set(0.3, 1, 1).multiplyScalar(5.5 * width);
      root.camera.lookAt(controls.target);
      controls.update();
      controls.enabled = false;
      await commit();
      const offset = root.camera.position.clone().sub(controls.target);
      const up = offset.clone().set(0, 1, 0);
      const frames = 24;
      measure('orbit' + count, frames, (i) => {
        root.camera.position
          .copy(offset)
          .applyAxisAngle(up, (i * 2 * Math.PI) / frames)
          .add(controls.target);
        root.camera.lookAt(controls.target);
        draw();
      });
      const center = String(Math.floor(width / 2) * width + Math.floor(width / 2));
      const middle = part(center);
      const pointer = middle.getWorldPosition(up).project(root.camera);
      root.raycaster.setFromCamera(root.pointer.clone().set(pointer.x, pointer.y), root.camera);
      const hit = root.raycaster.intersectObjects(
        parts.map((p) => part(p.id)),
        false,
      )[0];
      if (hit?.object !== middle) throw Error('Unable to pick the middle copy');
      const { info } = root.gl;
      const auto = info.autoReset;
      info.autoReset = false;
      info.reset();
      draw();
      info.autoReset = auto;
      const { triangles, calls } = info.render;
      if (triangles < count * 12) throw Error('Missing triangles');
      stats.push({ triangles, calls });
      // Change one pose after every draw so the ground and direct shadows
      // must follow it. Isolate rendering from the editor and parts-list work.
      const pose = middle.parent!.position;
      const y = pose.y;
      measure('caster' + count, frames, (i) => {
        pose.y = i % 2 ? y : y + 3;
        draw();
      });
      if (middle.matrixWorld.elements[13] !== y) throw Error('Lost the original pose');
      const moves = 100;
      measure('pointer' + count, moves, (i) => {
        canvas.dispatchEvent(
          new PointerEvent('pointermove', {
            bubbles: true,
            pointerId: 1,
            clientX: rect.left + (rect.width * (i + 1)) / moves,
            clientY: rect.top + rect.height / 2,
          }),
        );
      });
    }
    return { samples, stats, error: gl.getError() };
  });
  expect(result.error).toBe(0);
  report(result.samples);
  console.log('Frame statistics', result.stats);
});

test('opens, duplicates, deletes and restores an assembly through the rendered frame', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(async ({ editor, commit, gl, part }) => {
    const { BoxGeometry }: typeof import('three') = (window as any).__lightingTest.three;
    const base = editor().scene.parts[0];
    const samples: Record<string, number[]> = {};
    const pixel = new Uint8Array(4);
    const count = 500;
    for (let trial = 0; trial <= 7; trial++) {
      const step = async (name: string, update: () => void, expected: number) => {
        const start = performance.now();
        update();
        await commit();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        if (trial) (samples[name] ??= []).push(performance.now() - start);
        const parts = editor().scene.parts;
        if (
          parts.length !== expected ||
          !part(parts.at(-1)!.id) ||
          document.querySelectorAll('.part-row[data-part-id]').length !== expected
        )
          throw Error('The assembly did not reach the viewport and parts list');
      };
      const geometry = new BoxGeometry(2, 2, 2);
      const parts = Array.from({ length: count }, (_, i): Part => ({
        ...base,
        id: trial + '-' + i,
        geometry,
        name: 'Bolt',
        position: [3 * (i % 25), 0, 3 * Math.floor(i / 25)],
        quaternion: [0, 0, 0, 1],
        scale: [1, 1, 1],
        visible: true,
        locked: false,
      }));
      editor().setScene({ name: 'Empty', parts: [], joints: [] });
      await commit();
      await step(
        'open500Frame',
        () => editor().setScene({ name: 'Fasteners', parts, joints: [] }),
        count,
      );
      editor().selectAll();
      await commit();
      await step('duplicate500Frame', editor().duplicateSelected, 2 * count);
      const last = editor().scene.parts.at(-1)!;
      if (last.name !== 'Bolt copy 500' || editor().selected.length !== count)
        throw Error('Lost a copy');
      await step('delete500Frame', editor().deleteSelected, count);
      if (part(last.id)) throw Error('Deleted mesh is still present');
      await step('undoDelete500Frame', editor().undo, 2 * count);
      if (!part(last.id)) throw Error('Lost the restored copy');
      await step('redoDelete500Frame', editor().redo, count);
    }
    return { samples, error: gl.getError() };
  });
  expect(result.error).toBe(0);
  report(result.samples);
});

test('reduces and remeshes original geometry through the mesh worker', async ({ page }) => {
  test.setTimeout(180_000);
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(async () => {
    const { BoxGeometry }: typeof import('three') = (window as any).__lightingTest.three;
    const api: typeof import('../../src/core/mesh-job') & {
      prepareMeshWorker?: (geometry: import('three').BufferGeometry) => void;
    } = (window as any).__workflows.meshJob;
    const samples: Record<string, number[]> = {};
    const digests: Record<string, string> = {};
    const reduce = { mode: 'decimate' as const, ratio: 0.25, error: 0.001, lockBorder: true };
    const remesh = { mode: 'remesh' as const, resolution: 128 };
    for (const n of [48, 128]) {
      const indexed = new BoxGeometry(10, 10, 10, n, n, n);
      const input = indexed.toNonIndexed();
      indexed.dispose();
      try {
        for (let run = 0; run <= 7; run++) {
          const record = (label: string, start: number) => {
            (samples[label + n + (run ? '' : 'First')] ??= []).push(performance.now() - start);
          };
          const request = async (
            label: string,
            options: typeof reduce | typeof remesh,
            think = 0,
          ) => {
            const opened = performance.now();
            if (think) {
              api.prepareMeshWorker?.(input);
              await new Promise((done) => setTimeout(done, think));
            }
            const start = performance.now();
            const { geometry, error } = await api.processMeshInWorker(input, options);
            record(label, start);
            if (think) record(label + 'Total', opened);
            const hashes: string[] = [];
            for (const attr of [
              geometry.index,
              geometry.attributes.position,
              geometry.attributes.normal,
            ]) {
              if (!attr) continue;
              const array = attr.array;
              const digest = await crypto.subtle.digest(
                'SHA-256',
                new Uint8Array(array.buffer, array.byteOffset, array.byteLength).slice(),
              );
              hashes.push(
                Array.from(new Uint8Array(digest), (byte) =>
                  byte.toString(16).padStart(2, '0'),
                ).join(''),
              );
            }
            if (!geometry.boundingBox) geometry.computeBoundingBox();
            if (
              !geometry.boundingBox ||
              !geometry.boundingSphere ||
              !geometry.attributes.position.count ||
              !input.attributes.position.array.byteLength
            )
              throw Error('Incomplete mesh');
            const key = JSON.stringify([n, options]);
            const value = [
              error,
              ...hashes,
              JSON.stringify([geometry.boundingBox, geometry.boundingSphere]),
            ].join(':');
            if (digests[key] && digests[key] !== value) throw Error('Mesh result changed');
            digests[key] = value;
            geometry.dispose();
          };
          api.releaseIdleMeshWorker();
          await request('immediate', reduce);
          await request('newRatio', { ...reduce, ratio: 0.45 });
          await request('remeshAfterReduce', remesh);
          api.releaseIdleMeshWorker();
          await request('reduce', reduce, 200);
          api.releaseIdleMeshWorker();
          await request('remesh', remesh, 200);
        }
      } finally {
        api.releaseIdleMeshWorker();
        input.dispose();
      }
    }
    return { samples, digests };
  });
  expect(Object.keys(result.digests)).toHaveLength(6);
  console.log(JSON.stringify({ digests: result.digests }));
  report(result.samples);
});

test('lays out and resizes a Warp grid on a painted scan', async ({ page }) => {
  test.setTimeout(180_000);
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(async ({ editor, commit, gl, root, part: mesh }) => {
    const { SphereGeometry }: typeof import('three') = (window as any).__lightingTest.three;
    const { useEditor } = (window as any).__lightingTest as {
      useEditor: typeof import('../../src/core/store').useEditor;
    };
    const indexed = new SphereGeometry(15, 640, 401);
    indexed.deleteAttribute('uv');
    const geometry = indexed.toNonIndexed();
    indexed.dispose();
    const part: Part = {
      ...editor().scene.parts[0],
      id: 'scan',
      name: 'Scan',
      geometry,
      position: [0, 0, 0],
      scale: [1, 1, 1],
      quaternion: [0, 0, 0, 1],
      visible: true,
      locked: false,
    };
    const faces = Array.from({ length: 76_800 }, (_, i) => i + 217_600);
    const samples: Record<string, number[]> = {};
    const digests: Record<string, string> = {};
    const pixel = new Uint8Array(4);
    const original = geometry.attributes.position.array;
    editor().setScene({ name: 'Scan', joints: [], parts: [part] });
    editor().select('scan');
    await commit();
    const deadline = performance.now() + 10_000;
    while (!geometry.boundsTree) {
      if (performance.now() > deadline) throw Error('Scan index is not ready');
      await commit();
    }
    const hash = async (values: Uint32Array | Float32Array) => {
      const digest = await crypto.subtle.digest('SHA-256', values.slice().buffer);
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    };
    const { raycaster } = root;
    raycaster.ray.origin.set(0.12, 0.27, 50);
    raycaster.ray.direction.set(0, 0, -1);
    const target = mesh('scan');
    const originalHit = raycaster.intersectObject(target, false)[0];
    if (originalHit?.faceIndex == null) throw Error('Expected a hit on the original scan');
    for (let run = 0; run <= 7; run++) {
      const add = (label: string, elapsed: number) =>
        (samples[label + (run ? '' : 'First')] ??= []).push(elapsed);
      editor().select('scan');
      editor().setTool('warp');
      useEditor.setState({
        warp: { ...editor().warp!, region: 'painted', faces, density: 3, densityChosen: true },
      });
      await commit();
      for (const [key, density] of [
        ['lay', 3],
        ['resize', 4],
      ] as const) {
        const start = performance.now();
        if (key === 'lay') await editor().layWarpGrid();
        else await editor().setWarpDensity(density);
        const ready = performance.now();
        await commit();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        add(key + 'Frame', performance.now() - start);
        add(key + 'Worker', ready - start);
        const pick = performance.now();
        const hit = raycaster.intersectObject(target, false)[0];
        add(key + 'Pick', performance.now() - pick);
        if (
          hit?.faceIndex !== originalHit.faceIndex ||
          !hit.point.equals(originalHit.point) ||
          target.geometry !== editor().warp!.preview
        )
          throw Error('Picking the resting grid changed the surface hit');
        const { model, output, stage, laid } = editor().warp!;
        if (
          !model ||
          !output ||
          stage !== 'warp' ||
          laid?.density !== density ||
          model.region.faces.length !== faces.length ||
          !original.byteLength ||
          original.buffer === output.positions.buffer ||
          model.positions.buffer === output.positions.buffer
        )
          throw Error('Warp source or output invalid');
        const signature = (
          await Promise.all(
            [
              model.grid.nodes,
              model.grid.triangles,
              model.binding.weight,
              output.positions,
              output.normals!,
            ].map(hash),
          )
        ).join(':');
        if (digests[key] && digests[key] !== signature) throw Error('Warp grid changed');
        digests[key] = signature;
      }
      editor().setWarpPointSettings({ radius: 0 }, 'end');
      const point = originalHit.point.toArray() as Vec3;
      editor().addWarpPoint({ partId: 'scan', point, normal: [0, 0, 1] }, originalHit.faceIndex);
      const id = editor().warp!.points[0].id;
      const release = performance.now();
      editor().moveWarpPoints([{ id, target: [point[0], point[1], point[2] + 1] }], 'end');
      add('release', performance.now() - release);
      do {
        await commit();
        if (performance.now() - release > 15000) throw Error('Warp did not settle');
      } while (editor().warp?.settling);
      const pick = performance.now();
      const movedHit = raycaster.intersectObject(target, false)[0];
      add('movedPick', performance.now() - pick);
      if (!movedHit || movedHit.point.z <= point[2] + 0.5)
        throw Error('Ray hit the original scan after the edit');
      const apply = performance.now();
      if (!editor().applyWarp()) throw Error('Failed to apply the surface');
      add('apply', performance.now() - apply);
      await commit();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      add('applyFrame', performance.now() - apply);
      const applied = editor().scene.parts[0].geometry;
      const appliedHit = raycaster.intersectObject(mesh('scan'), false)[0];
      if (applied === geometry || !applied.boundsTree || !appliedHit?.point.equals(movedHit.point))
        throw Error('Applied mesh mismatch');
      const updated = (
        await Promise.all(
          ['position', 'normal'].map((key) => hash(applied.attributes[key].array as Float32Array)),
        )
      ).join(':');
      if (digests.applied && digests.applied !== updated)
        throw Error('Warp edits changed between trials');
      digests.applied = updated;
      editor().cancelWarp();
      editor().setTool('select');
      editor().undo();
      await commit();
      if (editor().scene.parts[0].geometry !== geometry || mesh('scan') !== target)
        throw Error('Warp undo failed');
    }
    return { samples, digests };
  });
  console.log(JSON.stringify({ digests: result.digests }));
  report(result.samples);
});

test('compares settings in the mesh dialog through the next ready frame', async ({ page }) => {
  test.setTimeout(120_000);
  const scene = await lightingScene(page, 'sample');
  await scene.evaluate(async ({ editor, commit }) => {
    const { BoxGeometry }: typeof import('three') = (window as any).__lightingTest.three;
    const geometry = new BoxGeometry(10, 10, 10, 128, 128, 128);
    const source = { ...editor().scene.parts[0], id: 'box', geometry, locked: false };
    editor().setScene({ name: 'Comparison', parts: [source], joints: [] });
    editor().select(source.id);
    await commit();
  });
  const samples: Record<string, number[]> = {};
  for (let run = 0; run <= 7; run++) {
    await scene.evaluate(({ editor }) => editor().setModal('mesh'));
    const dialog = page.getByRole('dialog');
    const prepare = async (label: string) => {
      const result = await dialog
        .getByRole('button', { name: 'Prepare mesh' })
        .evaluate(async (button) => {
          if (!(button instanceof HTMLButtonElement)) throw Error('Expected a prepare button');
          const root = button.closest('[role=dialog]')!;
          const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
          await frame();
          const start = performance.now();
          button.click();
          do {
            await frame();
            const error = root.querySelector('[role=alert]');
            if (error) throw Error(error.textContent ?? 'Preparation failed');
            const ready = root.querySelector('[role=status].export-note');
            if (ready) return { ms: performance.now() - start, text: ready.textContent };
          } while (performance.now() - start < 10000);
          throw Error('No prepared result');
        });
      (samples[label + (run ? '' : 'First')] ??= []).push(result.ms);
      expect(result.text).toMatch(/^Ready:/);
      return result.text;
    };
    const first = await prepare('dialogReduceFrame');
    const ratio = dialog.getByLabel('Triangles to keep (%)');
    await ratio.fill('45');
    expect(await prepare('dialogChangeFrame')).not.toBe(first);
    await ratio.fill('25');
    expect(await prepare('dialogReturnFrame')).toBe(first);
    await dialog.getByRole('radio', { name: 'Voxel remesh' }).click();
    const remeshed = await prepare('dialogRemeshFrame');
    await dialog.getByRole('radio', { name: 'Decimate' }).click();
    expect(await prepare('dialogBackToReduceFrame')).toBe(first);
    await dialog.getByRole('radio', { name: 'Voxel remesh' }).click();
    expect(await prepare('dialogBackToRemeshFrame')).toBe(remeshed);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
  }
  report(samples);
});

test('loads a visible scan through picking and Auto display preparation', async ({ page }) => {
  test.setTimeout(180_000);
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(
    async ({ editor, commit, drawMesh, root, part, gl, useDisplayPerformance }) => {
      const { BoxGeometry }: typeof import('three') = (window as any).__lightingTest.three;
      const api: typeof import('../../src/core/files') = (window as any).__workflows;
      const n = 256;
      const fixture: Part = {
        ...editor().scene.parts[0],
        geometry: new BoxGeometry(60, 40, 30, n, n, n),
        position: [0, 0, 0],
        quaternion: [0, 0, 0, 1],
        scale: [1, 1, 1],
      };
      const input = new File([api.exportStl([fixture])], 'scan.stl');
      fixture.geometry.dispose();
      const samples: Record<string, number[]> = {};
      const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
      const signature: string[] = [];
      const digests = new Set<string>();
      useDisplayPerformance.setState({ detail: 'auto' });
      for (let run = 0; run <= 7; run++) {
        editor().setScene({ name: 'Import', parts: [], joints: [] });
        await commit();
        const start = performance.now();
        const record = (name: string) => {
          (samples[name + (run ? '' : 'First')] ??= []).push(performance.now() - start);
        };
        const [added] = await api.importModels([input], { units: 'mm', up: 'auto', center: false });
        const source = added.geometry;
        if (source.attributes.position.count !== n * n * 36) throw Error('STL input changed');
        record('scanDecode');
        editor().addParts([added]);
        let first = false,
          picked = false,
          moving = false;
        while (!picked || !moving) {
          await frame();
          if (performance.now() - start > 30000)
            throw Error('Loading stalled ' + [first, picked, moving]);
          if (!useDisplayPerformance.getState().moving)
            useDisplayPerformance.setState({ moving: true });
          const mesh = part(added.id);
          if (!mesh) continue;
          if (!first) {
            drawMesh(mesh);
            record('scanVisible');
            first = true;
          }
          if (!picked && source.boundsTree) {
            drawMesh(mesh);
            const ray = root.raycaster;
            ray.ray.origin.set(0.13, 0.46, 110).applyMatrix4(mesh.matrixWorld);
            ray.ray.direction.set(0, 0, -1).transformDirection(mesh.matrixWorld);
            const hit = ray.intersectObject(mesh, false)[0];
            if (!hit || hit.faceIndex == null) throw Error('Picking failed');
            record('scanPick');
            picked = true;
            signature.push(JSON.stringify([hit.faceIndex, ...hit.point.toArray()]));
          }
          if (!moving && mesh.geometry !== source) {
            drawMesh(mesh);
            if (
              !mesh.geometry.index?.count ||
              mesh.geometry.index.count >= source.attributes.position.count
            )
              throw Error('Missing proxy');
            record('scanMotion');
            moving = true;
          }
        }
        record('scanBoth');
        const proxy = part(added.id).geometry;
        const hashes = [];
        for (const attribute of [proxy.index, proxy.attributes.position, proxy.attributes.normal]) {
          if (!attribute) throw Error('Incomplete motion mesh');
          const array = attribute.array;
          const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength).slice();
          const digest = await crypto.subtle.digest('SHA-256', bytes);
          hashes.push(
            Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join(''),
          );
        }
        digests.add(hashes.join(':'));
      }
      if (new Set(signature).size !== 1) throw Error('Different hits across imports');
      if (digests.size !== 1) throw Error('Different motion meshes across imports');
      return { samples, signature: signature[0], motion: [...digests][0], error: gl.getError() };
    },
  );
  expect(result.error).toBe(0);
  console.log(JSON.stringify({ scanHit: result.signature, motion: result.motion }));
  report(result.samples);
});

test('opens and reconciles a saved scene with a simulated Drive response', async ({ page }) => {
  test.setTimeout(120_000);
  const scene = await lightingScene(page, 'sample');
  const result = await scene.evaluate(async ({ editor }) => {
    const { SphereGeometry }: typeof import('three') = (window as any).__lightingTest.three;
    const {
      GoogleDriveClient,
      sceneFileBlob,
    }: typeof import('../../src/core/google-drive') & typeof import('../../src/core/scene-file') = (
      window as any
    ).__workflows;
    const geometry = new SphereGeometry(50, 1024, 256);
    const document = {
      name: 'Test',
      parts: [{ ...editor().scene.parts[0], id: 'fixture', geometry }],
      joints: [],
    };
    const data = await sceneFileBlob(document);
    if (data.size < 8 * 1024 * 1024) throw Error('Missing dense fixture');
    const last = new Uint8Array(await data.slice(-1).arrayBuffer());
    last[0] ^= 1;
    const different = new Blob([data.slice(0, -1), last]);
    const file = { id: 'test', name: 'Test.kitbash', version: '2' };
    const binding = { id: file.id, version: '1', pendingWriteId: 'retry' };
    const samples: Record<string, number[]> = {};
    const client = new GoogleDriveClient(() => 'fixture');
    const original = window.fetch;
    let body = data;
    const requests: string[] = [];
    try {
      // Only measure the client and its Blob reads. No requests leave the page.
      window.fetch = async (url, options) => {
        if (options?.method && options.method !== 'GET') throw Error('Unexpected write');
        if (String(url).endsWith('?alt=media')) {
          requests.push('read');
          return new Response(body);
        }
        requests.push('metadata');
        return Response.json(file);
      };
      for (let run = 0; run <= 7; run++) {
        for (const label of ['openDrive', 'retryDrive', 'conflictDrive']) {
          body = label === 'conflictDrive' ? different : data;
          requests.length = 0;
          const signal = new AbortController().signal;
          const start = performance.now();
          if (label === 'openDrive') {
            const { scene } = await client.open(file.id, signal);
            const opened = scene.parts[0].geometry;
            if (opened.index?.count !== geometry.index?.count) throw Error('Incomplete file');
            opened.dispose();
          } else {
            let conflict = false;
            try {
              const result = await client.save(document, binding, signal, () => {});
              if (result.version !== file.version) throw Error('Stale revision');
            } catch (error) {
              if ((error as { kind?: string }).kind !== 'conflict') throw error;
              conflict = true;
            }
            if (conflict !== (body === different)) throw Error('Incorrect content comparison');
          }
          (samples[label + (run ? '' : 'First')] ??= []).push(performance.now() - start);
          if (requests.join() !== 'metadata,read,metadata') throw Error('Missing revision check');
        }
      }
    } finally {
      window.fetch = original;
      geometry.dispose();
    }
    const digest = await crypto.subtle.digest('SHA-256', await data.arrayBuffer());
    return { samples, bytes: data.size, digest: Array.from(new Uint8Array(digest)).join('.') };
  });
  console.log(JSON.stringify({ driveBytes: result.bytes, driveDigest: result.digest }));
  report(result.samples);
});

for (const count of [500, 1_500]) {
  test(`opens a saved assembly, selects all, duplicates and downloads a copy (${count} parts)`, async ({
    page,
  }) => {
    await editSavedAssembly(page, count);
  });
}

async function editSavedAssembly(page: Page, count: number) {
  test.setTimeout(180_000);
  const scene = await lightingScene(page, 'sample');
  const suffix = count === 500 ? '' : String(count);
  const fixture = await scene.evaluateHandle(async ({ editor, commit, gl, part }, count) => {
    const { BoxGeometry }: typeof import('three') = (window as any).__lightingTest.three;
    const { sceneFileBlob }: typeof import('../../src/core/scene-file') = (window as any)
      .__workflows;
    const columns = 25;
    const parts = Array.from({ length: count }, (_, i): Part => ({
      id: 'p' + i,
      name: 'Piece ' + i,
      source: 'Box',
      geometry: new BoxGeometry(2 + i / count, 2, 2, 3, 3, 3),
      color: '#d98b52',
      position: [
        (i % columns) * 4 - (columns - 1) * 2,
        1,
        Math.floor(i / columns) * 4 - (count / columns - 1) * 2,
      ],
      quaternion: [0, 0, 0, 1],
      scale: [1, 1, 1],
      visible: true,
      locked: false,
    }));
    const blob = await sceneFileBlob({ name: 'Plate', parts, joints: [] });
    const file = new File([blob], 'Plate.kitbash');
    const middle = Math.floor(count / 2) + Math.floor(columns / 2);
    const id = parts[middle].id;
    return {
      async open() {
        const input = document.querySelector<HTMLInputElement>('input[accept=".kitbash"]')!;
        const transfer = new DataTransfer();
        transfer.items.add(file);
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        // Confirm on the first frame with the dialog. Automation retries
        // would add a variable delay between decoding and opening the scene.
        const start = performance.now();
        for (;;) {
          await new Promise(requestAnimationFrame);
          const button = document.querySelector<HTMLButtonElement>('[role=dialog] .button.primary');
          if (button?.textContent?.trim() === 'Open scene' && !button.disabled) {
            button.click();
            return;
          }
          if (performance.now() - start > 10_000) throw Error('Missing Open scene confirmation');
        }
      },
      async frame(expected: number, selected?: number) {
        // IDs survive a reopen. Check that the main camera drew the current geometry.
        await commit(id);
        const state = editor();
        if (
          state.scene.parts.length !== expected ||
          part(id).geometry !== state.scene.parts[middle].geometry ||
          !part(state.scene.parts[expected - 1].id) ||
          document.querySelectorAll('.part-row[data-part-id]').length !== expected ||
          (selected !== undefined &&
            (state.selected.length !== selected ||
              document.querySelectorAll('.part-row.selected').length !== selected)) ||
          gl.getError() !== gl.NO_ERROR
        )
          throw Error('The edited plate did not reach the viewport and parts list');
      },
    };
  }, count);
  const save = page.locator('button[aria-label="Save scene"]');
  const samples: Record<string, number[]> = {};
  const digests = new Set<string>();
  for (let run = 0; run <= 7; run++) {
    const start = performance.now();
    await fixture.evaluate((f) => f.open());
    await fixture.evaluate((f, count) => f.frame(count), count);
    // The first open replaces the sample. Repeats replace the previous doubled plate.
    const first = run ? '' : 'First';
    (samples[`assemblyOpen${count}Frame${first}`] ??= []).push(performance.now() - start);
    await page.keyboard.press('ControlOrMeta+a');
    await fixture.evaluate((f, count) => f.frame(count, count), count);
    await page.keyboard.press('ControlOrMeta+d');
    await fixture.evaluate((f, count) => f.frame(2 * count, count), count);
    const saving = page.waitForEvent('download', { timeout: 10_000 });
    await save.evaluate((button: HTMLButtonElement) => button.click());
    const download = await saving;
    const file = await download.path();
    (samples[`assemblyEdit${suffix}${first}`] ??= []).push(performance.now() - start);

    const data = await readFile(file);
    await download.delete();
    const startOfBody = 24 + Number(data.readBigUInt64LE(16));
    const header: BinarySceneHeader = JSON.parse(data.toString('utf8', 24, startOfBody));
    expect(header.version).toBe(3);
    expect(header.bodyLength).toBe(data.length - startOfBody);
    expect(header.geometries).toHaveLength(count);
    expect(new Set(header.parts.map((p) => p.id)).size).toBe(2 * count);
    expect(header.parts.map((p) => p.geometry)).toEqual(
      Array.from({ length: 2 * count }, (_, i) => i % count),
    );
    // Only the duplicate IDs are generated afresh on each run.
    for (let i = count; i < header.parts.length; i++) header.parts[i].id = 'copy-' + i;
    digests.add(
      createHash('sha256')
        .update(JSON.stringify(header))
        .update(data.subarray(startOfBody))
        .digest('hex'),
    );
  }
  expect(digests.size).toBe(1);
  console.log(JSON.stringify({ [`assemblyDigest${suffix}`]: [...digests][0] }));
  report(samples);
}
