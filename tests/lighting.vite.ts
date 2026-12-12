import { resolve } from 'node:path';
import { defineConfig, mergeConfig } from 'vite';
import base from '../vite.config.ts';

const root = resolve(process.env.KITBASHER_LIGHTING_ROOT ?? '.');

// Expose the same objects the tests import from the development server. The
// benchmark bundle stays outside dist and this plugin is absent from normal builds.
export default mergeConfig(
  base,
  defineConfig({
    root,
    build: {
      outDir: resolve('node_modules/.cache/kitbasher-lighting'),
      emptyOutDir: true,
      rolldownOptions: {
        input: { app: resolve(root, 'index.html'), docs: resolve(root, 'docs/index.html') },
      },
    },
    plugins: [
      {
        name: 'lighting-benchmark',
        enforce: 'pre',
        transform(code, id) {
          if (!id.endsWith('/src/main.tsx')) return;
          return (
            code +
            `
          import { _roots } from '@react-three/fiber';
          import { useEditor, sceneLighting } from './core/store';
          import { useDisplayPerformance, displayProxy } from './core/display-performance';
          import { BoxGeometry, SphereGeometry, OrthographicCamera, DirectionalLight } from 'three';
          window.__lightingTest = { _roots, useEditor, sceneLighting, useDisplayPerformance,
            displayProxy, three: { BoxGeometry, SphereGeometry, OrthographicCamera, DirectionalLight } };
        `
          );
        },
      },
    ],
  }),
);
