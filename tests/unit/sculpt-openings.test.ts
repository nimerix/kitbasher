import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Raycaster,
  Triangle,
  Vector3,
  type Intersection,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { describe, expect, it } from 'vitest';
import { MeshBVH } from 'three-mesh-bvh';
import { hasClosedEdges, weldedPositionIndex } from '../../src/core/mesh-topology';
import { sculptFaceLimit, SculptMesh, type SculptDab } from '../../src/core/sculpt-mesh';
import { openingGuard } from '../../src/core/sculpt-openings';
import { openBlock } from '../helpers/sculpt-heal';

function expectSolid(geometry: BufferGeometry) {
  const { indices, vertices } = weldedPositionIndex(geometry, 'exact');
  expect(hasClosedEdges(indices, vertices)).toBe(true);
  const edges = new Set<number>();
  for (let i = 0; i < indices.length; i++) {
    const a = indices[i],
      b = indices[i % 3 === 2 ? i - 2 : i + 1];
    expect(a).not.toBe(b);
    expect(edges.has(a * vertices + b)).toBe(false);
    edges.add(a * vertices + b);
  }
}

const ray = (x = 0, y = 0) => new Raycaster(new Vector3(x, y, 5), new Vector3(0, 0, -1));
const settings = {
  brush: 'heal',
  strength: 1,
  falloff: 'soft',
  detail: 0.5,
  minEdge: 0.04,
  radius: 1,
} as const;
function dab(draft: SculptMesh, caster = ray(), patch: Partial<SculptDab> = {}) {
  const hit = draft.pickOpening(caster);
  expect(hit).toBeTruthy();
  return draft.dab({ ...settings, ...hit!, ...patch });
}

