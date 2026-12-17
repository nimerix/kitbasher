import { expect, test, type Page } from '@playwright/test';
import { BoxGeometry } from 'three';
import { serializeGeometry } from '../../src/core/geometry';

const errors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const messages: string[] = [];
  errors.set(page, messages);
  page.on('pageerror', (error) => messages.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') messages.push(message.text());
  });
});
test.afterEach(({ page }) => expect(errors.get(page)).toEqual([]));

async function open(page: Page, marked = true) {
  const geometry = serializeGeometry(new BoxGeometry(20, 20, 20, 10, 10, 10));
  const parts = [-13, 13].map((x, i) => ({
    id: i ? 'body' : 'arm',
    name: i ? 'Body' : 'Arm',
    geometry,
    color: i ? '#82b3ac' : '#dcaa84',
    position: [x, 10, 0],
    quaternion: [0, 0, 0, 1],
    scale: [1, 1, 1],
    locked: marked && !!i,
    visible: true,
    source: 'test',
    snaps: marked ? [{ kind: 'point', id: i ? 'socket' : 'tip', point: [i ? -10 : 10, 0, 0] }] : [],
  }));
  await page.goto('/workbench/');
  await expect(page.locator('canvas')).toBeVisible();
  await page.getByLabel('Open Kitbasher scene').setInputFiles({
    name: 'snaps.kitbash',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        format: 'kitbasher',
        version: 1,
        units: 'mm',
        name: 'Snap fixture',
        parts,
        joints: [],
      }),
    ),
  });
  await page.getByRole('button', { name: 'Open scene', exact: true }).click();
  await page.locator('.part-select[title="Arm"]').click();
  await page.keyboard.press('1');
  await page.keyboard.press('Home');
  await expect.poll(async () => (await snapshot(page)).front).toBe(true);
}

function snapshot(page: Page) {
  return page.evaluate(async () => {
    const urls = performance.getEntriesByType('resource').map((e) => e.name);
    const { useEditor } = await import(
      urls.find((url) => /\/src\/core\/store\.ts(?:\?.*)?$/.test(url))!
    );
    const { anchorError } = await import(
      urls.find((url) => /\/src\/core\/constraints\.ts(?:\?.*)?$/.test(url))!
    );
    const fiber = await import(urls.find((url) => url.includes('/@react-three_fiber.js'))!);
    const root = fiber._roots.get(document.querySelector('canvas')).store.getState();
    const s = useEditor.getState(),
      [arm, body] = s.scene.parts;
    const { left, top, width, height } = root.gl.domElement.getBoundingClientRect();
    const screen = (point: number[]) => {
      const v = root.camera.position.clone().fromArray(point).project(root.camera);
      return { x: left + ((v.x + 1) * width) / 2, y: top + ((1 - v.y) * height) / 2 };
    };
    return {
      front: root.camera.getWorldDirection(root.camera.position.clone()).z < -0.99999,
      center: screen(arm.position),
      px: screen([1, 10, 0]).x - screen([0, 10, 0]).x,
      left: screen([-13, 10, 10]),
      right: screen([13, 10, 10]),
      arm: arm.position,
      body: body.position,
      rotation: arm.quaternion,
      armGuides: arm.snaps,
      bodyGuides: body.snaps,
      joints: s.scene.joints,
      gap: s.scene.joints.length ? anchorError(s.scene.parts, s.scene.joints[0]) : null,
      past: s.past.length,
      selected: s.selected,
      tool: s.tool,
    };
  });
}

for (const key of ['g', 't', 'Shift+g']) {
  test(`${key} seats a point, pivots in the same drag, and lets Alt pull it free`, async ({
    page,
  }) => {
    await open(page);
    const {
      center: { x, y },
      px,
    } = await snapshot(page);
    await page.mouse.move(x, y);
    await page.keyboard.press(key);
    if (key !== 'Shift+g') {
      await page.mouse.move(x + 1, y);
      await page.mouse.move(x, y);
      await page.mouse.down();
    } else await expect(page.locator('.free-transform-prompt')).toBeVisible();
    await page.mouse.move(x + 5.5 * px, y, { steps: 10 });
    const seated = await snapshot(page);
    expect(seated.joints).toHaveLength(1);
    expect(seated.gap).toBeLessThan(1e-6);
    await page.mouse.move(x + 5.5 * px, y - 3 * px, { steps: 6 });
    const turned = await snapshot(page);
    expect(turned.gap).toBeLessThan(1e-6);
    expect(turned.rotation).not.toEqual(seated.rotation);
    expect(turned.body).toEqual([13, 10, 0]);
    await page.keyboard.down('Alt');
    await page.mouse.move(x + 2 * px, y - 3 * px, { steps: 6 });
    await page.keyboard.up('Alt');
    if (key !== 'Shift+g') await page.mouse.up();
    else await page.keyboard.press('Enter');
    const free = await snapshot(page);
    expect(free.joints).toHaveLength(0);
    expect(free.arm[0]).toBeLessThan(turned.arm[0] - 2);
    expect(free.rotation).toEqual(turned.rotation);
    expect(free.past).toBe(1);
    await page.keyboard.press('Control+z');
    expect((await snapshot(page)).arm).toEqual([-13, 10, 0]);
  });
}
