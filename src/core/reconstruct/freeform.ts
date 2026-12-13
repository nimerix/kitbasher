import type { Forms } from './forms';
import { supportGuides } from './guides';
import type { Profiles } from './profiles';
import { along, dot, ease, neighbourhood, rings, type Field, type Scan } from './scan';

/** On a smooth patch the measured principal curvatures predict the
 * change of normal across each edge. Check that prediction on the raw
 * samples. A large disagreement is common at a corner or a folded seam. */
function continuity(
  { mesh: { position: p }, step: h, topology: { neighbourStart: start, neighbours: nb } }: Scan,
  { ns, k1, k2, across, tangent }: Field,
  v: number,
) {
  const curvature = Math.abs(k1[v]) * h,
    count = start[v + 1] - start[v];
  if (!count || curvature >= 0.395) return 0;
  const i = v * 3;
  let error = 0;
  for (let k = start[v]; k < start[v + 1]; k++) {
    const j = nb[k] * 3,
      c = dot(ns, i, ns, j);
    const x = along(p, j, p, i, across, i),
      y = along(p, j, p, i, tangent, i);
    const dx = dot(ns, j, across, i) - k1[v] * x * c,
      dy = dot(ns, j, tangent, i) - k2[v] * y * c;
    error += Math.min(0.32, dx * dx + dy * dy);
  }
  return ease((0.15 - Math.sqrt(error / count)) / 0.1) * ease((0.395 - curvature) / 0.115);
}

/** A ridge across a gentle undulation can have the same local turning
 * angle as a fillet. Look past the flanks used for the intersection.
 * On a rolling surface the normals start pointing the same way again. */
function rollsBack(
  { mesh: { position: p }, step: h }: Scan,
  { ns, k1, across, tangent }: Field,
  patch: Uint32Array,
  v: number,
  angle: number,
) {
  const i = 3 * v;
  let left = 0,
    right = 0,
    ls = 0,
    rs = 0,
    lc = 0,
    rc = 0;
  for (const u of patch) {
    const j = 3 * u;
    const x = along(p, j, p, i, across, i) / h,
      y = along(p, j, p, i, tangent, i) / h;
    if (Math.abs(y) > 2.6 || Math.abs(x) < 6) continue;
    const w = ease((Math.abs(x) - 6) / 1.9);
    const c = dot(ns, i, ns, j),
      s = Math.sign(k1[v]) * dot(across, i, ns, j);
    if (x < 0) {
      left += w;
      ls += w * s;
      lc += w * c;
    } else {
      right += w;
      rs += w * s;
      rc += w * c;
    }
  }
  if (Math.min(left, right) < 0.6) return false;
  const change = Math.atan2(rs, rc) - Math.atan2(ls, lc);
  return angle < 0.6 || change < 0.57 * angle;
}

/** Diffuse a signal on the surface, reusing scratch across fields. */
function blur(
  { topology: { neighbourStart: start, neighbours: nb }, check }: Scan,
  scratch: Float32Array,
  values: Float32Array,
  steps: number,
) {
  let a = values,
    b = scratch;
  for (let t = 0; t < steps; t++) {
    if ((t & 7) === 0) check();
    for (let v = 0; v < a.length; v++) {
      let sum = 0;
      for (let j = start[v]; j < start[v + 1]; j++) sum += a[nb[j]];
      b[v] = a[v] * 0.2 + (0.8 * sum) / Math.max(1, start[v + 1] - start[v]);
    }
    [a, b] = [b, a];
  }
  if (a !== values) values.set(a);
}

/** In broad, unconstrained areas, test for a continuous change of
 * curvature before fairing. Return a correction for the low frequencies
 * that fairing removes. Keep the fitted boundaries and their walls. */
