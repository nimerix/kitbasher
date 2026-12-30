import { expect, test, type Page } from '@playwright/test';
import { readFile, rm, stat } from 'node:fs/promises';
import { BoxGeometry } from 'three';
import { rawSceneFile } from '../helpers/legacy-scene';
import { lightingScene } from './helpers/lighting';

const browserErrors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  browserErrors.set(page, errors);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
});
test.afterEach(({ page }) => {
  expect(browserErrors.get(page)).toEqual([]);
});

test('shared mesh replacements keep the number of rendered geometries stable', async ({ page }) => {
  const bench = await lightingScene(page, 'sample');
  const counts = await bench.evaluate(async ({ editor, part, root, commit }) => {
    const counts: number[] = [];
    for (let i = 0; i < 12; i++) {
      const scene = editor().scene;
      const geometry = part('torso').geometry.clone().translate(0.1, 0, 0);
      editor().receiveScene({
        ...scene,
        parts: scene.parts.map((p) => (p.id === 'torso' ? { ...p, geometry } : p)),
      });
      await commit('torso');
      if (part('torso').geometry !== geometry) throw Error('The viewport missed a replacement');
      counts.push(root.gl.info.memory.geometries);
    }
    return counts;
  });
  expect(Math.max(...counts)).toBe(Math.min(...counts));
});

/** Hidden, so the check covers files and memory without depending on the test machine's GPU. */
function addDensePart(page: Page, triangles: number) {
  return page.evaluate(async (triangles) => {
    const url = performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .find((url) => /\/src\/core\/store\.ts(?:\?.*)?$/.test(url))!;
    const { useEditor } = await import(url);
    const state = useEditor.getState();
    const sample = state.scene.parts[0].geometry;
    const positions = new Float32Array(triangles * 9),
      normals = new Float32Array(triangles * 9);
    for (let i = 0; i < positions.length; i++) {
      positions[i] = Math.sin(i) * 137.123;
      normals[i] = Math.cos(i);
    }
    const geometry = new sample.constructor();
    const Attribute = sample.getAttribute('position').constructor;
    geometry.setAttribute('position', new Attribute(positions, 3));
    geometry.setAttribute('normal', new Attribute(normals, 3));
    state.addParts([
      {
        id: 'dense',
        name: 'Dense scan',
        geometry,
        position: [0, 0, 0],
        quaternion: [0, 0, 0, 1],
        scale: [1, 1, 1],
        color: '#c5c2b8',
        visible: false,
        locked: false,
        source: 'test',
      },
    ]);
  }, triangles);
}

function meshChecksum(page: Page, id: string) {
  return page.evaluate(async (id) => {
    const url = performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .find((url) => /\/src\/core\/store\.ts(?:\?.*)?$/.test(url))!;
    const { useEditor } = await import(url);
    const part = useEditor.getState().scene.parts.find((part: { id: string }) => part.id === id);
    let hash = 0x811c9dc5;
    let words = 0;
    for (const name of ['position', 'normal']) {
      const values = new Uint32Array(part.geometry.getAttribute(name).array.buffer);
      words += values.length;
      for (let i = 0; i < values.length; i++) hash = Math.imul(hash ^ values[i], 16777619);
    }
    return { hash: hash >>> 0, words };
  }, id);
}

test('saves and reopens a scene far past the browser text limit', async ({ page }, testInfo) => {
  test.setTimeout(240000);
  await page.goto('/workbench/');
  await expect(page.locator('canvas')).toBeVisible();
  const triangles = 3_000_000;
  await addDensePart(page, triangles);
  const original = await meshChecksum(page, 'dense');

  const saved = page.waitForEvent('download', { timeout: 60000 });
  await page.getByRole('button', { name: 'Save scene', exact: true }).click();
  const path = testInfo.outputPath('large.kitbash');
  await (await saved).saveAs(path);
  await expect(page.locator('.toast-error')).toHaveCount(0);
  const { size } = await stat(path);
  // These values share nothing, so they pack to about their own size: 24 bytes per vertex.
  expect(size).toBeGreaterThan(triangles * 3 * 24 * 0.95);
  expect(size).toBeLessThan(triangles * 3 * 24 * 1.05);

  await page.keyboard.press('ControlOrMeta+n');
  await page.locator('.new-options button').first().click();
  await expect(page.locator('.part-select')).toHaveCount(0);

  await page.getByLabel('Open Kitbasher scene').setInputFiles(path);
  await page.getByRole('button', { name: 'Open scene', exact: true }).click({ timeout: 60000 });
  await expect(page.locator('.part-select[title="Dense scan"]')).toBeVisible();
  expect(await meshChecksum(page, 'dense')).toEqual(original);
  await rm(path);
});

