import { useEffect } from 'react';
import { useThree } from '@react-three/fiber';
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Matrix3,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Raycaster,
  RingGeometry,
  ShaderMaterial,
  Vector2,
  Vector3,
  type Intersection,
} from 'three';
import { acceleratedRaycast } from 'three-mesh-bvh';
import { clearSculptIncidence, SculptMesh, type SculptDab } from '../core/sculpt-mesh';
import { triangleCount } from '../core/geometry';
import { workerIndexTriangles } from '../core/spatial-index';
import {
  afterReleasedSculpt,
  cancelQueuedSculptActions,
  flushSculptActions,
  setSculptCompletionGate,
  useEditor,
} from '../core/store';
import type { Part, SculptureSettings } from '../core/types';
import { partMeshes } from '../xr/part-meshes';
import { SculptPath, type SculptSample as Sample } from '../core/sculpt-path';
import { boundsEntry } from './RefinePointer';
import { openingPreview } from './sculpt-opening-preview';

type Hit = Pick<SculptDab, 'point' | 'normal' | 'face' | 'opening'>;

const visible = (mesh: Mesh) => {
  for (let object = mesh.parent; object; object = object.parent) if (!object.visible) return false;
  return mesh.visible;
};

function pressure(sample: Sample, settings: SculptureSettings) {
  return sample.pointerType === 'pen' ? sample.pressure ** settings.pressureCurve : 1;
}

function footprint(s: SculptureSettings, sample: Sample) {
  const pen = sample.pointerType === 'pen';
  const tilt = s.tilt && pen && (sample.tiltX || sample.tiltY);
  const angle =
    (s.rotation + (s.twist && pen ? sample.twist : 0)) * (Math.PI / 180) +
    (tilt ? Math.atan2(-sample.tiltY, sample.tiltX) : 0);
  return angle;
}

function hitFrom(intersection: Intersection, mesh: Mesh): Hit | null {
  if (!intersection.face || intersection.faceIndex == null) return null;
  return {
    point: intersection.point,
    normal: intersection.face.normal
      .clone()
      .applyNormalMatrix(new Matrix3().getNormalMatrix(mesh.matrixWorld)),
    face: intersection.faceIndex,
  };
}

interface Stroke {
  id: number;
  target: Part;
  mask: Float32Array | null;
  epoch: number;
  revision: number;
  own: Mesh;
  draft: SculptMesh;
  settings: SculptureSettings;
  controls: { enabled: boolean } | null;
  controlsEnabled: boolean;
  brush: SculptDab['brush'];
  eraser: boolean;
  latest: Sample;
  path: SculptPath;
  released: boolean;
  work: Generator<void, boolean, void> | null;
  changed: boolean;
  first: Hit;
  grabPoint: Vector3;
  grabMirror: Hit | null;
  applied: Sample | null;
}

const sculptPreviews = new WeakMap<Mesh, BufferGeometry>();

export function restoreSculptPreview(mesh: Mesh) {
  const preview = sculptPreviews.get(mesh);
  if (preview) mesh.geometry = preview;
}

