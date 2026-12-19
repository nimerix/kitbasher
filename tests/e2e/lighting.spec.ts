import { expect, test } from '@playwright/test';
import type { OrbitControls } from 'three-stdlib';
import { lightingScene } from './helpers/lighting';
import { failOnBrowserErrors } from './helpers/warp-grid';

failOnBrowserErrors();

test('dense parts keep the same lit image through motion and rest', async ({ page }) => {
  const bench = await lightingScene(page, 'dense');
  const result = await bench.evaluate(
    async ({ editor, lights, lighting, pixels, useDisplayPerformance, commit }) => {
      const idle = pixels();
      const difference = () => {
        const current = pixels();
        let changed = 0;
        for (let i = 0; i < current.length; i++) if (Math.abs(current[i] - idle[i]) > 1) changed++;
        return changed;
      };
      const key = lights.find((light) => light.castShadow)!;
      const map = key.shadow.map!;
      let disposed = 0;
      map.addEventListener('dispose', () => disposed++);
      useDisplayPerformance.setState({ moving: true });
      await commit();
      const moving = difference();
      const kept = key.castShadow && key.shadow.map === map;
      useDisplayPerformance.setState({ moving: false });
      await commit();
      const rested = difference();
      editor().setLighting({ ...lighting, shadows: false });
      await commit();
      const disabled = difference();
      const released = key.shadow.map === null && disposed === 1;
      editor().setLighting(lighting);
      await commit();
      return { moving, kept, rested, disabled, released, restored: difference() };
    },
  );
  // Verify there really is a shadow in the region being compared.
  expect(result.disabled).toBeGreaterThan(1000);
  expect(result).toMatchObject({ kept: true, moving: 0, rested: 0, released: true, restored: 0 });
});

test('an automatic detail swap reuses full shadows until an edit needs the proxy', async ({
  page,
}) => {
  const bench = await lightingScene(page, 'dense');
  const result = await bench.evaluate(
    async ({
      editor,
      useDisplayPerformance,
      displayProxy,
      commit,
      draw,
      part,
      pixels,
      root,
      lighting,
    }) => {
      const scan = part('scan');
      const source = scan.geometry;
      useDisplayPerformance.setState({ detail: 'auto' });
      const proxy = await displayProxy(source);
      await commit();
      let maps = 0,
        ground = 0;
      const base = part('base');
      base.onBeforeShadow = () => maps++;
      base.onBeforeRender = (_, __, camera) => {
        if (camera !== root.camera) ground++;
      };
      const full = pixels();
      const difference = () => {
        const image = pixels();
        let changed = 0;
        for (let i = 1; i < image.length; i += 4) {
          if (Math.abs(image[i] - full[i]) > 10) changed++;
        }
        return changed;
      };
      const move = async (moving: boolean) => {
        useDisplayPerformance.setState({ moving });
        await commit();
        return scan.geometry === (moving ? proxy : source);
      };
      const switched = [await move(true)];
      const simplified = difference();
      switched.push(await move(false));
      const restored = difference();
      switched.push(await move(true));
      const navigation = [ground, maps];
      editor().setView({ explode: 40 });
      await commit();
      const edit = [ground, maps];
      switched.push(await move(false));
      draw();
      const settled = [ground, maps];
      await move(true);
      editor().setLighting({
        ...lighting,
        lights: lighting.lights.map((light) =>
          light.id === 'key' ? { ...light, position: [1, 2, 3] } : light,
        ),
      });
      await commit();
      const turned = [ground, maps];
      await move(false);
      return {
        switched,
        navigation,
        edit,
        settled,
        turned,
        final: [ground, maps],
        simplified,
        restored,
      };
    },
  );
  // Allow the simplified silhouette to move a few pixels. A shadow popping off
  // changes tens of thousands of pixels on this curved scan and its base.
  expect(result.simplified).toBeLessThan(1500);
  expect(result).toMatchObject({
    switched: [true, true, true, true],
    navigation: [0, 0],
    edit: [1, 1],
    settled: [2, 2],
    turned: [2, 3],
    final: [2, 4],
    restored: 0,
  });
});

