/** Screen-space callouts deliberately know nothing about the model's bounds. */
export interface CalloutBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface CalloutOffset {
  x: number;
  y: number;
}

export interface CalloutItem extends CalloutOffset {
  id: string;
  width: number;
  height: number;
  radius: number;
}

export interface CalloutSettings {
  leader: number;
}

export interface PlacedCallout extends CalloutOffset {
  /** Intended local offset, before viewport clamping, for the next frame. */
  offset: CalloutOffset;
  /** A short, direct connector from the marker rim to the badge edge. */
  leader: [CalloutOffset, CalloutOffset] | null;
}

const margin = 8;
const gap = 5;
const clamp = (n: number, min: number, max: number) =>
  max < min ? (min + max) / 2 : Math.max(min, Math.min(max, n));
const bounds = (item: CalloutItem, p: CalloutOffset, padding = 0): CalloutBounds => ({
  left: p.x - item.width / 2 - padding,
  right: p.x + item.width / 2 + padding,
  top: p.y - item.height / 2 - padding,
  bottom: p.y + item.height / 2 + padding,
});
const disjoint = (a: CalloutBounds, b: CalloutBounds) =>
  a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom;
const overlap = (a: CalloutBounds, b: CalloutBounds) =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

export function clampCallout(
  item: CalloutItem,
  center: CalloutOffset,
  viewport: { width: number; height: number },
): CalloutOffset {
  return {
    x: clamp(center.x, margin + item.width / 2, viewport.width - margin - item.width / 2),
    y: clamp(center.y, margin + item.height / 2, viewport.height - margin - item.height / 2),
  };
}

export function calloutLeader(item: CalloutItem, center: CalloutOffset): PlacedCallout['leader'] {
  const dx = center.x - item.x,
    dy = center.y - item.y;
  const distance = Math.hypot(dx, dy);
  // Intersect the ray toward the point with the badge's rectangular edge.
  const t = Math.min(item.width / 2 / Math.abs(dx), item.height / 2 / Math.abs(dy));
  if (!Number.isFinite(t) || t >= 1 || distance * (1 - t) <= item.radius + 2) return null;
  return [
    {
      x: item.x + (dx * (item.radius + 1)) / distance,
      y: item.y + (dy * (item.radius + 1)) / distance,
    },
    { x: center.x - dx * t, y: center.y - dy * t },
  ];
}

function hitsBox(line: NonNullable<PlacedCallout['leader']>, box: CalloutBounds) {
  // Clip the segment to each slab without allocating coordinate tuples for
  // every pair of labels. A nearly parallel segment stays on its starting axis.
  const start = line[0],
    dx = line[1].x - start.x,
    dy = line[1].y - start.y;
  let enter = 0,
    leave = 1;
  if (Math.abs(dx) < 1e-8) {
    if (start.x < box.left || start.x > box.right) return false;
  } else {
    const a = (box.left - start.x) / dx,
      b = (box.right - start.x) / dx;
    enter = Math.max(enter, Math.min(a, b));
    leave = Math.min(leave, Math.max(a, b));
    if (enter > leave) return false;
  }
  if (Math.abs(dy) < 1e-8) return start.y >= box.top && start.y <= box.bottom;
  const a = (box.top - start.y) / dy,
    b = (box.bottom - start.y) / dy;
  return Math.max(enter, Math.min(a, b)) <= Math.min(leave, Math.max(a, b));
}

/**
 * Keep each label in a small neighborhood of its own point. Prior offsets are keyed
 * by identity, not screen order, and win unless a real obstruction needs resolving.
 * The local search is bounded even when no collision-free arrangement exists.
 */