async function storedRecovery(page: Page) {
  return page.evaluate(
    () =>
      new Promise<{
        name: string;
        version: number;
        parts: number;
        meshes: number;
        driveId?: string;
      }>((resolve, reject) => {
        const open = indexedDB.open('kitbasher-workbench');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const transaction = db.transaction(['scenes', 'geometries']);
          const scene = transaction.objectStore('scenes').get('current');
          const meshes = transaction.objectStore('geometries').count();
          transaction.oncomplete = () => {
            db.close();
            if (!scene.result) return reject(new Error('No local scene has been committed'));
            resolve({
              name: scene.result.name,
              version: scene.result.version,
              parts: scene.result.parts.length,
              meshes: meshes.result,
              ...(scene.result.driveFile && { driveId: scene.result.driveFile.id }),
            });
          };
        };
      }),
  );
}

const countPuts = () => {
  const counts = { scenes: 0, geometries: 0 };
  (window as unknown as { puts: typeof counts }).puts = counts;
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: [unknown, IDBValidKey?]) {
    const request = put.apply(this, args);
    // A store that rejects Blobs can abort the first batch and retry inline.
    this.transaction.addEventListener('complete', () => counts[this.name as keyof typeof counts]++);
    return request;
  };
};

// The read-failure fixtures intercept Blob reads. Some temporary IndexedDB
// stores only accept inline bytes, so expose those same bytes as a Blob.
function readMeshesAsBlobs(onlyKey?: string) {
  const get = IDBObjectStore.prototype.get;
  IDBObjectStore.prototype.get = function (key) {
    const request = get.call(this, key);
    if (this.name === 'geometries' && (!onlyKey || key === onlyKey)) {
      request.addEventListener('success', () => {
        const record = request.result;
        if (record?.data instanceof ArrayBuffer) record.data = new Blob([record.data]);
      });
    }
    return request;
  };
}
const puts = (page: Page) =>
  page.evaluate(() => (window as unknown as { puts: { scenes: number; geometries: number } }).puts);
const saved = (page: Page) =>
  expect(page.getByText('Saved locally', { exact: true })).toBeVisible();

const unloadBlocked = (page: Page) =>
  page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));

async function pauseLocalWrites(page: Page) {
  await page.addInitScript(() => {
    // Allow the startup read. Hold each subsequent save before its first transaction.
    const open = IDBFactory.prototype.open;
    let connections = 0;
    IDBFactory.prototype.open = function (...args) {
      const request = open.apply(this, args);
      if (args[0] === 'kitbasher-workbench' && args[1] && ++connections > 1) {
        request.addEventListener('success', (event) => {
          event.stopImmediatePropagation();
          document.documentElement.dataset.waitingSave = String(connections - 1);
          window.addEventListener('continue-save', () => request.onsuccess?.call(request, event), {
            once: true,
          });
        });
      }
      return request;
    };
  });
  const resume = () => page.evaluate(() => window.dispatchEvent(new Event('continue-save')));
  await page.goto('/workbench/');
  await expect(page.locator('html')).toHaveAttribute('data-waiting-save', '1');

  return resume;
}

async function failFirstSceneWrite(page: Page) {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'scenes') {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('No space', 'QuotaExceededError');
      }
      return put.apply(this, args);
    };
  });
}