test('camera lights track every step of a view cube turn', async ({ page }) => {
  const bench = await lightingScene(page, 'sample');
  await bench.evaluate(async ({ editor, lighting, commit }) => {
    editor().setLighting({
      ...lighting,
      lights: lighting.lights.map((light) =>
        light.id === 'key'
          ? { ...light, camera: true }
          : light.id === 'rim'
            ? { ...light, camera: true, kind: 'point', range: 120 }
            : light,
      ),
    });
    await commit();
  });
  const box = (await page.locator('canvas').first().boundingBox())!;
  await page.mouse.click(box.x + box.width - 62, box.y + 66);
  const result = await bench.evaluate(({ lighting, root, lights }) => {
    const camera = root.camera;
    const before = camera.quaternion.clone();
    const key = lights[0];
    const point = root.scene.getObjectByProperty('type', 'PointLight')!;
    const expected = key.position.clone();
    const start = root.clock.elapsedTime;
    let error = 0;
    for (let i = 1; i <= 30; i++) {
      root.advance(start + i / 60);
      expected.fromArray(lighting.lights[0].position).transformDirection(camera.matrixWorld);
      error = Math.max(error, expected.distanceTo(key.position));
      expected.fromArray(lighting.lights[1].position).applyMatrix4(camera.matrixWorld);
      error = Math.max(error, expected.distanceTo(point.position));
    }
    return { turn: before.angleTo(camera.quaternion), error, released: key.shadow.map === null };
  });
  expect(result.turn).toBeGreaterThan(0.05);
  expect(result.error).toBeLessThan(1e-6);
  expect(result.released).toBe(true);
});

test('moving the whole assembly carries the shadows with it', async ({ page }) => {
  const bench = await lightingScene(page, 'sample');
  const result = await bench.evaluate(async ({ root, editor, part, lights, draw, commit }) => {
    editor().setView({ grid: false });
    await commit();
    const base = part('base');
    const floor = root.scene.getObjectByName('ground-shadow')!;
    const key = lights.find((light) => light.castShadow)!;
    const shade = () =>
      base.getWorldPosition(base.position.clone()).applyMatrix4(key.shadow.matrix);
    const original = shade();
    const start = floor.position.clone();
    let maps = 0,
      ground = 0;
    base.onBeforeShadow = () => maps++;
    base.onBeforeRender = (_, __, camera) => {
      if (camera !== root.camera) ground++;
    };
    const controls = root.controls as OrbitControls;
    const move = (x: number, y: number, z: number) => {
      const shift = start.clone().set(x, y, z);
      for (const item of editor().scene.parts) part(item.id).parent!.position.add(shift);
      root.camera.position.add(shift);
      controls.target.add(shift);
      draw();
    };
    move(9.123, 0, -11.257);
    const across = [ground, maps];
    const offset = floor.position.clone().sub(start).toArray();
    const horizontalError = original.distanceTo(shade());
    move(0, 3, 0);
    const up = [ground, maps];
    const verticalError = original.distanceTo(shade());
    part('torso').parent!.position.y += 1;
    draw();
    return { across, offset, horizontalError, up, verticalError, relative: [ground, maps] };
  });
  expect(result.across).toEqual([0, 0]);
  expect(result.up).toEqual([1, 0]);
  expect(result.relative).toEqual([2, 1]);
  expect(result.offset[0]).toBeCloseTo(9.123);
  expect(result.offset[2]).toBeCloseTo(-11.257);
  expect(result.horizontalError).toBeLessThan(1e-9);
  expect(result.verticalError).toBeLessThan(1e-9);
});

test('dense brush edits keep direct shadows live and finish the ground on the next frame', async ({
  page,
}) => {
  const bench = await lightingScene(page, 'dense');
  const result = await bench.evaluate(({ part, root }) => {
    const position = part('scan').geometry.getAttribute('position');
    const base = part('base');
    let maps = 0,
      ground = 0;
    base.onBeforeShadow = () => maps++;
    base.onBeforeRender = (_, __, camera) => {
      if (camera !== root.camera) ground++;
    };
    const start = root.clock.elapsedTime;
    for (let i = 1; i <= 12; i++) {
      position.setX(0, i / 20);
      position.needsUpdate = true;
      root.advance(start + i / 120);
    }
    const during = [ground, maps];
    root.advance(start + 13 / 120);
    const finished = [ground, maps];
    root.advance(start + 14 / 120);
    return { during, finished, idle: [ground, maps] };
  });
  expect(result).toEqual({ during: [2, 12], finished: [3, 12], idle: [3, 12] });
});

