import { expect, type Page } from '@playwright/test';
import type { RootState } from '@react-three/fiber';
import type { BufferAttribute, DirectionalLight, Mesh, Object3D } from 'three';

/** Use the workbench's own canvas, frame callbacks and materials, including the view cube. */
export async function lightingScene(
  page: Page,
  scene: 'sample' | 'scan' | 'dense' | 'large' | 'multi',
) {
  await page.addInitScript(() => localStorage.setItem('kitbasher.display-detail', 'full'));
  const response = await page.goto('/workbench/');
  if (response?.status() === 404) await page.goto('/');
  await expect(page.locator('canvas').first()).toBeVisible();
  return page.evaluateHandle(async (fixture) => {
    const urls = performance.getEntriesByType('resource').map((entry) => entry.name);
    const built = (window as any).__lightingTest;
    const { _roots } =
      built ?? (await import(urls.find((url) => url.includes('/@react-three_fiber.js'))!));
    const { useEditor, sceneLighting }: typeof import('../../../src/core/store') =
      built ?? (await import(urls.find((url) => /\/src\/core\/store\.ts/.test(url))!));
    const {
      useDisplayPerformance,
      displayProxy,
    }: typeof import('../../../src/core/display-performance') =
      built ??
      (await import(urls.find((url) => /\/src\/core\/display-performance\.ts/.test(url))!));
    const three: typeof import('three') =
      built?.three ?? (await import(urls.find((url) => /\/deps\/three\.js/.test(url))!));
    const state = (): RootState => _roots.get(document.querySelector('canvas'))?.store.getState();
    const tick = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    while (!state()?.controls) await tick();
    const editor = useEditor.getState;
    const initial = editor();
    const lighting = structuredClone(sceneLighting(initial));
    if (fixture === 'multi') for (const light of lighting.lights) light.castShadow = true;
    const dense = fixture === 'dense' || fixture === 'large';
    const segments = fixture === 'large' ? 1250 : dense ? 640 : 500;
    const rings = fixture === 'large' ? 800 : dense ? 360 : 250;
    if (dense || fixture === 'scan') {
      initial.setScene({
        name: 'Lighting',
        joints: [],
        lighting,
        parts: [
          {
            ...initial.scene.parts[0],
            id: 'base',
            position: [0, 5, 0],
            geometry: new three.BoxGeometry(100, 10, 100),
            color: '#b7bfc2',
          },
          {
            ...initial.scene.parts[1],
            id: 'scan',
            position: [0, 49, 0],
            geometry: new three.SphereGeometry(39, segments, rings),
            color: '#e49a54',
          },
        ],
      });
    } else {
      initial.setScene({ ...initial.scene, lighting });
    }
    const part = (id: string) => state().scene.getObjectByName('part:' + id) as Mesh;
    while (!part(dense || fixture === 'scan' ? 'scan' : 'torso')) await tick();
    // Allow the initial focus request and its motion timeout to settle.
    await tick();
    await tick();
    while (useDisplayPerformance.getState().moving) await tick();
    const root = state();
    root.setFrameloop('never');
    const draw = () => root.advance(performance.now() / 1000);
    const gl = root.gl.getContext() as WebGL2RenderingContext;
    const pixel = new Uint8Array(4);
    const drawMesh = (mesh: Mesh) => {
      let drawn = false;
      const previous = mesh.onAfterRender;
      mesh.onAfterRender = function (...args) {
        if (args[2] === root.camera) drawn = true;
        previous.apply(this, args);
      };
      try {
        draw();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      } finally {
        mesh.onAfterRender = previous;
      }
      if (!drawn) throw Error('Missing mesh in the rendered frame');
    };
    const commit = async (verifyPart?: string) => {
      await tick();
      await tick();
      if (verifyPart !== undefined) drawMesh(part(verifyPart));
      else draw();
    };
    await commit();
    const lights: DirectionalLight[] = [];
    root.scene.traverse((object: Object3D) => {
      if (object instanceof three.DirectionalLight) lights.push(object);
    });
    const pixels = () => {
      const w = gl.drawingBufferWidth,
        h = gl.drawingBufferHeight;
      const data = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
      return data;
    };
    // A local radial stroke across the light-facing edge of the sphere. Upload the
    // touched rows just as a brush would, without involving the tool's solver.
    const brush = () => {
      const position = part('scan').geometry.getAttribute('position') as BufferAttribute;
      const radius = fixture === 'large' ? 24 : 12;
      const size = 2 * radius + 1;
      const x = Math.round(segments * 0.375),
        y = Math.round(rings * 0.725);
      const patch = Array.from({ length: size }, (_, row) => {
        const start = ((y + row - radius) * (segments + 1) + x - radius) * 3;
        return { start, original: position.array.slice(start, start + size * 3) };
      });
      return (height: number) => {
        for (let row = 0; row < size; row++) {
          const { start, original } = patch[row];
          for (let col = 0; col < size; col++) {
            const distance = (row - radius) ** 2 + (col - radius) ** 2;
            const scale = 1 + (height * Math.max(0, 1 - distance / (radius * radius))) / 39;
            const j = col * 3;
            position.setXYZ(
              start / 3 + col,
              original[j] * scale,
              original[j + 1] * scale,
              original[j + 2] * scale,
            );
          }
          position.addUpdateRange(start, size * 3);
        }
        position.needsUpdate = true;
      };
    };
    return {
      brush,
      root,
      OrthographicCamera: three.OrthographicCamera,
      gl,
      part,
      lights,
      editor,
      lighting,
      draw,
      drawMesh,
      commit,
      pixels,
      useDisplayPerformance,
      displayProxy,
    };
  }, scene);
}