for (const edit of [false, true]) {
  test(`only reports a committed startup save${edit ? ' with a newer edit pending' : ''}`, async ({
    page,
  }) => {
    const resume = await pauseLocalWrites(page);
    const saving = page.getByText('Saving locally…', { exact: true });
    await expect(saving).toBeVisible();
    expect(await unloadBlocked(page)).toBe(true);
    if (edit) {
      const title = page.getByTitle('Rename assembly');
      const original = await title.textContent();
      await title.click();
      const name = page.getByRole('textbox', { name: 'Assembly name' });
      await name.fill('Edited during the first save');
      await name.press('Enter');
      await resume();
      await expect(page.locator('html')).toHaveAttribute('data-waiting-save', '2');
      await expect(saving).toBeVisible();
      expect(await unloadBlocked(page)).toBe(true);
      expect((await storedRecovery(page)).name).toBe(original);
    }
    await resume();
    await saved(page);
    expect(await unloadBlocked(page)).toBe(false);
    const local = await storedRecovery(page);
    expect(local.parts).toBe(15);
    if (edit) expect(local.name).toBe('Edited during the first save');
  });
}

test('a failed first write keeps the warning until an edit is saved', async ({ page }) => {
  await failFirstSceneWrite(page);
  await page.goto('/workbench/');
  await expect(page.getByText('Recovery unavailable · save a scene file')).toBeVisible();
  expect(await unloadBlocked(page)).toBe(true);
  await page.getByTitle('Rename assembly').click();
  const name = page.getByRole('textbox', { name: 'Assembly name' });
  await name.fill('First successful save');
  await name.press('Enter');
  await saved(page);
  expect(await unloadBlocked(page)).toBe(false);
  expect((await storedRecovery(page)).name).toBe('First successful save');
});

test('a failed write still publishes the newer edit already queued behind it', async ({ page }) => {
  await failFirstSceneWrite(page);
  const resume = await pauseLocalWrites(page);
  await page.clock.install();
  await page.getByTitle('Rename assembly').click();
  const name = page.getByRole('textbox', { name: 'Assembly name' });
  await name.fill('Already queued');
  await name.press('Enter');
  await expect(page.getByTitle('Rename assembly')).toHaveText('Already queued');
  await page.clock.fastForward(1000);
  await resume();
  await expect(page.locator('html')).toHaveAttribute('data-waiting-save', '2');
  expect(await unloadBlocked(page)).toBe(true);
  await resume();
  await saved(page);
  expect((await storedRecovery(page)).name).toBe('Already queued');
});

test('stopping Drive autosave while a binding is queued keeps the local warning', async ({
  page,
}) => {
  const resume = await pauseLocalWrites(page);
  await page.clock.install();
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts';
    const { useEditor }: typeof import('../../src/core/store') = await import(storePath);
    useEditor.setState({ driveFile: { id: 'temporary', version: null } });
  });
  await expect(page.getByRole('button', { name: 'Google Drive: Reconnect Drive' })).toBeVisible();
  // Queue the binding behind the stalled initial write. Both await its promise.
  await page.clock.fastForward(1000);
  await resume();
  await expect(page.locator('html')).toHaveAttribute('data-waiting-save', '2');
  await page.evaluate(async () => {
    const drivePath = '/src/core/drive-sync.ts';
    const { stopDriveAutosave }: typeof import('../../src/core/drive-sync') = await import(
      drivePath
    );
    stopDriveAutosave();
  });
  await resume();
  await expect(page.locator('html')).toHaveAttribute('data-waiting-save', '3');
  expect((await storedRecovery(page)).driveId).toBe('temporary');
  await expect(page.getByText('Saving locally…', { exact: true })).toBeVisible();
  expect(await unloadBlocked(page)).toBe(true);
  await resume();
  await saved(page);
  expect((await storedRecovery(page)).driveId).toBeUndefined();
  expect(await unloadBlocked(page)).toBe(false);
});