export function freeform(
  scan: Scan,
  field: Field,
  { pin, angle }: Profiles,
  forms: Forms,
  reserved: Set<number>,
) {
  const {
    mesh: { position: p, weldedCount: n },
    step: h,
  } = scan;
  const sharp: number[] = [];
  // A shallow partial fit on one flank doesn't rule out an adjacent
  // rounded groove. Protect the fit itself without excluding the groove.
  const wraps = (v: number) => forms.forms[forms.assigned[v]].alignment < 0.94;
  for (let v = 0; v < n; v++)
    if (
      reserved.has(v) ||
      (forms.weight[v] > 0.5 && wraps(v)) ||
      (pin[v] > 0.52 && angle[v] > 1.64) ||
      Math.abs(field.k1[v]) * h > 0.41
    )
      sharp.push(v);
  const distance = rings(scan, sharp, 16);
  if (!distance.some((d) => d > 9)) {
    supportGuides(scan, field, pin, reserved);
    return;
  }
  const nearby = neighbourhood(scan);
  const smooth = new Float32Array(n),
    roll = new Float32Array(n),
    scratch = new Float32Array(n);
  for (let v = 0; v < n; v++) {
    if (distance[v] < 9) continue;
    smooth[v] = continuity(scan, field, v);
    // A rounded bead can produce a strong trace but no stable line of
    // intersection. Include its measured angle even if the fit fell short.
    if (angle[v] <= 0.32 || angle[v] > 1.57 || Math.abs(field.k1[v]) * h > 0.354) continue;
    if (rollsBack(scan, field, nearby(v, 10.8 * h), v, angle[v])) roll[v] = 1;
  }
  // Require agreement along a stretch. One field counts curve samples
  // while the other covers a whole patch.
  const support = roll.slice();
  blur(scan, scratch, support, 32);
  blur(scan, scratch, smooth, 44);
  const release = new Uint8Array(n);
  for (let v = 0; v < n; v++) {
    const rolling = support[v] > 0.037 && smooth[v] > 0.57;
    // A short bridge can lack a measured angle of its own. Release those
    // links too when the whole surrounding patch is consistently smooth.
    // On a rounded cable the turn is spread over most of the section
    // between the two measured flanks, even at its steepest point.
    const broad = angle[v] > 4.75 * Math.abs(field.k1[v]) * h;
    const gentle = smooth[v] > 0.94 && (roll[v] || angle[v] < 0.67 || broad);
    if (distance[v] >= 10 && forms.weight[v] < 0.4 && (rolling || gentle)) release[v] = 1;
  }
  supportGuides(scan, field, pin, reserved, release);
  const fixed: number[] = [];
  for (let v = 0; v < n; v++) {
    if (reserved.has(v) || pin[v] > 0.27 || (forms.weight[v] > 0.24 && wraps(v))) fixed.push(v);
  }
  const depth = rings(scan, fixed, 6);
  return (result: Scan, detail: number) => {
    if (!detail) return;
    // Compare the energy of the smoothed displacement with the smoothed
    // energy of the displacement at the same scale. Noise and isolated
    // steps lose much more than a broad bend. Exclude tangential motion.
    const q = result.mesh.position,
      energy = new Float32Array(n);
    const broad = roll;
    for (let v = 0; v < n; v++) {
      broad[v] = along(p, 3 * v, q, 3 * v, field.ns, 3 * v) / h;
      energy[v] = broad[v] ** 2;
    }
    blur(scan, scratch, broad, 6);
    for (let v = 0; v < n; v++) broad[v] **= 2;
    blur(scan, scratch, broad, 12);
    blur(scan, scratch, energy, 18);
    const weight = energy;
    for (let v = 0; v < n; v++) {
      const ratio = broad[v] / (energy[v] + 0.00012);
      const slow = ease((smooth[v] - 0.86) / 0.11) * ease((ratio - 0.34) / 0.18);
      const wave = ease((support[v] - 0.017) / 0.023) * ease((smooth[v] - 0.52) / 0.18);
      weight[v] = Math.max(slow, wave);
    }
    blur(scan, scratch, weight, 7);
    for (let v = 0; v < n; v++) {
      const gain =
        detail *
        weight[v] *
        (1 - forms.weight[v]) *
        ease((depth[v] - 0.5) / 5.5) *
        ease((distance[v] - 9) / 7);
      if (gain < 0.01) continue;
      for (let i = 3 * v; i < 3 * v + 3; i++) q[i] += gain * (p[i] - q[i]);
    }
  };
}
