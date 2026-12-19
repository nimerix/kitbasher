import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import { renderToString } from 'react-dom/server';
import { articleById, articles } from '../docs/content';
import { Docs } from '../docs/main';
import { guideHref, guideId, site, whatsNewId } from './identity';
import {
  docsPage,
  homePage,
  missingPage,
  privacyPage,
  setMetadata,
  workbenchPage,
} from './metadata';
import { guideAsset } from './routes';

export const ids = [...articles.map(({ id }) => id), whatsNewId];
const publicPaths = ['/', '/docs/', ...ids.map((id) => '/docs/' + guideHref(id)), '/privacy'];

export const robots = `User-agent: *
Allow: /

Sitemap: ${site.origin}/sitemap.xml
`;
export const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${publicPaths.map((path) => `  <url><loc>${site.origin}${path}</loc></url>`).join('\n')}
</urlset>
`;

// Run the existing store dependency as soon as it and Three are ready.
// A module script still waits for the document. The entry imports the
// same URL, so both share a single store and a single sample scene.
function orderWorkbenchScripts(document: Document) {
  const app = document.querySelector('script[type="module"][src]');
  if (!app) return;
  for (const preload of document.querySelectorAll('link[rel="modulepreload"]')) {
    const src = preload.getAttribute('href');
    if (!src || !/\/assets\/editor-[\w-]{8}\.js$/.test(src)) continue;
    const script = document.createElement('script');
    script.setAttribute('type', 'module');
    script.setAttribute('crossorigin', preload.getAttribute('crossorigin') ?? '');
    script.setAttribute('src', src);
    app.before(script);
    preload.remove();
    break;
  }
}

export function renderPage(template: string, path: string, guide: string | null = null) {
  const { document } = parseHTML(template);
  if (path === '/workbench/') orderWorkbenchScripts(document);
  let content = '';
  if (path === '/docs/') {
    const root = document.getElementById('root')!;
    if (guide !== null) root.setAttribute('data-guide', guide);
    const article = guide === null ? undefined : articleById.get(guide);
    setMetadata(document, docsPage(guide, article));
    // Serialize React's markup once. In particular, preserve useId, text
    // boundaries and the exact HTML that React expects to hydrate.
    root.textContent = 'KITBASHER_DOCS_CONTENT';
    content = renderToString(<Docs initialGuide={guide} />);
  } else {
    const meta =
      path === '/'
        ? homePage
        : path === '/workbench/'
          ? workbenchPage
          : path === '/privacy'
            ? privacyPage
            : missingPage;
    setMetadata(document, meta);
  }
  return document.toString().replace('KITBASHER_DOCS_CONTENT', () => content);
}

export async function writeSite(directory: string) {
  if (
    new Set(ids).size !== ids.length ||
    ids.some((id) => guideId(new URLSearchParams({ guide: id })) !== id)
  )
    throw new Error('Guide IDs must be unique URL slugs.');
  const write = (file: string, text: string) => writeFile(join(directory, file), text);
  const load = (file: string) => readFile(join(directory, file), 'utf8');
  const template = await load('docs/index.html');
  for (const id of ids) {
    await write(guideAsset(id) + '.html', renderPage(template, '/docs/', id));
  }
  await write('docs/index.html', renderPage(template, '/docs/'));
  const workbench = renderPage(await load('workbench/index.html'), '/workbench/');
  await write('workbench/index.html', workbench);

  // Use the entry's actual dependencies, including CSS. The home page can
  // then request these without executing the editor or its optional tools.
  const files = [
    ...parseHTML(workbench).document.querySelectorAll(
      'script[type="module"][src], link[rel="modulepreload"], link[rel="stylesheet"]',
    ),
  ].map((node) => node.getAttribute('src') ?? node.getAttribute('href'));
  const home = parseHTML(renderPage(await load('index.html'), '/')).document;
  home.querySelector('a.launch')!.setAttribute('data-prefetch', files.join(' '));
  await write('index.html', home.toString());
  for (const [file, path] of [
    ['privacy.html', '/privacy'],
    ['404.html', '/404'],
  ]) {
    await write(file, renderPage(await load(file), path));
  }
  await write('robots.txt', robots);
  await write('sitemap.xml', sitemap);
}