describe('Spot heal openings', () => {
  it('raises the floor of a blind pocket without collapsing its vertical walls', () => {
    const pocket = new BoxGeometry(1, 1, 0.5, 2, 2, 1).translate(0, 0, 0.75);
    const index = pocket.index!.array;
    const p = pocket.getAttribute('position');
    const inside: number[] = [];
    for (let i = 0; i < index.length; i += 3) {
      const a = index[i],
        b = index[i + 1],
        c = index[i + 2];
      if (p.getZ(a) === 1 && p.getZ(b) === 1 && p.getZ(c) === 1) continue;
      inside.push(a, c, b);
    }
    pocket.setIndex(inside);
    pocket.computeVertexNormals();
    const source = mergeGeometries([openBlock(), pocket]);
    expectSolid(source);
    const draft = new SculptMesh(source, new Matrix4());
    const caster = ray(0.02, 0.02);
    expect(draft.pickOpening(caster)).toBeNull();
    const hit = caster.intersectObject(new Mesh(source))[0];
    expect(hit.point.z).toBeCloseTo(0.5);
    expect(
      draft.dab({
        ...settings,
        radius: 1.6,
        point: hit.point,
        normal: hit.face!.normal,
        face: hit.faceIndex!,
      }),
    ).toBe(true);
    const result = draft.finish()!;
    expectSolid(result);
    const mesh = new Mesh(result);
    for (const x of [-0.49, 0, 0.49]) {
      expect(ray(x).intersectObject(mesh)[0].point.z).toBeGreaterThan(0.995);
    }
  });

  it.each([true, false])(
    'closes an opening through its empty center and updates picking (indexed %s)',
    (indexed) => {
      const source = indexed ? openBlock() : openBlock().toNonIndexed();
      const original = source.getAttribute('position').array.slice();
      source.boundsTree = new MeshBVH(source, { indirect: true });
      const draft = new SculptMesh(source, new Matrix4());
      expect(dab(draft)).toBe(true);
      expect(draft.pickOpening(ray())).toBeNull();
      const mesh = new Mesh(draft.geometry, new MeshBasicMaterial());
      const hits: Intersection[] = [];
      draft.raycast(ray(), mesh, hits);
      expect(hits[0].point.z).toBeCloseTo(1);
      expect(hits[0].face!.normal.z).toBeCloseTo(1);
      const result = draft.finish()!;
      expectSolid(result);
      expect(result.getAttribute('position').array).toEqual(original);
      expect(source.getAttribute('position').array).toEqual(original);
      expect(result.index!.count).toBe((source.index?.count ?? original.length / 3) + 6 * 3);
      const after = new SculptMesh(result, new Matrix4());
      expect(after.pickOpening(ray())).toBeNull();
      const hit = hits[0];
      expect(
        after.dab({
          ...settings,
          point: hit.point,
          normal: hit.face!.normal,
          face: hit.faceIndex!,
          brush: 'draw',
        }),
      ).toBe(true);
      expectSolid(after.finish()!);
    },
  );

  it('closes a concave gap from a visible point on its rim', () => {
    const source = openBlock((x, y) => Math.abs(x) < 0.5 && Math.abs(y) < 0.5 && (x < 0 || y < 0));
    const draft = new SculptMesh(source, new Matrix4());
    const hit = ray(0.1, 0.1).intersectObject(new Mesh(source))[0];
    expect(
      draft.dab({ ...settings, point: hit.point, normal: hit.face!.normal, face: hit.faceIndex! }),
    ).toBe(true);
    expectSolid(draft.finish()!);
  });

  it('keeps collinear rim vertices when the part is rotated', () => {
    const source = openBlock((x, y) => Math.hypot(x, y) < 1.3);
    const draft = new SculptMesh(source, new Matrix4().makeRotationZ(Math.PI / 4));
    expect(dab(draft, ray(), { radius: 1.8 })).toBe(true);
    expectSolid(draft.finish()!);
  });

  it('distinguishes contact at a curved rim from a surface crossing the gap', () => {
    const source = openBlock((x, y) => Math.hypot(x, y) < 0.8).scale(1, 1, 0.5);
    const p = source.getAttribute('position');
    for (let i = 0; i < p.count; i++)
      p.setZ(i, p.getZ(i) - 0.05 * (p.getX(i) ** 2 + p.getY(i) ** 2));
    source.computeVertexNormals();
    const draft = new SculptMesh(source, new Matrix4());
    expect(dab(draft, ray(), { radius: 1.8 })).toBe(true);
    expectSolid(draft.finish()!);
  });

  it.each([-1, 1])('continues the curvature through an opening (sign %i)', (sign) => {
    const block = openBlock();
    const source = sign > 0 ? block : block.toNonIndexed();
    const positions = source.getAttribute('position');
    for (let i = 0; i < positions.count; i++) {
      const height = 0.2 * (positions.getX(i) ** 2 + positions.getY(i) ** 2);
      positions.setZ(i, positions.getZ(i) + sign * height);
    }
    source.computeVertexNormals();
    source.boundsTree = new MeshBVH(source, { indirect: true });
    const draft = new SculptMesh(source, new Matrix4().makeScale(sign, 1, 1));
    const before = draft.pickOpening(ray())!;
    expect(Math.abs(before.point.z - 1)).toBeGreaterThan(0.04);
    expect(draft.dab({ ...settings, ...before })).toBe(true);
    const repaired = draft.finish()!;
    expectSolid(repaired);
    const result = repaired.getAttribute('position');
    expect(result.array.slice(0, positions.array.length)).toEqual(positions.array);
    expect(result.count).toBeGreaterThan(positions.count);
    expect(repaired.getAttribute('uv').count).toBe(result.count);
    expect(draft.getMask()).toHaveLength(result.count);
    const hit = ray().intersectObject(new Mesh(repaired))[0];
    expect(hit.point.z).toBeCloseTo(1, 2);
    expect(hit.face!.normal.z).toBeGreaterThan(0.95);
    const after = new SculptMesh(repaired, new Matrix4());
    expect(after.pickOpening(ray())).toBeNull();
    expect(
      after.dab({
        ...settings,
        brush: 'draw',
        point: hit.point,
        normal: hit.face!.normal,
        face: hit.faceIndex!,
      }),
    ).toBe(true);
    expectSolid(after.finish()!);
  });

  it('does not target a neighboring gap just because it fits inside the brush', () => {
    const source = openBlock();
    const draft = new SculptMesh(source, new Matrix4());
    const surface = (x: number) => {
      const hit = ray(x).intersectObject(new Mesh(source))[0];
      return { point: hit.point, normal: hit.face!.normal, face: hit.faceIndex! };
    };
    expect(draft.rimOpening(surface(0.51), 2)).toBe(draft.pickOpening(ray())!.opening);
    expect(draft.rimOpening(surface(1.2), 2)).toBeUndefined();
    draft.dab({ ...settings, ...surface(1.2), radius: 2 });
    expect(draft.pickOpening(ray())).toBeTruthy();
    const openFace = openBlock(() => true);
    const side = new Raycaster(new Vector3(5, 0, 0.99), new Vector3(-1, 0, 0)).intersectObject(
      new Mesh(openFace),
    )[0];
    const missingTop = new SculptMesh(openFace, new Matrix4());
    expect(
      missingTop.rimOpening(
        {
          point: side.point,
          normal: side.face!.normal,
          face: side.faceIndex!,
        },
        5,
      ),
    ).toBeUndefined();
  });

  it('honors size, strength, protection and the fill switch', () => {
    const source = openBlock();
    const draft = new SculptMesh(source, new Matrix4());
    expect(dab(draft, ray(), { radius: 0.6 })).toBe(false);
    expect(dab(draft, ray(), { strength: 0 })).toBe(false);
    expect(dab(draft, ray(), { fillOpenings: false })).toBe(false);
    expect(draft.finish()).toBeNull();
    const mask = new Float32Array(source.getAttribute('position').count);
    const masked = new SculptMesh(source, new Matrix4(), mask.fill(1));
    expect(dab(masked)).toBe(false);
    expect(masked.finish()).toBeNull();
  });

  it('reports when the patch would exceed the Sculpt triangle limit', () => {
    const side = Math.ceil(Math.sqrt(sculptFaceLimit / 2)) + 1;
    const sheet = new PlaneGeometry(side, side, side, side);
    // Remove just the two triangles of the center cell.
    const start = Math.floor(side / 2) * (side + 1) * 6;
    const index = sheet.index!.array;
    index.copyWithin(start, start + 6);
    sheet.setIndex(new BufferAttribute(index.subarray(0, -6), 1));
    const draft = new SculptMesh(sheet, new Matrix4());
    expect(dab(draft, ray(0.25, -0.25), { radius: 1.5 })).toBe(false);
    expect(draft.healingIssue).toBe('limit');
    expect(draft.finish()).toBeNull();
  });

  it('avoids capping the outside edge of a sheet', () => {
    const source = new PlaneGeometry(2, 2, 4, 4);
    const draft = new SculptMesh(source, new Matrix4());
    expect(draft.pickOpening(ray())).toBeNull();
    expect(
      draft.dab({
        ...settings,
        point: new Vector3(),
        normal: new Vector3(0, 0, 1),
        face: 12,
        radius: 4,
      }),
    ).toBe(false);
    expect(draft.finish()).toBeNull();
  });

  it('preserves color and hard normals around a missing side and honors negative scale', () => {
    const source = openBlock(() => true);
    const pos = source.getAttribute('position');
    const colors = new BufferAttribute(new Uint8Array(pos.count * 3).fill(129), 3, true);
    source.setAttribute('color', colors);
    source.addGroup(0, source.index!.count, 1);
    const draft = new SculptMesh(source, new Matrix4().makeScale(-1, 1, 1));
    expect(dab(draft, ray(), { radius: 3 })).toBe(true);
    const output = draft.finish()!;
    expectSolid(output);
    const normal = output.getAttribute('normal');
    expect(normal.count).toBeGreaterThan(pos.count);
    expect(output.getAttribute('color').count).toBe(normal.count);
    expect(output.getAttribute('color').array.every((value) => value === 129)).toBe(true);
    for (let i = pos.count; i < normal.count; i++) expect(normal.getZ(i)).toBeCloseTo(1);
    expect(output.groups.reduce((n, g) => n + g.count, 0)).toBe(output.index!.count);
    expect(draft.getMask()).toHaveLength(normal.count);
  });
});

