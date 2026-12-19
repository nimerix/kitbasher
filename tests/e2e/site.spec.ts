import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { parseHTML, DOMParser } from 'linkedom';
import { articleById, articles } from '../../src/docs/content';
import { guideHref, site, whatsNewId } from '../../src/site/identity';

// Exercise the same public behavior against Vite, preview or the local Worker.
if (process.env.KITBASHER_SITE_URL) test.use({ baseURL: process.env.KITBASHER_SITE_URL });

test('each sitemap URL serves its own complete document without running JavaScript', async ({
  request,
}) => {
  const robots = await request.get('/robots.txt');
  expect(robots.headers()['content-type']).toContain('text/plain');
  expect(await robots.text()).toContain('Sitemap: ' + site.origin + '/sitemap.xml');
  const response = await request.get('/sitemap.xml');
  expect(response.headers()['content-type']).toContain('xml');
  const xml = new DOMParser().parseFromString(await response.text(), 'text/xml');
  const links = [...xml.querySelectorAll('loc')].map((loc) => loc.textContent!);
  const guides = [...articles.map(({ id }) => id), whatsNewId];
  const expected = ['/', '/privacy', '/docs/', ...guides.map((id) => '/docs/' + guideHref(id))];
  expect(links.sort()).toEqual(expected.map((path) => site.origin + path).sort());
  const titles = new Set<string>();
  const descriptions = new Set<string>();
  const headings = new Set<string>();
  const anchors = new Map<string, Set<string>>();
  const fragments = new Set<string>();
  for (const path of expected) {
    const url = site.origin + path;
    const result = await request.get(path, { maxRedirects: 0 });
    expect(result.status(), path).toBe(200);
    const { document } = parseHTML(await result.text());
    const one = (selector: string) => {
      const nodes = document.querySelectorAll(selector);
      expect(nodes.length, path + ' ' + selector).toBe(1);
      return nodes[0];
    };
    const meta = (key: string) =>
      one(`meta[${key.startsWith('og:') ? 'property' : 'name'}="${key}"]`).getAttribute('content');
    const title = one('title').textContent!;
    const description = meta('description')!;
    expect(title).toContain(site.name);
    expect(description.length).toBeGreaterThan(20);
    titles.add(title);
    descriptions.add(description);
    const heading = one('main h1').textContent?.trim();
    expect(heading, path).toBeTruthy();
    headings.add(heading!);
    expect(document.querySelector('meta[name="robots"]')).toBeNull();
    expect(one('link[rel="canonical"]').getAttribute('href')).toBe(url);
    expect(meta('og:url')).toBe(url);
    expect(meta('og:title')).toBe(title);
    expect(meta('og:description')).toBe(description);
    const id = new URL(url).searchParams.get('guide');
    const preview = articleById.get(id ?? '')?.preview ?? site.preview;
    expect(meta('og:image')).toBe(site.origin + preview.src);
    expect(meta('og:image:alt')).toBe(preview.alt);
    expect(meta('twitter:image:alt')).toBe(preview.alt);
    expect(meta('twitter:card')).toBe('summary_large_image');
    expect(meta('twitter:image')).toBe(meta('og:image'));
    if (path === '/' || path.includes('?guide=')) {
      const data = JSON.parse(one('script[type="application/ld+json"]').textContent!);
      if (path === '/') expect(data).toMatchObject({ '@type': 'WebSite', name: site.name, url });
      else {
        expect(data['@type']).toBe('BreadcrumbList');
        expect(data.itemListElement.at(-1).item).toBe(url);
        expect(document.querySelector('article')?.textContent?.length).toBeGreaterThan(180);
      }
    }
    anchors.set(url, new Set([...document.querySelectorAll('[id]')].map((node) => node.id)));
    for (const link of document.querySelectorAll('a[href]')) {
      const target = new URL(link.getAttribute('href')!, url);
      if (target.origin === site.origin && target.hash) fragments.add(target.href);
    }
  }
  expect(titles.size).toBe(links.length);
  expect(descriptions.size).toBe(links.length);
  expect(headings.size).toBe(links.length);
  for (const href of fragments) {
    const [to, id] = href.split('#');
    expect(anchors.get(to)?.has(id), href).toBe(true);
  }
});

