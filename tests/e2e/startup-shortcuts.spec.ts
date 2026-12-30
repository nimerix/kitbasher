import { expect, test, type Page } from '@playwright/test';

const browserErrors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const errors: string[] = [];
  browserErrors.set(page, errors);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
});
test.afterEach(async ({ page }) => {
  expect(browserErrors.get(page)).toEqual([]);
});

async function startWithKeys(
  page: Page,
  ...keys: { key: string; code: string; shiftKey?: boolean }[]
) {
  await page.addInitScript((keys) => {
    // A visibility wait can miss the gap between mounting the canvas and handling shortcuts.
    const observer = new MutationObserver(() => {
      if (!document.querySelector('.viewport canvas') || document.querySelector('.busy-overlay'))
        return;
      observer.disconnect();
      for (const key of keys) {
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true }),
        );
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  }, keys);
  await page.goto('/workbench/');
  await expect(page.locator('canvas[data-engine]')).toBeVisible();
}

test('the editor works where crypto.randomUUID is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    delete (Crypto.prototype as Partial<Crypto>).randomUUID;
  });
  await page.goto('/workbench/');
  await expect(page.locator('canvas')).toBeVisible();
  expect(await page.evaluate(() => typeof crypto.randomUUID)).toBe('undefined');
  await page.locator('.part-select[title="Torso shell"]').click();
  await page.keyboard.press('ControlOrMeta+d');
  const parts = page.locator('.part-row[data-part-id]');
  await expect(parts).toHaveCount(16);
  const ids = await parts.evaluateAll((rows) =>
    rows.map((row) => row.getAttribute('data-part-id')),
  );
  expect(new Set(ids.filter(Boolean)).size).toBe(16);
  await page.keyboard.press('b');
  await expect(page.getByRole('combobox', { name: 'Surface relationship' })).toBeVisible();
});

test('W opens Warp as soon as the workbench canvas appears', async ({ page }) => {
  await startWithKeys(page, { key: 'w', code: 'KeyW' });
  await page.keyboard.up('w');
  await expect(page.getByTitle('Warp a scanned surface (W)')).toHaveClass(/\bactive\b/);
  await expect(page.getByRole('spinbutton', { name: 'Brush radius', exact: true })).toHaveValue(
    '0.93',
  );
});

test('a held Space at startup ends orbit on release', async ({ page }) => {
  await startWithKeys(page, { key: ' ', code: 'Space' });
  const viewport = page.locator('.viewport');
  await expect(viewport).toHaveClass(/\bis-orbit\b/);
  await page.keyboard.up('Space');
  await expect(viewport).not.toHaveClass(/\bis-orbit\b/);
});

test('after an initial Tab, Space still activates the focused button', async ({ page }) => {
  await startWithKeys(page, { key: 'Tab', code: 'Tab' });
  await page.keyboard.up('Tab');
  const snap = page.locator('.snap-toggle');
  await snap.focus();
  await expect(snap).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Space');
  await expect(snap).toHaveAttribute('aria-pressed', 'true');
});

test('a first free move keeps its axis when the workbench camera takes over', async ({ page }) => {
  await startWithKeys(page, { key: 'G', code: 'KeyG', shiftKey: true }, { key: 'x', code: 'KeyX' });
  const prompt = page.locator('.free-transform-prompt');
  await expect(prompt).toContainText('Free move');
  await expect(prompt).toContainText('X axis');
  const position = page.getByRole('spinbutton', { name: 'Position X', exact: true });
  const before = await position.inputValue();
  const box = (await page.locator('.viewport canvas').boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.move(x + 40, y, { steps: 4 });
  await expect(position).not.toHaveValue(before);
  await page.keyboard.press('Escape');
  await expect(prompt).toHaveCount(0);
  await expect(position).toHaveValue(before);
});

test('Escape cancels a first free rotation even before the renderer starts', async ({ page }) => {
  await startWithKeys(
    page,
    { key: 'R', code: 'KeyR', shiftKey: true },
    { key: 'Escape', code: 'Escape' },
  );
  await expect(page.getByTitle('Rotate (R)', { exact: true })).toHaveClass(/\bactive\b/);
  await expect(page.locator('.free-transform-prompt')).toHaveCount(0);
});