test('small brush changes accumulate against the last shadow draw and settle exactly', async ({
  page,
}) => {
  const bench = await lightingScene(page, 'dense');
  const result = await bench.evaluate(({ part, root, lights, brush, pixels }) => {
    const stamp = brush();
    const key = lights.find((light) => light.castShadow)!;
    let maps = 0;
    part('base').onBeforeShadow = () => maps++;
    const start = root.clock.elapsedTime;
    let tick = 0;
    const next = () => root.advance(start + ++tick / 60);
    const initial = pixels();
    const counts = [0.85, 0.86, 0.87, 0.88, 0.89, 0.9].map((height) => {
      stamp(height);
      next();
      return maps;
    });
    const preview = pixels();
    next();
    counts.push(maps);
    const final = pixels();
    next();
    counts.push(maps);
    key.shadow.needsUpdate = true;
    next();
    const changed = (image: Uint8Array, tolerance = 0) => {
      let count = 0;
      for (let i = 1; i < image.length; i += 4)
        if (Math.abs(image[i] - final[i]) > tolerance) count++;
      return count;
    };
    return {
      counts,
      edited: changed(initial, 2),
      preview: changed(preview, 2),
      settled: changed(pixels()),
    };
  });
  expect(result.counts).toEqual([1, 1, 1, 2, 2, 2, 3, 3]);
  expect(result.edited).toBeGreaterThan(10);
  expect(result.preview).toBeLessThan(40);
  expect(result.settled).toBe(0);
});

test('a local brush uploads one region with and without shadows', async ({ page }) => {
  const bench = await lightingScene(page, 'dense');
  const uploads = await bench.evaluate(
    async ({ gl, brush, part, draw, editor, lighting, commit }) => {
      const stamp = brush();
      const array = part('scan').geometry.getAttribute('position').array;
      const original = gl.bufferSubData;
      const counts: number[] = [];
      gl.bufferSubData = new Proxy(original, {
        apply(fn, context, args) {
          if (args[2] === array) counts.push(args[4] ?? array.length);
          return Reflect.apply(fn, context, args);
        },
      });
      try {
        stamp(0.5);
        draw();
        const first = counts.splice(0);
        editor().setLighting({ ...lighting, shadows: false });
        await commit();
        stamp(1);
        draw();
        return { first, second: counts, full: array.length };
      } finally {
        gl.bufferSubData = original;
      }
    },
  );
  expect(uploads.first).toHaveLength(1);
  expect(uploads.first[0]).toBeLessThan(uploads.full / 4);
  expect(uploads.second).toEqual(uploads.first);
});

test('WebGL context restoration redraws both shadow maps once', async ({ page }) => {
  const bench = await lightingScene(page, 'sample');
  const result = await bench.evaluate(async ({ root, part, draw, pixels, gl }) => {
    const ext = gl.getExtension('WEBGL_lose_context');
    if (!ext) return null;
    const canvas = root.gl.domElement;
    const once = (name: string) =>
      new Promise<void>((resolve) =>
        canvas.addEventListener(name, () => resolve(), { once: true }),
      );
    const before = pixels();
    const base = part('base');
    let maps = 0,
      ground = 0;
    base.onBeforeShadow = () => maps++;
    base.onBeforeRender = (_, __, camera) => {
      if (camera !== root.camera) ground++;
    };
    const lost = once('webglcontextlost');
    ext.loseContext();
    await lost;
    // The loss event must finish dispatching before WebGL accepts a restore request.
    await new Promise(requestAnimationFrame);
    const restored = once('webglcontextrestored');
    ext.restoreContext();
    await restored;
    draw();
    draw();
    const after = pixels();
    let changed = 0;
    for (let i = 0; i < before.length; i++) if (Math.abs(before[i] - after[i]) > 1) changed++;
    return { maps, ground, changed };
  });
  test.skip(!result, 'The browser does not support WEBGL_lose_context');
  expect(result).toEqual({ maps: 1, ground: 1, changed: 0 });
});