test('a slow startup read leaves the workbench visible and respects newer edits', async ({
  page,
}) => {
  await page.addInitScript(countPuts);
  await page.goto('/workbench/');
  await expect.poll(async () => (await puts(page)).geometries).toBe(15);
  await saved(page);
  await page.addInitScript(readMeshesAsBlobs);
  await page.addInitScript(() => {
    const original = Blob.prototype.arrayBuffer;
    const release = new Promise<void>((resolve) =>
      window.addEventListener('allow-reads', () => resolve(), { once: true }),
    );
    Blob.prototype.arrayBuffer = async function () {
      await release;
      return original.call(this);
    };
  });
  await page.reload();
  await expect(page.getByText('Restoring your local assembly…')).toBeVisible();
  await expect(page.locator('.viewport canvas')).toBeVisible();
  // Keyboard navigation can reach the header behind the pointer-blocking overlay.
  const drive = page.getByRole('button', { name: /^Google Drive:/ });
  await expect(drive).toBeDisabled();
  const menu = page.getByRole('button', { name: 'File', exact: true });
  await menu.press('Enter');
  const driveItem = page.getByRole('button', { name: 'Google Drive…', exact: true });
  await expect(driveItem).toBeDisabled();
  await page.keyboard.press('Escape');
  expect(await puts(page)).toEqual({ scenes: 0, geometries: 0 });
  await page.evaluate(async () => {
    const storePath = '/src/core/store.ts';
    const { useEditor }: typeof import('../../src/core/store') = await import(storePath);
    useEditor.getState().renameScene('Edited while opening');
    window.dispatchEvent(new Event('allow-reads'));
  });
  await expect(page.locator('.busy-overlay')).toHaveCount(0);
  await expect(page.getByTitle('Rename assembly')).toHaveText('Edited while opening');
  await expect(drive).toBeEnabled();
  await menu.press('Enter');
  await expect(driveItem).toBeEnabled();
  await expect.poll(async () => (await storedRecovery(page)).name).toBe('Edited while opening');
});

test('a failed startup read preserves the previous save until another edit', async ({ page }) => {
  await page.addInitScript(countPuts);
  await page.goto('/workbench/');
  await expect.poll(async () => (await puts(page)).geometries).toBe(15);
  await saved(page);
  const before = await storedRecovery(page);
  await page.addInitScript(readMeshesAsBlobs);
  await page.addInitScript(() => {
    const original = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () {
      Blob.prototype.arrayBuffer = original;
      return Promise.reject(new DOMException('Unavailable', 'NotReadableError'));
    };
  });
  await page.reload();
  await expect(page.getByText('Recovery unavailable · save a scene file')).toBeVisible();
  await expect(page.locator('.busy-overlay')).toHaveCount(0);
  expect(await puts(page)).toEqual({ scenes: 0, geometries: 0 });
  expect(await storedRecovery(page)).toEqual(before);
  await page.getByTitle('Rename assembly').click();
  const name = page.getByRole('textbox', { name: 'Assembly name' });
  await name.fill('New local save');
  await name.press('Enter');
  await saved(page);
  expect((await storedRecovery(page)).name).toBe('New local save');
});

test('autosave writes each mesh once, however many edits follow', async ({ page }) => {
  await page.addInitScript(countPuts);
  await page.goto('/workbench/');
  await expect(page.locator('canvas')).toBeVisible();
  await expect.poll(async () => (await puts(page)).geometries).toBe(15);
  await saved(page);

  await page.locator('.part-select[title="Torso shell"]').click();
  const x = page.getByRole('spinbutton', { name: 'Position X', exact: true });
  await x.fill('12');
  await x.press('Enter');
  const edited = (await puts(page)).scenes;
  await expect.poll(async () => (await puts(page)).scenes).toBeGreaterThan(edited);
  await saved(page);
  expect((await puts(page)).geometries).toBe(15);

  // A duplicate shares its mesh, so the copy adds nothing to storage.
  await page.keyboard.press('ControlOrMeta+d');
  await expect.poll(async () => (await storedRecovery(page)).parts).toBe(16);
  expect((await puts(page)).geometries).toBe(15);
  expect((await storedRecovery(page)).meshes).toBe(15);

  await page.reload();
  await expect(page.getByText('Recovered your local assembly')).toBeVisible();
  await expect(page.locator('.part-select[title="Torso shell copy"]')).toBeVisible();
  await page.locator('.part-select[title="Torso shell"]').click();
  await expect(x).toHaveValue('12');
  await x.fill('20');
  await x.press('Enter');
  await saved(page);
  expect((await puts(page)).geometries).toBe(0);

  // Removing a mesh's only parts removes the mesh.
  await page.locator('.part-select[title="Left foot"]').click();
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await storedRecovery(page)).meshes).toBe(14);
});

