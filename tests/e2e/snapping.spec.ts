import { expect, test, type Page } from '@playwright/test';
import { readSavedScene } from './saved-scene';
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
  await openParts(page, parts);
}

async function openParts(page: Page, parts: object[]) {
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

async function beginMove(page: Page, key: string) {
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
  return { x, y, px };
}

for (const key of ['g', 't', 'Shift+g']) {
  test(`${key} seats a point, pivots in the same drag, and lets Alt pull it free`, async ({
    page,
  }) => {
    await open(page);
    const { x, y, px } = await beginMove(page, key);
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

async function enter(page: Page, field: string, value: number) {
  const input = page.getByRole('spinbutton', { name: field, exact: true });
  await input.fill(String(value));
  await input.press('Enter');
}

async function startGuides(page: Page) {
  await open(page, false);
  await page.getByRole('button', { name: 'Snap guides', exact: true }).click();
  const { left, right, px } = await snapshot(page);
  await page.mouse.click(left.x, left.y);
  await expect.poll(async () => (await snapshot(page)).armGuides.length).toBe(1);
  return { left, right, px };
}

async function markerVisible(page: Page, point: { x: number; y: number }) {
  return page.locator('canvas').evaluate((canvas, { x, y }) => {
    const c = canvas as HTMLCanvasElement;
    const gl = c.getContext('webgl2')!,
      box = c.getBoundingClientRect();
    const pixel = new Uint8Array(4);
    gl.readPixels(
      Math.floor(((x - box.left) * c.width) / box.width),
      Math.floor(((box.bottom - y) * c.height) / box.height),
      1,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      pixel,
    );
    // Mint target on the tan part, sampled from the rendered scene.
    return pixel[1] > 215 && pixel[2] > 185 && pixel[0] < 140;
  }, point);
}

test('place, finish, cancel and delete guides on either part', async ({ page }) => {
  const {
    left,
    right: { x, y },
    px,
  } = await startGuides(page);
  await page.mouse.click(x, y);
  await expect.poll(() => markerVisible(page, left)).toBe(true);
  await expect(page.getByRole('button', { name: 'Remove point 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Line', exact: true }).click();
  await page.mouse.click(x, y + 4 * px);
  await page.mouse.click(x, y - 4 * px);
  await page.getByRole('button', { name: 'Curve', exact: true }).click();
  await page.mouse.click(x - 4 * px, y);
  await page.mouse.click(x, y - 2 * px);
  await page.mouse.click(x + 4 * px, y);
  await page.keyboard.press('Control+z');
  await expect(page.getByRole('button', { name: 'Finish curve', exact: true })).toBeDisabled();
  await page.mouse.click(x + 4 * px, y);
  await page.keyboard.press('Enter');
  const created = await snapshot(page);
  expect(created.bodyGuides.map((g: { kind: string }) => g.kind)).toEqual([
    'point',
    'line',
    'curve',
  ]);
  expect(created.past).toBe(4);
  await page.mouse.click(x, y);
  await page.keyboard.press('Escape');
  expect((await snapshot(page)).tool).toBe('snaps');
  await page.getByRole('button', { name: 'Remove line 1' }).click();
  await page.keyboard.press('Delete');
  expect((await snapshot(page)).bodyGuides).toHaveLength(2);
  await page.keyboard.press('Control+z');
  expect((await snapshot(page)).bodyGuides).toEqual(created.bodyGuides);
});

test('the Part chooser leads back to the mover after placing a target line', async ({ page }) => {
  const {
    right: { x, y },
    px,
  } = await startGuides(page);
  await page.getByRole('button', { name: 'Line', exact: true }).click();
  await page.mouse.click(x, y + 5 * px);
  await page.mouse.click(x, y - 5 * px);
  const chooser = page.getByRole('combobox', { name: 'Snap guide part' });
  await expect(chooser).toHaveValue('body');
  await expect(page.getByText(/Choose Arm .*Move part/)).toBeVisible();
  await chooser.selectOption({ label: 'Arm (snap point)' });
  await page.getByRole('button', { name: 'Move part', exact: true }).click();
  await enter(page, 'Position X', 12.5);
  const snapped = await snapshot(page);
  expect(snapped.joints[0]).toMatchObject({ childId: 'arm', parentId: 'body' });
  expect(snapped.gap).toBeLessThan(1e-6);

  const guides = page.getByRole('button', { name: 'Snap guides', exact: true });
  await guides.click();
  await chooser.selectOption('body');
  const hint = page.locator('.anchor-help[role="status"]');
  await expect(hint).toContainText(/Arm is snapped here.*Move part/);
  await expect(hint).not.toContainText('to move it here');
  await page.getByRole('button', { name: /^Line 1/ }).click();
  await page.keyboard.press('ControlOrMeta+d');
  await expect(chooser).not.toHaveValue('body');
  await expect(hint).toContainText(/Arm.*Move part.*Release snap to move it here/);
  expect((await snapshot(page)).joints).toEqual(snapped.joints);
  await chooser.selectOption('arm');
  await page.getByRole('button', { name: 'Move part', exact: true }).click();
  await page.getByRole('button', { name: 'Release snap', exact: true }).click();
  await guides.click();
  await chooser.selectOption('body');
  await expect(page.getByText(/Choose Arm .*Move part/)).toBeVisible();
});

for (const target of ['line', 'curve', 'area', 'surface']) {
  test(`snap to ${target}, slide along it, then release without changing the pose`, async ({
    page,
  }) => {
    const {
      right: { x, y },
      px,
    } = await startGuides(page);
    if (target === 'surface') {
      await page.getByRole('switch', { name: 'Snap to surface' }).click();
    } else if (target === 'area') {
      await page.getByRole('button', { name: 'Paint area' }).click();
      await enter(page, 'Brush radius', 3);
      await page.mouse.move(x, y + 3 * px);
      await page.mouse.down();
      await page.mouse.move(x, y - 3 * px, { steps: 10 });
      await page.mouse.up();
      const painted = await snapshot(page);
      expect(painted.past).toBe(2);
      expect(painted.bodyGuides[0].faces.length).toBeGreaterThan(10);
      await page.getByRole('button', { name: 'Erase', exact: true }).click();
      await page.mouse.click(x, y);
      expect((await snapshot(page)).bodyGuides[0]?.faces.length ?? 0).toBeLessThan(
        painted.bodyGuides[0].faces.length,
      );
      await page.keyboard.press('Control+z');
      expect((await snapshot(page)).bodyGuides).toEqual(painted.bodyGuides);
    } else {
      await page
        .getByRole('button', { name: target === 'line' ? 'Line' : 'Curve', exact: true })
        .click();
      await page.mouse.click(x, y + 5 * px);
      if (target === 'curve') await page.mouse.click(x + px, y);
      await page.mouse.click(x, y - 5 * px);
      if (target === 'curve')
        await page.getByRole('button', { name: 'Finish curve', exact: true }).click();
    }
    await enter(page, 'Capture distance', 2);
    await page.getByRole('switch', { name: 'Model snapping' }).click();
    await page.locator('.part-select[title="Arm"]').click();
    await page.keyboard.press('g');
    await enter(page, 'Position X', 12);
    expect((await snapshot(page)).joints).toEqual([]);
    await enter(page, 'Position X', -13);
    await page.getByRole('switch', { name: 'Model snapping' }).click();
    await enter(page, 'Position X', 12.5);
    const seated = await snapshot(page);
    expect(seated.joints).toHaveLength(1);
    expect(seated.joints[0].snap.guideId).toBe(seated.bodyGuides[0]?.id ?? null);
    expect(seated.gap).toBeLessThan(1e-6);
    await enter(page, 'Position Y', 12);
    const slid = await snapshot(page);
    expect(slid.gap).toBeLessThan(1e-6);
    expect(slid.arm[1]).toBeGreaterThan(11.5);
    expect(slid.body).toEqual([13, 10, 0]);
    await page.getByRole('button', { name: 'Release snap', exact: true }).click();
    const released = await snapshot(page);
    expect(released.joints).toEqual([]);
    expect(released.arm).toEqual(slid.arm);
  });
}

test('Steps and Model snapping are named and controlled independently', async ({ page }) => {
  await open(page);
  await page.keyboard.press('g');
  const steps = page.getByRole('button', { name: 'Steps', exact: true });
  const handles = page.getByRole('button', { name: 'Steps while dragging', exact: true });
  const snap = page.getByRole('switch', { name: 'Model snapping' });
  await expect(steps).toBeVisible();
  await expect(page.getByRole('button', { name: 'Snap', exact: true })).toHaveCount(0);
  await expect(steps).toHaveAttribute('aria-pressed', 'false');
  await expect(snap).toBeChecked();
  await steps.click();
  await expect(handles).toHaveAttribute('aria-pressed', 'true');
  await expect(snap).toBeChecked();
  await snap.click();
  await expect(steps).toHaveAttribute('aria-pressed', 'true');
  await handles.click();
  await expect(steps).toHaveAttribute('aria-pressed', 'false');
  await expect(snap).not.toBeChecked();
});

test('a snapped pivot offers rotation and protects Position and Move steps until released', async ({
  page,
}) => {
  await open(page);
  await page.keyboard.press('g');
  const field = page.getByRole('spinbutton', { name: 'Position X', exact: true });
  const step = page.getByRole('button', { name: 'Move X positive', exact: true });
  await enter(page, 'Position X', -7.5);
  await expect(field).toBeDisabled();
  await expect(step).toBeDisabled();
  await expect(page.locator('.snap-connection')).toContainText('Position');
  await enter(page, 'Rotation X', 15);
  const turned = await snapshot(page);
  expect(turned.rotation).not.toEqual([0, 0, 0, 1]);
  expect(turned.gap).toBeLessThan(1e-6);
  const toggle = page.getByRole('switch', { name: 'Model snapping' });
  await toggle.click();
  await expect(field).toBeEnabled();
  await expect(step).toBeEnabled();
  await toggle.click();
  await expect(field).toBeDisabled();
  await page.getByRole('button', { name: 'Release snap' }).click();
  await expect(field).toBeEnabled();
  await expect(step).toBeEnabled();
  expect((await snapshot(page)).rotation).toEqual(turned.rotation);
});

test('mixed selections name the held part and explain how to move it with the others', async ({
  page,
}) => {
  await open(page);
  await page.keyboard.press('g');
  await enter(page, 'Position X', -7.5);
  await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  await page.locator('.part-select[title="Arm"]').click({ modifiers: ['ControlOrMeta'] });
  const advice = page.locator('.transform-adjustments').getByText(/Arm.*Body.*release/i);
  await expect(advice).toBeVisible();
  await expect(page.getByText('Groups use world axes and move together.')).toHaveCount(0);
  await page.getByRole('button', { name: 'Move X positive', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: /Arm.*Body.*release/i })).toBeVisible();
  expect((await snapshot(page)).arm[0]).toBeCloseTo(-7);
  await page.locator('.part-select[title="Arm"]').click();
  await expect(advice).toHaveCount(0);
});

test('No clip seats a reachable point on release, and a saved snap remains a pivot', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.removeItem('kitbasher.avoid-clipping'));
  await open(page);
  await expect(page.locator('.clip-toggle')).toHaveAttribute('aria-pressed', 'true');
  const {
    center: { x, y },
    px,
  } = await snapshot(page);
  await page.mouse.move(x, y);
  await page.keyboard.press('g');
  await page.mouse.move(x + 1, y);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 5.5 * px, y, { steps: 10 });
  await page.mouse.up();
  const snapped = await snapshot(page);
  expect(snapped.joints).toHaveLength(1);
  expect(snapped.gap).toBeLessThan(1e-6);
  expect(snapped.arm[0]).toBeCloseTo(-7);
  await expect(page.getByRole('button', { name: 'Release snap' })).toBeVisible();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save scene', exact: true }).click();
  const { bytes } = await readSavedScene((await (await downloading).path())!);
  await page.getByRole('button', { name: 'Release snap' }).click();
  await page.getByLabel('Open Kitbasher scene').setInputFiles({
    name: 'saved-snap.kitbash',
    mimeType: 'application/octet-stream',
    buffer: bytes,
  });
  await page.getByRole('button', { name: 'Open scene', exact: true }).click();
  await page.locator('.part-select[title="Arm"]').click();
  await enter(page, 'Rotation X', 15);
  const restored = await snapshot(page);
  expect(restored.rotation).not.toEqual(snapped.rotation);
  expect(restored.joints).toEqual(snapped.joints);
  expect(restored.gap).toBeLessThan(1e-6);
  expect(restored.body).toEqual(snapped.body);
});

async function openPaintedFaces(page: Page, extra: object[] = []) {
  await page.addInitScript(() => localStorage.removeItem('kitbasher.avoid-clipping'));
  const cube = {
    geometry: serializeGeometry(new BoxGeometry(2, 2, 2)),
    color: '#82b3ac',
    quaternion: [0, 0, 0, 1],
    visible: true,
    locked: true,
    source: 'test',
  };
  await openParts(page, [
    {
      ...cube,
      id: 'arm',
      name: 'Arm',
      locked: false,
      scale: [0.01, 0.01, 0.01],
      position: [-1.35, 0.46, 0],
      snaps: [{ id: 'tip', kind: 'point', point: [0, -1, 0] }],
    },
    {
      ...cube,
      id: 'body',
      name: 'Body',
      scale: [1, 1, 1],
      position: [0, -1.28, 0],
      snaps: [{ id: 'top', kind: 'area', faces: [4, 5] }],
    },
    {
      ...cube,
      id: 'plate',
      name: 'Plate',
      scale: [1, 0.01, 1],
      position: [0.2, -0.21, 0],
      snaps: [{ id: 'raised', kind: 'area', faces: [4, 5] }],
    },
    ...extra,
  ]);
  await expect(page.locator('.clip-toggle')).toHaveAttribute('aria-pressed', 'true');
}

for (const key of ['g', 't', 'Shift+g']) {
  test(`${key} shows the paused snap before release and keeps the drag as one undo`, async ({
    page,
  }) => {
    await openPaintedFaces(page);
    const start = await snapshot(page);
    const { x, y, px } = await beginMove(page, key);
    await page.mouse.move(x + 0.7 * px, y);
    // No second move or pointer-up to help the collision preview reach the target.
    await expect(page.locator('.snap-connection')).toContainText('Snapped to Body');
    const held = await snapshot(page);
    expect(held.gap).toBeLessThan(1e-6);
    expect(held.past).toBe(key === 'Shift+g' ? 0 : 1);
    if (key === 'Shift+g') await page.keyboard.press('Enter');
    else await page.mouse.up();
    const finished = await snapshot(page);
    expect(finished.joints).toEqual(held.joints);
    expect(finished.arm).toEqual(held.arm);
    expect(finished.past).toBe(1);
    await page.keyboard.press('Control+z');
    expect(await snapshot(page)).toMatchObject({ arm: start.arm, joints: [], past: 0 });
  });
}

test('a paused snap finishes a longer approach before the next input pivots', async ({ page }) => {
  await openPaintedFaces(page, [
    {
      id: 'socket',
      name: 'Socket',
      geometry: serializeGeometry(new BoxGeometry(2, 2, 2)),
      color: '#dcaa84',
      position: [-0.645, 0.44, 2],
      scale: [0.01, 0.01, 0.01],
      quaternion: [0, 0, 0, 1],
      visible: true,
      locked: true,
      source: 'test',
      snaps: [{ id: 'top', kind: 'point', point: [0, 1, 0] }],
    },
  ]);
  await page.keyboard.press('7');
  await page.keyboard.press('Home');
  const { x, y, px } = await beginMove(page, 'Shift+g');
  // Pass the socket in a single event and let the preview reach it without more input.
  await page.mouse.move(x + 0.1 * px, y + 4 * px);
  await expect(page.locator('.free-transform-prompt')).toContainText('Pivot on point');
  const held = await snapshot(page);
  expect(held.joints[0].parentId).toBe('socket');
  expect(held.gap).toBeLessThan(1e-6);
  await page.mouse.move(x + 0.15 * px, y + 4 * px);
  await page.keyboard.press('Enter');
  const turned = await snapshot(page);
  expect(turned.rotation).not.toEqual(held.rotation);
  expect(turned.gap).toBeLessThan(1e-6);
  expect(turned.past).toBe(1);
});

test('a paused snap can slide, release or cancel without affecting the next free move', async ({
  page,
}) => {
  await openPaintedFaces(page);
  const initial = await snapshot(page);
  const prompt = page.locator('.free-transform-prompt');
  const { x, y, px } = await beginMove(page, 'Shift+g');
  await page.mouse.move(x + 0.7 * px, y);
  await expect(prompt).toContainText('Slide on area');
  const held = await snapshot(page);
  await page.mouse.move(x + 0.9 * px, y);
  const slid = await snapshot(page);
  expect(slid.arm[0]).toBeGreaterThan(held.arm[0]);
  expect(slid.gap).toBeLessThan(1e-6);
  await page.keyboard.down('Alt');
  await page.mouse.move(x + 1.3 * px, y - px);
  await page.keyboard.up('Alt');
  await expect(prompt).toContainText('Free move');
  await page.keyboard.press('Escape');
  expect(await snapshot(page)).toMatchObject({ arm: initial.arm, joints: [], past: 0 });

  // Cancel while work is pending, and keep the replacement gesture idle past the old timer.
  await beginMove(page, 'Shift+g');
  await page.mouse.move(x + 0.7 * px, y);
  await page.keyboard.press('Escape');
  await beginMove(page, 'Shift+g');
  await page.waitForTimeout(400);
  await expect(prompt).toContainText('Free move');
  expect(await snapshot(page)).toMatchObject({ arm: initial.arm, joints: [], past: 0 });
  await page.keyboard.press('Escape');
});

test('No clip keeps a buried snap point blocked through a pause and confirmation', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.removeItem('kitbasher.avoid-clipping'));
  const geometry = serializeGeometry(new BoxGeometry(2, 2, 2));
  await openParts(
    page,
    ['arm', 'body'].map((id, i) => ({
      id,
      name: i ? 'Body' : 'Arm',
      geometry,
      color: '#82b3ac',
      position: [i * 5, 0, 0],
      scale: [1, 1, 1],
      quaternion: [0, 0, 0, 1],
      visible: true,
      locked: !!i,
      source: 'test',
      snaps: [{ id: i ? 'inside' : 'tip', kind: 'point', point: [i ? 0 : 1, 0, 0] }],
    })),
  );
  const { x, y, px } = await beginMove(page, 'Shift+g');
  await page.mouse.move(x + 3.8 * px, y);
  await expect.poll(async () => (await snapshot(page)).arm[0]).toBeCloseTo(3.1, 1);
  const held = await snapshot(page);
  expect(held.joints).toHaveLength(0);
  await page.keyboard.press('Enter');
  const finished = await snapshot(page);
  expect(finished.arm[0]).toBeCloseTo(held.arm[0]);
  expect(finished.joints).toHaveLength(0);
});

