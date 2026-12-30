import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { BoxGeometry, Mesh, PlaneGeometry, Raycaster, Vector3, type BufferGeometry } from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { serializeGeometry } from '../../src/core/geometry';
import { hasClosedEdges, weldedPositionIndex } from '../../src/core/mesh-topology';
import { openBlock } from '../helpers/sculpt-heal';
import {
  clickSurface,
  drag,
  fixture,
  inEditor,
  inStore,
  openScene,
  screen,
} from './helpers/refine';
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

test('recovers a soft edge on the scanned plate without moving the rivets', async ({ page }) => {
  const { scene } = await readSavedScene('public/docs/examples/riveted-plate.kitbash');
  // Look down the bisector of the top and front faces. Their sharp
  // intersection is now the line (x, 0, 0).
  const plate = scene.parts[0].geometry.translate(0, -0.5, -2).rotateX(Math.PI / 4);
  const edgeError = (geometry: BufferGeometry) => {
    const mesh = new Mesh(geometry);
    return [-1.5, -0.75, 0, 0.75, 1.5].map((x) => {
      const ray = new Raycaster(new Vector3(x, 0, 1), new Vector3(0, 0, -1));
      return Math.abs(ray.intersectObject(mesh)[0].point.z);
    });
  };
  const before = edgeError(plate);
  await start(page, plate);
  await setRadius(page, 0.5);
  await drag(page, [
    [-2, 0, -0.08],
    [2, 0, -0.08],
  ]);
  await expect.poll(() => strokes(page)).toBe(1);
  const saving = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save scene', exact: true }).click();
  const result = (await readSavedScene(await (await saving).path())).scene.parts[0].geometry;
  const after = edgeError(result);
  for (let i = 0; i < before.length; i++) expect(after[i]).toBeLessThan(before[i] / 2);
  const original = plate.getAttribute('position');
  const repaired = result.getAttribute('position');
  let checked = 0;
  for (let i = 0; i < original.count; i++) {
    const p = new Vector3().fromBufferAttribute(original, i);
    if ((p.y + p.z) / Math.SQRT2 < 0.07) continue;
    expect(new Vector3().fromBufferAttribute(repaired, i)).toEqual(p);
    checked++;
  }
  expect(checked).toBeGreaterThan(0);
});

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

test('finishes a gap after repairing a different rim in the same stroke', async ({ page }) => {
  const source = openBlock((x, y) => Math.abs(Math.abs(x) - 1) < 0.5 && Math.abs(y) < 0.5);
  const before = source.index!.count / 3;
  const position = source.getAttribute('position');
  let dent = -1;
  for (let i = 0; i < position.count; i++)
    if (position.getX(i) === 0.5 && position.getY(i) === 0 && position.getZ(i) === 1) dent = i;
  expect(dent).toBeGreaterThanOrEqual(0);
  position.setZ(dent, 0.93);
  source.computeVertexNormals();
  await start(page, source);
  await setRadius(page, 0.61);
  await page.getByText('Advanced brush settings', { exact: true }).click();
  // Keep the tessellation fixed so only the fill can add triangles.
  for (const name of ['Minimum edge size', 'Strength']) {
    const field = page.getByRole('spinbutton', { name, exact: true });
    await field.fill('0.5');
    await field.press('Enter');
  }
  const height = () =>
    inEditor(
      page,
      ({ useEditor }, vertex) =>
        useEditor.getState().scene.parts[0].geometry.getAttribute('position').getZ(vertex),
      dent,
    );

  // Cover the left edge of the first hole. Go around its top to repair
  // the dent beside the second hole, then return to finish the first.
  await drag(
    page,
    [
      [-1.31, 0, 1],
      [-1.31, 0.88, 1],
      [0, 0.88, 1],
      [0.18, 0, 1],
      [-0.72, 0, 1],
      [-1.05, 0, 1],
    ],
    4,
  );
  await expect.poll(() => strokes(page)).toBe(1);
  const healed = await height();
  expect(healed).toBeGreaterThan(0.96);
  expect(await triangles(page)).toBe(before + 6);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => triangles(page)).toBe(before);
  expect(await height()).toBeCloseTo(0.93);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(() => triangles(page)).toBe(before + 6);
  expect(await height()).toBe(healed);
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
