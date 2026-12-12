import { expect, test } from '@playwright/test';
import type { OrbitControls } from 'three-stdlib';
import { lightingScene } from './helpers/lighting';

// Opt in with KITBASHER_LIGHTING_BENCH=1. A second local Vite server can serve the same
// workbench from an earlier revision, while using this test harness for both measurements.
test.skip(!process.env.KITBASHER_LIGHTING_BENCH, 'Opt-in viewport benchmark');
test.use({
  baseURL: process.env.KITBASHER_LIGHTING_URL ?? 'http://127.0.0.1:5173',
  deviceScaleFactor: 2,
});

for (const fixture of ['sample', 'scan', 'multi'] as const) {
  test(`times complete orbit frames and shadow cost on ${fixture}`, async ({ page, browser }) => {
    test.setTimeout(180_000);
    const scene = await lightingScene(page, fixture);
    const report = await scene.evaluate(
      async ({ root, gl, part, lights, editor, lighting, draw, commit }) => {
        const frames = 40;
        const rounds = 17;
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

test('times the lighting sliders through the rendered frame', async ({ page, browser }) => {
  test.setTimeout(180_000);
  const scene = await lightingScene(page, 'sample');
  const report = await scene.evaluate(async ({ editor, root, draw, commit, gl, part }) => {
    editor().setLightingPanel(true);
    await commit();
    const frames = 12;
    const rounds = 11;
    const pixel = new Uint8Array(4);
    const channel = new MessageChannel();
    const tick = () =>
      new Promise<void>((resolve) => {
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(null);
      });
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    let maps = 0;
    part('base').onBeforeShadow = () => maps++;
    const measure = async (label: 'Brightness' | 'Azimuth') => {
      const slider = document.querySelector<HTMLInputElement>(
        `.lighting-panel input[type="range"][aria-label="${label}"]`,
      )!;
      const drag = async () => {
        const start = performance.now();
        for (let i = 0; i < frames; i++) {
          setValue.call(slider, String(label === 'Brightness' ? 1 + i / 20 : 35 + i));
          slider.dispatchEvent(new Event('input', { bubbles: true }));
          // Let both React roots commit before advancing the workbench frame.
          await tick();
          draw();
        }
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        return (performance.now() - start) / frames;
      };
      await drag();
      await drag();
      const revision = editor().revision;
      maps = 0;
      const times: number[] = [];
      for (let i = 0; i < rounds; i++) times.push(await drag());
      times.sort((a, b) => a - b);
      return {
        edits: editor().revision - revision,
        mapsPerFrame: maps / (frames * rounds),
        medianMs: times[rounds >> 1],
        p90Ms: times[Math.floor(rounds * 0.9)],
      };
    };
    const brightness = await measure('Brightness');
    const azimuth = await measure('Azimuth');
    channel.port1.close();
    channel.port2.close();
    return {
      frames,
      rounds,
      brightness,
      azimuth,
      exposure: root.gl.toneMappingExposure,
      error: gl.getError(),
    };
  });
  console.log(JSON.stringify({ fixture: 'sliders', browser: browser.version(), ...report }));
  expect(report.brightness.edits).toBe(report.frames * report.rounds);
  expect(report.azimuth.edits).toBe(report.frames * report.rounds);
  expect(report.exposure).toBeCloseTo(1.55);
  expect(report.error).toBe(0);
});
