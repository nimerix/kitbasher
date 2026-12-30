import { expect, test, type Page } from '@playwright/test';
import { readSavedScene } from './saved-scene';

const row = (page: Page, name: string) => page.locator('.part-select', { hasText: name }).first();
const selectedNames = (page: Page) =>
  page
    .locator('.part-row.selected:not(.group-row) .part-select')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('title')));

test.beforeEach(async ({ page }) => {
  await page.goto('/workbench/');
  await expect(page.locator('canvas')).toBeVisible();
});

test('Shift+click selects a range of parts and Ctrl or ⌘ adds one', async ({ page }) => {
  await row(page, 'Torso shell').click();
  await row(page, 'Optics & head').click({ modifiers: ['Shift'] });
  expect(await selectedNames(page)).toEqual(['Torso shell', 'Power pack', 'Optics & head']);
  // The range is taken again from the same part, so it can shrink.
  await row(page, 'Power pack').click({ modifiers: ['Shift'] });
  expect(await selectedNames(page)).toEqual(['Torso shell', 'Power pack']);
  await row(page, 'Right arm').click({ modifiers: ['ControlOrMeta'] });
  expect(await selectedNames(page)).toEqual(['Torso shell', 'Power pack', 'Right arm']);
  // Ranges run upward too, from the part clicked last.
  await row(page, 'Left arm').click({ modifiers: ['Shift'] });
  expect(await selectedNames(page)).toEqual(['Left arm', 'Right shoulder', 'Right arm']);
});

test('the eye on a selected row shows or hides every selected part', async ({ page }) => {
  const muted = () =>
    page
      .locator('.part-row.muted .part-select')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('title')));
  await row(page, 'Torso shell').click();
  await row(page, 'Optics & head').click({ modifiers: ['Shift'] });
  await page
    .getByRole('button', { name: 'Hide Power pack and 2 more selected', exact: true })
    .click();
  expect(await muted()).toEqual(['Torso shell', 'Power pack', 'Optics & head']);
  // A row outside the selection changes on its own.
  await page.getByRole('button', { name: 'Hide Right arm', exact: true }).click();
  expect(await muted()).toEqual(['Torso shell', 'Power pack', 'Optics & head', 'Right arm']);
  await page
    .getByRole('button', { name: 'Show Torso shell and 2 more selected', exact: true })
    .click();
  expect(await muted()).toEqual(['Right arm']);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await muted()).toEqual(['Torso shell', 'Power pack', 'Optics & head', 'Right arm']);
});

test('selects just the matches, reveals them after hiding, and exports those parts', async ({
  page,
}) => {
  const search = page.getByRole('textbox', { name: 'Search parts' });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await row(page, 'Left shoulder').click();
  await row(page, 'Right arm').click({ modifiers: ['Shift'] });
  await page.keyboard.press('ControlOrMeta+g');
  await row(page, 'Torso shell').click();
  await search.fill('arm');
  await page.getByLabel('Filter parts').selectOption('visible');
  await expect(page.locator('.tree-count')).toHaveText('2 of 4');
  await expect(button('Select all 4 parts in Group 1')).toBeVisible();
  await expect(button('Hide all 4 parts in Group 1')).toBeVisible();
  await expect(page.getByText('1 selected outside results')).toBeVisible();
  await button('Collapse Group 1').click();
  await button('Select 2 matches').click();
  await expect(page.getByRole('heading', { name: '2 parts selected' })).toBeVisible();
  await button('Expand Group 1').click();
  expect(await selectedNames(page)).toEqual(['Left arm', 'Right arm']);
  await button('Hide Left arm and 1 more selected').click();
  await expect(page.getByText('No matching parts')).toBeVisible();
  await expect(button('Select 0 matches')).toBeDisabled();
  await expect(page.getByText('2 selected outside results')).toBeVisible();
  await page.locator('.tree-folder').click();
  await button('Reveal selection').click();
  await expect(search).toHaveValue('');
  await expect(page.getByLabel('Filter parts')).toHaveValue('all');
  await expect(row(page, 'Left arm')).toBeFocused();
  await expect(page.locator('.part-row.selected.muted')).toHaveCount(2);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.part-row.muted')).toHaveCount(0);
  await button('Export').click();
  await page.getByLabel('Export scope').selectOption('selected');
  await page.getByRole('button', { name: /^Kitbasher scene/ }).click();
  const download = page.waitForEvent('download');
  await button('Export assembly').click();
  const { scene } = await readSavedScene(await (await download).path());
  expect(scene.parts.map((part) => part.id)).toEqual(['arm-L', 'arm-R']);
  expect(await selectedNames(page)).toEqual(['Left arm', 'Right arm']);
  // Neither selecting, revealing nor exporting should consume a history step.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.group-row')).toHaveCount(0);
});