export function layoutCallouts(
  items: CalloutItem[],
  settings: CalloutSettings,
  viewport: { width: number; height: number },
  previous: ReadonlyMap<string, CalloutOffset> = new Map(),
  obstacles: CalloutBounds[] = [],
): PlacedCallout[] {
  const reach = clamp(settings.leader, 16, 48);
  const markers = items.map(({ x, y, radius }) => {
    const r = radius + gap;
    return { left: x - r, right: x + r, top: y - r, bottom: y + r };
  });
  const directions = [
    [1, -1],
    [-1, -1],
    [1, 1],
    [-1, 1],
    [1, 0],
    [-1, 0],
    [0, -1],
    [0, 1],
  ];
  const candidates = items.map((item, index) => {
    const offsets: CalloutOffset[] = [];
    const prior = previous.get(item.id);
    if (prior) offsets.push(prior);
    for (const extra of [0, 16, 32])
      for (const [dx, dy] of directions) {
        const distance = item.radius + reach + extra;
        const diagonal = dx && dy ? Math.SQRT1_2 : 1;
        offsets.push({
          x: dx * (item.width / 2 + distance * diagonal),
          y: dy * (item.height / 2 + distance * diagonal),
        });
      }
    return offsets.map((offset, rank) => {
      const center = clampCallout(item, { x: item.x + offset.x, y: item.y + offset.y }, viewport);
      const leader = calloutLeader(item, center);
      const box = bounds(item, center);
      const padded = bounds(item, center, gap);
      // The connector lies between its marker and label. If two such regions
      // are disjoint, neither the labels nor their connectors can interfere.
      const marker = markers[index];
      const region = {
        left: Math.min(padded.left, marker.left),
        right: Math.max(padded.right, marker.right),
        top: Math.min(padded.top, marker.top),
        bottom: Math.max(padded.bottom, marker.bottom),
      };
      // A settings change cannot preserve an old, excessively long route.
      const length = leader ? Math.hypot(leader[1].x - leader[0].x, leader[1].y - leader[0].y) : 0;
      const movement = prior ? Math.hypot(offset.x - prior.x, offset.y - prior.y) : 0;
      let cost = length * 0.3 + rank * 0.15 + movement * 0.6;
      if (length > reach + 34) cost += 100000;
      if (!leader) cost += 10000;
      return { ...center, offset, leader, cost, box, padded, region, checked: false };
    });
  });
  const chosen = candidates.map((routes) => routes[0]);
  // Existing labels get first refusal; creation/reordering must not reshuffle neighbors.
  const order = items
    .map((_, i) => i)
    .sort(
      (a, b) =>
        Number(previous.has(items[b].id)) - Number(previous.has(items[a].id)) ||
        items[a].id.localeCompare(items[b].id),
    );
  const routed = items.map((item) => previous.has(item.id));
  const deadBand = 8;
  for (let pass = 0; pass < 2; pass++) {
    for (const index of order) {
      const score = (route: (typeof chosen)[number], bestCost: number) => {
        let cost = route.cost;
        // Every penalty is nonnegative. A route already inside the dead band
        // or worse cannot win, even before checking the remaining collisions.
        if (cost + deadBand >= bestCost) return cost;
        if (!route.checked) {
          // Markers and controls stay fixed for both passes. Other labels move.
          for (const obstacle of obstacles) {
            if (disjoint(route.region, obstacle)) continue;
            cost += overlap(route.padded, obstacle) * 100;
            if (route.leader && hitsBox(route.leader, obstacle)) cost += 30;
          }
          for (const marker of markers)
            if (!disjoint(route.box, marker)) cost += overlap(route.box, marker) * 30;
          route.cost = cost;
          route.checked = true;
        }
        for (let i = 0; i < chosen.length && cost + deadBand < bestCost; i++) {
          if (i === index || !routed[i]) continue;
          const other = chosen[i];
          if (disjoint(route.region, other.region)) continue;
          cost += overlap(route.padded, other.box) * 100;
          if (route.leader && hitsBox(route.leader, other.box)) cost += 40;
          if (other.leader && hitsBox(other.leader, route.box)) cost += 40;
        }
        return cost;
      };
      let best = chosen[index],
        bestCost = score(best, Infinity);
      for (const route of candidates[index]) {
        if (route === best) continue;
        const cost = score(route, bestCost);
        // A dead band prevents near-ties from changing direction as the camera moves.
        if (cost + deadBand < bestCost) {
          best = route;
          bestCost = cost;
        }
      }
      chosen[index] = best;
      routed[index] = true;
    }
  }
  return chosen.map(({ x, y, offset, leader }) => ({ x, y, offset, leader }));
}
