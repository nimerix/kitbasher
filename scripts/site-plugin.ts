import { existsSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer, type Plugin, type ResolvedConfig } from 'vite';
import { guideId } from '../src/site/identity.ts';
import { assetHeaders, assetPath, redirectTarget } from '../src/site/routes.ts';

type Renderer = typeof import('../src/site/render');

/** Use Vite's TSX loader with the same build and release IDs as the browser bundle. */
export function sitePlugin(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'kitbasher-site',
    configResolved(resolved) {
      config = resolved;
    },
    async writeBundle(_, bundle) {
      const server = await createServer({
        configFile: false,
        root: config.root,
        define: config.define,
        mode: config.mode,
        server: { middlewareMode: true, hmr: false, watch: null },
        optimizeDeps: { noDiscovery: true },
      });
      try {
        const render = (await server.ssrLoadModule('/src/site/render.tsx')) as Renderer;
        const output = resolve(config.root, config.build.outDir);
        await render.writeSite(output);
        await writeFile(resolve(output, '_headers'), assetHeaders(Object.keys(bundle)));
      } finally {
        await server.close();
      }
    },
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        if (request.method !== 'GET' && request.method !== 'HEAD') return next();
        const url = new URL(request.url || '/', 'http://localhost');
        const redirect = redirectTarget(url);
        if (redirect) {
          response.writeHead(308, { Location: redirect.pathname + redirect.search }).end();
          return;
        }
        const path = url.pathname;
        if (!['/docs/', '/privacy', '/robots.txt', '/sitemap.xml'].includes(path)) return next();
        try {
          const render = (await server.ssrLoadModule('/src/site/render.tsx')) as Renderer;
          if (path === '/robots.txt' || path === '/sitemap.xml') {
            const xml = path === '/sitemap.xml';
            response.setHeader(
              'Content-Type',
              xml ? 'application/xml' : 'text/plain; charset=utf-8',
            );
            response.end(xml ? render.sitemap : render.robots);
            return;
          }
          const guide = guideId(url.searchParams);
          if (path === '/docs/' && guide !== null && !render.ids.includes(guide)) {
            const template = await readFile(resolve(config.root, 'docs/index.html'), 'utf8');
            const html = await server.transformIndexHtml('/docs/index.html', template, request.url);
            response.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
            return;
          }
          if (path === '/privacy') {
            const template = await readFile(resolve(config.publicDir, 'privacy.html'), 'utf8');
            response.setHeader('Content-Type', 'text/html; charset=utf-8');
            response.end(render.renderPage(template, path));
            return;
          }
          next();
        } catch (error) {
          next(error);
        }
      });
    },
    async transformIndexHtml(html, context) {
      if (!context.server) return;
      const url = new URL(context.originalUrl || context.path, 'http://localhost');
      const path = context.path.replace(/index\.html$/, '');
      if (!['/', '/docs/', '/workbench/'].includes(path)) return;
      const render = (await context.server.ssrLoadModule('/src/site/render.tsx')) as Renderer;
      return render.renderPage(html, path, guideId(url.searchParams));
    },
    configurePreviewServer(server) {
      const root = resolve(server.config.root, server.config.build.outDir);
      server.middlewares.use((request, response, next) => {
        const url = new URL(request.url || '/', 'http://localhost');
        const redirect = redirectTarget(url);
        if (redirect) {
          response.writeHead(308, { Location: redirect.pathname + redirect.search }).end();
          return;
        }
        const path = assetPath(url);
        if (!path || (path !== url.pathname && !existsSync(resolve(root, '.' + path + '.html')))) {
          response.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
          response.end(readFileSync(resolve(root, '404.html')));
          return;
        } else if (path !== url.pathname || path === '/privacy') {
          request.url = path + '.html';
        }
        next();
      });
    },
  };
}