test('only changed casters or light directions redraw shadow maps', async ({ page }) => {
  const bench = await lightingScene(page, 'multi');
  const counts = await bench.evaluate(
    async ({ root, editor, lights, lighting, part, draw, commit }) => {
      // Count real draws of one persistent caster, not requests to invalidate a frame.
      const base = part('base');
      let ground = 0;
      const maps = lights.map(() => 0);
      base.onBeforeShadow = (_, __, ___, camera) => {
        maps[lights.findIndex((light) => light.shadow.camera === camera)]++;
      };
      base.onBeforeRender = (_, __, camera) => {
        if (camera !== root.camera) ground++;
      };
      const take = () => {
        const result = [ground, ...maps];
        ground = 0;
        maps.fill(0);
        return result;
      };
      for (let i = 0; i < 12; i++) {
        root.camera.position.x += 1;
        draw();
      }
      const orbit = take();
      editor().select('torso');
      editor().setDisplayColor(['torso'], '#664422');
      editor().setLighting({
        ...lighting,
        exposure: 1.2,
        lights: lighting.lights.map((light) => ({ ...light, intensity: 1.3 })),
      });
      await commit();
      const appearance = take();
      editor().setLighting({
        ...lighting,
        lights: lighting.lights.map((light) =>
          light.id === 'key' ? { ...light, position: [1, 2, 3] } : light,
        ),
      });
      await commit();
      const direction = take();
      editor().setView({ explode: 70 });
      await commit();
      const exploded = take();
      // Live tool previews edit the attribute in place, outside React.
      const positions = part('torso').geometry.getAttribute('position');
      positions.setX(0, positions.getX(0) + 2);
      positions.needsUpdate = true;
      draw();
      const deformation = take();
      draw();
      const settled = take();
      editor().select('base');
      editor().toggleIsolation();
      await commit();
      const isolated = take();
      return { orbit, appearance, direction, exploded, deformation, settled, isolated };
    },
  );
  const none = [0, 0, 0, 0],
    all = [1, 1, 1, 1];
  expect(counts).toEqual({
    orbit: none,
    appearance: none,
    direction: [0, 1, 0, 0],
    exploded: all,
    deformation: all,
    settled: none,
    isolated: all,
  });
});

test('the ground shadow is visible without directional shadows and excludes overlays', async ({
  page,
}) => {
  const bench = await lightingScene(page, 'sample');
  const result = await bench.evaluate(async ({ editor, commit, lighting, pixels }) => {
    const groundOnly = {
      ...lighting,
      lights: lighting.lights.map((light) => ({ ...light, castShadow: false })),
    };
    editor().setLighting(groundOnly);
    await commit();
    const original = pixels();
    const changed = () => {
      const current = pixels();
      let darker = 0,
        lighter = 0;
      for (let i = 1; i < current.length; i += 4) {
        if (current[i] > original[i] + 2) lighter++;
        if (current[i] < original[i] - 2) darker++;
      }
      return { darker, lighter };
    };
    editor().setLighting({ ...groundOnly, shadows: false });
    await commit();
    const off = changed();
    // Rebuild with an outline and a plane present, then hide both without moving any part.
    editor().select('torso');
    editor().setView({ planes: ['plane-xz'] });
    editor().setLighting(groundOnly);
    await commit();
    editor().select(null);
    editor().setView({ planes: [] });
    await commit();
    return { off, restored: changed() };
  });
  expect(result.off.lighter).toBeGreaterThan(1000);
  expect(result.off.darker).toBe(0);
  expect(result.restored).toEqual({ darker: 0, lighter: 0 });
});

test('zooming out keeps the grid and floor behind opaque parts', async ({ page }) => {
  const bench = await lightingScene(page, 'sample');
  const result = await bench.evaluate(({ root, draw, pixels }) => {
    const grid = root.scene.getObjectByName('studio-grid')!;
    const floor = root.scene.getObjectByName('ground-shadow')!;
    const controls = root.controls as OrbitControls;
    controls.enabled = false;
    root.scene.background = null;
    const camera = root.camera;
    const origin = controls.target.clone();
    const offset = camera.position.clone().sub(origin);
    const samples = [];
    for (const distance of [1, 3, 6, 10, 30]) {
      camera.position.copy(offset).multiplyScalar(distance).add(origin);
      camera.lookAt(origin);
      draw();
      // Draw just the scene in both cases to exclude the view cube. With no
      // background, alpha identifies samples fully covered by the model.
      root.gl.render(root.scene, camera);
      const image = pixels();
      floor.visible = grid.visible = false;
      root.gl.render(root.scene, camera);
      const model = pixels();
      let covered = 0,
        opaque = 0,
        outside = 0;
      for (let i = 0; i < model.length; i += 4) {
        if (!model[i + 3] && image[i + 3] > 10) outside++;
        if (model[i + 3] !== 255) continue;
        opaque++;
        if (Math.abs(model[i + 1] - image[i + 1]) > 4) covered++;
      }
      samples.push({ distance, opaque, outside, covered });
      floor.visible = grid.visible = true;
    }
    camera.position.copy(origin).addScaledVector(offset, 0.1);
    draw();
    return { samples, close: camera.near };
  });
  expect(result.close).toBe(0.1);
  for (const { distance, covered, outside, opaque } of result.samples) {
    expect(opaque).toBeGreaterThan(50);
    expect(outside).toBeGreaterThan(40);
    expect(covered, `Floor covering the model at ${distance}× distance`).toBeLessThan(20);
  }
});

