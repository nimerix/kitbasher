import { expect, test } from '@playwright/test';
import type { OrbitControls } from 'three-stdlib';
import { lightingScene } from './helpers/lighting';

// Opt in with KITBASHER_LIGHTING_BENCH=1. A second local Vite server can serve the same
// workbench from an earlier revision, while using this test harness for both measurements.
test.skip(!process.env.KITBASHER_LIGHTING_BENCH, 'Opt-in viewport benchmark');
test.use({ baseURL: process.env.KITBASHER_LIGHTING_URL ?? 'http://127.0.0.1:5173' });

for (const fixture of ['sample', 'scan', 'multi'] as const) {
  test(`times complete orbit frames and shadow cost on ${fixture}`, async ({ page, browser }) => {
    test.setTimeout(180_000);
    const scene = await lightingScene(page, fixture);
    const report = await scene.evaluate(
      async ({ root, gl, part, lights, editor, lighting, draw, commit }) => {
        const frames = 32;
        const rounds = 11;
        const target = (root.controls as OrbitControls).target.clone();
        const offset = root.camera.position.clone().sub(target);
        const up = offset.clone().set(0, 1, 0);
        const pixel = new Uint8Array(4);
        const base = part('base');
        let maps = 0;
        base.onBeforeShadow = () => maps++;
        const orbit = () => {
          const start = performance.now();
          for (let i = 0; i < frames; i++) {
            root.camera.position
              .copy(offset)
              .applyAxisAngle(up, (i * 2 * Math.PI) / frames)
              .add(target);
            root.camera.lookAt(target);
            draw();
          }
          // Synchronize with the GPU once per batch, amortizing readback and avoiding a vsync cap.
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          return (performance.now() - start) / frames;
        };
        const measure = async (shadows: boolean) => {
          editor().setLighting({ ...lighting, shadows });
          await commit();
          orbit();
          orbit();
          maps = 0;
          root.gl.info.autoReset = false;
          root.gl.info.reset();
          const times = Array.from({ length: rounds }, orbit).sort((a, b) => a - b);
          const { triangles, calls } = root.gl.info.render;
          root.gl.info.autoReset = true;
          return {
            lightsCasting: lights.filter((light) => light.castShadow).length,
            mapsPerFrame: maps / (frames * rounds),
            trianglesPerFrame: triangles / (frames * rounds),
            callsPerFrame: calls / (frames * rounds),
            medianMs: times[rounds >> 1],
            p90Ms: times[Math.floor(rounds * 0.9)],
          };
        };
        const on = await measure(true);
        const off = await measure(false);
        const debug = gl.getExtension('WEBGL_debug_renderer_info');
        return {
          gpu: debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL),
          canvas: [gl.drawingBufferWidth, gl.drawingBufferHeight],
          frames,
          rounds,
          on,
          off,
          shadowMs: on.medianMs - off.medianMs,
          error: gl.getError(),
        };
      },
    );
    console.log(JSON.stringify({ fixture, browser: browser.version(), ...report }));
    expect(report.on.lightsCasting).toBe(fixture === 'multi' ? 3 : 1);
    expect(report.off.lightsCasting).toBe(0);
    expect(report.error).toBe(0);
  });
}