it('tracks a swept repair through the empty middle of a long split', () => {
  const source = openBlock((x, y) => Math.abs(x) < 1.5 && Math.abs(y) < 0.5);
  const draft = new SculptMesh(source, new Matrix4());
  for (let i = 0; i <= 10; i++) {
    const changed = dab(draft, ray(-1.25 + i * 0.25), { radius: 0.61 });
    if (i < 10) expect(changed).toBe(false);
    else expect(changed).toBe(true);
  }
  expectSolid(draft.finish()!);
});

it('keeps tracking coverage across a thin gap thirty times as long as it is wide', () => {
  const source = openBlock((x, y) => Math.abs(x) < 1.5 && Math.abs(y) < 0.5);
  const draft = new SculptMesh(source, new Matrix4().makeScale(10, 1, 1));
  for (let i = -149; i <= 149; i++) {
    if (dab(draft, ray(i / 10), { radius: 0.7 })) break;
  }
  expect(draft.pickOpening(ray())).toBeNull();
  expectSolid(draft.finish()!);
});

it('does not fill the uncovered center of a gap after painting just the ends', () => {
  const source = openBlock((x, y) => Math.abs(x) < 1.5 && Math.abs(y) < 0.5);
  const draft = new SculptMesh(source, new Matrix4());
  expect(dab(draft, ray(-1.25), { radius: 0.9 })).toBe(false);
  expect(dab(draft, ray(1.25), { radius: 0.9 })).toBe(false);
  expect(draft.finish()).toBeNull();
});