test('search keeps Enter, supports Shift+Enter and starts a fresh range at the first match', async ({
  page,
}) => {
  const search = page.getByRole('textbox', { name: 'Search parts' });
  await row(page, 'Right arm').click();
  await search.fill('arm');
  await search.press('Enter');
  expect(await selectedNames(page)).toEqual(['Left arm']);
  await search.press('Shift+Enter');
  expect(await selectedNames(page)).toEqual(['Left arm', 'Right arm']);
  await search.press('Escape');
  await row(page, 'Right shoulder').click({ modifiers: ['Shift'] });
  expect(await selectedNames(page)).toEqual(['Left arm', 'Right shoulder']);
  await expect(page.getByRole('button', { name: /^Undo \(/ })).toBeDisabled();
});

test('Shift+Enter in an empty search selects every part including folded group members', async ({
  page,
}) => {
  const search = page.getByRole('textbox', { name: 'Search parts' });
  await page.getByRole('button', { name: 'Hide Left arm', exact: true }).click();
  await row(page, 'Left arm').click();
  await row(page, 'Right arm').click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('ControlOrMeta+g');
  await row(page, 'Torso shell').click();
  const names = await page
    .locator('.part-row:not(.group-row) .part-select')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('title')));
  expect(names).toEqual(expect.arrayContaining(['Display base', 'Left arm', 'Right arm']));
  await page.getByRole('button', { name: 'Collapse Group 1' }).click();
  await search.press('Shift+Enter');
  await expect(search).toBeFocused();
  await expect(page.getByRole('heading', { name: `${names.length} parts selected` })).toBeVisible();
  await page.getByRole('button', { name: 'Expand Group 1' }).click();
  expect(await selectedNames(page)).toEqual(names);
  await search.press('Enter');
  expect(await selectedNames(page)).toEqual([names[0]]);
  await search.blur();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.group-row')).toHaveCount(0);
});

test('reveals the primary part inside a folded group without changing selection or isolation', async ({
  page,
}) => {
  await row(page, 'Right arm').click();
  await row(page, 'Left arm').click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('ControlOrMeta+g');
  await page.keyboard.press('i');
  await page.getByRole('button', { name: 'Collapse Group 1' }).click();
  await page.getByRole('button', { name: 'Reveal selection' }).click();
  await expect(row(page, 'Right arm')).toBeFocused();
  await expect(page.locator('.part-isolated-icon')).toHaveCount(2);
  expect(await selectedNames(page)).toEqual(['Left arm', 'Right arm']);
});

test('keeps the result controls reachable on a phone with a status filter and no matches', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.getByRole('button', { name: 'Show parts panel' }).click();
  const search = page.getByRole('textbox', { name: 'Search parts' });
  await page.getByLabel('Filter parts').selectOption('unlocked');
  await search.fill('arm');
  const select = page.getByRole('button', { name: 'Select 2 matches' });
  await expect(select).toBeInViewport({ ratio: 1 });
  await select.click();
  await search.fill('missing');
  await search.press('Shift+Enter');
  await expect(page.getByText('2 selected outside results')).toBeVisible();
  const reveal = page.getByRole('button', { name: 'Reveal selection' });
  await expect(reveal).toBeInViewport({ ratio: 1 });
  await reveal.click();
  await expect(row(page, 'Left arm')).toBeInViewport();
  expect(await selectedNames(page)).toEqual(['Left arm', 'Right arm']);
});

