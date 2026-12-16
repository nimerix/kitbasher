import { guideId, site } from './identity.ts';

/** Vite preview and the Worker resolve the same public URLs. Only the Worker
 * sees production host names. Keep relative links valid on static mirrors. */
export function redirectTarget(url: URL) {
  const target = new URL(url);
  const host = new URL(site.origin).hostname;
  if (url.hostname === host || url.hostname === 'www.' + host) {
    target.protocol = 'https:';
    target.hostname = host;
  }
  const path = target.pathname.replace(/\/index\.html$/, '/');
  if (path === '/docs' || path === '/workbench') target.pathname = path + '/';
  else if (path === '/privacy.html' || path === '/privacy/') target.pathname = '/privacy';
  else if (path === '/' || path === '/workbench/' || path === '/docs/') target.pathname = path;
  if (target.pathname === '/' && url.searchParams.has('live')) target.pathname = '/workbench/';
  return target.href === url.href ? null : target;
}

export const guideAsset = (id: string) => `/docs/guide-${id}`;

/** The assets binding caches files by pathname, not by search parameters. */
export function assetPath(url: URL) {
  if (url.pathname.startsWith('/docs/guide-') || /^\/404(?:\.html)?\/?$/.test(url.pathname))
    return null;
  if (url.pathname === '/docs/') {
    const guide = guideId(url.searchParams);
    if (guide !== null) return guide ? guideAsset(guide) : null;
  }
  return url.pathname;
}