test('pose edits publish in one transaction and recover mixed mesh storage', async ({ page }) => {
  await page.goto('/workbench/');
  await expect(page.locator('canvas')).toBeVisible();
  await saved(page);
  const { transactions, legacyKey } = await page.evaluate(async () => {
    const recoveryPath = '/src/core/recovery.ts';
    const storePath = '/src/core/store.ts';
    const geometryPath = '/src/core/geometry.ts';
    const { saveRecovery }: typeof import('../../src/core/recovery') = await import(recoveryPath);
    const { useEditor }: typeof import('../../src/core/store') = await import(storePath);
    const { deserializeGeometry }: typeof import('../../src/core/geometry') = await import(
      geometryPath
    );
    const base = useEditor.getState().scene.parts[0];
    const small = deserializeGeometry({
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint16Array([0, 1, 2]),
      colors: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]),
    });
    const scene = {
      name: 'Both storage types',
      joints: [],
      parts: [small, small.clone(), small].map((geometry, i) => ({
        ...base,
        id: 'part' + i,
        geometry,
      })),
    };
    await saveRecovery(scene);
    // Simulate an older save that stored even a single triangle in a Blob.
    const key = scene.parts[1].geometry.uuid;
    const legacyKey = await new Promise<string | null>((resolve, reject) => {
      const open = indexedDB.open('kitbasher-workbench');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('geometries', 'readwrite');
        const store = tx.objectStore('geometries');
        const get = store.get(key);
        get.onsuccess = () => {
          const record = get.result;
          if (!(record.data instanceof ArrayBuffer)) return tx.abort();
          store.put({ ...record, data: new Blob([record.data]) }, key);
        };
        tx.oncomplete = () => resolve(null);
        tx.onabort = () => {
          if (tx.error?.name === 'UnknownError' && /blob/i.test(tx.error.message)) resolve(key);
          else reject(tx.error ?? new Error('Expected inline bytes'));
        };
        db.close();
      };
    });
    const original = IDBDatabase.prototype.transaction;
    let transactions = 0;
    try {
      IDBDatabase.prototype.transaction = function (...args) {
        transactions++;
        return original.apply(this, args);
      };
      scene.parts[0].position = [7, 2, 3];
      await saveRecovery(scene);
    } finally {
      IDBDatabase.prototype.transaction = original;
    }
    return { transactions, legacyKey };
  });
  expect(transactions).toBe(1);
  if (legacyKey) await page.evaluate(readMeshesAsBlobs, legacyKey);
  const result = await page.evaluate(async () => {
    const recoveryPath = '/src/core/recovery.ts';
    const { readRecovery }: typeof import('../../src/core/recovery') = await import(recoveryPath);
    const parts = (await readRecovery())!.scene.parts;
    return {
      moved: parts[0].position,
      shared: parts[0].geometry === parts[2].geometry,
      distinct: parts[0].geometry !== parts[1].geometry,
      values: parts.map(({ geometry }) => [
        geometry.index!.getX(2),
        geometry.getAttribute('color').getY(1),
      ]),
    };
  });
  expect(result).toEqual({
    moved: [7, 2, 3],
    shared: true,
    distinct: true,
    values: [
      [2, 1],
      [2, 1],
      [2, 1],
    ],
  });
});

async function openWithFreshStoragePolicy(page: Page) {
  await page.goto('/workbench/');
  await expect(page.locator('canvas')).toBeVisible();
  await saved(page);
  // Start with committed meshes and reset any inline fallback learned while saving the sample.
  await page.reload();
  await saved(page);
}

