import { describe, expect, it } from 'vitest';
import { site } from '../../src/site/identity';
import { assetHeaders, assetPath, redirectTarget } from '../../src/site/routes';
import { serveSite } from '../../worker/site';

const url = (path: string) => new URL(path, site.origin);

describe('public site routing', () => {
  it('caches only the content-addressed files emitted by the build', () => {
    const headers = assetHeaders([
      'assets/app-ABC12_3-.js',
      'assets/mesh.worker-01234567.js',
      'assets/inter-latin-12345678.woff2',
      'assets/app.css',
      'assets/guide.html',
      'workbench/index.html',
      'docs/images/robot-01234567.png',
    ]);
    expect(headers.split('\n').filter((line) => line.startsWith('/'))).toEqual([
      '/assets/app-ABC12_3-.js',
      '/assets/inter-latin-12345678.woff2',
      '/assets/mesh.worker-01234567.js',
    ]);
    expect(headers.match(/public, max-age=31536000, immutable/g)).toHaveLength(3);
  });

  it('normalizes links in one hop without losing guide, section or session information', () => {
    const origin = new URL(site.origin);
    const old = new URL(`http://www.${origin.hostname}/docs/index.html?guide=joints#head-swap`);
    expect(redirectTarget(old)?.href).toBe(site.origin + '/docs/?guide=joints#head-swap');
    for (const [before, after] of [
      ['/index.html', '/'],
      ['/workbench', '/workbench/'],
      ['/privacy.html', '/privacy'],
      ['/docs?guide=refine', '/docs/?guide=refine'],
      ['/?live=shared&mode=1#view', '/workbench/?live=shared&mode=1#view'],
    ]) {
      expect(redirectTarget(url(before))?.href).toBe(site.origin + after);
      expect(redirectTarget(url(after))).toBeNull();
    }
    expect(redirectTarget(new URL('http://localhost:8801/docs/'))).toBeNull();
  });

  it('distinguishes the overview from malformed queries and private build paths', () => {
    expect(assetPath(url('/docs/?utm_source=manual'))).toBe('/docs/');
    for (const path of [
      '/docs/?guide=',
      '/docs/?guide=joints&guide=refine',
      '/docs/?guide=two+words',
      '/docs/?guide=%2Fworkbench',
      '/docs/guide-joints',
      '/docs/guide-joints.html',
      '/404',
    ])
      expect(assetPath(url(path)), path).toBeNull();
  });

  it('fetches distinct documents for alternating guides and preserves cache validators', async () => {
    const seen: string[] = [];
    const assets = {
      async fetch(request: Request) {
        const { pathname, search } = new URL(request.url);
        seen.push(pathname + search);
        return new Response(pathname, {
          headers: { 'Content-Type': 'text/html', ETag: '"test"' },
        });
      },
    };
    for (const id of ['refine', 'joints', 'refine']) {
      const request = new Request(url('/docs/?utm_source=test&guide=' + id));
      const response = await serveSite(request, assets);
      expect(await response.text()).toBe('/docs/guide-' + id);
      expect(response.headers.get('ETag')).toBe('"test"');
      expect(response.headers.get('Cache-Control')).toContain('no-transform');
    }
    expect(seen).toEqual(['/docs/guide-refine', '/docs/guide-joints', '/docs/guide-refine']);
  });

  it('preserves missing pages and returns headers only for HEAD', async () => {
    const assets = { fetch: async () => new Response('Missing', { status: 404 }) };
    for (const path of ['/docs/?guide=typo', '/docs/?guide=', '/bad-url']) {
      const response = await serveSite(new Request(url(path), { method: 'HEAD' }), assets);
      expect(response.status).toBe(404);
      expect(response.headers.get('X-Robots-Tag')).toBe('noindex');
      expect(response.body).toBeNull();
    }
  });
});
