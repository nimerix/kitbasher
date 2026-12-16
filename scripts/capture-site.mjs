/** Use only the public homepage and guide illustrations, never a visitor’s project. */
import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const url = new URL(process.env.DOCS_CAPTURE_URL ?? 'http://127.0.0.1:5173');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.goto(url.href);
  await page.locator('.studio .parts').waitFor({ state: 'visible' });
  await page.locator('.studio .parts').evaluate((img) => img.removeAttribute('srcset'));
  await page.addStyleTag({
    content: `
      header nav, .intro p, .actions, figcaption, .guides, footer { display: none; }
      header { position: absolute; z-index: 1; top: 4.6rem; border: 0; }
      .brand { font-size: 2.7rem; }
      .hero { height: 630px; padding-block: 0; grid-template-columns: 46% 54%; }
      h1 { font-size: 4.22rem; width: max-content; margin: 4.75rem 0 0; }
      .pair h1 { font-size: 3.9rem; width: 100%; text-wrap: balance; }
      .pair .studio img { display: block; position: absolute; width: 72%; }
      .pair img:first-child { right: 46%; }
      .pair img:last-child { left: 44%; }
      .scan .studio img { width: 84%; mask-image: none; }
      .scan img:first-child { top: -3%; right: 23%; }
      .scan img:last-child { bottom: -3%; left: 23%; }
    `,
  });
  async function capture(file) {
    await page.evaluate(async () => {
      await document.fonts.ready;
      const images = [...document.images].filter((img) => img.offsetWidth > 0);
      await Promise.all(images.map((img) => img.decode()));
    });
    await page.screenshot({
      path: fileURLToPath(new URL('../public/' + file, import.meta.url)),
      animations: 'disabled',
    });
  }
  await capture('scout-preview.png');

  const guide = await browser.newPage();
  for (const id of ['workflows', 'joints', 'refine']) {
    await guide.goto(new URL('./docs/?guide=' + id, url).href);
    const title = await guide.locator('main h1').innerText();
    const sources = await guide
      .locator('main .figure-comparison img')
      .evaluateAll((list) => list.map((image) => image.src));
    if (sources.length !== 2) throw new Error('Expected a pair of illustrations for ' + id);
    await page.evaluate(
      ({ title, sources, id }) => {
        document.querySelector('h1').textContent = title;
        document.querySelector('.hero').className = 'hero pair' + (id === 'refine' ? ' scan' : '');
        document.querySelector('.studio').replaceChildren(
          ...sources.map((src) => {
            const img = new Image();
            img.src = src;
            return img;
          }),
        );
      },
      { title, sources, id },
    );
    await capture(id + '-preview.png');
  }
} finally {
  await browser.close();
}