test('keeps malformed and private URLs out of search and preserves old links', async ({
  request,
}) => {
  for (const path of [
    '/not-a-page',
    '/docs/?guide=misspelled',
    '/docs/?guide=',
    '/docs/?guide=refine&guide=joints',
    '/docs/guide-joints.html',
  ]) {
    expect((await request.get(path)).status(), path).toBe(404);
  }
  for (const [from, to] of [
    ['/?live=shared&view=1', '/workbench/?live=shared&view=1'],
    ['/docs?guide=joints', '/docs/?guide=joints'],
    ['/privacy.html', '/privacy'],
  ]) {
    const response = await request.get(from, { maxRedirects: 0 });
    expect(response.status()).toBe(308);
    expect(new URL(response.headers().location, response.url()).href).toBe(
      new URL(to, response.url()).href,
    );
  }
  const editor = parseHTML(await (await request.get('/workbench/')).text()).document;
  expect(editor.title).toBe(`${site.name} - Assembly workbench`);
  expect(editor.querySelector('meta[name="robots"]')?.getAttribute('content')).toContain('noindex');
  for (const [path, side, height] of [
    [site.preview.src, 1200, 630],
    ['/workflows-preview.png', 1200, 630],
    ['/joints-preview.png', 1200, 630],
    ['/refine-preview.png', 1200, 630],
    ['/favicon-96.png', 96, 96],
  ] as const) {
    const image = await request.get(path);
    expect(image.headers()['content-type']).toContain('image/png');
    const body = await image.body();
    expect([body.readUInt32BE(16), body.readUInt32BE(20)]).toEqual([side, height]);
  }
});

test('keeps the editor out of public pages and bounds the production startup requests', async ({
  request,
}) => {
  for (const [path, budget] of [
    ['/', 32 * 1024],
    ['/docs/', 768 * 1024],
    ['/workbench/', 2560 * 1024],
  ] as const) {
    const page = await request.get(path);
    const { document } = parseHTML(await page.text());
    const imports = [
      ...document.querySelectorAll('script[type="module"][src], link[rel="modulepreload"]'),
    ].map(
      (element) =>
        new URL(element.getAttribute('src') ?? element.getAttribute('href')!, page.url()),
    );
    expect(imports.length).toBeGreaterThan(0);
    if (path !== '/workbench/') {
      for (const url of imports)
        expect(url.pathname).not.toMatch(/\/assets\/(?:app|editor|three)-|\/src\/main\.tsx/);
    }
    // The development server uses source modules and injects a hot-reload client.
    if (!imports.some((url) => url.pathname.startsWith('/assets/'))) continue;
    if (path === '/workbench/') {
      expect(imports.length).toBeLessThanOrEqual(12);
      expect(new Set(imports.map((url) => url.href)).size).toBe(imports.length);
      const entries = [...document.querySelectorAll('script[type="module"][src]')].map((node) =>
        node.getAttribute('src'),
      );
      expect(entries).toEqual([
        expect.stringMatching(/\/assets\/editor-[\w-]{8}\.js$/),
        expect.stringMatching(/\/assets\/app-[\w-]{8}\.js$/),
      ]);
    }
    let bytes = 0;
    for (const url of imports) {
      const asset = await request.get(url.href);
      expect(asset.ok(), url.pathname).toBe(true);
      bytes += (await asset.body()).length;
    }
    expect(bytes, path).toBeLessThan(budget);
  }
});