it('rejects a coplanar fold but allows adjacent triangles on a tilted patch', () => {
  const point = (x: number, y: number) => new Vector3(32 + x, 32 + y, 32 + x + y);
  const a = point(0, 0),
    b = point(4, 0),
    c = point(0, 4);
  const guard = openingGuard([a, b, c], [[0, 1, 2]]);
  expect(guard.intersects(new Triangle(a, c, point(1, 2)))).toBe(true);
  expect(guard.intersects(new Triangle(a, c, point(-1, 2)))).toBe(false);
});

it.each([
  { indexed: true, coplanar: false },
  { indexed: false, coplanar: false },
  { indexed: true, coplanar: true },
])(
  'refuses to seal through another sheet (indexed picking $indexed, coplanar $coplanar)',
  ({ indexed, coplanar }) => {
    const source = openBlock().toNonIndexed();
    const positions = source.getAttribute('position');
    const values = Float32Array.from([
      ...positions.array,
      0.2,
      0.1,
      coplanar ? 1 : 0.9,
      0.25,
      0.2,
      coplanar ? 1 : 1.1,
      0.4,
      0.1,
      coplanar ? 1 : 1.1,
    ]);
    const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(values, 3));
    if (indexed) geometry.boundsTree = new MeshBVH(geometry, { indirect: true });
    const draft = new SculptMesh(geometry, new Matrix4());
    expect(dab(draft)).toBe(false);
    expect(draft.healingIssue).toBe('obstructed');
    expect(draft.finish()).toBeNull();
  },
);

it('targets one opening at a time, and closes a symmetric pair without double application', () => {
  const source = openBlock((x, y) => Math.abs(Math.abs(x) - 1) < 0.5 && Math.abs(y) < 0.5);
  const draft = new SculptMesh(source, new Matrix4());
  const first = draft.pickOpening(ray(-1))!;
  expect(draft.dab({ ...settings, ...first, mirror: first })).toBe(true);
  expect(draft.pickOpening(ray(-1))).toBeNull();
  expect(draft.pickOpening(ray(1))).toBeTruthy();
  const half = draft.finish()!;
  const next = new SculptMesh(half, new Matrix4());
  expect(next.pickOpening(ray(-1))).toBeNull();
  expect(dab(next, ray(1))).toBe(true);
  expectSolid(next.finish()!);
  const both = new SculptMesh(source, new Matrix4());
  expect(dab(both, ray(-1), { mirror: both.pickOpening(ray(1))! })).toBe(true);
  expectSolid(both.finish()!);
});

function dentedPair() {
  const source = openBlock((x, y) => Math.abs(Math.abs(x) - 1) < 0.5 && Math.abs(y) < 0.5);
  const positions = source.getAttribute('position');
  for (let i = 0; i < positions.count; i++)
    if (positions.getX(i) === 0.5 && positions.getY(i) === 0 && positions.getZ(i) === 1)
      positions.setZ(i, 0.93);
  source.computeVertexNormals();
  const draft = new SculptMesh(source, new Matrix4());
  const stroke = { ...settings, radius: 0.61, minEdge: 0.5, strength: 0.5 };
  const dent = () => {
    const hit = ray(0.18).intersectObject(new Mesh(draft.geometry))[0];
    return { point: hit.point, normal: hit.face!.normal, face: hit.faceIndex! };
  };
  return { draft, stroke, dent };
}

