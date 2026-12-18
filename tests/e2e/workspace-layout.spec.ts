import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/workbench/');
  await expect(page.locator('.viewport canvas')).toBeVisible();
});

test('part previews, status filters and keyboard search follow the inspector selection', async ({
  page,
}) => {
  const parts = page.getByRole('complementary', { name: 'Scene parts' });
  await expect(
    parts.locator('.part-select[title="Torso shell"] .part-preview image'),
  ).toHaveAttribute('href', /^data:image\/png/);
  const filter = parts.getByLabel('Filter parts');
  await filter.selectOption('locked');
  await expect(parts.locator('.part-select')).toHaveCount(1);
  await expect(parts.locator('.part-select')).toHaveText('Display base');
  await filter.selectOption('visible');
  await parts.getByRole('button', { name: 'Hide Right shoulder', exact: true }).click();
  await filter.selectOption('hidden');
  await expect(parts.locator('.part-select')).toHaveText('Right shoulder');
  await parts.getByRole('button', { name: 'hidden parts', exact: true }).click();
  const field = parts.getByRole('textbox', { name: 'Search parts' });
  await field.fill('power');
  await field.press('Enter');
  await expect(parts.locator('.part-select')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: 'Power pack' })).toBeVisible();
  await field.press('Escape');
  await expect(parts.locator('.part-select')).toHaveCount(15);
});

test('the status bar follows the active tool and mask brush', async ({ page }) => {
  const hint = page.locator('.status-context');
  await page.getByRole('button', { name: /^Measure distance/ }).click();
  await expect(hint).toContainText('two surface points');
  await page
    .getByRole('button', { name: /^Sculpt\b/ })
    .first()
    .click();
  await expect(hint).toContainText('Shift smooths');
  await page.getByRole('button', { name: 'Mask', exact: true }).click();
  await expect(hint).toContainText('Alt erases · Shift softens');
  await expect(hint).toHaveAttribute('title', await hint.innerText());
});

test('the studio backdrop persists locally and leaves the assembly undo history alone', async ({
  page,
}) => {
  const backdrop = page.getByRole('button', { name: 'Dark viewport' });
  await expect(backdrop).toHaveAttribute('aria-pressed', 'false');
  await backdrop.click();
  await expect(backdrop).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /^Undo \(/ })).toBeDisabled();
  await page.reload();
  await expect(backdrop).toHaveAttribute('aria-pressed', 'true');
  await backdrop.click();
  await expect(backdrop).toHaveAttribute('aria-pressed', 'false');
});

test('panel widths follow dragging and keyboard adjustments and can be reset', async ({ page }) => {
  const parts = page.getByRole('complementary', { name: 'Scene parts' });
  const inspector = page.getByRole('complementary', { name: 'Properties inspector' });
  const divider = page.getByRole('separator', { name: 'Resize parts panel' });
  const right = page.getByRole('separator', { name: 'Resize inspector' });
  const initial = (await parts.boundingBox())!.width;
  const initialRight = (await inspector.boundingBox())!.width;
  const bounds = (await divider.boundingBox())!;
  const x = bounds.x + bounds.width / 2;
  await page.mouse.move(x, bounds.y + 100);
  await page.mouse.down();
  await page.mouse.move(x + 60, bounds.y + 100, { steps: 5 });
  await page.mouse.up();
  await expect(parts).toHaveCSS('width', `${initial + 60}px`);
  await right.press('ArrowLeft');
  await expect(inspector).toHaveCSS('width', `${initialRight + 10}px`);
  await page.reload();
  await expect(parts).toHaveCSS('width', `${initial + 60}px`);
  await expect(inspector).toHaveCSS('width', `${initialRight + 10}px`);
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect
    .poll(async () => (await page.locator('.viewport').boundingBox())!.width)
    .toBeGreaterThan(450);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(parts).toHaveCSS('width', `${initial + 60}px`);
  await divider.dblclick();
  await right.press('Enter');
  await expect(parts).toHaveCSS('width', `${initial}px`);
  await expect(inspector).toHaveCSS('width', `${initialRight}px`);
});

test('menus return keyboard focus, and every operation is reachable on a phone', async ({
  page,
}) => {
  const file = page.getByRole('button', { name: 'File', exact: true });
  await file.press('ArrowDown');
  await expect(page.locator('.dropdown-menu button').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(file).toBeFocused();
  for (const width of [1490, 1440, 1360, 1200, 1024, 940, 840, 768, 671, 670, 640, 390, 320]) {
    await page.setViewportSize({ width, height: 740 });
    const row = page.locator('.operation-tools');
    await expect
      .poll(() => row.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    await expect(page.getByTitle('Frame all', { exact: false })).toBeInViewport();
    if (width > 1020) await expect(page.locator('.snap-toggle span')).toBeInViewport();
  }
  const more = page.getByRole('button', { name: /^More tools/ });
  await more.click();
  const extra = page.locator('.more-operations button');
  await expect(extra).toHaveCount(10);
  await expect(page.getByRole('button', { name: 'Snap guides', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cut model', exact: true })).toBeVisible();
  for (const button of await extra.all()) await expect(button).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: 'Snap guides', exact: true }).click();
  await expect(more).toHaveAccessibleName('More tools, Snap guides active');
  await page.getByRole('button', { name: 'Close inspector' }).click();
  await page.setViewportSize({ width: 360, height: 740 });
  const row = page.locator('.operation-tools');
  await expect
    .poll(() => row.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
  await more.click();
  await page.getByRole('button', { name: /^Measure distance/ }).click();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('Pick the first surface point')).toBeVisible();
  await page.getByRole('button', { name: 'Transform settings' }).click();
  await page.getByRole('button', { name: 'Steps', exact: true }).click();
  await expect(page.getByLabel('Step distance')).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Transform settings' })).toBeFocused();
});
