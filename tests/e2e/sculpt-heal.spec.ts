import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { BoxGeometry, PlaneGeometry, type BufferGeometry } from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { serializeGeometry } from '../../src/core/geometry';
import { hasClosedEdges, weldedPositionIndex } from '../../src/core/mesh-topology';
import { openBlock } from '../helpers/sculpt-heal';
import { clickSurface, drag, fixture, inStore, openScene, screen } from './helpers/refine';
import { failOnBrowserErrors } from './helpers/warp-grid';
import { readSavedScene } from './saved-scene';

failOnBrowserErrors();

const radius = (page: Page) => page.getByRole('spinbutton', { name: 'Radius', exact: true });
async function setRadius(page: Page, mm: number) {
  await radius(page).fill(String(mm));
  await radius(page).press('Enter');
}

async function start(page: Page, geometry: BufferGeometry, cover = false) {
  const part = { ...fixture.parts[0], name: 'Tile', geometry: serializeGeometry(geometry) };
  const parts = [part];
  if (cover)
    parts.push({
      ...part,
      id: 'cover',
      name: 'Cover',
      geometry: serializeGeometry(new BoxGeometry(2, 2, 0.25).translate(0, 0, 2)),
    });
  await openScene(page, { ...fixture, parts });
  await chooseBrush(page, 'Tile', 1);
}

async function chooseBrush(page: Page, name: string, mm: number) {
  await page.locator(`.part-select[title="${name}"]`).click();
  await page.keyboard.press('1');
  await page.keyboard.press('Home');
  await page
    .getByRole('toolbar', { name: 'Assembly tools' })
    .getByRole('button', { name: /^Sculpt\b/ })
    .click();
  const brush = page
    .getByRole('group', { name: 'Brush', exact: true })
    .getByRole('button', { name: 'Spot heal', exact: true });
  await brush.click();
  await expect(brush).toHaveAttribute('aria-pressed', 'true');
  await setRadius(page, mm);
}

const triangles = (page: Page) =>
  inStore(page, (state) => state.scene.parts[0].geometry.index!.count / 3);
const strokes = (page: Page) => inStore(page, (state) => state.sculpt?.past.length);

test('closes the practice scene gap and exports a closed STL', async ({ page }, testInfo) => {
  await page.goto('/docs/?guide=sculpt#spot-heal');
  const practice = page.waitForEvent('download');
  await page.getByRole('link', { name: /Download practice scene/ }).click();
  const path = testInfo.outputPath('spot-heal.kitbash');
  await (await practice).saveAs(path);
  const { scene } = await readSavedScene(path);
  const before = weldedPositionIndex(scene.parts[0].geometry, 'exact');
  expect(hasClosedEdges(before.indices, before.vertices)).toBe(false);
  await page.goto('/workbench/');
  await expect(page.locator('canvas')).toBeVisible();
  await page.getByLabel('Open Kitbasher scene').setInputFiles(path);
  await page.getByRole('button', { name: 'Open scene', exact: true }).click();
  await chooseBrush(page, 'Practice tile', 0.9);
  await drag(page, [
    [-1.55, -0.465, 0.5],
    [1.55, 0.465, 0.5],
  ]);
  await expect.poll(() => strokes(page)).toBe(1);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('button', { name: /Print-ready geometry/ }).click();
  const exporting = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export assembly', exact: true }).click();
  const bytes = await readFile(await (await exporting).path());
  const exported = new STLLoader().parse(new Uint8Array(bytes).buffer);
  const after = weldedPositionIndex(exported, 'exact');
  expect(hasClosedEdges(after.indices, after.vertices)).toBe(true);
});