it('keeps coverage on the untouched opening when a stroke repairs a dent on the other rim', () => {
  const { draft, stroke, dent } = dentedPair();
  const left = draft.pickOpening(ray(-1.25))!;
  const right = draft.pickOpening(ray(1.25))!;
  expect(draft.dab({ ...stroke, ...left, mirror: right })).toBe(false);
  const painted = left.opening.covered.map((triangle) => triangle.clone());
  expect(painted.length).toBeGreaterThan(0);
  expect(right.opening.covered.length).toBeGreaterThan(0);

  expect(draft.dab({ ...stroke, ...dent() })).toBe(true);
  const changed = draft.pickOpening(ray(1))!.opening;
  expect(changed.points).not.toEqual(right.opening.points);
  expect(changed.covered).toHaveLength(0);
  expect(draft.dab({ ...settings, ...right })).toBe(false);
  const unchanged = draft.pickOpening(ray(-1))!.opening;
  expect(unchanged.covered).toEqual(painted);

  const nextStroke = new SculptMesh(draft.finish()!, new Matrix4());
  const fresh = nextStroke.pickOpening(ray(-1))!.opening;
  expect(unchanged.rim).toEqual(fresh.rim);
  expect(unchanged.points).toEqual(fresh.points);
  expect(unchanged.triangles).toEqual(fresh.triangles);
  expect(fresh.covered).toHaveLength(0);
  expect(dab(nextStroke, ray(-1), stroke)).toBe(false);
  expect(dab(nextStroke, ray(-0.75), stroke)).toBe(false);
  expect(dab(draft, ray(-1), stroke)).toBe(false);
  expect(dab(draft, ray(-0.75), stroke)).toBe(true);
  expect(draft.dab({ ...stroke, ...dent() })).toBe(true);
  expect(draft.pickOpening(ray(-1))).toBeNull();
  expect(draft.dab({ ...settings, ...left })).toBe(false);
  expect(draft.pickOpening(ray(1))).toBeTruthy();
});

it.each([true, false])(
  'keeps paint applied in the same dab as a surface repair (opening first %s)',
  (openingFirst) => {
    const { draft, stroke, dent } = dentedPair();
    const left = draft.pickOpening(ray(-1.25))!;
    const [hit, mirror] = openingFirst ? [left, dent()] : [dent(), left];
    expect(draft.dab({ ...stroke, ...hit, mirror })).toBe(true);
    expect(dab(draft, ray(-1), stroke)).toBe(false);
    expect(dab(draft, ray(-0.75), stroke)).toBe(true);
    expect(draft.pickOpening(ray(-1))).toBeNull();
  },
);

it('discards paint if an edited rim moves back before the next pick', () => {
  const source = openBlock();
  const draft = new SculptMesh(source, new Matrix4());
  const before = draft.pickOpening(ray())!.opening;
  expect(dab(draft, ray(-0.25), { radius: 0.61 })).toBe(false);
  expect(before.covered.length).toBeGreaterThan(0);
  const edge = ray(0.51, 0.51).intersectObject(new Mesh(source))[0];
  const draw: SculptDab = {
    ...settings,
    point: edge.point,
    normal: edge.face!.normal,
    face: edge.faceIndex!,
    brush: 'draw',
    falloff: 'hard',
    radius: 0.3125, // Move by exactly 1/16 in either direction.
    minEdge: 0.5,
  };
  expect(draft.dab(draw)).toBe(true);
  expect(draft.dab({ ...draw, inverted: true })).toBe(true);
  const after = draft.pickOpening(ray())!.opening;
  expect(after.rim).toEqual(before.rim);
  expect(after.points).toEqual(before.points);
  expect(after.covered).toHaveLength(0);
});

it('keeps a partially masked boundary open after a previous stroke split its rim', () => {
  const source = openBlock();
  const draft = new SculptMesh(source, new Matrix4());
  const before = draft.pickOpening(ray())!;
  expect(dab(draft, ray(-0.25), { radius: 0.61 })).toBe(false);
  expect(before.opening.covered.length).toBeGreaterThan(0);
  const edge = ray(0.51, 0).intersectObject(new Mesh(source))[0];
  expect(
    draft.dab({
      ...settings,
      point: edge.point,
      normal: edge.face!.normal,
      face: edge.faceIndex!,
      brush: 'mask',
      radius: 0.4,
      strength: 0.5,
    }),
  ).toBe(true);
  const split = draft.pickOpening(ray())!.opening;
  expect(split).not.toBe(before.opening);
  expect(split.rim.length).toBeGreaterThan(before.opening.rim.length);
  expect(split.covered).toHaveLength(0);
  const painted = draft.finish()!;
  const masked = new SculptMesh(painted, new Matrix4(), draft.getMask());
  expect(dab(masked)).toBe(false);
  expect(masked.healingIssue).toBe('mask');
  expect(masked.finish()).toBeNull();
  masked.clearMask();
  expect(dab(masked)).toBe(true);
  expectSolid(masked.finish()!);
});

