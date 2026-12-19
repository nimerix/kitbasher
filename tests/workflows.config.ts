import { defineConfig } from '@playwright/test';
import lighting from './lighting.config';

// Use the production benchmark bundle, never a development build with hot reloading.
const server = lighting.webServer;
export default defineConfig({
  ...lighting,
  name: 'workflows',
  // A trace copies the full parts panel after every shortcut on large assemblies.
  use: { ...lighting.use, trace: 'off' },
  testMatch: 'workflows.bench.ts',
  outputDir: '../test-results-workflows',
  webServer:
    server && !Array.isArray(server) ? { ...server, env: { KITBASHER_WORKFLOWS: '1' } } : undefined,
});
