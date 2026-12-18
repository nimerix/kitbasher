import { readFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import { expect, test, type Page } from '@playwright/test';
import { BoxGeometry, Mesh, PlaneGeometry, type BufferGeometry } from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { assertClosed } from '../../src/core/merge';
import { solidVolume } from '../../src/core/inspection';
import { readSavedScene } from './saved-scene';

const cut = (page: Page) => page.getByRole('dialog', { name: 'Cut model' });
const button = (page: Page, name: string) => cut(page).getByRole('button', { name, exact: true });
async function importModel(page: Page, geometry: BufferGeometry = new BoxGeometry(20, 20, 20)) {
  const stl = new STLExporter().parse(new Mesh(geometry), { binary: true });
  await page.getByRole('button', { name: 'Import parts', exact: true }).click();
  await page.getByLabel('Choose model files').setInputFiles({
    name: 'Body.stl',
    mimeType: 'model/stl',
    buffer: Buffer.from(stl.buffer),
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Import parts', exact: true }).click();
  await expect(page.getByText('Imported 1 part', { exact: true })).toBeVisible();
}

async function openCut(page: Page) {
  await page.getByRole('button', { name: 'Cut model', exact: true }).click();
  await expect(cut(page).locator('canvas')).toBeVisible();
}

async function enter(page: Page, name: string, value: string) {
  const input = cut(page).getByRole('spinbutton', { name, exact: true });
  await input.fill(value);
  await input.press('Enter');
  await expect(input).toHaveValue(value);
}

test.beforeEach(async ({ page }) => {
  await page.goto('/workbench/');
  await expect(page.locator('.viewport canvas')).toBeVisible();
});

test('cuts an imported STL, edits two keys, reviews the fit and saves undoable pieces', async ({
  page,
}) => {
  await importModel(page);
  await openCut(page);
  await cut(page).getByRole('radio', { name: 'X', exact: true }).click();
  await enter(page, 'Cut offset', '1');
  await enter(page, 'Cut pitch', '8');
  await button(page, 'Set plane').click();
  await button(page, 'Add key').click();
  await enter(page, 'Key diameter', '3');
  await enter(page, 'Key depth', '2');
  await enter(page, 'Clearance per side', '0.2');
  await enter(page, 'Key X', '-4');
  const face = cut(page).getByRole('img', { name: 'Cut face and key positions' });
  const rect = (await face.boundingBox())!;
  await face.click({ position: { x: rect.width * 0.63, y: rect.height * 0.5 } });
  await expect(cut(page).getByRole('combobox', { name: 'Selected key' })).toHaveValue('1');
  const marker = cut(page).locator('[data-key-index="1"]');
  const box = (await marker.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 - 20, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => Number(await cut(page).getByLabel('Key Y').inputValue()))
    .toBeGreaterThan(0.2);
  // Hover can prepare valid keys, but changing their depth must invalidate them.
  await button(page, 'Preview cut').hover();
  await expect(cut(page).getByText('2 D-shaped keys')).toHaveCount(0);
  await enter(page, 'Key depth', '40');
  await button(page, 'Preview cut').click();
  await expect(cut(page).getByRole('alert')).toContainText('break through');
  await enter(page, 'Key depth', '2');
  await cut(page).getByRole('checkbox', { name: 'Put keys on piece B' }).check();
  await button(page, 'Preview cut').click();
  await expect(cut(page).getByText('2 D-shaped keys')).toBeVisible();
  await cut(page).getByRole('radio', { name: 'Piece B' }).click();
  await expect(cut(page).getByRole('slider', { name: 'Separate pieces' })).toBeDisabled();
  await cut(page).getByRole('radio', { name: 'Both' }).click();
  await cut(page).getByRole('slider', { name: 'Separate pieces' }).press('Home');
  await expect(cut(page).getByText('Together')).toBeVisible();
  await button(page, 'Back').click();
  await expect(cut(page).getByLabel('Key depth')).toHaveValue('2');
  await button(page, 'Preview cut').click();
  await expect(button(page, 'Apply cut')).toBeVisible();
  // Editing after a successful review must invalidate the previous pieces.
  await button(page, 'Back').click();
  await enter(page, 'Key depth', '40');
  await button(page, 'Preview cut').click();
  await expect(cut(page).getByRole('alert')).toContainText('break through');
  await enter(page, 'Key depth', '2');
  await button(page, 'Preview cut').click();
  await button(page, 'Apply cut').click();
  const selected = page.locator('.part-row.selected .part-select');
  await expect(selected).toHaveText(['Body · A', 'Body · B']);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('button', { name: /Kitbasher scene.*\.kitbash/ }).click();
  await page.getByLabel('Export scope').selectOption('selected');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export assembly', exact: true }).click();
  const { scene } = await readSavedScene(await (await downloading).path());
  expect(scene.parts.map((p) => p.name)).toEqual(['Body · A', 'Body · B']);
  for (const part of scene.parts) assertClosed(part);
  const volumes = scene.parts.map((p) => solidVolume(p.geometry));
  expect(volumes[0]).toBeLessThan(4405);
  expect(volumes[1]).toBeGreaterThan(3600);
  expect(volumes[0] + volumes[1]).toBeGreaterThan(7980);
  expect(volumes[0] + volumes[1]).toBeLessThan(7995);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('button', { name: /Print-ready geometry/ }).click();
  await page.getByLabel('Export scope').selectOption('selected');
  const separate = page.getByRole('checkbox', { name: 'One STL per part (ZIP)' });
  await expect(separate).not.toBeChecked();
  await separate.check();
  const printing = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export assembly', exact: true }).click();
  const archive = await printing;
  expect(archive.suggestedFilename()).toMatch(/\.zip$/);
  const files = unzipSync(await readFile(await archive.path()));
  expect(Object.keys(files)).toEqual(['01 - Body · A.stl', '02 - Body · B.stl']);
  for (const [i, bytes] of Object.values(files).entries()) {
    const geometry = new STLLoader().parse(new Uint8Array(bytes).buffer);
    assertClosed({ ...scene.parts[i], geometry });
    expect(solidVolume(geometry)).toBeCloseTo(volumes[i], 2);
  }
  await page.getByRole('button', { name: /^Undo \(/ }).click();
  await expect(page.locator('.part-select[title="Body"]')).toBeVisible();
  await expect(page.locator('.part-select[title="Body · A"]')).toHaveCount(0);
  await page.getByRole('button', { name: /^Redo \(/ }).click();
  await expect(page.locator('.part-select[title="Body · A"]')).toBeVisible();
});

test('repositions a missed plane, cancels and applies a plain cut from the context menu', async ({
  page,
}) => {
  await importModel(page);
  await openCut(page);
  // Focus can prepare a valid split. An edit before confirmation must
  // still check the new plane, even if the old face was ready.
  await button(page, 'Set plane').focus();
  await enter(page, 'Cut offset', '10');
  await button(page, 'Set plane').click();
  await expect(cut(page).getByRole('alert')).toContainText('plane');
  await button(page, 'Reset').click();
  await button(page, 'Set plane').click();
  await button(page, 'Preview cut').click();
  await expect(cut(page).getByText('Flat cut without keys')).toBeVisible();
  await button(page, 'Cancel').click();
  await expect(page.locator('.part-row')).toHaveCount(16);
  await page.locator('.part-select[title="Body"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Cut model…' }).click();
  await button(page, 'Set plane').click();
  await button(page, 'Preview cut').click();
  await button(page, 'Apply cut').click();
  await expect(page.locator('.part-row')).toHaveCount(17);
});

test('cuts one leg of a full model and leaves the other attached', async ({ page }) => {
  await importModel(
    page,
    mergeGeometries([
      new BoxGeometry(6, 6, 16).translate(-7, 0, -2),
      new BoxGeometry(6, 6, 16).translate(7, 0, -2),
      new BoxGeometry(20, 6, 6).translate(0, 0, 7),
    ])!,
  );
  await openCut(page);
  await button(page, 'Set plane').click();
  const through = cut(page).getByRole('combobox', { name: 'Cut through' });
  await expect(through).toHaveValue('');
  await through.selectOption('0');
  await button(page, 'Add key').click();
  expect(Number(await cut(page).getByLabel('Key X').inputValue())).toBeCloseTo(-7);
  const key = cut(page).locator('[data-key-index="0"]');
  const face = cut(page).getByRole('img', { name: 'Cut face and key positions' });
  const original = await face.getAttribute('viewBox');
  for (let i = 0; i < 3; i++) await button(page, 'Zoom in on face').click();
  await expect(key).toBeInViewport({ ratio: 1 });
  const bounds = (await face.boundingBox())!;
  const marker = (await key.boundingBox())!;
  expect(Math.abs(marker.x + marker.width / 2 - bounds.x - bounds.width / 2)).toBeLessThan(5);
  await through.selectOption('1');
  await expect(face).toHaveAttribute('viewBox', original!);
  await expect(button(page, 'Preview cut')).toBeDisabled();
  await expect(cut(page).getByRole('alert')).toContainText('selected section');
  await enter(page, 'Key X', '7');
  await button(page, 'Preview cut').click();
  await button(page, 'Apply cut').click();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('button', { name: /Multipart model/ }).click();
  await page.getByLabel('Export scope').selectOption('selected');
  const arrange = page.getByRole('checkbox', { name: 'Space parts apart for printing' });
  await expect(arrange).not.toBeChecked();
  await arrange.check();
  await expect(page.locator('.export-summary > span')).toHaveText('20.0 × 22.0 × 20.0 mm');
  const printing = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export assembly', exact: true }).click();
  const files = unzipSync(await readFile(await (await printing).path()));
  expect(files['3D/3dmodel.model']).toBeDefined();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('button', { name: /Kitbasher scene.*\.kitbash/ }).click();
  await page.getByLabel('Export scope').selectOption('selected');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export assembly', exact: true }).click();
  const { scene } = await readSavedScene(await (await download).path());
  expect(scene.parts).toHaveLength(2);
  expect(scene.parts[0].position).toEqual(scene.parts[1].position);
  for (const part of scene.parts) assertClosed(part);
  const [leg, body] = scene.parts.map((part) => solidVolume(part.geometry));
  expect(leg).toBeGreaterThan(360);
  expect(leg).toBeLessThan(365);
  expect(body).toBeGreaterThan(1360);
  expect(body).toBeLessThan(1368);
});

test('rejects an open mesh and leaves the model untouched', async ({ page }) => {
  await importModel(page, new PlaneGeometry(10, 10));
  await openCut(page);
  await button(page, 'Set plane').click();
  await expect(cut(page).getByRole('alert')).toContainText('closed');
  await page.keyboard.press('Escape');
  await expect(cut(page)).toHaveCount(0);
  await expect(page.locator('.part-row.selected .part-select')).toHaveText('Body');
});

test('keeps a linked model hidden and makes both new pieces reachable on a phone', async ({
  page,
}) => {
  await page.locator('.part-select[title="Torso shell"]').click();
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByRole('button', { name: /More tools/ }).click();
  await openCut(page);
  for (const name of ['Set plane', 'Add key', 'Preview cut']) {
    await expect(button(page, name)).toBeInViewport({ ratio: 1 });
    await button(page, name).click();
  }
  const keep = cut(page).getByRole('checkbox', { name: 'Keep hidden original' });
  await expect(keep).toBeChecked();
  await expect(keep).toBeDisabled();
  await expect(button(page, 'Apply cut')).toBeInViewport({ ratio: 1 });
  await button(page, 'Apply cut').click();
  await page.getByRole('button', { name: 'Show parts panel' }).click();
  await expect(page.locator('.part-row.selected .part-select')).toHaveText([
    'Torso shell · A',
    'Torso shell · B',
  ]);
  await expect(page.locator('.part-row.muted .part-select[title="Torso shell"]')).toBeVisible();
});
