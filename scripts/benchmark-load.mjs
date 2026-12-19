// Compare production builds, alternating order to limit warmup and thermal bias.
// Each trial gets a fresh origin's storage, an empty HTTP cache and the same model files.
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { BoxGeometry, Mesh } from 'three';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { preview } from 'vite';

const runs = Number(process.env.KITBASHER_LOAD_RUNS ?? 7);
const touch = process.env.KITBASHER_TOUCH_LOAD === '1';
const resume = process.env.KITBASHER_RESUME_LOAD === '1';
const live = process.env.KITBASHER_LIVE_LOAD === '1';
if (resume && live) throw Error('A shared scene has no local recovery.');
// Add 185 independent meshes inside the Scout's bounds to expose request
// latency. Keep the opening camera, mesh pick and 20 model imports the same.
const details = live && process.env.KITBASHER_LIVE_MANY === '1' ? 185 : 0;
const directories = process.argv.length > 2 ? process.argv.slice(2) : ['dist'];
const builds = [];
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] });
const box = new Mesh(new BoxGeometry(20, 20, 20, 10, 10, 10));
const stl = Buffer.from(new STLExporter().parse(box, { binary: true }).buffer);

async function resetScene(call) {
  await call('new_scene', { sample: true, discard_unsaved: true });
  if (details)
    await call('add_parts', {
      parts: Array.from({ length: details }, (_, i) => ({
        id: 'detail-' + i,
        name: 'Detail ' + i,
        position: [((i % 15) - 7) * 0.4, 4 + Math.floor(i / 15) * 0.4, 0],
        shapes: [{ type: 'box', size: [0.3, 0.3, 0.3] }],
      })),
    });
}

async function startLive(directory) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const server = new Client({ name: 'benchmark', version: '1.0.0' });
  await server.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve(directory, '../dist-mcp/kitbasher-mcp.js')],
    }),
  );
  try {
    const call = async (name, args) => {
      const result = await server.callTool({ name, arguments: args });
      if (result.isError) throw Error(result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    await resetScene(call);
    const { url } = await call('open_live_view', { open_browser: false });
    return { directory, server, url, call };
  } catch (error) {
    await server.close();
    throw error;
  }
}

async function measure(context, url, shaped, counts, reopening = false) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    if (touch) {
      const client = await page.context().newCDPSession(page);
      await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    }
    if (shaped) {
      const network = await page.context().newCDPSession(page);
      await network.send('Network.enable');
      await network.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 40,
        downloadThroughput: 10e6 / 8,
        uploadThroughput: 5e6 / 8,
      });
    }
    if (live && counts.length)
      await page.addInitScript(() => {
        // Observe the tab's actual stream. Another connection would duplicate
        // the network traffic and compete with the upload under test.
        window.EventSource = class extends EventSource {
          constructor(...args) {
            super(...args);
            this.addEventListener('scene', (event) => {
              if (event.data.includes('"name":"Benchmark assembly"'))
                performance.mark('rename-echo');
            });
          }
        };
      });
    await page.addInitScript((reopening) => {
      // The sample uses non-indexed meshes. Wait for a draw to the visible buffer
      // and the following animation frame, then verify that the mesh can be picked.
      performance.setResourceTimingBufferSize(1024);
      const proto = WebGL2RenderingContext.prototype;
      const draw = proto.drawArrays;
      proto.drawArrays = function (mode, first, count) {
        draw.call(this, mode, first, count);
        if (
          mode === this.TRIANGLES &&
          // On a return visit, require the imported 1,200-triangle box.
          // The bundled sample may appear while IndexedDB is still loading.
          (reopening
            ? count === 3600 && document.querySelector('.part-select[title="box-0"]')
            : count >= 900) &&
          this.canvas.matches?.('.viewport canvas') &&
          !this.getParameter(this.FRAMEBUFFER_BINDING)
        ) {
          proto.drawArrays = draw;
          requestAnimationFrame(() => performance.mark('sample-frame'));
        }
      };
      const observer = new MutationObserver(() => {
        if (document.querySelector('.part-row[data-part-id=shoulder-R].selected')) {
          performance.mark('selected');
          observer.disconnect();
        }
      });
      observer.observe(document, {
        subtree: true,
        attributes: true,
        attributeFilter: ['class'],
      });
    }, reopening);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => performance.getEntriesByName('sample-frame').length);
    const canvas = await page.locator('.viewport canvas').boundingBox();
    const x = canvas.x + canvas.width * 0.62;
    const y = canvas.y + canvas.height * 0.37;
    if (touch) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
    await page.waitForFunction(() => performance.getEntriesByName('selected').length, null, {
      timeout: 3000,
    });
    const results = await page.evaluate(() => {
      const requests = performance.getEntriesByType('resource');
      const assets = requests.filter((e) => e.name.endsWith('.js'));
      const meshes = requests.filter((e) => e.name.includes('/live/geometry/'));
      return {
        frameMs: performance.getEntriesByName('sample-frame')[0].startTime,
        pickMs: performance.getEntriesByName('selected')[0].startTime,
        jsBytes: assets.reduce((n, e) => n + e.encodedBodySize, 0),
        decodedJsBytes: assets.reduce((n, e) => n + e.decodedBodySize, 0),
        jsTransferBytes: assets.reduce((n, e) => n + e.transferSize, 0),
        ...(meshes.length && {
          meshRequests: meshes.length,
          meshBytes: meshes.reduce((n, e) => n + e.encodedBodySize, 0),
          decodedMeshBytes: meshes.reduce((n, e) => n + e.decodedBodySize, 0),
        }),
      };
    });
    for (const count of counts) {
      await page.getByRole('button', { name: 'Import parts', exact: true }).click();
      await page.getByLabel('Choose model files').setInputFiles(
        Array.from({ length: count }, (_, i) => ({
          name: 'box-' + i + '.stl',
          mimeType: 'model/stl',
          buffer: stl,
        })),
      );
      const submit = page
        .getByRole('dialog')
        .getByRole('button', { name: 'Import parts', exact: true });
      await submit.waitFor();
      const ms = await submit.evaluate((button, count) => {
        const rows = () => document.querySelectorAll('.part-row').length;
        const expected = rows() + count;
        const start = performance.mark('import-start').startTime;
        return new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('Import did not finish')), 15000);
          const observer = new MutationObserver(() => {
            if (rows() !== expected) return;
            observer.disconnect();
            clearTimeout(timeout);
            resolve(performance.now() - start);
          });
          observer.observe(document.body, { childList: true, subtree: true });
          button.click();
        });
      }, count);
      results[count === 1 ? 'singleMs' : 'batchMs'] = ms;
      if (live) {
        await page.waitForFunction(() =>
          performance.getEntriesByType('resource').some((e) => e.name.endsWith('/live/edit')),
        );
        const upload = await page.evaluate((count) => {
          const start = performance.getEntriesByName('import-start')[0].startTime;
          const resources = performance
            .getEntriesByType('resource')
            .filter((e) => e.startTime >= start);
          const uploads = resources.filter((e) => e.name.includes('/live/geometry/'));
          const edit = resources.find((e) => e.name.endsWith('/live/edit'));
          const meshes = uploads.flatMap((e) => e.name.split('/').at(-1).split(','));
          if (meshes.length !== count || new Set(meshes).size !== count || !edit)
            throw Error('Incomplete mesh upload');
          return {
            uploadMs: edit.responseEnd - uploads[0].startTime,
            uploadRequests: uploads.length,
          };
        }, count);
        Object.assign(results, upload);
        await page.getByTitle('Rename assembly').click();
        const name = page.getByRole('textbox', { name: 'Assembly name' });
        await name.fill('Benchmark assembly');
        await name.evaluate((field) =>
          field.addEventListener('keydown', () => performance.mark('rename-start'), {
            once: true,
            capture: true,
          }),
        );
        await name.press('Enter');
        await page.waitForFunction(() => performance.getEntriesByName('rename-echo').length);
        results.renameMs = await page.evaluate(
          () => performance.measure('rename', 'rename-start', 'rename-echo').duration,
        );
      }
    }
    if (resume) {
      await page.locator('.part-select[title="box-0"]').waitFor();
      if (!reopening) await page.getByText('Saved locally', { exact: true }).waitFor();
    }
    if (errors.length) throw new Error(errors.join('\n'));
    return results;
  } finally {
    await page.close();
  }
}