test('recovers after IndexedDB rejects Blobs and keeps later batches inline in this tab', async ({
  page,
}) => {
  await openWithFreshStoragePolicy(page);
  const result = await page.evaluate(async () => {
    const recoveryPath = '/src/core/recovery.ts';
    const storePath = '/src/core/store.ts';
    const { saveRecovery, readRecovery }: typeof import('../../src/core/recovery') = await import(
      recoveryPath
    );
    const { useEditor }: typeof import('../../src/core/store') = await import(storePath);
    const source = useEditor.getState().scene.parts.find((part) => part.id === 'head')!;
    const parts = ['first', 'second', 'third'].map((id) => ({
      ...source,
      id,
      geometry: source.geometry.clone(),
    }));
    const put = IDBObjectStore.prototype.put;
    const writes: string[] = [];
    IDBObjectStore.prototype.put = function (...args: [unknown, IDBValidKey?]) {
      const request = put.apply(this, args);
      if (this.name !== 'geometries') return request;
      const { data } = args[0] as { data: Blob | ArrayBuffer };
      writes.push(data.constructor.name);
      if (writes.length !== 1) return request;
      // Fail a queued request and abort the whole transaction, as in an
      // ephemeral WebKit store. The transaction error is still null when
      // the request error bubbles.
      const duplicate = this.add(...args);
      Object.defineProperty(duplicate, 'error', {
        value: new DOMException('Error preparing Blob/File data to be stored', 'UnknownError'),
      });
      return duplicate;
    };
    try {
      await saveRecovery({ name: 'First', parts: parts.slice(0, 2), joints: [] });
      await saveRecovery({ name: 'Next', parts, joints: [] });
      const restored = (await readRecovery())!.scene;
      const expected = source.geometry.getAttribute('position').array;
      return {
        writes,
        ids: restored.parts.map((part) => part.id),
        same: restored.parts.every(({ geometry }) =>
          geometry.getAttribute('position').array.every((v, i) => v === expected[i]),
        ),
      };
    } finally {
      IDBObjectStore.prototype.put = put;
    }
  });
  expect(result).toEqual({
    writes: ['Blob', 'Blob', 'ArrayBuffer', 'ArrayBuffer', 'ArrayBuffer'],
    ids: ['first', 'second', 'third'],
    same: true,
  });
});

test('a failed inline retry and an oversized Blob both preserve the preceding save', async ({
  page,
}) => {
  await openWithFreshStoragePolicy(page);
  const before = await storedRecovery(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    const writes = ((window as unknown as { writes: string[] }).writes = [] as string[]);
    IDBObjectStore.prototype.put = function (...args: [unknown, IDBValidKey?]) {
      if (this.name !== 'geometries') return put.apply(this, args);
      const { data } = args[0] as { data: Blob | ArrayBuffer };
      writes.push(data.constructor.name);
      if (data instanceof Blob)
        throw new DOMException('Error preparing Blob/File data', 'UnknownError');
      throw new DOMException('No space', 'QuotaExceededError');
    };
  });
  const writes = () => page.evaluate(() => (window as unknown as { writes: string[] }).writes);
  await addDensePart(page, 1000);
  await expect.poll(writes).toEqual(['Blob', 'ArrayBuffer']);
  const failed = page.getByText('Recovery unavailable · save a scene file');
  await expect(failed).toBeVisible();
  expect(await storedRecovery(page)).toEqual(before);
  await page.keyboard.press('ControlOrMeta+z');
  await saved(page);
  await addDensePart(page, 140000);
  await expect(failed).toBeVisible();
  expect(await writes()).toEqual(['Blob', 'ArrayBuffer', 'Blob']);
  expect(await storedRecovery(page)).toEqual(before);
});

test('a failed batch discards earlier orphan meshes and keeps the last complete save', async ({
  page,
}) => {
  await page.goto('/workbench/');
  await expect(page.locator('canvas')).toBeVisible();
  await saved(page);
  const before = await storedRecovery(page);
  await page.evaluate(async () => {
    const path = '/src/core/store.ts';
    const { useEditor }: typeof import('../../src/core/store') = await import(path);
    const editor = useEditor.getState();
    const source = editor.scene.parts.find((p) => p.id === 'head')!;
    const original = IDBObjectStore.prototype.put;
    let written = 0;
    IDBObjectStore.prototype.put = function (...args: [unknown, IDBValidKey?]) {
      if (this.name === 'geometries' && ++written === 35) {
        IDBObjectStore.prototype.put = original;
        throw new DOMException('No space', 'QuotaExceededError');
      }
      return original.apply(this, args);
    };
    editor.setScene({
      name: 'Pending',
      joints: [],
      parts: Array.from({ length: 40 }, (_, i) => ({
        ...source,
        id: String(i),
        geometry: source.geometry.clone(),
        visible: false,
      })),
    });
  });
  await expect(page.getByText('Recovery unavailable · save a scene file')).toBeVisible();
  expect(await storedRecovery(page)).toEqual(before);
  await page.reload();
  await expect(page.getByText('Recovered your local assembly')).toBeVisible();
  await expect(page.locator('.part-select[title="Torso shell"]')).toBeVisible();
});