test('warms workbench files on intent without launching the editor', async ({ page }) => {
  await page.goto('/');
  const launch = page.getByRole('link', { name: 'Open workbench' });
  const hints = page.locator('link[rel="prefetch"]');
  await expect(hints).toHaveCount(0);
  // In development Vite has no hashed bundles. Use a same-origin stand-in for the manifest.
  const files = await launch.evaluate((element) => {
    const link = element as HTMLAnchorElement;
    link.dataset.prefetch ??= '../favicon-96.png';
    return link.dataset.prefetch.split(' ').map((file) => new URL(file, link.href).href);
  });
  await page.clock.install();
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { saveData: true },
    }),
  );
  await launch.focus();
  await page.clock.fastForward(120);
  await expect(hints).toHaveCount(0);
  await page.evaluate(() => Reflect.deleteProperty(navigator, 'connection'));
  await launch.blur();
  await launch.focus();
  await page.clock.fastForward(120);
  await expect(hints).toHaveCount(files.length);
  expect(
    await hints.evaluateAll((links) => links.map((link) => (link as HTMLLinkElement).href)),
  ).toEqual(files);
  await launch.hover();
  await page.clock.fastForward(120);
  await expect(hints).toHaveCount(files.length);
  await expect(page.locator('canvas')).toHaveCount(0);
  expect(await page.evaluate(() => indexedDB.databases())).toEqual([]);
});

test('shows the miniature without the editor and reopens a locally saved pose', async ({
  page,
}) => {
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Open workbench' })).toBeVisible();
  await expect(page.locator('canvas')).toHaveCount(0);
  expect(requests.every((url) => new URL(url).origin === new URL(page.url()).origin)).toBe(true);
  expect(
    requests.some((url) =>
      /\/api\/drive|\/core\/store|\/Viewport|\/src\/main\.tsx|\/assets\/app-/.test(url),
    ),
  ).toBe(false);
  expect(await page.evaluate(() => indexedDB.databases())).toEqual([]);
  await page.getByRole('link', { name: 'Open workbench' }).click();
  // The 12 mm move crosses an arm. Production starts with clipping avoidance on.
  const clipping = page.getByRole('button', { name: 'Avoid clipping', exact: true });
  if ((await clipping.getAttribute('aria-pressed')) === 'true') await clipping.click();
  await page.locator('.part-select[title="Torso shell"]').click();
  const x = page.getByRole('spinbutton', { name: 'Position X', exact: true });
  await x.fill('12');
  await x.press('Enter');
  await expect(x).toHaveValue('12');
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible();
  await page.goto('/');
  await page.getByRole('link', { name: 'Resume assembly' }).click();
  await expect(page).toHaveURL(/\/workbench\/$/);
  await page.locator('.part-select[title="Torso shell"]').click();
  await expect(x).toHaveValue('12');
});

test('a recovery copy from the former root remains untouched until the editor opens', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(async () => {
    // Use the historical storage names and version, independently of the current code.
    const scene = await (await fetch('/docs/examples/contact.kitbash')).json();
    scene.parts[0].name = 'Recovered part from the old site';
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('kitbasher-workbench', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('scenes').put(scene, 'current');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        open.result.close();
        resolve();
      };
    });
  });
  await page.reload();
  const resume = page.getByRole('link', { name: 'Resume assembly' });
  await expect(resume).toBeVisible();
  expect(await page.evaluate(() => indexedDB.databases())).toContainEqual({
    name: 'kitbasher-workbench',
    version: 1,
  });
  await resume.click();
  await expect(
    page.locator('.part-select[title="Recovered part from the old site"]'),
  ).toBeVisible();
});

