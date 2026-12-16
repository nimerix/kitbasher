/** Focused UI references from a fresh Scout sample; never uses an existing tab.
 * Run with a dev server: npm run docs:capture:reference [-- --only=file-menu]
 */
import { chromium, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const baseURL = process.env.DOCS_CAPTURE_URL ?? 'http://127.0.0.1:5173';
const output = fileURLToPath(new URL('../public/docs/images/reference/', import.meta.url));
const only = process.argv.find((arg) => arg.startsWith('--only='))?.slice(7);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-swiftshader'],
});
const dimensions = {};
try {
  const encoder = await browser.newPage();
  const capture = async (name, prepare, clip) => {
    if (only && only !== name) return;
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(new URL('/workbench/', baseURL).href);
      await page.locator('.part-select[title="Torso shell"]').waitFor();
      await page.evaluate(async () => {
        const { useEditor } = await import('/src/core/store.ts');
        const { createSample } = await import('/src/core/sample.ts');
        useEditor.getState().setScene(createSample());
        useEditor.getState().select('torso');
      });
      await prepare(page);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(700);
      const png = await page.screenshot({ type: 'png', animations: 'disabled', clip });
      const encoded = await encoder.evaluate(async (base64) => {
        const image = new Image();
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        canvas.getContext('2d').drawImage(image, 0, 0);
        return {
          data: canvas.toDataURL('image/webp', 0.92).split(',')[1],
          width: image.width,
          height: image.height,
        };
      }, png.toString('base64'));
      expect(errors, `${name} page errors`).toEqual([]);
      await writeFile(`${output}${name}.webp`, Buffer.from(encoded.data, 'base64'));
      dimensions[name] = { width: encoded.width, height: encoded.height };
      console.log(`Captured ${name}.webp (${encoded.width} × ${encoded.height})`);
    } finally {
      await context.close();
    }
  };
  const unchanged = async () => {};
  const upperLeft = { x: 0, y: 0, width: 760, height: 500 };
  const right = { x: 680, y: 0, width: 760, height: 800 };

  await capture(
    'file-menu',
    async (page) => {
      await page.getByRole('button', { name: 'File', exact: true }).click();
      await expect(page.locator('.dropdown-menu')).toBeVisible();
    },
    upperLeft,
  );
  await capture('toolbar', unchanged, { x: 0, y: 0, width: 1440, height: 164 });
  await capture('placement-settings', unchanged, { x: 960, y: 52, width: 480, height: 100 });
  await capture(
    'parts-controls',
    async (page) => {
      await page.getByRole('button', { name: 'Hide Power pack', exact: true }).click();
      await page.locator('.part-select[title="Torso shell"]').hover();
    },
    { x: 0, y: 96, width: 760, height: 790 },
  );
  await capture(
    'camera-controls',
    async (page) => {
      await page.getByRole('button', { name: /^Orbit tool/ }).click();
    },
    { x: 472, y: 276, width: 650, height: 540 },
  );
  await capture(
    'view-menu',
    async (page) => {
      await page.getByRole('button', { name: 'Perspective', exact: true }).click();
    },
    { x: 260, y: 96, width: 760, height: 440 },
  );
  await capture('isolation', async (page) => {
    await page.keyboard.press('i');
    await page.getByRole('switch', { name: 'Nearby surfaces', exact: true }).click();
    await expect(page.getByRole('spinbutton', { name: 'Nearby distance in mm' })).toBeVisible();
    await expect(page.locator('.isolation-nearby .spin')).toHaveCount(0);
  });
  await capture(
    'context-actions',
    async (page) => {
      await page.locator('.part-select[title="Torso shell"]').click({ button: 'right' });
      await expect(page.getByRole('menu', { name: 'Component actions' })).toBeVisible();
    },
    { x: 0, y: 96, width: 760, height: 864 },
  );
  await capture(
    'brush-settings',
    async (page) => {
      await page.keyboard.press('b');
      await page
        .locator('canvas')
        .first()
        .click({ button: 'right', position: { x: 320, y: 220 } });
      const brush = page.getByRole('dialog', { name: 'Paint brush settings' });
      await expect(brush).toBeVisible();
      await brush.getByRole('switch', { name: 'Restrict brush to seed plane' }).click();
    },
    { x: 260, y: 96, width: 890, height: 864 },
  );
  await capture(
    'precision-controls',
    async (page) => {
      await page.keyboard.press('g');
      await expect(page.getByRole('group', { name: 'Move by step' })).toBeVisible();
    },
    right,
  );
  await capture('reference-plane', async (page) => {
    await page.keyboard.press('a');
    await page.getByRole('button', { name: 'Point to plane', exact: true }).click();
    const target = page.getByRole('combobox', { name: 'Target part or plane' });
    await target.selectOption({ label: 'Ground · XZ' });
    await page
      .locator('.reference-planes')
      .getByRole('button', { name: /Ground/ })
      .click();
  });
  for (const tab of ['navigation', 'markers']) {
    await capture(
      `preferences-${tab}`,
      async (page) => {
        await page.evaluate(async (tab) => {
          (await import('/src/core/preferences.ts')).usePreferences.getState().openPanel(tab);
        }, tab);
        await expect(page.getByRole('tab', { name: new RegExp(tab, 'i') })).toHaveAttribute(
          'aria-selected',
          'true',
        );
        if (tab === 'markers')
          await page.getByRole('radio', { name: 'Callout', exact: true }).click();
      },
      tab === 'markers' ? { x: 680, y: 96, width: 760, height: 864 } : right,
    );
  }
  for (const panel of ['Background activity', 'Notifications']) {
    await capture(
      panel === 'Notifications' ? 'notifications' : 'background-activity',
      async (page) => {
        if (panel === 'Notifications') {
          const download = page.waitForEvent('download');
          await page.getByRole('button', { name: 'Save scene', exact: true }).click();
          await (await download).path();
        } else {
          await page.getByRole('button', { name: 'Interference', exact: true }).click();
        }
        await page.getByRole('button', { name: panel, exact: true }).click();
        await expect(page.getByRole('region', { name: panel, exact: true })).toBeVisible();
        if (panel === 'Background activity') {
          await expect(page.locator('.activity-row.activity-completed')).toBeVisible({
            timeout: 30000,
          });
        }
      },
      { x: 760, y: 0, width: 680, height: 540 },
    );
  }
  await capture(
    'sculpt',
    async (page) => {
      await page.locator('.part-select[title="Torso shell"]').click();
      await page
        .getByRole('toolbar', { name: 'Assembly tools' })
        .getByRole('button', { name: /^Sculpt\b/ })
        .click();
      await expect(page.getByRole('button', { name: 'Draw', exact: true })).toBeVisible();
    },
    right,
  );
  await capture('warp', async (page) => {
    await page.locator('.part-select[title="Torso shell"]').click();
    await page.keyboard.press('w');
    await page.getByRole('radio', { name: 'Whole part' }).click();
    await page.getByRole('button', { name: 'Lay grid' }).click();
    await expect(page.getByRole('radio', { name: 'Point', exact: true })).toBeVisible();
  });
  await capture('refine', async (page) => {
    // A synthetic scan: the softened block of the Refine end-to-end tests.
    await page.evaluate(async () => {
      // The store module as the app loaded it, so the scene reaches the running editor.
      const store = performance
        .getEntriesByType('resource')
        .map((entry) => entry.name)
        .find((url) => /\/src\/core\/store\.ts(?:\?.*)?$/.test(url));
      const { useEditor, refineSolved } = await import(store);
      window.refineCapture = { useEditor, refineSolved };
      const { softBox } = await import('/tests/helpers/soft-edges.ts');
      const geometry = softBox([4, 3, 2], 0.6, { step: 0.2, ripple: 0.04, noise: 0.008 });
      useEditor.getState().setScene({
        name: 'Refine',
        joints: [],
        parts: [
          {
            id: 'block',
            name: 'Scanned block',
            geometry,
            position: [0, 0, 0],
            quaternion: [0, 0, 0, 1],
            scale: [1, 1, 1],
            color: '#d4a272',
            visible: true,
            locked: false,
            source: 'Scanned block',
          },
        ],
      });
      useEditor.getState().select('block');
    });
    await page.locator('.part-select[title="Scanned block"]').waitFor();
    await page.keyboard.press('e');
    await page.waitForFunction(
      () => window.refineCapture.useEditor.getState().refine?.stage === 'ready',
      null,
      { timeout: 60000 },
    );
    await expect(page.getByRole('radio', { name: 'Edge', exact: true })).toBeChecked();
    // A fixed pose that keeps both guides and their handles clear of the camera overlay.
    const ndcOf = (world) =>
      page.evaluate(async (world) => {
        const url = performance
          .getEntriesByType('resource')
          .map((entry) => entry.name)
          .find((url) => url.includes('/@react-three_fiber.js'));
        const root = (await import(url))._roots.get(document.querySelector('canvas')).store;
        const { camera, controls, invalidate } = root.getState();
        if (!world) {
          camera.position.set(9, 6.6, 21);
          camera.up.set(0, 1, 0);
          controls.target.set(0, 0, 0);
          controls.update();
          invalidate();
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          return null;
        }
        return camera.position.clone().fromArray(world).project(camera).toArray();
      }, world);
    await ndcOf(null);
    const canvas = await page.locator('canvas').first().boundingBox();
    // The crest of a rounded edge of the block: 0.6 mm fillets on a block of half size 4, 3, 2.
    const inset = 0.6 - 0.6 / Math.SQRT2;
    const click = async (world) => {
      const ndc = await ndcOf(world);
      await page.mouse.click(
        canvas.x + ((ndc[0] + 1) * canvas.width) / 2,
        canvas.y + ((1 - ndc[1]) * canvas.height) / 2,
      );
    };
    const features = () =>
      page.evaluate(() => {
        const { useEditor, refineSolved } = window.refineCapture;
        const refine = useEditor.getState().refine;
        return refine.features.map((f) => ({
          state: f.state,
          selected: refine.selected.includes(f.id),
          solved: !!refineSolved(refine, f),
        }));
      });
    await click([-3, 3 - inset, 2 - inset]);
    await click([3, 3 - inset, 2 - inset]);
    await expect(page.getByText('0 accepted · 1 proposed')).toBeVisible();
    await page.getByRole('button', { name: 'Accept', exact: true }).click();
    await expect
      .poll(async () => (await features()).map((f) => f.state), { timeout: 30000 })
      .toEqual(['accepted']);
    await click([4 - inset, 2, 2 - inset]);
    await click([4 - inset, -2, 2 - inset]);
    await expect
      .poll(async () => (await features())[1], { timeout: 30000 })
      .toEqual({ state: 'pending', selected: true, solved: true });
    await expect(page.getByText('1 accepted · 1 proposed')).toBeVisible();
  });
  await capture('refine-seams', async (page) => {
    // Raise a narrow seam between the two rows of studs on the synthetic scan.
    await page.evaluate(async () => {
      const { useEditor } = await import('/src/core/store.ts');
      const { rivetedPlate } = await import('/tests/helpers/soft-edges.ts');
      const { geometry } = rivetedPlate({ indexed: true, ripple: 0.02, noise: 0.004 });
      const p = geometry.getAttribute('position');
      for (let i = 0; i < p.count; i++)
        if (p.getY(i) > 0.24) p.setY(i, p.getY(i) + 0.18 * Math.exp(-((p.getZ(i) / 0.1) ** 2)));
      geometry.computeVertexNormals();
      const part = useEditor.getState().scene.parts.find((p) => p.id === 'torso');
      useEditor.getState().setScene({
        name: 'Surface repair',
        joints: [],
        parts: [
          {
            ...part,
            id: 'plate',
            name: 'Scanned plate',
            geometry,
            source: 'Scanned plate',
            position: [0, 0, 0],
            quaternion: [0, 0, 0, 1],
            scale: [1, 1, 1],
            color: '#9ba6b7',
          },
        ],
      });
      useEditor.getState().select('plate');
      useEditor.getState().setView({ grid: false });
    });
    await page.keyboard.press('e');
    await page.getByRole('radio', { name: 'Detect', exact: true }).click();
    await page.getByRole('radio', { name: 'Surfaces', exact: true }).click();
    const minimum = page.getByRole('spinbutton', { name: 'Minimum length' });
    await minimum.fill('0.7');
    await minimum.press('Enter');
    await page.getByRole('button', { name: 'Find surfaces' }).click();
    await page.getByRole('button', { name: 'Edit seams' }).click();
    const spots = await page.evaluate(async () => {
      const url = performance
        .getEntriesByType('resource')
        .map((e) => e.name)
        .find((u) => u.includes('/@react-three_fiber.js'));
      const canvas = document.querySelector('canvas');
      const { camera, controls, invalidate } = (await import(url))._roots
        .get(canvas)
        .store.getState();
      camera.position.set(3, 9, 10);
      controls.target.set(0, 0, 0);
      controls.update();
      invalidate();
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const box = canvas.getBoundingClientRect();
      return [-2.55, 2.55].map((x) => {
        const point = camera.position.clone().set(x, 0.68, 0).project(camera);
        return [box.x + ((point.x + 1) * box.width) / 2, box.y + ((1 - point.y) * box.height) / 2];
      });
    });
    await page.mouse.move(...spots[0]);
    await page.mouse.down();
    await page.mouse.move(...spots[1], { steps: 48 });
    await page.mouse.up();
    await page.mouse.move(28, 32);
    await expect(page.getByRole('button', { name: 'Fit across seams' })).toBeEnabled();
  });
  const reconstruction = async (page, cable = false) => {
    // Use the geometry tests' scanned socket and curved, ribbed cable.
    await page.evaluate(async (cable) => {
      // Vite can version the live store URL after a worker edit.
      const editor = performance
        .getEntriesByType('resource')
        .find(({ name }) => new URL(name).pathname === '/src/core/store.ts');
      const { useEditor } = await import(editor.name);
      const { presetLighting } = await import('/src/core/lighting.ts');
      const geometry = cable
        ? (await import('/tests/helpers/soft-edges.ts')).ribbedBend(0.67, 0.39).geometry
        : (await import('/tests/helpers/soft-socket.ts')).bowl(0.075);
      if (cable) geometry.computeVertexNormals();
      const name = cable ? 'Ribbed cable' : 'Scanned socket';
      const part = useEditor.getState().scene.parts.find((p) => p.id === 'torso');
      useEditor.getState().setScene({
        name: 'Curved surfaces',
        joints: [],
        parts: [
          {
            ...part,
            id: 'scan',
            name,
            geometry,
            source: name,
            position: [0, 0, 0],
            quaternion: [0, 0, 0, 1],
            scale: [1, 1, 1],
            color: '#9ba6b7',
          },
        ],
      });
      useEditor.getState().select('scan');
      useEditor.getState().setLighting(presetLighting('headlight'), false);
      useEditor.getState().setView({ grid: false });
    }, cable);
    await page
      .locator(`.part-select[title="${cable ? 'Ribbed cable' : 'Scanned socket'}"]`)
      .waitFor();
    await page.keyboard.press('e');
    await page.getByRole('radio', { name: 'Clean', exact: true }).click();
    await page.getByRole('radio', { name: 'Reconstruct', exact: true }).click();
    await page.getByRole('button', { name: 'Reconstruct surface' }).click();
    await page.getByRole('switch', { name: 'Fit colors' }).click();
    if (cable) {
      await page.getByRole('radio', { name: 'Exclude', exact: true }).click();
      const radius = page.getByRole('spinbutton', { name: 'Brush radius', exact: true });
      await radius.fill('0.42');
      await radius.press('Enter');
    }
    const points = await page.evaluate(async (cable) => {
      const url = performance
        .getEntriesByType('resource')
        .map((e) => e.name)
        .find((u) => u.includes('/@react-three_fiber.js'));
      const { camera, controls, invalidate } = (await import(url))._roots
        .get(document.querySelector('canvas'))
        .store.getState();
      if (cable) {
        camera.position.set(1.73, 2.37, 11.95);
        controls.target.set(1.73, 2.37, 0);
      } else {
        camera.position.set(-2.5, 9.4, 6.8);
        controls.target.set(0, 0.38, 0);
      }
      controls.update();
      invalidate();
      if (!cable) return;
      camera.updateMatrixWorld();
      const box = document.querySelector('canvas').getBoundingClientRect();
      return [0.7, 0.82, 0.94, 1.06].map((t) => {
        const p = camera.position
          .clone()
          .set(4.3 * Math.cos(t), 4.3 * Math.sin(t), 0.67)
          .project(camera);
        return [box.x + ((p.x + 1) * box.width) / 2, box.y + ((1 - p.y) * box.height) / 2];
      });
    }, cable);
    if (points) {
      await page.mouse.move(...points[0]);
      await page.mouse.down();
      for (const p of points.slice(1)) await page.mouse.move(...p, { steps: 8 });
      await page.mouse.up();
      await expect(page.getByRole('button', { name: 'Clear exclusions' })).toBeVisible();
    }
    await page.mouse.move(28, 32);
  };
  await capture('reconstruct', reconstruction);
  await capture('exclude', (page) => reconstruction(page, true));
  await capture('exploded-view', async (page) => {
    await page.getByRole('slider', { name: 'Exploded view amount' }).fill('65');
  });
  await capture('mobile-panels', async (page) => {
    await page.setViewportSize({ width: 390, height: 844 });
  });
  if (only && !dimensions[only]) throw new Error(`Unknown reference capture: ${only}`);
} finally {
  await browser.close();
}