test('a long shallow drag keeps the first painted face with No clip on', async ({ page }) => {
  await openPaintedFaces(page);
  const { x, y, px } = await beginMove(page, 'Shift+g');
  // Pass the left edge of Body first, then drift upward beyond the 1 mm range.
  await page.mouse.move(x + 0.7 * px, y);
  await page.mouse.move(x + 5.38 * px, y - 1.03 * px);
  await page.keyboard.press('Enter');
  const seated = await snapshot(page);
  expect(seated.joints[0]).toMatchObject({ childId: 'arm', parentId: 'body' });
  expect(seated.gap).toBeLessThan(1e-6);
  expect(seated.past).toBe(1);
});

test('changing the free move axis projects the entire stroke from the selection', async ({
  page,
}) => {
  await open(page);
  const {
    center: { x, y },
    px,
  } = await snapshot(page);
  await page.mouse.move(x, y);
  await page.keyboard.press('Shift+g');
  const prompt = page.locator('.free-transform-prompt');
  await expect(prompt).toBeVisible();
  await page.keyboard.press('y');
  await page.mouse.move(x + 9 * px, y - 6 * px);
  const first = await snapshot(page);
  expect(first.arm[1]).toBeGreaterThan(15);
  expect(first.joints).toHaveLength(0);

  // The X axis passes through the socket. A diagonal from the Y preview misses it.
  await page.keyboard.press('x');
  await expect(prompt).toContainText('Pivot on point');
  await page.keyboard.press('Enter');
  const seated = await snapshot(page);
  expect(seated.joints[0].parentId).toBe('body');
  expect(seated.gap).toBeLessThan(1e-6);
  expect(seated.past).toBe(1);
  await page.keyboard.press('Control+z');
  expect((await snapshot(page)).arm).toEqual([-13, 10, 0]);
});

