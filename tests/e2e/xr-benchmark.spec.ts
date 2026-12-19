import { expect, test } from '@playwright/test';
import { aimAtScene, frames, press, read, setup, tap } from './helpers/xr';

// IWER exercises the headset input loop in a desktop browser. These intervals
// include the browser and emulator, and cannot predict a headset's frame rate.
test.skip(!process.env.KITBASHER_XR_BENCH, 'Opt-in controller timing');

test('times two tracked controllers over a 500-part assembly', async ({ page }) => {
  test.setTimeout(120000);
  await setup(page);
  await page.evaluate(async () => {
    const url = '/src/core/store.ts';
    const { useEditor } = (await import(url)) as typeof import('../../src/core/store');
    const editor = useEditor.getState();
    const part = editor.scene.parts[0];
    editor.setScene({
      ...editor.scene,
      parts: Array.from({ length: 500 }, (_, i) => ({
        ...part,
        id: 'box-' + i,
        name: 'Box ' + i,
        position: [22 * ((i % 25) - 12), 22 * Math.floor(i / 25) + 10, 0],
      })),
    });
    useEditor.getState().select('box-262');
  });
  await frames(page, 8);
  for (const mode of ['one', 'all', 'isolated', 'carry'] as const) {
    await page.evaluate(async (mode) => {
      const url = '/src/core/store.ts';
      const { useEditor } = (await import(url)) as typeof import('../../src/core/store');
      const editor = useEditor.getState();
      if (mode === 'all') editor.selectAll();
      if (mode === 'carry') editor.isolate(null);
      if (mode === 'isolated') editor.isolate(editor.selected.filter((_, i) => i % 2 === 0));
    }, mode);
    await aimAtScene(page, [1, 231, 3]);
    const carry = mode === 'carry';
    if (carry) await press(page, 'right', 'trigger', true);
    const report = await page.evaluate(async (carry) => {
      const controller = (window as any).xrDevice.controllers.right;
      const { x, y, z } = controller.position;
      const storeUrl = '/src/core/store.ts';
      const { useEditor } = (await import(storeUrl)) as typeof import('../../src/core/store');
      const url = '/src/core/xr-session.ts';
      const { useXR } = await import(url);
      const runtime = useXR.getState().runtime;
      const original = runtime.update;
      const times: number[] = [];
      const intervals: number[] = [];
      const movement = new Set<number>();
      let last = 0;
      const hits = new Set<string>();
      const points = new Set<string>();
      let frames = 0;
      return new Promise<{
        times: number[];
        intervals: number[];
        hits: string[];
        points: string[];
        positions: number;
      }>((resolve) => {
        runtime.update = function (frame: XRFrame) {
          if (carry) controller.position.set(x + 0.025 * Math.sin(frames / 18), y, z);
          const start = performance.now();
          original.call(this, frame);
          const elapsed = performance.now() - start;
          const elapsedSinceLast = start - last;
          last = start;
          if (++frames <= 12) return;
          intervals.push(elapsedSinceLast);
          if (carry) movement.add(useEditor.getState().scene.parts[0].position[0]);
          times.push(elapsed);
          for (const pointer of runtime.pointers.values())
            if (pointer.source.handedness === 'right') {
              if (carry) {
                hits.add(String(pointer.action?.start?.length));
                continue;
              }
              const hit = pointer.hover;
              hits.add(hit?.id);
              points.add(JSON.stringify([hit?.point.toArray(), hit?.near, hit?.face]));
            }
          if (times.length === 90) {
            runtime.update = original;
            resolve({
              times,
              intervals,
              positions: movement.size,
              hits: [...hits],
              points: [...points],
            });
          }
        };
      });
    }, carry);
    console.log(JSON.stringify({ mode, ...report }));
    if (carry) {
      await press(page, 'right', 'trigger', false);
      expect(report.hits).toEqual(['500']);
      expect(report.positions).toBeGreaterThan(80);
      const state = await read(page);
      const dx = state.parts[0].position[0] + 264;
      expect(Math.abs(dx)).toBeGreaterThan(1);
      expect(state.past).toBe(1);
      for (const [i, part] of state.parts.entries())
        expect(part.position[0] - 22 * ((i % 25) - 12)).toBeCloseTo(dx, 5);
      await tap(page, 'left', 'x-button');
      const restored = await read(page);
      expect(restored.past).toBe(0);
      expect(restored.parts.map((part) => part.position)).toEqual(
        Array.from({ length: 500 }, (_, i) => [
          22 * ((i % 25) - 12),
          22 * Math.floor(i / 25) + 10,
          0,
        ]),
      );
      continue;
    }
    expect(report.hits).toEqual(['box-262']);
    expect(report.points).toHaveLength(1);
    const [point, near, face] = JSON.parse(report.points[0]);
    expect(near).toBe(false);
    expect(face).toBe(184);
    for (const [i, x] of [1, 231, 3].entries()) expect(point[i]).toBeCloseTo(x, 4);
  }
});
