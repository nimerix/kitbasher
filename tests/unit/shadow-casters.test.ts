import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  DirectionalLight,
  Group,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Mesh,
  MeshStandardMaterial,
  Scene,
  Sphere,
  Vector3,
} from 'three';
import { singleShadow } from '../../src/components/copy-depth';
import { denseTriangles, fitShadow, ShadowCasters } from '../../src/components/shadow-casters';

function block() {
  const mesh = new Mesh(new BoxGeometry(10, 10, 10), new MeshStandardMaterial());
  const group = new Group();
  group.add(mesh);
  mesh.castShadow = true;
  return { mesh, group };
}

describe('shadow updates', () => {
  it('shares copy transforms only with one active directional shadow camera', () => {
    const scene = new Scene();
    const a = new DirectionalLight(),
      b = new DirectionalLight();
    scene.add(a, b);
    for (const light of [a, b]) {
      light.castShadow = true;
      light.shadow.autoUpdate = false;
      fitShadow(light, new Vector3(0, 1, 0), new Vector3(), 20);
    }
    expect(singleShadow(scene)).toBeUndefined();
    b.shadow.needsUpdate = false;
    expect(singleShadow(scene)).toBe(a.shadow);
    a.shadow.needsUpdate = false;
    expect(singleShadow(scene)).toBeUndefined();
    b.shadow.autoUpdate = true;
    expect(singleShadow(scene)).toBe(b.shadow);
    b.shadow.camera.layers.set(0);
    expect(singleShadow(scene)).toBeUndefined();
  });

  it('skips empty geometry and can invalidate a map with no casters', () => {
    const casters = new ShadowCasters();
    const mesh = new Mesh(new BufferGeometry());
    mesh.castShadow = true;
    new Group().add(mesh);
    casters.update([mesh]);
    expect(casters.empty).toBe(true);
    mesh.geometry.setAttribute('position', new BufferAttribute(new Float32Array(0), 3));
    casters.update([mesh]);
    expect(casters.empty).toBe(true);
    expect(casters.changed).toBe(false);
    casters.reset();
    casters.update([mesh]);
    expect(casters.changed).toBe(true);
    casters.update([mesh]);
    expect(casters.changed).toBe(false);
  });

  it('tracks visible casting surfaces, including direct headset grabs and in-place edits', () => {
    const { mesh, group } = block();
    const casters = new ShadowCasters();
    const update = () => {
      casters.update([mesh]);
      return casters.changed;
    };
    expect(update()).toBe(true);
    expect(update()).toBe(false);
    mesh.material.color.set('#00eeee');
    mesh.geometry.getAttribute('normal').needsUpdate = true;
    expect(update()).toBe(false);
    group.position.x = 32;
    expect(update()).toBe(true);
    expect(casters.center.x).toBe(32);
    mesh.geometry.getAttribute('position').needsUpdate = true;
    expect(update()).toBe(true);
    mesh.geometry.index!.needsUpdate = true;
    expect(update()).toBe(true);
    mesh.geometry.setDrawRange(0, 6);
    expect(update()).toBe(true);
    mesh.material.wireframe = true;
    expect(update()).toBe(true);
    group.visible = false;
    expect(update()).toBe(true);
    expect(casters.empty).toBe(true);
    mesh.castShadow = false;
    group.visible = true;
    expect(update()).toBe(false);
    mesh.castShadow = true;
    expect(update()).toBe(true);
    casters.reset();
    expect(update()).toBe(true);
    expect(update()).toBe(false);
    casters.update([]);
    expect(casters.changed).toBe(true);
    expect(casters.empty).toBe(true);
  });

  it('detects a replaced attribute or index even at the same version', () => {
    const { mesh } = block();
    const casters = new ShadowCasters();
    casters.update([mesh]);
    mesh.geometry.setIndex(new BufferAttribute(mesh.geometry.index!.array.slice(), 1));
    casters.update([mesh]);
    expect(casters.changed).toBe(true);
    const buffer = new InterleavedBuffer(new Float32Array(24 * 6), 6);
    mesh.geometry.setAttribute('position', new InterleavedBufferAttribute(buffer, 3, 0));
    casters.update([mesh]);
    expect(casters.changed).toBe(true);
    casters.update([mesh]);
    expect(casters.changed).toBe(false);
    buffer.needsUpdate = true;
    casters.update([mesh]);
    expect(casters.changed).toBe(true);
  });

  it('only carries a map along for a shared translation with unchanged geometry', () => {
    const a = block(),
      b = block();
    const casters = new ShadowCasters();
    const update = () => {
      casters.update([a.mesh, b.mesh]);
      return casters.beginRender(a.mesh);
    };
    expect(update()).toBe(true);
    a.group.position.x = b.group.position.x = 2;
    expect(update()).toBe(false);
    expect(casters.translation?.toArray()).toEqual([2, 0, 0]);
    expect(casters.bounds.min.x).toBe(-3);
    a.group.position.x = 7;
    b.group.position.x = 8;
    expect(update()).toBe(true);
    a.group.rotation.y = b.group.rotation.y = 0.5;
    expect(update()).toBe(true);
    a.group.position.y = b.group.position.y = 4;
    a.mesh.geometry.getAttribute('position').needsUpdate = true;
    expect(update()).toBe(true);
    expect(casters.translation).toBeNull();
  });

  it('only defers small edits on the same dense brush footprint', () => {
    const { mesh, group } = block();
    mesh.geometry.setIndex(new BufferAttribute(new Uint32Array(3 * (denseTriangles + 1)), 1));
    const position = mesh.geometry.getAttribute('position') as BufferAttribute;
    const casters = new ShadowCasters();
    casters.update([mesh]);
    const edit = (vertex: number, amount: number, partial = true) => {
      position.setX(vertex, position.getX(vertex) + amount);
      position.clearUpdateRanges();
      if (partial) position.addUpdateRange(vertex * 3, 3);
      position.needsUpdate = true;
      casters.update([mesh]);
      return casters.deferred;
    };
    expect(edit(0, 0.001)).toBe(false);
    expect(edit(0, 0.001)).toBe(true);
    expect(edit(1, 0.001)).toBe(false);
    expect(edit(1, 0.001, false)).toBe(false);
    expect(edit(1, 0.001)).toBe(false);
    expect(edit(1, 0.01)).toBe(false);
    expect(edit(1, 0.001)).toBe(true);
    // A translation cannot reuse the old map while there are pending vertices.
    group.position.x = 2;
    casters.update([mesh]);
    expect(casters.translation).toBeNull();
    expect(casters.beginRender(mesh)).toBe(true);
    casters.update([mesh]);
    expect(casters.beginRender(mesh)).toBe(false);
  });

  it('does not resize the map repeatedly near a size boundary', () => {
    const { mesh, group } = block();
    const casters = new ShadowCasters();
    const sizes = new Set<number>();
    for (const scale of [1, 1.0001, 0.9999, 1.0001, 1]) {
      group.scale.setScalar(scale);
      casters.update([mesh]);
      sizes.add(casters.radius);
    }
    expect(sizes.size).toBe(1);
    group.scale.setScalar(20);
    casters.update([mesh]);
    expect(casters.radius).toBeGreaterThan(150);
  });

  it.each([0.001, 80, 50000])('anchors the map to whole texels at radius %d', (radius) => {
    const light = new DirectionalLight();
    light.shadow.mapSize.set(2048, 2048);
    const frame = new Sphere(new Vector3(12.34, -8, 2.345), radius);
    for (const direction of [
      new Vector3(3, 5, 3).normalize(),
      new Vector3(0, 1, 0),
      new Vector3(-1, 0, 0),
    ]) {
      const origin = () => {
        fitShadow(light, direction, frame.center, radius);
        light.updateMatrixWorld();
        light.shadow.updateMatrices(light);
        return new Vector3().applyMatrix4(light.shadow.matrix).multiplyScalar(2048);
      };
      const start = origin();
      frame.center.x += radius * 0.0072;
      const end = origin();
      for (const value of [end.x - start.x, end.y - start.y])
        expect(value).toBeCloseTo(Math.round(value), 5);
      const view = light.shadow.camera;
      const offset = frame.center.clone().applyMatrix4(view.matrixWorldInverse);
      expect(Math.abs(offset.x) + radius).toBeLessThan(view.right);
      expect(Math.abs(offset.y) + radius).toBeLessThan(view.top);
      expect(-offset.z - radius).toBeGreaterThan(view.near);
      expect(-offset.z + radius).toBeLessThan(view.far);
    }
  });
});
