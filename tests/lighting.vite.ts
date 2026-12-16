import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, mergeConfig } from 'vite';
import base from '../vite.config.ts';

const root = resolve(process.env.KITBASHER_LIGHTING_ROOT ?? '.');
const workbench = resolve(root, 'workbench/index.html');

// Expose the same objects the tests import from the development server. The
// benchmark bundle stays outside dist and this plugin is absent from normal builds.
export default mergeConfig(
  // Older comparison revisions have no homepage or static guide renderer.
  { ...base, plugins: [react()], build: { ...base.build, rolldownOptions: {} } },
  defineConfig({
    root,
    build: {
      outDir: resolve('node_modules/.cache/kitbasher-lighting'),
      emptyOutDir: true,
      rolldownOptions: {
        input: {
          home: resolve(root, 'index.html'),
          ...(existsSync(workbench) ? { app: workbench } : {}),
        },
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