export function SculptPointer() {
  const get = useThree((s) => s.get);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    const { events, gl, scene } = get();
    const canvas = events.connected instanceof HTMLElement ? events.connected : gl.domElement;
    const ray = new Raycaster();
    ray.firstHitOnly = true;
    const ndc = new Vector2();
    const direction = new Vector3();
    const right = new Vector3();
    const cursorShape = new RingGeometry(0.975, 1, 56);
    const cursorPaint = new MeshBasicMaterial({
      color: '#ffd195',
      side: DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      depthWrite: false,
    });
    const cursors = [new Mesh(cursorShape, cursorPaint), new Mesh(cursorShape, cursorPaint)];
    const maskPaint = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      vertexShader: `
        attribute float sculptMask;
        varying float protection;
        void main() {
          protection = sculptMask;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying float protection;
        void main() { gl_FragColor = vec4(0.02, 0.05, 0.09, protection * 0.75); }
      `,
    });
    const overlay = new Mesh<BufferGeometry, ShaderMaterial>(undefined, maskPaint);
    const emptyOverlay = overlay.geometry;
    overlay.matrixAutoUpdate = false;
    overlay.frustumCulled = false;
    overlay.renderOrder = 1;
    overlay.visible = false;
    const mirrorMaterial = new MeshBasicMaterial({ side: DoubleSide });
    const mirrorMesh = new Mesh<BufferGeometry, MeshBasicMaterial>(undefined, mirrorMaterial);
    const emptyMirror = mirrorMesh.geometry;
    mirrorMesh.matrixAutoUpdate = false;
    let idleOverlay: BufferGeometry | null = null;
    let idleSource: BufferGeometry | null = null;
    let idleWeights: Float32Array | null = null;
    let stroke: Stroke | null = null;
    let disposed = false;
    let queuedPointer: {
      down: PointerEvent;
      partId: string;
      epoch: number;
      moves: PointerEvent[];
      up?: PointerEvent;
      cancelled: boolean;
    } | null = null;
    let warm: {
      source: BufferGeometry;
      mask: Float32Array | null;
      matrix: Matrix4;
      draft: SculptMesh;
    } | null = null;
    let warmTimer = 0;
    const discardWarm = () => {
      warm?.draft.geometry.dispose();
      warm = null;
    };
    const preparationTarget = () => {
      const state = useEditor.getState();
      const sculpt = state.sculpt;
      if (!sculpt || state.view.explode || stroke) return null;
      const own = partMeshes.get(sculpt.partId);
      const part = state.scene.parts.find((p) => p.id === sculpt.partId);
      if (!own || !part || part.locked || !visible(own)) return null;
      own.updateWorldMatrix(true, false);
      return { source: part.geometry, mask: sculpt.mask, matrix: own.matrixWorld };
    };
    const prepareDraft = () => {
      const target = preparationTarget();
      if (!target) return discardWarm();
      const { source, mask, matrix } = target;
      if (warm?.source === source && warm.mask === mask && warm.matrix.equals(matrix)) return;
      discardWarm();
      const draft = new SculptMesh(source, matrix, mask ?? undefined);
      draft.prepare();
      warm = { source, mask, matrix: matrix.clone(), draft };
    };
    const prepare = () => {
      if (warmTimer || stroke) return;
      warmTimer = window.setTimeout(() => {
        warmTimer = 0;
        if (stroke) return;
        prepareDraft();
        const settings = useEditor.getState().sculpt?.settings;
        if (settings?.brush === 'heal' && settings.fillOpenings) {
          warm?.draft.prepareOpenings();
          if (hover) schedule();
        }
      }, 60);
    };
    let frame = 0;
    let hover: Sample | null = null;
    let suppressClick = false;
    let clickTimer = 0;
    const openings: ReturnType<typeof openingPreview>[] = [];
    const hideCursor = () => {
      cursors.forEach((cursor) => (cursor.visible = false));
      openings.forEach((preview) => preview.show());
    };
    hideCursor();
    scene.add(...cursors, overlay);

    const setRay = (sample: Sample) => {
      const rect = canvas.getBoundingClientRect();
      ndc.set(
        ((sample.clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((sample.clientY - rect.top) / rect.height) * 2,
      );
      ray.setFromCamera(ndc, get().camera);
    };
    const intersect = (mesh: Mesh): Intersection[] => {
      if (stroke?.own !== mesh) return ray.intersectObject(mesh, false);
      const hits: Intersection[] = [];
      stroke.draft.raycast(ray, mesh, hits);
      return hits;
    };
    const pick = (
      sample: Sample,
      own: Mesh,
      exactOcclusion = false,
      source?: BufferGeometry,
    ): Hit | null => {
      setRay(sample);
      let hit: Intersection | undefined;
      if (source) {
        // The view can still hold the previous render's mesh immediately after a commit.
        const displayed = own.geometry;
        const hits: Intersection[] = [];
        own.geometry = source;
        try {
          acceleratedRaycast.call(own, ray, hits);
          hit = hits.reduce<Intersection | undefined>(
            (nearest, current) =>
              !nearest || current.distance < nearest.distance ? current : nearest,
            undefined,
          );
        } finally {
          own.geometry = displayed;
        }
      } else hit = intersect(own)[0];
      if (!visible(own)) return null;
      let result = hit ? hitFrom(hit, own) : null;
      let distance = hit?.distance ?? Infinity;
      const settings = stroke?.settings ?? useEditor.getState().sculpt?.settings;
      if (
        settings?.brush === 'heal' &&
        settings.fillOpenings &&
        !sample.shiftKey &&
        !stroke?.eraser &&
        !('button' in sample && sample.button === 5)
      ) {
        if (!stroke && exactOcclusion) prepareDraft();
        const draft =
          stroke?.draft ??
          (warm?.source === (source ?? own.geometry) && warm.matrix.equals(own.matrixWorld)
            ? warm.draft
            : null);
        const opening = draft?.pickOpening(ray);
        if (opening && opening.point.distanceTo(ray.ray.origin) < distance) {
          result = opening;
          distance = opening.point.distanceTo(ray.ray.origin);
        } else if (result && draft) {
          const radius =
            settings.radius *
            (settings.pressureRadius && (stroke || exactOcclusion)
              ? Math.max(0.08, pressure(sample, settings))
              : 1);
          result.opening = draft.rimOpening(result, radius);
        }
      }
      if (!result) return null;
      for (const mesh of partMeshes.values()) {
        if (mesh === own || !visible(mesh)) continue;
        const geometry = mesh.geometry;
        if (geometry.boundsTree || triangleCount(geometry) <= workerIndexTriangles) {
          const other = intersect(mesh)[0];
          if (other && other.distance <= distance) return null;
          continue;
        }
        const entry = boundsEntry(ray.ray, mesh);
        if (entry === null || entry > distance) continue;
        // Exact fallback is reserved for stroke samples near a mesh whose index is unavailable.
        if (!exactOcclusion) return null;
        const hits: Intersection[] = [];
        ray.far = distance;
        try {
          Mesh.prototype.raycast.call(mesh, ray, hits);
        } finally {
          ray.far = Infinity;
        }
        if (hits.length) return null;
      }
      return result;
    };
    const mirror = (hit: Hit, own: Mesh, radius: number): Hit | null => {
      const inverse = new Matrix4().copy(own.matrixWorld).invert();
      const local = hit.point.clone().applyMatrix4(inverse);
      if (Math.abs(local.x) < 1e-7) return null;
      local.x = -local.x;
      const point = local.applyMatrix4(own.matrixWorld);
      const direction = hit.normal
        .clone()
        .applyNormalMatrix(new Matrix3().getNormalMatrix(inverse));
      direction.x = -direction.x;
      direction.applyNormalMatrix(new Matrix3().getNormalMatrix(own.matrixWorld));
      const range = radius * 0.2;
      mirrorMesh.geometry = own.geometry;
      if (!stroke) {
        const part = useEditor.getState().scene.parts.find((p) => partMeshes.get(p.id) === own);
        if (part) mirrorMesh.geometry = part.geometry;
      }
      mirrorMesh.matrixWorld.copy(own.matrixWorld);
      ray.set(point.clone().addScaledVector(direction, range), direction.clone().negate());
      ray.far = range * 2;
      const hits: Intersection[] = [];
      ray.firstHitOnly = false;
      if (stroke) stroke.draft.raycast(ray, mirrorMesh, hits);
      else if (
        mirrorMesh.geometry.boundsTree ||
        (mirrorMesh.geometry.index?.count ?? mirrorMesh.geometry.getAttribute('position').count) <
          150_000
      )
        acceleratedRaycast.call(mirrorMesh, ray, hits);
      const draft = stroke?.draft ?? warm?.draft;
      const twin = hit.opening ? draft?.pickOpening(ray) : null;
      ray.firstHitOnly = true;
      ray.far = Infinity;
      const closest = hits.reduce<Intersection | undefined>(
        (best, entry) =>
          !best || entry.point.distanceToSquared(point) < best.point.distanceToSquared(point)
            ? entry
            : best,
        undefined,
      );
      if (
        twin &&
        (!closest || twin.point.distanceToSquared(point) < closest.point.distanceToSquared(point))
      )
        return twin;
      const result = closest ? hitFrom(closest, own) : null;
      if (result && hit.opening) {
        result.opening = draft?.rimOpening(result, radius);
        if (!result.opening) return null;
      }
      return result;
    };
    const tangentAt = (hit: Hit, angle: number) => {
      get().camera.matrixWorld.extractBasis(right, new Vector3(), new Vector3());
      const tangent = right.clone().addScaledVector(hit.normal, -right.dot(hit.normal));
      if (tangent.lengthSq() < 1e-8)
        tangent.crossVectors(
          hit.normal,
          Math.abs(hit.normal.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0),
        );
      return tangent.normalize().applyAxisAngle(hit.normal, angle);
    };
    const reflect = (vector: Vector3, own: Mesh) => {
      const local = vector
        .clone()
        .applyMatrix3(new Matrix3().setFromMatrix4(own.matrixWorld.clone().invert()));
      local.x = -local.x;
      return local.applyMatrix3(new Matrix3().setFromMatrix4(own.matrixWorld));
    };
    const reflectedTangent = (tangent: Vector3, hit: Hit, own: Mesh) => {
      const reflected = reflect(tangent, own);
      reflected.addScaledVector(hit.normal, -reflected.dot(hit.normal));
      return reflected.lengthSq() > 1e-8 ? reflected.normalize() : tangentAt(hit, 0);
    };
    const show = (
      i: number,
      hit: Hit | null,
      radius: number,
      aspect: number,
      tangent?: Vector3,
    ) => {
      const cursor = cursors[i];
      cursor.visible = !!hit && !!tangent && radius > 0;
      if (!hit || !tangent) return;
      cursor.position.copy(hit.point).addScaledVector(hit.normal, radius * 0.006);
      cursor.quaternion.setFromRotationMatrix(
        new Matrix4().makeBasis(
          tangent,
          new Vector3().crossVectors(hit.normal, tangent),
          hit.normal,
        ),
      );
      cursor.scale.set(radius, radius * aspect, radius);
    };
    const showOpening = (i: number, opening?: Hit['opening']) => {
      if (opening && !openings[i]) {
        openings[i] = openingPreview();
        scene.add(openings[i].group);
      }
      openings[i]?.show(opening);
    };
    const displayMask = () => {
      const state = useEditor.getState();
      const sculpt = state.sculpt;
      const own = sculpt && partMeshes.get(sculpt.partId);
      overlay.visible = false;
      if (
        !sculpt ||
        !own ||
        !sculpt.settings.maskVisible ||
        (!sculpt.mask && stroke?.brush !== 'mask') ||
        !visible(own)
      )
        return;
      const source = state.scene.parts.find((part) => part.id === sculpt.partId)?.geometry;
      if (!source) return;
      if (stroke?.draft.geometry.hasAttribute('sculptMask'))
        overlay.geometry = stroke.draft.geometry;
      else if (sculpt.mask) {
        if (idleSource !== source || idleWeights !== sculpt.mask || !idleOverlay) {
          idleOverlay?.dispose();
          idleSource = source;
          idleWeights = sculpt.mask;
          idleOverlay = new BufferGeometry();
          idleOverlay.setAttribute('position', source.getAttribute('position'));
          idleOverlay.setIndex(source.index);
          idleOverlay.setAttribute('sculptMask', new BufferAttribute(sculpt.mask, 1));
        }
        overlay.geometry = idleOverlay;
      } else return;
      overlay.matrix.copy(own.matrixWorld);
      overlay.matrixWorldNeedsUpdate = true;
      overlay.visible = true;
    };
    const refresh = () => {
      if (stroke?.work) return;
      const state = useEditor.getState();
      const sculpt = state.sculpt;
      const own = sculpt && partMeshes.get(sculpt.partId);
      if (
        !hover ||
        !sculpt ||
        !own ||
        state.navigationMode ||
        state.temporaryOrbit ||
        state.view.explode
      ) {
        hideCursor();
      } else {
        const settings = stroke?.settings ?? sculpt.settings;
        const radius =
          settings.radius *
          (settings.pressureRadius && stroke ? Math.max(0.08, pressure(hover, settings)) : 1);
        const hit = pick(hover, own);
        const aspect = settings.brush === 'draw' ? settings.aspect : 1;
        const angle = footprint(settings, hover);
        const tangent = hit ? tangentAt(hit, angle) : undefined;
        const twin = hit && settings.symmetry ? mirror(hit, own, radius) : null;
        show(0, hit, radius, aspect, tangent);
        showOpening(0, hit?.opening);
        showOpening(1, twin?.opening === hit?.opening ? undefined : twin?.opening);
        show(
          1,
          twin,
          radius,
          aspect,
          twin && tangent ? reflectedTangent(tangent, twin, own) : undefined,
        );
      }
      displayMask();
      invalidate();
    };
    const detach = (accept: boolean) => {
      const active = stroke;
      if (!active) return;
      stroke = null;
      if (active.controls) active.controls.enabled = active.controlsEnabled;
      if (!active.released && canvas.hasPointerCapture(active.id))
        canvas.releasePointerCapture(active.id);
      sculptPreviews.delete(active.own);
      if (active.own.geometry === active.draft.geometry) {
        const part = useEditor.getState().scene.parts.find(({ id }) => id === active.target.id);
        active.own.geometry = part?.geometry ?? active.target.geometry;
      }
      overlay.visible = false;
      if (overlay.geometry === active.draft.geometry) overlay.geometry = emptyOverlay;
      let refused = !accept && active.released;
      if (accept && active.changed) {
        const geometry = active.draft.finish();
        const grew =
          geometry &&
          geometry.getAttribute('position').count !==
            active.target.geometry.getAttribute('position').count;
        const mask =
          active.brush === 'mask' || (grew && active.mask) ? active.draft.getMask() : active.mask;
        const { id: partId, geometry: source, position, quaternion, scale } = active.target;
        if (
          !useEditor.getState().commitSculpt({
            partId,
            source,
            epoch: active.epoch,
            revision: active.revision,
            position,
            quaternion,
            scale,
            geometry,
            mask: mask?.some((value) => value > 0) ? mask : null,
          })
        ) {
          geometry?.dispose();
          refused = true;
        }
      }
      if (accept && !active.changed && active.draft.healingIssue) {
        const messages = {
          coverage: 'Cover the whole opening in one stroke or increase Radius.',
          mask: 'Clear the mask from the rim to fill this opening.',
          obstructed: 'Another surface crosses this opening.',
          radius: 'Adjust Radius to include intact surface on both sides.',
          limit:
            'Filling this opening would exceed the Sculpt triangle limit. Try a decimated copy.',
        };
        useEditor.getState().notify(messages[active.draft.healingIssue], 'info');
      } else if (accept && active.draft.detailLimited)
        useEditor.getState().reportSculptDetailLimit();
      active.work?.return(false);
      active.draft.geometry.dispose();
      if (refused) {
        cancelQueuedSculptActions('history');
        // A shared update can interrupt this stroke from inside the store's subscribers.
        queueMicrotask(flushSculptActions);
      } else flushSculptActions();
      prepare();
      refresh();
    };
    const apply = (active: Stroke, sample: Sample) => {
      const s = active.settings;
      const brush =
        sample.shiftKey && !active.eraser && active.brush !== 'mask' ? 'smooth' : active.brush;
      const hit = brush === 'grab' ? active.first : pick(sample, active.own, true);
      if (!hit) return;
      const p = pressure(sample, s);
      const strength = s.strength * (s.pressureStrength ? p : 1);
      if (!(strength > 0)) return;
      const radius = s.radius * (s.pressureRadius ? Math.max(0.08, p) : 1);
      let angle = footprint(s, sample);
      if ((brush === 'crease' || brush === 'ridge') && active.applied) {
        const dx = sample.clientX - active.applied.clientX;
        const dy = active.applied.clientY - sample.clientY;
        if (dx || dy) angle = Math.atan2(dy, dx);
      }
      active.applied = sample;
      const tangent = tangentAt(hit, angle);
      const twin =
        brush === 'grab' ? active.grabMirror : s.symmetry ? mirror(hit, active.own, radius) : null;
      let grab: Vector3 | undefined;
      let mirroredGrab: Vector3 | undefined;
      if (active.brush === 'grab') {
        setRay(sample);
        get().camera.getWorldDirection(direction);
        const projection = active.first.point.clone().sub(ray.ray.origin).dot(direction);
        const point = ray.ray.at(projection / ray.ray.direction.dot(direction), new Vector3());
        grab = point.clone().sub(active.grabPoint);
        active.grabPoint.copy(point);
        if (twin) mirroredGrab = reflect(grab, active.own);
      }
      active.work = active.draft.dabWork({
        ...hit,
        radius,
        strength,
        detail: s.detail,
        minEdge: s.minEdge,
        brush,
        falloff: s.falloff,
        inverted: active.eraser || sample.altKey,
        pinch: s.pinch,
        fillOpenings: s.fillOpenings,
        softenMask: brush === 'mask' && sample.shiftKey,
        grab,
        tangent,
        aspect: brush === 'draw' ? s.aspect : 1,
        mirror: twin
          ? { ...twin, tangent: reflectedTangent(tangent, twin, active.own), grab: mirroredGrab }
          : undefined,
      });
    };
    const drain = (active: Stroke, until: number) => {
      do {
        if (active.work) {
          const result = active.work.next();
          if (result.done) {
            active.changed ||= result.value;
            active.work = null;
          }
        } else {
          const sample = active.path.next();
          if (!sample) break;
          apply(active, sample);
        }
      } while ((active.work || active.path.pending) && performance.now() < until);
      if (active.released && !active.work && !active.path.pending) detach(true);
    };
    let pending = false;
    const schedule = (motion = false) => {
      pending = true;
      if (frame) return;
      // Let short pen moves reach the next draw. Spend half of the usual
      // slice now and reserve the other half for unfinished work or a
      // burst of further events. Only refresh after a complete dab.
      const active = motion && stroke && !stroke.work && !stroke.released ? stroke : null;
      const budget = active ? 3 : 6;
      if (active) {
        drain(active, performance.now() + budget);
        if (!active.work && !active.path.pending) {
          pending = false;
          refresh();
        }
      }
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!pending) return;
        pending = false;
        if (stroke) drain(stroke, performance.now() + budget);
        if (stroke && (stroke.work || stroke.path.pending)) schedule();
        refresh();
      });
    };
    const capture = (event: PointerEvent) => {
      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        /* The pointer may have ended before the queued press is replayed. */
      }
    };
    const down = (event: PointerEvent, ended = false, replayed = false) => {
      // A captured press cancels native focus transfer. Commit any pending
      // radius edit and give Undo back to the viewport before reading settings.
      if (!replayed && document.activeElement?.closest('.sculpt-controls'))
        canvas.closest<HTMLElement>('.viewport')?.focus({ preventScroll: true });
      const state = useEditor.getState();
      const sculpt = state.sculpt;
      if (stroke && !stroke.released) {
        event.stopImmediatePropagation();
        return;
      }
      if (
        !sculpt ||
        sculpt.pending ||
        !event.isPrimary ||
        (event.button !== 0 && !(event.pointerType === 'pen' && event.button === 5)) ||
        event.pointerType === 'touch' ||
        state.navigationMode ||
        state.temporaryOrbit ||
        state.pivotPicking ||
        state.view.explode ||
        state.freeTransform ||
        event.ctrlKey ||
        event.metaKey
      )
        return;
      if (queuedPointer && !replayed) return;
      const gesture = {
        down: event,
        partId: sculpt.partId,
        epoch: state.sceneEpoch,
        moves: [],
        cancelled: false,
      };
      if (afterReleasedSculpt(() => replay(gesture))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        queuedPointer = gesture;
        capture(event);
        return;
      }
      const target = state.scene.parts.find((part) => part.id === sculpt.partId);
      const own = target && partMeshes.get(target.id);
      if (!target || !own || target.locked || !visible(own)) return;
      const hit = pick(event, own, true, target.geometry);
      if (!hit) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!ended) capture(event);
      const controls = get().controls as { enabled: boolean } | null;
      const settings = sculpt.settings;
      const camera = get().camera;
      const projected = hit.point.clone().project(camera);
      const radial = tangentAt(hit, 0)
        .multiplyScalar(settings.radius)
        .add(hit.point)
        .project(camera);
      const rect = canvas.getBoundingClientRect();
      const radiusPixels =
        Math.hypot((radial.x - projected.x) * rect.width, (radial.y - projected.y) * rect.height) /
        2;
      const cached =
        warm?.source === target.geometry &&
        warm.mask === sculpt.mask &&
        warm.matrix.equals(own.matrixWorld)
          ? warm.draft
          : null;
      if (cached) warm = null;
      else discardWarm();
      const draft =
        cached ?? new SculptMesh(target.geometry, own.matrixWorld, sculpt.mask ?? undefined);
      const eraser = event.button === 5;
      const brush = settings.brush === 'mask' ? 'mask' : eraser ? 'draw' : settings.brush;
      stroke = {
        id: event.pointerId,
        target,
        mask: sculpt.mask,
        epoch: state.sceneEpoch,
        revision: sculpt.revision,
        own,
        draft,
        controls,
        controlsEnabled: controls?.enabled ?? false,
        settings,
        brush,
        eraser,
        first: hit,
        grabPoint: hit.point.clone(),
        grabMirror:
          brush === 'grab' && settings.symmetry ? mirror(hit, own, settings.radius) : null,
        applied: null,
        latest: event,
        path: new SculptPath(
          event,
          (a, b) => {
            const scale = settings.pressureRadius
              ? Math.max(0.08, Math.min(pressure(a, settings), pressure(b, settings)))
              : 1;
            const footprint = settings.brush === 'draw' ? settings.aspect : 1;
            return Math.max(0.025, radiusPixels * footprint * settings.spacing * scale);
          },
          settings.stabilization,
        ),
        changed: false,
        released: false,
        work: null,
      };
      if (controls) controls.enabled = false;
      sculptPreviews.set(own, draft.geometry);
      own.geometry = draft.geometry;
      hover = event;
      schedule();
    };
    const move = (event: PointerEvent, replayed = false) => {
      if (!replayed && queuedPointer?.down.pointerId === event.pointerId) {
        queuedPointer.moves.push(event);
        event.stopImmediatePropagation();
        return;
      }
      if (stroke) {
        if (event.pointerId !== stroke.id) return;
        event.stopImmediatePropagation();
        if (stroke.released) return;
        const events = event.getCoalescedEvents?.() ?? [];
        stroke.latest = events.at(-1) ?? event;
        for (const sample of events.length ? events : [event]) stroke.path.push(sample);
      } else if (!canvas.contains(event.target as Node) || event.pointerType === 'touch') return;
      hover = event;
      schedule(!replayed);
    };
    const release = (event: PointerEvent, replayed = false) => {
      if (!replayed && queuedPointer?.down.pointerId === event.pointerId) {
        queuedPointer.up = event;
        queuedPointer = null;
        event.stopImmediatePropagation();
        return;
      }
      if (!stroke || stroke.released || event.pointerId !== stroke.id) return;
      event.stopImmediatePropagation();
      const { pressure, pointerType, tiltX, tiltY, twist } = stroke.latest;
      stroke.path.push(
        {
          clientX: event.clientX,
          clientY: event.clientY,
          pressure,
          pointerType,
          tiltX,
          tiltY,
          twist,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
        },
        true,
      );
      suppressClick = true;
      window.clearTimeout(clickTimer);
      clickTimer = window.setTimeout(() => (suppressClick = false), 300);
      const active = stroke;
      active.released = true;
      drain(active, performance.now() + 6);
      if (stroke) schedule();
    };
    const replay = (gesture: NonNullable<typeof queuedPointer>) => {
      if (queuedPointer === gesture) queuedPointer = null;
      const state = useEditor.getState();
      if (
        disposed ||
        gesture.cancelled ||
        state.sceneEpoch !== gesture.epoch ||
        state.sculpt?.partId !== gesture.partId
      )
        return;
      down(gesture.down, !!gesture.up, true);
      for (const event of gesture.moves) move(event, true);
      if (gesture.up) release(gesture.up, true);
    };
    const cancel = (event: PointerEvent) => {
      if (queuedPointer?.down.pointerId === event.pointerId) {
        queuedPointer.cancelled = true;
        queuedPointer = null;
      }
      if (stroke?.id === event.pointerId && !stroke.released) detach(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || (!stroke && !queuedPointer)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (queuedPointer) cancel(queuedPointer.down);
      if (stroke && !stroke.released) detach(false);
    };
    const blur = () => {
      hover = null;
      if (queuedPointer) {
        queuedPointer.cancelled = true;
        queuedPointer = null;
      }
      if (!stroke?.released) detach(false);
      refresh();
    };
    const leave = () => {
      if (!stroke) {
        hover = null;
        schedule();
      }
    };
    const click = (event: MouseEvent) => {
      if (!suppressClick) return;
      suppressClick = false;
      event.stopImmediatePropagation();
    };
    const unsubscribe = useEditor.subscribe((state) => {
      if (
        stroke &&
        (state.sculpt?.partId !== stroke.target.id ||
          state.sculpt.revision !== stroke.revision ||
          state.sceneEpoch !== stroke.epoch ||
          state.navigationMode ||
          state.temporaryOrbit ||
          state.view.explode ||
          state.scene.parts.find((part) => part.id === stroke?.target.id) !== stroke.target)
      )
        detach(false);
      prepare();
      schedule();
    });
    prepare();
    setSculptCompletionGate(() => !!stroke?.released);
    canvas.addEventListener('pointerdown', down, true);
    canvas.addEventListener('lostpointercapture', cancel);
    canvas.addEventListener('pointerleave', leave);
    canvas.addEventListener('click', click, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', blur);
    return () => {
      disposed = true;
      unsubscribe();
      setSculptCompletionGate(null);
      canvas.removeEventListener('pointerdown', down, true);
      canvas.removeEventListener('lostpointercapture', cancel);
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('click', click, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', blur);
      cancelAnimationFrame(frame);
      window.clearTimeout(clickTimer);
      hover = null;
      detach(false);
      window.clearTimeout(warmTimer);
      discardWarm();
      clearSculptIncidence();
      scene.remove(...cursors, overlay);
      openings.forEach((preview) => preview.dispose());
      cursorShape.dispose();
      cursorPaint.dispose();
      idleOverlay?.dispose();
      emptyOverlay.dispose();
      emptyMirror.dispose();
      maskPaint.dispose();
      mirrorMaterial.dispose();
    };
  }, [get, invalidate]);
  return null;
}