test('batch actions respect a mixed selection in the inspector, toolbar and context menu', async ({
  page,
}) => {
  const inspector = page.getByRole('complementary', { name: 'Properties inspector' });
  const action = (name: string) => inspector.getByRole('button', { name, exact: true });
  const menu = page.getByRole('menu', { name: 'Component actions' });
  const item = (name: string) => menu.getByRole('menuitem', { name, exact: true });
  const merge = page.getByRole('toolbar').getByRole('button', { name: 'Merge', exact: true });
  await page.getByRole('button', { name: 'Hide Left arm', exact: true }).click();
  await page.getByRole('button', { name: 'Hide Torso shell', exact: true }).click();
  await row(page, 'Left arm').click();
  await row(page, 'Display base').click({ modifiers: ['ControlOrMeta'] });
  await expect(inspector).toContainText('1 hidden · 1 locked');
  await expect(action('Merge selected')).toBeDisabled();
  await expect(merge).toBeDisabled();
  await expect(inspector).toContainText('Unlock the selected parts before merging.');
  await row(page, 'Left arm').click({ button: 'right' });
  for (const label of ['Show selected', 'Hide selected', 'Lock selected', 'Unlock selected']) {
    await expect(item(label)).toBeEnabled();
  }
  await item('Show selected').click();
  await expect(page.locator('.part-row.muted .part-select')).toHaveText('Torso shell');
  await expect(action('Show selected')).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(inspector).toContainText('1 hidden · 1 locked');
  await action('Unlock selected').click();
  await expect(merge).toBeEnabled();
  await expect(action('Merge selected')).toBeEnabled();
  await action('Lock selected').click();
  await expect(action('Delete unlocked parts')).toBeDisabled();
  await expect(inspector).toContainText('1 hidden · 2 locked');
  await action('Hide selected').click();
  await expect(inspector).toContainText('2 hidden · 2 locked');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(inspector).toContainText('1 hidden · 2 locked');
  await action('Show selected').click();
  await expect(page.locator('.part-row.muted .part-select')).toHaveText('Torso shell');
});

async function screenPoint(page: Page, id: string) {
  const canvas = (await page.locator('canvas').boundingBox())!;
  const ndc = await page.evaluate(async (id) => {
    const url = performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .find((url) => url.includes('/@react-three_fiber.js'))!;
    const root = (await import(url))._roots.get(document.querySelector('canvas')).store.getState();
    const mesh = root.scene.getObjectByName(`part:${id}`);
    mesh.updateWorldMatrix(true, false);
    return mesh
      .localToWorld(root.camera.position.clone().set(0, 0, 0))
      .project(root.camera)
      .toArray();
  }, id);
  return {
    x: canvas.x + ((ndc[0] + 1) * canvas.width) / 2,
    y: canvas.y + ((1 - ndc[1]) * canvas.height) / 2,
  };
}

test('groups parts, selects and hides them together, and ungroups them', async ({ page }) => {
  const group = page.locator('.group-row');
  await row(page, 'Optics & head').click();
  await row(page, 'Right arm').click({ modifiers: ['Shift'] });
  await page.keyboard.press('ControlOrMeta+g');
  await expect(group).toHaveCount(1);
  await expect(group).toContainText('Group 1');
  await expect(group.locator('.tree-count')).toHaveText('5');
  await expect(page.locator('.part-row.in-group')).toHaveCount(5);

  // A click in the viewport takes the whole group; a click in the list takes one part.
  await page.keyboard.press('Escape');
  await expect(page.locator('.part-row.selected')).toHaveCount(0);
  const head = await screenPoint(page, 'head');
  await page.mouse.click(head.x, head.y);
  await expect(page.locator('.part-row.in-group.selected')).toHaveCount(5);
  await expect(group).toHaveClass(/selected/);
  await row(page, 'Left arm').click();
  expect(await selectedNames(page)).toEqual(['Left arm']);
  await group.locator('.part-select').click();
  await expect(page.locator('.part-row.in-group.selected')).toHaveCount(5);

  await page.getByRole('button', { name: 'Collapse Group 1', exact: true }).click();
  await expect(page.locator('.part-row.in-group')).toHaveCount(0);
  await page.getByRole('button', { name: 'Expand Group 1', exact: true }).click();
  await expect(page.locator('.part-row.in-group')).toHaveCount(5);

  await page.getByRole('button', { name: 'Hide Group 1', exact: true }).click();
  await expect(page.locator('.part-row.in-group.muted')).toHaveCount(5);
  await expect(page.locator('.part-row.muted')).toHaveCount(6);
  await page.getByRole('button', { name: 'Show Group 1', exact: true }).click();
  await expect(page.locator('.part-row.muted')).toHaveCount(0);

  await group.locator('.part-select').dblclick();
  await page.getByRole('textbox', { name: 'Group name' }).fill('Upper body');
  await page.keyboard.press('Enter');
  await expect(group).toContainText('Upper body');

  // Groups are saved with the scene.
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Recovered your local assembly')).toBeVisible();
  await expect(page.locator('.group-row')).toContainText('Upper body');

  await page.locator('.group-row .part-select').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Ungroup/ }).click();
  await expect(page.locator('.group-row')).toHaveCount(0);
  await expect(page.locator('.part-row')).toHaveCount(15);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.group-row')).toContainText('Upper body');
});

