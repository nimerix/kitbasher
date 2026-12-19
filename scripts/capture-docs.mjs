/** Capture the original Scout sample in a fresh browser, never a user's open scene.
 * Start npm run dev, then npm run docs:capture. Override DOCS_CAPTURE_URL if needed.
 */
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { prepareSnapCapture } from './docs-snaps.mjs';
import { preparePinCapture } from './docs-pins.mjs';

const baseURL = process.env.DOCS_CAPTURE_URL ?? 'http://127.0.0.1:5173';
const output = fileURLToPath(new URL('../public/docs/images/', import.meta.url));
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 960 },
    deviceScaleFactor: 1,
  });
  const encoder = await browser.newPage();
  await page.goto(new URL('/workbench/', baseURL).href);
  await page.locator('canvas').first().waitFor();
  await page.locator('.part-select[title="Torso shell"]').waitFor();
  const reset = async () => {
    if (await page.locator('.display-popover').isVisible()) await page.keyboard.press('Escape');
    await page.evaluate(async () => {
      const { useEditor } = await import('/src/core/store.ts');
      const { clearNotifications } = await import('/src/core/activity.ts');
      clearNotifications();
      const { createSample } = await import('/src/core/sample.ts');
      const { usePreferences } = await import('/src/core/preferences.ts');
      const { useDrive } = await import('/src/core/drive-sync.ts');
      usePreferences.getState().closePanel();
      useDrive.setState({ dialogOpen: false });
      useEditor.getState().setScene(createSample());
      useEditor.getState().setLightingPanel(false);
      useEditor.getState().setModal(null);
      useEditor.getState().select('torso');
      useEditor.getState().setTool('select');
      useEditor.getState().setView({
        explode: 0,
        inspection: { ...useEditor.getState().view.inspection, enabled: false },
      });
    });
  };
  const capture = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(600);
    const png = await page.screenshot({ type: 'png', animations: 'disabled' });
    const webp = await encoder.evaluate(async (base64) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext('2d').drawImage(image, 0, 0);
      return canvas.toDataURL('image/webp', 0.9).split(',')[1];
    }, png.toString('base64'));
    await writeFile(`${output}${name}.webp`, Buffer.from(webp, 'base64'));
    console.log(`Captured ${name}.webp`);
  };
  await reset();
  await capture('workbench');
  await page.locator('.part-select[title="Left shoulder"]').click();
  await page.locator('.part-select[title="Right arm"]').click({ modifiers: ['Shift'] });
  await page.keyboard.press('ControlOrMeta+g');
  await page.locator('.part-select[title="Torso shell"]').click();
  await page.getByRole('button', { name: 'Lock Right arm', exact: true }).click();
  const search = page.getByRole('textbox', { name: 'Search parts' });
  await search.fill('arm');
  await page.getByRole('button', { name: 'Select 2 matches' }).click();
  await page.mouse.move(0, 0);
  await capture('parts');
  await search.fill('');
  await search.blur();
  await reset();
  await page.keyboard.press('t');
  await capture('transform');
  await reset();
  await page.locator('.part-select[title="Right shoulder"]').click({ modifiers: ['Shift'] });
  await page.getByRole('button', { name: 'Align A', exact: true }).click();
  await page.getByRole('button', { name: '3+ point fit', exact: true }).click();
  await capture('alignment');
  await page.keyboard.press('b');
  await capture('contact-paint');
  await reset();
  await page.keyboard.press('k');
  for (const point of [
    { x: 676, y: 422 },
    { x: 714, y: 448 },
    { x: 738, y: 420 },
  ])
    await page.mouse.click(point.x, point.y);
  const finishAnchors = page.getByRole('button', { name: 'Finish adding anchors', exact: true });
  if (await finishAnchors.isVisible()) await finishAnchors.click();
  await capture('anchors');
  await reset();
  await page.locator('.part-select[title="Right shoulder"]').click({ modifiers: ['Shift'] });
  await page.keyboard.press('j');
  await capture('joints');
  await reset();
  await page.getByRole('button', { name: 'Interference', exact: true }).click();
  await page.getByRole('combobox', { name: 'Inspection scope' }).selectOption('selected');
  await page.locator('.part-select[title="Power pack"]').click({ modifiers: ['Shift'] });
  await page.waitForTimeout(1500);
  await capture('inspection');
  await reset();
  await page.getByTitle('Part colors and lighting', { exact: true }).click();
  await capture('display');
  await reset();
  await page.evaluate(async () =>
    (await import('/src/core/store.ts')).useEditor.getState().setLightingPanel(true),
  );
  await capture('lighting');
  await reset();
  await page.evaluate(async () =>
    (await import('/src/core/store.ts')).useEditor.getState().setModal('import'),
  );
  await capture('import');
  await reset();
  await page.getByRole('button', { name: 'Cut model', exact: true }).click();
  const cut = page.getByRole('dialog', { name: 'Cut model' });
  await cut.getByRole('button', { name: 'Set plane' }).click();
  await cut.getByRole('button', { name: 'Add key' }).click();
  await capture('cut-keys');
  await cut.getByRole('button', { name: 'Preview cut' }).click();
  await cut.getByRole('button', { name: 'Apply cut' }).waitFor();
  await capture('cut-review');
  await cut.getByRole('button', { name: 'Cancel' }).click();
  await reset();
  await page.getByRole('button', { name: 'Hide Power pack', exact: true }).click();
  await page.locator('.part-select[title="Power pack"]').click({ modifiers: ['ControlOrMeta'] });
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByLabel('Export scope').selectOption('selected');
  await page.getByRole('button', { name: /^Review 2 parts/ }).click();
  await page.mouse.move(0, 0);
  await capture('export');
  await reset();
  await page.getByRole('button', { name: /^Google Drive:/ }).click();
  await capture('drive');
  await reset();
  await page.evaluate(async () =>
    (await import('/src/core/preferences.ts')).usePreferences.getState().openPanel('keyboard'),
  );
  await capture('preferences');
  await reset();
  await page.evaluate(async () =>
    (await import('/src/core/store.ts')).useEditor.getState().setModal('mesh'),
  );
  await capture('mesh-processing');
  await reset();
  await page.evaluate(async () =>
    (await import('/src/core/preferences.ts')).usePreferences.getState().openPanel('headset'),
  );
  await capture('headset');
  await reset();
  await page.keyboard.press('d');
  await page.mouse.click(642, 420);
  await page.mouse.click(737, 420);
  await capture('measurement');
  await reset();
  const shoulder = await page.evaluate(prepareSnapCapture);
  await writeFile(
    new URL('../public/docs/examples/snap-guides.kitbash', import.meta.url),
    new Uint8Array(shoulder),
  );
  await capture('snap-guides');
  await page.locator('.part-select[title="Right shoulder"]').click();
  await page.keyboard.press('g');
  const x = page.getByRole('spinbutton', { name: 'Position X', exact: true });
  await x.fill('22');
  await x.press('Enter');
  await page.getByRole('button', { name: 'Release snap', exact: true }).waitFor();
  await capture('snapped-shoulder');
  await page.setViewportSize({ width: 1440, height: 1000 });
  for (const kind of ['hard', 'soft']) {
    await page.evaluate(preparePinCapture, kind);
    await capture(kind === 'hard' ? 'pins' : 'soft-pins');
  }
} finally {
  await browser.close();
}