test('the comparison and linked guides work without JavaScript on a small phone', async ({
  browser,
  baseURL,
}) => {
  const page = await browser.newPage({
    baseURL,
    javaScriptEnabled: false,
    viewport: { width: 320, height: 740 },
  });
  try {
    await page.goto('/');
    for (const name of ['Assembled', 'Converted', 'Parts']) {
      await page.getByRole('radio', { name }).check();
      await expect(page.locator('.studio img:visible')).toHaveClass(name.toLowerCase());
    }
    await page.getByRole('link', { name: 'See a conversion' }).click();
    await expect(page.locator('main #head-swap')).toBeVisible();
    await expect(page.locator('main a[download]')).toBeVisible();
    await expect(page.locator('.docs-sidebar')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.getByRole('link', { name: 'Export just the visible parts' }).click();
    await expect(page).toHaveURL(/guide=export#export-steps$/);
    await expect(page.locator('#export-steps h2')).toBeInViewport();
  } finally {
    await page.close();
  }
});

test('keyboard users can compare builds in high contrast and skip the guide navigation', async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await page.goto('/');
  const link = page.getByRole('link', { name: 'See a conversion' });
  await expect(page.getByRole('group', { name: 'Compare Scout builds' })).toBeVisible();
  await link.focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('radio', { name: 'Parts' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Assembled' })).toBeChecked();
  await expect(page.locator('.studio img:visible')).toHaveClass('assembled');
  const colors = await page
    .locator('input + span')
    .evaluateAll((labels) => labels.map((label) => getComputedStyle(label).backgroundColor));
  expect(colors[1]).not.toBe(colors[0]);
  await page.keyboard.press('Shift+Tab');
  await expect(link).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('main #head-swap')).toBeVisible();
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  const search = page.getByRole('button', { name: 'Search documentation', exact: true });
  await expect(search).toHaveAttribute('aria-keyshortcuts', 'Control+k Meta+k /');
});

test('history updates the canonical URL, description and preview with the guide', async ({
  page,
}) => {
  const first = articles.find((a) => a.id === 'joints')!;
  const second = articles.find((a) => a.id === 'sculpt')!;
  await page.goto('/docs/?guide=joints&utm_medium=manual');
  const verify = async (id: string, description: string) => {
    const url = site.origin + '/docs/' + guideHref(id);
    const preview = articleById.get(id)?.preview ?? site.preview;
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
      'content',
      site.origin + preview.src,
    );
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', url);
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', url);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', description);
    const schema = page.locator('script[type="application/ld+json"]');
    await expect.poll(() => schema.textContent()).toContain(url);
  };
  await verify(first.id, first.description);
  await page.locator('.related-guides').getByText(second.title, { exact: true }).click();
  await verify(second.id, second.description);
  await page.goBack();
  await verify(first.id, first.description);
});

for (const [id, name] of [
  ['joints', 'Visor head'],
  ['refine', 'Riveted plate'],
]) {
  test('the ' + id + ' example opens only after confirmation', async ({ page }) => {
    await page.goto('/docs/' + guideHref(id));
    const download = page.waitForEvent('download');
    await page.locator('main a[download]').click();
    const scene = await download;
    await page.locator('.open-workbench').click();
    const torso = page.locator('.part-select[title="Torso shell"]');
    await expect(torso).toBeVisible();
    await page.getByLabel('Open Kitbasher scene').setInputFiles({
      name: scene.suggestedFilename(),
      mimeType: 'application/octet-stream',
      buffer: await readFile(await scene.path()),
    });
    await expect(torso).toBeVisible();
    await page.getByRole('button', { name: 'Open scene', exact: true }).click();
    await expect(page.locator(`.part-select[title="${name}"]`)).toBeVisible();
    if (id === 'joints') {
      const clipping = page.getByRole('button', { name: 'Avoid clipping', exact: true });
      if ((await clipping.getAttribute('aria-pressed')) !== 'true') await clipping.click();
      await page.locator('.part-select[title="Right arm"]').click();
      const hinge = page.getByRole('spinbutton', { name: 'Rotation Z', exact: true });
      await expect(hinge).toHaveValue('119');
      for (const angle of ['0', '119', '35', '90', '0', '119']) {
        await hinge.fill(angle);
        await hinge.press('Enter');
        await expect(hinge).toHaveValue(angle);
      }
      await page.locator('.part-select[title="Visor head"]').click();
      const turn = page.getByRole('spinbutton', { name: 'Rotation Y', exact: true });
      await expect(turn).toHaveValue('-17');
      await turn.fill('20');
      await turn.press('Enter');
      await expect(turn).toHaveValue('20');
    }
  });
}