test('a failed mesh write keeps the previous save and recovers later', async ({ page }) => {
  await page.goto('/workbench/');
  await expect(page.locator('canvas')).toBeVisible();
  await saved(page);
  const before = await storedRecovery(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    (window as unknown as { restorePut: () => void }).restorePut = () => {
      IDBObjectStore.prototype.put = put;
    };
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      ...args: [unknown, IDBValidKey?]
    ) {
      if (this.name === 'geometries') throw new DOMException('No space', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  const geometry = {
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
  };
  await page.getByLabel('Open Kitbasher scene').setInputFiles({
    name: 'next.kitbash',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        format: 'kitbasher',
        version: 1,
        units: 'mm',
        name: 'Next scene',
        joints: [],
        parts: [
          {
            id: 'next',
            name: 'Next part',
            geometry,
            position: [0, 0, 0],
            quaternion: [0, 0, 0, 1],
            scale: [1, 1, 1],
            color: '#aabbcc',
            visible: true,
            locked: false,
            source: 'test',
          },
        ],
      }),
    ),
  });
  await page.getByRole('button', { name: 'Open scene', exact: true }).click();
  await expect(page.getByText('Recovery unavailable · save a scene file')).toBeVisible();
  expect(await storedRecovery(page)).toEqual(before);

  await page.evaluate(() => (window as unknown as { restorePut: () => void }).restorePut());
  await page.locator('.part-select[title="Next part"]').click();
  const x = page.getByRole('spinbutton', { name: 'Position X', exact: true });
  await x.fill('3');
  await x.press('Enter');
  await saved(page);
  expect(await storedRecovery(page)).toEqual({
    name: 'Next scene',
    version: 2,
    parts: 1,
    meshes: 1,
  });
});

test('never stores or downloads a file the browser cannot read back', async ({ page }) => {
  await openWithFreshStoragePolicy(page);
  const before = await storedRecovery(page);
  await page.evaluate(() => {
    const arrayBuffer = Blob.prototype.arrayBuffer;
    (window as unknown as { restoreRead: () => void }).restoreRead = () => {
      Blob.prototype.arrayBuffer = arrayBuffer;
    };
    Blob.prototype.arrayBuffer = () =>
      Promise.reject(new DOMException('Too large', 'NotReadableError'));
  });
  // Combining makes a new mesh, which autosave then has to write.
  await page.getByRole('button', { name: 'Unlock Display base', exact: true }).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.locator('.merge-tool').click();
  await page.getByRole('button', { name: 'Merge parts', exact: true }).click();
  await expect(page.getByText('Recovery unavailable · save a scene file')).toBeVisible();
  expect(await storedRecovery(page)).toEqual(before);

  const save = page.getByRole('button', { name: 'Save scene', exact: true });
  await save.click();
  await expect(page.locator('.toast-error')).toContainText('could not prepare a file this large');
  await page.evaluate(() => (window as unknown as { restoreRead: () => void }).restoreRead());
  const download = page.waitForEvent('download');
  await save.click();
  await download;
});

