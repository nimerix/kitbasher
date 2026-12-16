import type { DocArticle } from '../docs/types';
import { guideHref, site, whatsNewId } from './identity';

interface Page {
  title: string;
  description: string;
  path?: string;
  article?: string;
  noindex?: boolean;
  preview?: DocArticle['preview'];
}

export const homePage: Page = {
  title: `${site.name} - Miniature assembly, conversions and scan cleanup`,
  description:
    'Assemble and pose tabletop miniatures in your browser. Swap parts between STL kits, sculpt the joins and clean up 3D scans. Work locally without an account.',
  path: '/',
};
export const workbenchPage: Page = {
  title: `${site.name} - Assembly workbench`,
  description: 'Open your STL parts or a saved scene to assemble, pose and refine a miniature.',
  path: '/workbench/',
  noindex: true,
};
export const privacyPage: Page = {
  title: `Privacy policy | ${site.name}`,
  description: `How ${site.name} handles local model data, recovery, optional Google Drive saves and shared sessions.`,
  path: '/privacy',
};
export const missingPage: Page = {
  title: `Page not found | ${site.name}`,
  description: 'Return to the workbench or find a guide in the manual.',
  noindex: true,
};

export function docsPage(guide: string | null, article?: DocArticle): Page {
  const suffix = ` · ${site.name} Docs`;
  if (guide === null)
    return {
      title: 'Digital kitbashing guides' + suffix,
      description:
        'Illustrated guides to assembling STL miniatures, swapping parts, cleaning up scans and exporting a model for printing. Includes practice scenes and videos.',
      path: '/docs/',
    };
  if (guide === whatsNewId)
    return {
      title: 'What’s new' + suffix,
      description: `New tools, improvements and fixes in ${site.name}, with links to the guides for each release.`,
      path: '/docs/' + guideHref(guide),
      article: 'What’s new',
    };
  if (!article) return { ...missingPage, title: 'Guide not found' + suffix };
  return {
    title: (article.searchTitle ?? article.title) + suffix,
    description: article.description,
    path: '/docs/' + guideHref(guide),
    article: article.title,
    preview: article.preview,
  };
}

function structuredData(page: Page) {
  const context = 'https://schema.org';
  if (page.path === '/')
    return { '@context': context, '@type': 'WebSite', name: site.name, url: site.origin + '/' };
  if (page.article)
    return {
      '@context': context,
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Docs', item: site.origin + '/docs/' },
        { '@type': 'ListItem', position: 2, name: page.article, item: site.origin + page.path },
      ],
    };
}

/** Shared by the build and client-side guide navigation, including Back/Forward. */
export function setMetadata(doc: Document, page: Page) {
  doc.title = page.title;
  const canonical = page.path && site.origin + page.path;
  doc.head.querySelectorAll('[data-site-meta]').forEach((node) => node.remove());
  function add(tag: string, attributes: Record<string, string>) {
    const element = doc.createElement(tag);
    element.setAttribute('data-site-meta', '');
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    doc.head.appendChild(element);
    return element;
  }
  const meta = (name: string, content: string) =>
    add('meta', { [name.startsWith('og:') ? 'property' : 'name']: name, content });
  meta('description', page.description);
  if (page.noindex) meta('robots', 'noindex, follow');
  if (!canonical) return;
  const preview = page.preview ?? site.preview;
  add('link', { rel: 'canonical', href: canonical });
  meta('og:site_name', site.name);
  meta('og:type', page.article ? 'article' : 'website');
  meta('og:url', canonical);
  meta('og:title', page.title);
  meta('og:description', page.description);
  meta('og:image', site.origin + preview.src);
  meta('og:image:width', '1200');
  meta('og:image:height', '630');
  meta('og:image:alt', preview.alt);
  meta('twitter:card', 'summary_large_image');
  meta('twitter:title', page.title);
  meta('twitter:description', page.description);
  meta('twitter:image', site.origin + preview.src);
  meta('twitter:image:alt', preview.alt);
  const schema = structuredData(page);
  if (schema)
    add('script', { type: 'application/ld+json' }).textContent = JSON.stringify(schema).replaceAll(
      '<',
      '\\u003c',
    );
}
