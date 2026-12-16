/** Capture just the public artwork and headline from a fresh local homepage. */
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
    `,
  });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.querySelectorAll('.brand img, .parts')].map((img) => img.decode()),
    );
  });
  await page.screenshot({
    path: fileURLToPath(new URL('../public/scout-preview.png', import.meta.url)),
    animations: 'disabled',
  });
} finally {
  await browser.close();
}