test('tilting past the grid and floor depth crossover does not flash the grid', async ({
  page,
}) => {
  const bench = await lightingScene(page, 'sample');
  const changed = await bench.evaluate(({ root, OrthographicCamera, gl, pixels }) => {
    const floor = root.scene.getObjectByName('ground-shadow')!;
    const grid = root.scene.getObjectByName('studio-grid')!;
    const w = gl.drawingBufferWidth,
      h = gl.drawingBufferHeight;
    const camera = new OrthographicCamera(-w / 12, w / 12, h / 12, -h / 12, 0.1, 1000);
    // The two plane centers have equal camera depth at (0, 100, 200).
    floor.position.z = grid.position.z + (grid.position.y - floor.position.y) / 2;
    const tilt = (y: number) => {
      camera.position.set(0, y, 200);
      camera.lookAt(0, 0, 0);
      root.gl.render(root.scene, camera);
      return pixels();
    };
    const a = tilt(100 - 0.00002),
      b = tilt(100 + 0.00002);
    let count = 0;
    for (let i = 4 * w * Math.floor(h / 3) + 1; i < 4 * w * Math.floor((2 * h) / 3); i += 4) {
      if (Math.abs(a[i] - b[i]) > 2) count++;
    }
    return count;
  });
  expect(changed).toBeLessThan(100);
});

test('shadow edges follow the model pixel for pixel during an orthographic pan', async ({
  page,
}) => {
  const bench = await lightingScene(page, 'sample');
  const shimmer = await bench.evaluate(
    async ({ root, gl, OrthographicCamera, editor, lighting, commit, pixels }) => {
      editor().setView({ grid: false });
      await commit();
      const w = gl.drawingBufferWidth,
        h = gl.drawingBufferHeight;
      const scale = 6;
      const camera = new OrthographicCamera(
        -w / (2 * scale),
        w / (2 * scale),
        h / (2 * scale),
        -h / (2 * scale),
        0.1,
        1000,
      );
      const pan = () => {
        camera.position.set(0, 54, 250);
        root.gl.render(root.scene, camera);
        const a = pixels();
        camera.position.x += 1 / scale;
        root.gl.render(root.scene, camera);
        return [a, pixels()];
      };
      const [a, b] = pan();
      editor().setLighting({ ...lighting, shadows: false });
      await commit();
      const [unlitA, unlitB] = pan();
      let changed = 0;
      for (let y = Math.floor(h / 8); y < (7 * h) / 8; y++) {
        for (let x = Math.floor(w / 4); x < (3 * w) / 4; x++) {
          const green = (w * y + x) * 4 + 1;
          // Exclude silhouette rasterization differences also present with shadows off.
          if (Math.abs(unlitA[green] - unlitB[green - 4]) > 1) continue;
          if (Math.abs(a[green] - b[green - 4]) > 2) changed++;
        }
      }
      return changed;
    },
  );
  // Independent of the GPU's rounding at the shadow edges.
  expect(shimmer).toBeLessThan(40);
});