test('heals a hole at its empty center, cancels, undoes, redoes and saves the repair', async ({
  page,
}) => {
  const source = openBlock();
  const before = source.index!.count / 3;
  await start(page, source);
  const spot = await screen(page, [0, 0, 1]);
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.down();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const url = performance
          .getEntriesByType('resource')
          .map((e) => e.name)
          .find((u) => u.includes('/@react-three_fiber.js'))!;
        const { scene } = (await import(url))._roots
          .get(document.querySelector('canvas'))
          .store.getState();
        return scene.getObjectByName('part:block').geometry.index.count / 3;
      }),
    )
    .toBe(before + 6);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await triangles(page)).toBe(before);
  expect(await strokes(page)).toBe(0);
  await page.mouse.click(spot.x, spot.y);
  await expect.poll(() => triangles(page)).toBe(before + 6);
  expect(await strokes(page)).toBe(1);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => triangles(page)).toBe(before);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(() => triangles(page)).toBe(before + 6);
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save scene', exact: true }).click();
  const { scene } = await readSavedScene((await (await downloading).path())!);
  const { indices, vertices } = weldedPositionIndex(scene.parts[0].geometry, 'exact');
  expect(hasClosedEdges(indices, vertices)).toBe(true);
});

test('keeps an opening visible through a cover, a mask, or a disabled fill option', async ({
  page,
}) => {
  const source = openBlock();
  await start(page, source, true);
  const fill = page.getByRole('checkbox', { name: 'Fill openings' });
  await expect(fill).toBeChecked();
  await clickSurface(page, [0, 0, 1]);
  expect(await strokes(page)).toBe(0);
  await page.getByRole('button', { name: 'Hide Cover' }).click();
  await setRadius(page, 1.4);
  await fill.uncheck();
  await clickSurface(page, [0.51, 0, 1]);
  expect(await strokes(page)).toBe(0);
  await fill.check();
  await page.getByRole('button', { name: 'Invert mask' }).click();
  await clickSurface(page, [0, 0, 1]);
  await expect(page.getByText('Clear the mask from the rim to fill this opening.')).toBeVisible();
  expect(await triangles(page)).toBe(source.index!.count / 3);
  await page.getByRole('button', { name: 'Clear mask' }).click();
  await clickSurface(page, [0, 0, 1]);
  await expect.poll(() => triangles(page)).toBe(source.index!.count / 3 + 6);
});

test('covers a long gap in a single stroke and leaves a partial stroke uncommitted', async ({
  page,
}) => {
  const source = openBlock((x, y) => Math.abs(x) < 1.5 && Math.abs(y) < 0.5);
  await start(page, source);
  await setRadius(page, 0.7);
  await clickSurface(page, [0, 0, 1]);
  await expect(
    page.getByText('Cover the whole opening in one stroke or increase Radius.'),
  ).toBeVisible();
  expect(await strokes(page)).toBe(0);
  await drag(page, [
    [-1.25, 0, 1],
    [1.25, 0, 1],
  ]);
  await expect.poll(() => strokes(page)).toBe(1);
  expect(await triangles(page)).toBeGreaterThan(source.index!.count / 3);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => triangles(page)).toBe(source.index!.count / 3);
});

test('mirrors the repair across local X as one undoable stroke', async ({ page }) => {
  const source = openBlock((x, y) => Math.abs(Math.abs(x) - 1) < 0.5 && Math.abs(y) < 0.5);
  const before = source.index!.count / 3;
  await start(page, source);
  await page.getByRole('checkbox', { name: 'Local X symmetry' }).check();
  await clickSurface(page, [-1, 0, 1]);
  await expect.poll(() => triangles(page)).toBe(before + 12);
  expect(await strokes(page)).toBe(1);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => triangles(page)).toBe(before);
});

test('repairs a dent from its sloped side and keeps the Spot heal settings per brush', async ({
  page,
}) => {
  const source = new PlaneGeometry(4, 4, 32, 32);
  const position = source.getAttribute('position');
  for (let i = 0; i < position.count; i++)
    position.setZ(i, -Math.max(0, 0.25 - Math.hypot(position.getX(i), position.getY(i))));
  source.computeVertexNormals();
  await start(page, source);
  await page.getByRole('checkbox', { name: 'Fill openings' }).uncheck();
  await page.getByRole('button', { name: 'Draw', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Fill openings' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Spot heal' }).click();
  await expect(page.getByRole('checkbox', { name: 'Fill openings' })).not.toBeChecked();
  await expect(radius(page)).toHaveValue('1');
  await clickSurface(page, [0.05, 0, -0.2]);
  const depth = () =>
    inStore(page, (state) => state.scene.parts[0].geometry.getAttribute('position').getZ(544));
  await expect.poll(depth).toBeGreaterThan(-0.02);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(depth).toBeCloseTo(-0.25);
});