test('a hidden selected part and its outline let clicks reach the canvas', async ({ page }) => {
  const head = row(page, 'Optics & head');
  await head.click();
  const point = await screenPoint(page, 'head');
  await page.getByRole('button', { name: 'Hide Optics & head', exact: true }).click();
  await expect(head).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.click(point.x, point.y);
  await expect(head).toHaveAttribute('aria-pressed', 'false');
});

async function selectLastCopy(page: Page) {
  await page.evaluate(async () => {
    const url = performance
      .getEntriesByType('resource')
      .find((e) => e.name.includes('/src/core/store.ts'))!.name;
    const { useEditor }: typeof import('../../src/core/store') = await import(url);
    const editor = useEditor.getState();
    const source = editor.scene.parts.find((part) => part.id === 'head')!;
    const parts = Array.from({ length: 150 }, (_, i) => ({
      ...source,
      id: String(i),
      name: 'Copy ' + i,
    }));
    editor.setScene({ name: 'Many copies', parts, joints: [] });
    editor.select('149');
  });
  const last = row(page, 'Copy 149');
  await expect(last).toHaveAttribute('aria-pressed', 'true');
  return last;
}

test('opening the phone panel reveals a part selected while the list was closed', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 730 });
  await expect(page.locator('.parts-panel')).toBeHidden();
  const last = await selectLastCopy(page);
  await page.getByRole('button', { name: 'Show parts panel' }).click();
  await expect(last).toBeInViewport({ ratio: 1 });
});

test('a long list scrolls to a distant selection and keeps ranges and keyboard focus', async ({
  page,
}) => {
  const last = await selectLastCopy(page);
  await expect(last).toBeInViewport();
  await expect(last.locator('.part-preview image')).toHaveAttribute('href', /^data:image\/png/);
  await last.press('Enter');
  const first = page.locator('.part-select[title="Copy 0"]');
  await first.click({ modifiers: ['Shift'] });
  await expect(page.locator('.part-row.selected')).toHaveCount(150);
  // A large selection should leave the other offscreen batches eligible for skipping.
  const eager = await page
    .locator('.part-rows')
    .evaluateAll(
      (batches) =>
        batches.filter((b) => getComputedStyle(b).contentVisibility === 'visible').length,
    );
  expect(eager).toBe(1);
  await page.setViewportSize({ width: 1400, height: 760 });
  await last.focus();
  await expect(last).toBeInViewport();
  await page.keyboard.press('Enter');
  expect(await selectedNames(page)).toEqual(['Copy 149']);
  await expect(last).toBeFocused();
  const action = page.getByRole('button', { name: 'Lock Copy 76', exact: true });
  await action.focus();
  await expect(action).toBeFocused();
  await expect(action.locator('svg')).toBeVisible();
  await action.press('Enter');
  await expect(page.getByRole('button', { name: 'Unlock Copy 76', exact: true })).toBeFocused();
  const search = page.getByRole('textbox', { name: 'Search parts' });
  await search.fill('copy');
  await page.getByRole('button', { name: 'Select 150 matches' }).click();
  await expect(page.locator('.part-row.selected')).toHaveCount(150);
  await page.getByLabel('Filter parts').selectOption('locked');
  await expect(page.getByText('149 selected outside results')).toBeVisible();
  await page.getByRole('button', { name: 'Select 1 match', exact: true }).click();
  expect(await selectedNames(page)).toEqual(['Copy 76']);
  await page.getByRole('button', { name: 'Reveal selection' }).click();
  const middle = row(page, 'Copy 76');
  await expect(middle).toBeFocused();
  await expect(middle).toBeInViewport({ ratio: 1 });
});
