import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import base from '../playwright.config';

const external = process.env.KITBASHER_LIGHTING_URL;
const url = external || 'http://127.0.0.1:5175';
export default defineConfig({
  ...base,
  name: 'lighting',
  testDir: './e2e',
  testMatch: 'lighting.bench.ts',
  outputDir: '../test-results-lighting',
  use: { ...base.use, baseURL: url },
  webServer: external
    ? undefined
    : {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        command:
          'npx vite build --config tests/lighting.vite.ts && ' +
          'npx vite preview --config tests/lighting.vite.ts --host 127.0.0.1 --port 5175 --strictPort',
        url,
        timeout: 120_000,
        reuseExistingServer: false,
      },
});