test('upgrades an autosave left by the previous version', async ({ page }) => {
  // This same-origin page does not run the app, so the old database stays untouched.
  await page.goto('/assets/kitbasher.svg');
  await page.evaluate(
    (scene) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('kitbasher-workbench', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('scenes');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const transaction = open.result.transaction('scenes', 'readwrite');
          transaction.objectStore('scenes').put(
            {
              ...scene,
              parts: scene.parts.map((part) => ({
                ...part,
                geometry: { positions: new Float32Array(part.geometry.positions) },
              })),
            },
            'current',
          );
          transaction.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
    {
      format: 'kitbasher',
      version: 1,
      units: 'mm',
      name: 'Old autosave',
      joints: [],
      constraints: [],
      parts: [
        {
          id: 'old',
          name: 'Old part',
          geometry: { positions: [0, 0, 0, 10, 0, 0, 0, 10, 0] },
          position: [0, 0, 0],
          quaternion: [0, 0, 0, 1],
          scale: [1, 1, 1],
          color: '#aabbcc',
          visible: true,
          locked: false,
          source: 'test',
        },
      ],
    },
  );
  // The bare SVG page's missing favicon is not an app error.
  browserErrors.get(page)!.length = 0;
  await page.goto('/workbench/');
  await expect(page.getByText('Recovered your local assembly')).toBeVisible();
  await expect(page.locator('.part-select[title="Old part"]')).toBeVisible();
  await expect
    .poll(() => storedRecovery(page))
    .toEqual({ name: 'Old autosave', version: 2, parts: 1, meshes: 1 });
});

for (const invalid of [false, true]) {
  test(`scene progress updates once per frame and stops on ${invalid ? 'error' : 'success'}`, async ({
    page,
  }) => {
    const file = rawSceneFile({
      name: 'Plate',
      joints: [],
      parts: Array.from({ length: 320 }, (_, i) => ({
        // A duplicate id is rejected after all meshes have been decoded.
        id: invalid && i === 319 ? '0' : String(i),
        name: 'Piece ' + i,
        geometry: new BoxGeometry(2, 2, 2, 5, 5, 5),
        position: [i * 4, 0, 0],
        quaternion: [0, 0, 0, 1],
        scale: [1, 1, 1],
        color: '#d98b52',
        visible: true,
        locked: false,
        source: 'Box',
      })),
    });
    await page.goto('/workbench/');
    await saved(page);
    const observe = await page.evaluateHandle(async () => {
      const storePath = '/src/core/store.ts';
      const { useEditor }: typeof import('../../src/core/store') = await import(storePath);
      const { setBusy } = useEditor.getState();
      const updates: { frame: number; message: string | null }[] = [];
      let frame = 0;
      const tick = () => {
        frame++;
        request = requestAnimationFrame(tick);
      };
      let request = requestAnimationFrame(tick);
      useEditor.setState({
        setBusy(message) {
          updates.push({ frame, message });
          setBusy(message);
        },
      });
      // Pause after a window of small attributes so progress has time to paint.
      const release = new Promise<void>((resolve) =>
        window.addEventListener('finish-read', () => resolve(), { once: true }),
      );
      const slice = File.prototype.slice;
      File.prototype.slice = function (...args) {
        const chunk = slice.apply(this, args);
        if (this.name === 'plate.kitbash' && (args[0] ?? 0) >= 1024 * 1024) {
          File.prototype.slice = slice;
          chunk.arrayBuffer = async () => {
            await release;
            return Blob.prototype.arrayBuffer.call(chunk);
          };
        }
        return chunk;
      };
      return async () => {
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        cancelAnimationFrame(request);
        useEditor.setState({ setBusy });
        return updates;
      };
    });
    await page.getByLabel('Open Kitbasher scene').setInputFiles({
      name: 'plate.kitbash',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(await file.arrayBuffer()),
    });
    const overlay = page.locator('.busy-overlay');
    await expect(overlay).toHaveText(/^Opening scene… [1-9][0-9]?%$/);
    await page.evaluate(() => window.dispatchEvent(new Event('finish-read')));
    if (invalid) await expect(page.locator('.toast-error')).toContainText('invalid part data');
    else await expect(page.getByRole('button', { name: 'Open scene', exact: true })).toBeEnabled();
    const updates = await observe.evaluate((finish) => finish());
    expect(updates[0].message).toBe('Opening scene…');
    expect(updates.at(-1)?.message).toBeNull();
    const progress = updates.slice(1, -1);
    expect(progress.length).toBeGreaterThan(0);
    expect(new Set(progress.map((p) => p.frame)).size).toBe(progress.length);
    expect(new Set(progress.map((p) => p.message)).size).toBe(progress.length);
    await expect(overlay).toHaveCount(0);
  });
}

test('explains a truncated scene file', async ({ page }) => {
  await page.goto('/workbench/');
  await expect(page.locator('canvas')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save scene', exact: true }).click();
  const bytes = await readFile((await (await download).path())!);
  await page.getByLabel('Open Kitbasher scene').setInputFiles({
    name: 'partial.kitbash',
    mimeType: 'application/octet-stream',
    buffer: bytes.subarray(0, bytes.length - 1000),
  });
  await expect(page.locator('.toast-error')).toContainText('incomplete or damaged');
  await expect(page.getByRole('button', { name: 'Open scene', exact: true })).toHaveCount(0);
  await expect(page.locator('.busy-overlay')).toHaveCount(0);
});
