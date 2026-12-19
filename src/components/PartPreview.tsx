import { memo, useEffect, useRef, useState } from 'react';
import { Box } from 'lucide-react';
import {
  BufferGeometry,
  DirectionalLight,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  OrthographicCamera,
  Scene,
  WebGLRenderer,
} from 'three';
import { shownColor } from '../core/appearance';
import { triangleCount } from '../core/geometry';
import type { Part, PartColorMode } from '../core/types';

export const previewLimit = 50000;

type Preview = { color: string; url: string };
const previews = new WeakMap<BufferGeometry, Preview>();

// Use one small, detached drawing surface. The preview is a local-space view, so moving
// a part, selecting it, or scrolling it back into view doesn't require another render.
function makeRenderer() {
  const renderer = new WebGLRenderer({ alpha: true, antialias: true });
  renderer.setSize(112, 112, false);
  const scene = new Scene();
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.set(2, 1.5, 3);
  camera.lookAt(0, 0, 0);
  const key = new DirectionalLight('#fff8ee', 3);
  key.position.set(-1, 2, 3);
  scene.add(key, new HemisphereLight('#ffffff', '#b7c2d8', 2.1));
  const material = new MeshStandardMaterial({ roughness: 0.66 });

  return (source: BufferGeometry, color: string, vertexColors: boolean) => {
    // Share attribute arrays but own the GPU buffers. Disposing the original here would
    // evict it from the workbench too.
    const geometry = new BufferGeometry();
    for (const name of ['position', 'normal', 'color']) {
      if (source.hasAttribute(name)) geometry.setAttribute(name, source.getAttribute(name));
    }
    geometry.setIndex(source.index);
    geometry.computeBoundingSphere();
    const sphere = geometry.boundingSphere!;
    const scale = 1 / Math.max(sphere.radius, 1e-6);
    material.color.set(color);
    if (vertexColors !== material.vertexColors) {
      material.vertexColors = vertexColors;
      material.needsUpdate = true;
    }
    const mesh = new Mesh(geometry, material);
    mesh.scale.setScalar(scale);
    mesh.position.copy(sphere.center).multiplyScalar(-scale);
    scene.add(mesh);
    try {
      renderer.render(scene, camera);
      return renderer.domElement.toDataURL();
    } finally {
      scene.remove(mesh);
      geometry.dispose();
    }
  };
}

let render: ReturnType<typeof makeRenderer> | undefined;

// A thumbnail needs a second WebGL context and a synchronous GPU readback.
// Share the observer and spread visible rows across spare frame time. Rows
// that scroll away or change geometry leave the queue before they are drawn.
const watched = new Map<Element, () => void>();
const visible = new Set<Element>();
let observer: IntersectionObserver | undefined;
let scheduled = false;
let ready = false;

/** Give the main canvas first claim on a WebGL context. */
export function startPreviews() {
  ready = true;
  schedulePreviews();
}

function schedulePreviews() {
  if (!ready || scheduled || !visible.size) return;
  scheduled = true;
  const draw = (idle?: IdleDeadline) => {
    scheduled = false;
    const until = performance.now() + 4;
    for (const element of visible) {
      visible.delete(element);
      const paint = watched.get(element);
      observer!.unobserve(element);
      watched.delete(element);
      paint?.();
      if (performance.now() >= until || (idle && idle.timeRemaining() < 2)) break;
    }
    schedulePreviews();
  };
  if (window.requestIdleCallback) window.requestIdleCallback(draw, { timeout: 150 });
  else requestAnimationFrame(() => draw());
}

function watchPreview(element: Element, paint: () => void) {
  observer ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting && watched.has(target)) visible.add(target);
      else visible.delete(target);
    }
    schedulePreviews();
  });
  watched.set(element, paint);
  observer.observe(element);
  return () => {
    observer!.unobserve(element);
    visible.delete(element);
    watched.delete(element);
  };
}

export const PartPreview = memo(function PartPreview({
  part,
  mode,
  distinct,
}: {
  part: Part;
  mode: PartColorMode;
  distinct?: string;
}) {
  const { geometry } = part;
  const { color, vertexColors } = shownColor(part, mode, distinct);
  const key = color + (vertexColors ? '-vertex' : '');
  const [preview, setPreview] = useState(() => previews.get(geometry));
  const container = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const cached = previews.get(geometry);
    if (cached?.color === key) {
      setPreview(cached);
      return;
    }
    setPreview(undefined);
    // Avoid uploading another copy of a large scan. Dense meshes use the color swatch.
    if (triangleCount(geometry) > previewLimit) return;
    return watchPreview(container.current!, () => {
      const existing = previews.get(geometry);
      if (existing?.color === key) return setPreview(existing);
      try {
        render ??= makeRenderer();
        const next = { color: key, url: render(geometry, color, vertexColors) };
        previews.set(geometry, next);
        setPreview(next);
      } catch {
        // A browser with no spare GL context can still use the main viewport.
      }
    });
  }, [geometry, key, color, vertexColors]);
  return (
    <span ref={container} className="part-preview" aria-hidden="true">
      {preview ? (
        <svg viewBox="0 0 112 112">
          <image width="112" height="112" href={preview.url} />
        </svg>
      ) : (
        <Box size={17} />
      )}
    </span>
  );
});