test('a single fast pointer move through a point snaps before the next event pivots', async ({
  page,
}) => {
  await open(page);
  const {
    center: { x, y },
    px,
  } = await snapshot(page);
  await page.mouse.move(x, y);
  await page.keyboard.press('Shift+g');
  await expect(page.locator('.free-transform-prompt')).toBeVisible();
  await page.mouse.move(x + 9 * px, y);
  await expect(page.locator('.free-transform-prompt')).toContainText('Pivot on point');
  const seated = await snapshot(page);
  expect(seated.arm[0]).toBeCloseTo(-7);
  await page.mouse.move(x + 9 * px, y + 2 * px);
  await page.keyboard.press('Enter');
  const turned = await snapshot(page);
  expect(turned.rotation).not.toEqual(seated.rotation);
  expect(turned.gap).toBeLessThan(1e-6);
  expect(turned.past).toBe(1);
});

test('the Scout practice shoulder can pivot, release and slide with No clip on', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.removeItem('kitbasher.avoid-clipping'));
  await page.goto('/workbench/');
  await expect(page.locator('canvas')).toBeVisible();
  await page
    .getByLabel('Open Kitbasher scene')
    .setInputFiles('public/docs/examples/snap-guides.kitbash');
  await page.getByRole('button', { name: 'Open scene', exact: true }).click();
  await page.locator('.part-select[title="Right shoulder"]').click();
  await page.keyboard.press('g');
  await expect(page.locator('.clip-toggle')).toHaveAttribute('aria-pressed', 'true');
  await enter(page, 'Position X', 22);
  const seated = await snapshot(page);
  expect(seated.arm).toEqual([21.5, 82, 0]);
  expect(seated.joints.at(-1).snap.guideId).toBe('socket');
  await enter(page, 'Rotation X', 15);
  expect((await snapshot(page)).rotation).not.toEqual(seated.rotation);
  await enter(page, 'Rotation X', 0);
  await page.getByRole('button', { name: 'Release snap' }).click();
  await enter(page, 'Position X', 34);
  await enter(page, 'Position Y', 71);
  await enter(page, 'Position X', 22);
  const rail = await snapshot(page);
  expect(rail.joints.at(-1).snap.guideId).toBe('rail');
  expect(rail.arm).toEqual([21.5, 71, 0]);
  await enter(page, 'Position Y', 80);
  const end = await snapshot(page);
  expect(end.arm).toEqual([21.5, 74, 0]);
  expect(end.body).toEqual(seated.body);
});
