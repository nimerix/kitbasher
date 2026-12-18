import { execSync } from 'node:child_process';
import { defineConfig } from 'vite';
import { sitePlugin } from './scripts/site-plugin.ts';
import react from '@vitejs/plugin-react';
import { releaseCommits } from './scripts/release-commits.mjs';

/** The short hash of the commit being built. Cloudflare's builds name it; elsewhere ask git. */
function buildCommit() {
  const ci = process.env.WORKERS_CI_COMMIT_SHA;
  if (ci) return ci.slice(0, 7);
  try {
    return execSync('git rev-parse --short=7 HEAD', {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'dev';
  }
}

export default defineConfig({
  // Relative asset URLs let dist/ run from any path, such as a GitHub Pages project site.
  base: './',
  appType: 'mpa',
  plugins: [react(), sitePlugin()],
  // The workers first import these during edits. Late optimization reloads the editor.
  optimizeDeps: {
    include: [
      'three-bvh-csg',
      'three-bvh-csg/src/core/operations/GeometryBuilder.js',
      'manifold-3d',
    ],
  },
  define: {
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify(buildCommit()),
    'import.meta.env.VITE_RELEASE_COMMITS': JSON.stringify(JSON.stringify(releaseCommits())),
  },
  server: {
    host: '0.0.0.0',
    headers:
      process.env.KITBASHER_CROSS_ORIGIN_ISOLATED === '1'
        ? {
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'require-corp',
          }
        : undefined,
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
    rolldownOptions: {
      input: { home: 'index.html', app: 'workbench/index.html', docs: 'docs/index.html' },
      // Group the editor's shared dependencies without making the home page or
      // manual load the editor. Keep large third-party files stable across edits.
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /\/node_modules\/(?:react|react-dom|scheduler)\//, priority: 2 },
            {
              name: 'three',
              test: /\/node_modules\/three\/build\/three\.(?:core|module)\.js$/,
              priority: 2,
            },
            { name: 'editor', test: /\/src\/core\/store\.ts$/ },
          ],
        },
      },
    },
  },
});