try {
  for (const directory of directories) {
    if (live) {
      builds.push(await startLive(directory));
      continue;
    }
    const server = await preview({
      configFile: false,
      appType: 'mpa',
      build: { outDir: resolve(directory) },
      preview: { host: '127.0.0.1', port: 0 },
    });
    builds.push({ directory, server, url: server.resolvedUrls.local[0] + 'workbench/' });
  }
  for (const shaped of [false, true]) {
    const network = shaped ? '10 Mbps, 40 ms latency' : 'loopback';
    for (const build of builds) build.rows = [];
    for (let i = 0; i < runs; i++) {
      for (const build of i % 2 ? [...builds].reverse() : builds) {
        const context = await browser.newContext(
          touch
            ? {
                viewport: { width: 1280, height: 900 },
                deviceScaleFactor: 2,
                hasTouch: true,
                isMobile: true,
              }
            : { viewport: { width: 1440, height: 1000 } },
        );
        try {
          if (resume) await measure(context, build.url, shaped, [1]);
          const row = await measure(
            context,
            build.url,
            shaped,
            live || resume ? [] : [1, 20],
            resume,
          );
          if (live) {
            const repeat = await measure(context, build.url, shaped, [20]);
            row.repeatFrameMs = repeat.frameMs;
            row.repeatPickMs = repeat.pickMs;
            row.repeatJsTransferBytes = repeat.jsTransferBytes;
            row.uploadMs = repeat.uploadMs;
            row.uploadRequests = repeat.uploadRequests;
            row.renameMs = repeat.renameMs;
            const scene = await build.call('get_scene', {});
            if (scene.name !== 'Benchmark assembly')
              throw Error('The host did not receive the rename');
            if (scene.part_count !== 35 + details)
              throw Error('The host did not receive all 20 imports');
            // Reset only the disposable MCP server started by this script.
            await resetScene(build.call);
          }
          build.rows.push(row);
          console.error(build.directory, network, i + 1, JSON.stringify(row));
        } finally {
          await context.close();
        }
      }
    }
    for (const { directory, rows } of builds) {
      const medians = Object.fromEntries(
        Object.keys(rows[0]).map((key) => {
          const values = rows.map((row) => row[key]).sort((a, b) => a - b);
          return [key, values[Math.floor(runs / 2)]];
        }),
      );
      console.log(
        JSON.stringify({
          directory,
          network,
          chrome: browser.version(),
          touch,
          runs,
          medians,
          rows,
        }),
      );
    }
  }
} finally {
  await browser.close();
  for (const { server } of builds) await server.close();
}