test('repeated parts keep the same lighting, selection, depth and picking as separate draws', async ({
  page,
}) => {
  const bench = await lightingScene(page, 'sample');
  const result = await bench.evaluate(
    async ({ editor, root, lighting, lights, draw, commit, part, pixels, gl }) => {
      const original = editor().scene.parts[0];
      const geometry = original.geometry.clone();
      const color = geometry.getAttribute('normal').clone();
      for (let i = 0; i < color.count; i++) color.setXYZ(i, 0.4 + (i % 5) * 0.15, 0.7, 0.9);
      geometry.setAttribute('color', color);
      geometry.computeBoundingSphere();
      const size = 4 / geometry.boundingSphere!.radius;
      const parts = Array.from({ length: 121 }, (_, i): typeof original => ({
        ...original,
        geometry,
        id: String(i),
        name: 'Copy ' + i,
        visible: i !== 0,
        scale: [(i === 3 ? -1 : 1) * size, size * 1.3, size],
        quaternion: [0, Math.sin(i), 0, Math.cos(i)],
        position: [((i % 11) - 5) * 7, i % 3, (Math.floor(i / 11) - 5) * 7],
        displayColor: undefined,
      }));
      editor().setScene({ name: 'Copies', parts, lighting, joints: [] });
      editor().selectParts([]);
      await commit();
      const controls = root.controls as OrbitControls;
      controls.target.set(0, 0, 0);
      root.camera.position.set(45, 90, 110);
      root.camera.lookAt(controls.target);
      controls.update();
      controls.enabled = false;
      await commit();
      const key = lights.find((light) => light.castShadow)!;
      let shadows = 0;
      part('60').onBeforeShadow = () => shadows++;
      const reference = root.scene.onBeforeRender;
      const { info } = root.gl;
      const frame = (single: boolean) => {
        const auto = info.autoReset;
        try {
          // Force both ground and direct shadows to redraw at this pose.
          const pose = part('60').parent!.position;
          const y = pose.y;
          pose.y = y + 1;
          draw();
          pose.y = y;
          if (single) root.scene.onBeforeRender = () => {};
          info.autoReset = false;
          info.reset();
          key.shadow.needsUpdate = true;
          draw();
          return { pixels: pixels(), calls: info.render.calls, triangles: info.render.triangles };
        } finally {
          root.scene.onBeforeRender = reference;
          info.autoReset = auto;
        }
      };
      const compare = () => {
        const combined = frame(false);
        const separate = frame(true);
        let changed = 0;
        for (let i = 0; i < combined.pixels.length; i++) {
          if (combined.pixels[i] !== separate.pixels[i]) changed++;
        }
        if (combined.triangles !== separate.triangles) throw Error('Geometry changed');
        return { changed, saved: separate.calls - combined.calls };
      };
      const plain = compare();
      editor().select('60');
      await commit();
      const one = compare();
      editor().selectParts(parts.map((p) => p.id));
      await commit();
      const all = compare();
      const middle = part('60');
      const center = middle.getWorldPosition(root.camera.position.clone()).project(root.camera);
      root.raycaster.setFromCamera(root.pointer.clone().set(center.x, center.y), root.camera);
      const picked = root.raycaster.intersectObject(middle, false).length > 0;
      middle.parent!.position.y += 4;
      draw();
      const moved = compare();
      // The new instances mount with selection outlines already attached.
      editor().duplicateSelected();
      await commit();
      const duplicate = compare();
      editor().setView({ wireframe: true });
      await commit();
      const wire = compare();
      // Wireframe retired every run. Reuse the first material for the plain
      // surface when a different assembly replaces the colored parts.
      editor().setView({ wireframe: false });
      editor().setScene({
        name: 'Replacement',
        joints: [],
        lighting,
        parts: parts.map((p) => ({ ...p, geometry: original.geometry, color: '#8c2432' })),
      });
      await commit();
      const replaced = compare();
      return {
        plain,
        one,
        all,
        moved,
        duplicate,
        wire,
        replaced,
        shadows,
        picked,
        error: gl.getError(),
      };
    },
  );
  expect(result.error).toBe(0);
  expect(result.picked).toBe(true);
  expect(result.shadows).toBeGreaterThanOrEqual(10);
  for (const state of [result.plain, result.one, result.all, result.moved, result.replaced]) {
    expect(state.saved).toBeGreaterThan(90);
    expect(state.changed).toBe(0);
  }
  // Check the savings across the surface, outline, ground and light passes.
  expect(result.plain.saved).toBeGreaterThan(300);
  expect(result.all.saved).toBeGreaterThan(410);
  expect(result.duplicate.changed).toBe(0);
  expect(result.duplicate.saved).toBeGreaterThan(700);
  expect(result.wire).toEqual({ changed: 0, saved: 0 });
});