// A full weld rebuild numbers fans in first-use order. Compare actual
// vertices and faces, including rim order, independently of weld IDs.
function rims(draft: SculptMesh) {
  return draft
    .prepareOpenings()
    .filter((hole) => !hole.closed)
    .map(({ rim, points, normal, triangles }) => ({
      edges: rim.map(({ face, vertex, normal }) => ({ face, vertex, normal })),
      points,
      normal,
      triangles,
    }));
}

function editRim(draft: SculptMesh, x: number, brush: 'mask' | 'draw' = 'mask') {
  const hit = ray(x, 0.07).intersectObject(new Mesh(draft.geometry))[0];
  return draft.dab({
    ...settings,
    point: hit.point,
    normal: hit.face!.normal,
    face: hit.faceIndex!,
    radius: 0.36,
    strength: brush === 'mask' ? 0.5 : 0.1,
    minEdge: brush === 'mask' ? 0.04 : 2,
    brush,
  });
}

it.each([true, false])(
  'matches rebuilt rims across splits, filling and deformation (indexed %s)',
  (indexed) => {
    const pair = openBlock((x, y) => Math.abs(Math.abs(x) - 1) < 0.5 && Math.abs(y) < 0.5, 16);
    const source = indexed ? pair : pair.toNonIndexed();
    const first = new SculptMesh(source, new Matrix4());
    const reflection = new Matrix4().makeScale(-1, 1, 1);
    const sibling = new SculptMesh(source, reflection);
    sibling.prepare();
    expect(rims(first).map((o) => o.edges.length)).toEqual([16, 16]);
    expect(editRim(first, -0.48)).toBe(true);
    const split = first.finish()!;
    const second = new SculptMesh(split, new Matrix4(), first.getMask());
    expect(rims(second)).toEqual(rims(first));
    expect(rims(second)).toEqual(rims(new SculptMesh(split.clone(), new Matrix4())));
    expect(rims(sibling)).toEqual(rims(new SculptMesh(source.clone(), reflection)));

    expect(editRim(second, 0.48)).toBe(true);
    expect(rims(second)).toHaveLength(2);
    expect(rims(second).every((o) => o.edges.length > 16)).toBe(true);
    expect(dab(second, ray(-1))).toBe(false);
    expect(second.healingIssue).toBe('mask');
    second.clearMask();
    expect(dab(second, ray(-1))).toBe(true);
    const filled = second.finish()!;
    const third = new SculptMesh(filled, new Matrix4());
    expect(rims(third)).toHaveLength(1);
    expect(rims(third)).toEqual(rims(new SculptMesh(filled.clone(), new Matrix4())));
    expect(editRim(third, 0.48, 'draw')).toBe(true);
    expect(rims(third)).toEqual(rims(new SculptMesh(third.finish()!.clone(), new Matrix4())));
    expect(third.pickOpening(ray(-1))).toBeNull();
  },
);

it('ignores subdivisions rolled back before the first gap pick', () => {
  const source = openBlock();
  const mask = new Float32Array(source.getAttribute('position').count).fill(1);
  const draft = new SculptMesh(source, new Matrix4(), mask);
  expect(editRim(draft, 0.51)).toBe(false);
  expect(draft.geometry.index!.array.length).toBeGreaterThan(source.index!.count);
  expect(draft.geometry.index!.count).toBe(source.index!.count);
  expect(rims(draft)).toEqual(rims(new SculptMesh(source.clone(), new Matrix4())));
  expect(draft.finish()).toBeNull();
});

it('keeps every other hole pickable on a perforated sheet after a fill', () => {
  const sheet = new PlaneGeometry(34, 34, 34, 34);
  const index = sheet.index!.array;
  const kept: number[] = [];
  for (let y = 0; y < 34; y++)
    for (let x = 0; x < 34; x++) {
      if (x % 2 && y % 2 && x < 33 && y < 33) continue;
      const start = 6 * (y * 34 + x);
      kept.push(...index.subarray(start, start + 6));
    }
  sheet.setIndex(kept);
  const draft = new SculptMesh(sheet, new Matrix4());
  expect(draft.prepareOpenings()).toHaveLength(256);
  expect(dab(draft, ray(-15.5, 15.5))).toBe(true);
  const next = new SculptMesh(draft.finish()!, new Matrix4());
  expect(next.prepareOpenings()).toHaveLength(255);
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 16; x++)
      expect(!!next.pickOpening(ray(2 * x - 15.5, 15.5 - 2 * y))).toBe(x !== 0 || y !== 0);
});
