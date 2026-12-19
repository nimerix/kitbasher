// Refine's curvature fit over a connected ring. The caller provides typed
// arrays in a private WebAssembly memory. All offsets into them are 32-bit.
#include "distance-heap.h"

// Gather one breadth-first layer in encounter order. Most edges point to
// already visited vertices. Overwrite the same slot for those duplicates,
// including the spare slot after a completely filled queue. Each caller
// compacts the accepted candidates in place before expanding again.
// Layout 0 uses compact rows, 1 skips writes on regular grids, and 2
// checks packed rows. Inline the choice in the three repeated searches.
static inline __attribute__((always_inline))
u32 expand(u32 head, u32 end, u32 mark,
           const u32 *restrict start, const u32 *restrict neighbours,
           u32 *restrict queue, u32 *restrict stamp, u32 layout) {
    u32 candidates = end;
    if (layout == 1) {
        while (head < end) {
            const u32 u = queue[head++];
            // On a regular grid almost all rows have exactly six entries.
            const u32 base = start[u], to = start[u + 1];
            if (to == base + 6) {
#pragma clang loop unroll(full)
                for (u32 k = 0; k < 6; k++) {
                    const u32 v = neighbours[base + k];
                    if (stamp[v] != mark) {
                        queue[candidates++] = v;
                        stamp[v] = mark;
                    }
                }
            } else
                for (u32 t = base; t < to; t++) {
                    const u32 v = neighbours[t];
                    if (stamp[v] != mark) {
                        queue[candidates++] = v;
                        stamp[v] = mark;
                    }
                }
        }
        return candidates;
    }
    // First eight in two groups of four. A row has distinct neighbours
    // and any padding points back to u, which is already marked.
    if (layout == 2) {
        while (head < end) {
            const u32 u = queue[head++];
            for (u32 j = 0; j < 8; j += 4) {
                const u32 *row = neighbours + u * 8 + j;
                const u32 a = row[0], b = row[1], c = row[2], d = row[3];
                const u32 freshA = stamp[a] != mark, freshB = stamp[b] != mark;
                const u32 freshC = stamp[c] != mark, freshD = stamp[d] != mark;
                stamp[a] = stamp[b] = stamp[c] = stamp[d] = mark;
                queue[candidates] = a;
                queue[candidates + freshA] = b;
                queue[candidates + freshA + freshB] = c;
                queue[candidates + freshA + freshB + freshC] = d;
                candidates += freshA + freshB + freshC + freshD;
            }
            for (u32 j = start[u]; j < start[u + 1]; j++) {
                const u32 v = neighbours[j];
                queue[candidates] = v;
                candidates += stamp[v] != mark;
                stamp[v] = mark;
            }
        }
        return candidates;
    }
    while (head < end) {
        const u32 u = queue[head++];
        u32 t = start[u];
        const u32 to = start[u+1];
        for (; t + 1 < to; t += 2) {
            const u32 a = neighbours[t], b = neighbours[t+1];
            const u32 freshA = stamp[a] != mark;
            const u32 freshB = (stamp[b] != mark) & (a != b);
            stamp[a] = mark;
            stamp[b] = mark;
            queue[candidates] = a;
            candidates += freshA;
            queue[candidates] = b;
            candidates += freshB;
        }
        if (t < to) {
            const u32 v = neighbours[t];
            queue[candidates] = v;
            candidates += stamp[v] != mark;
            stamp[v] = mark;
        }
    }
    return candidates;
}

// Keep the same neighbour order, precision and order of operations as the
// JavaScript fallback. The compiler must not contract multiply and add.
void ring(u32 v, u32 mark, double limit,
          double ex, double ey, double ez, double fx, double fy, double fz,
          const double *position, const float *normal,
          const u32 *start, const u32 *neighbours,
          u32 *queue, u32 *stamp, double *out, u32 layout) {
    const double px = position[3*v], py = position[3*v+1], pz = position[3*v+2];
    const double nx = normal[3*v], ny = normal[3*v+1], nz = normal[3*v+2];
    typedef double pair __attribute__((ext_vector_type(2)));
    const pair vx = {ex, fx}, vy = {ey, fy}, vz = {ez, fz};
    pair xx = {0,0}, usum = {0,0}, wsum = {0,0};
    double syy = 0;
    u32 tail = 1;
    queue[0] = v;
    stamp[v] = mark;
    for (u32 head = 0; head < tail;) {
        const u32 end = tail;
        const u32 candidates = expand(head, end, mark, start, neighbours, queue, stamp, layout);
        head = end;
        for (u32 q = end; q < candidates; q++) {
            const u32 w = queue[q];
            const double dx = position[3*w] - px;
            const double dy = position[3*w+1] - py;
            const double dz = position[3*w+2] - pz;
            if (dx*dx + dy*dy + dz*dz > limit) continue;
            queue[tail++] = w;
            const pair xy = dx*vx + dy*vy + dz*vz;
            const double mx = normal[3*w] - nx;
            const double my = normal[3*w+1] - ny;
            const double mz = normal[3*w+2] - nz;
            const pair change = mx*vx + my*vy + mz*vz;
            xx += xy.x * xy;
            syy += xy.y * xy.y;
            usum += change.x * xy;
            wsum += change.y * xy;
        }
    }
    out[0] = xx.x;
    out[1] = xx.y;
    out[2] = syy;
    out[3] = usum.x;
    out[4] = usum.y;
    out[5] = wsum.x;
    out[6] = wsum.y;
}

// Visit the weighted neighbourhood of one smoothing anchor. The host clears
// distance entries back to the radius while reading the gathered vertices.
u32 gather(u32 v, double radius, u32 capacity, const u32 *start,
           const u32 *neighbours, const double *length, const unsigned char *barrier,
           u32 *queue, unsigned char *queued, double *distance, u32 *gathered) {
    u32 count = 1, head = 0, size = 1;
    distance[v] = 0;
    gathered[0] = queue[0] = v;
    queued[v] = 1;
    while (size) {
        const u32 w = queue[head];
        if (++head == capacity) head = 0;
        --size;
        queued[w] = 0;
        if (w != v && barrier[w]) continue;
        const double d = distance[w];
        for (u32 j = start[w]; j < start[w+1]; j++) {
            const u32 k = neighbours[j];
            const double next = d + length[j];
            if (next >= distance[k]) continue;
            if (distance[k] == radius) gathered[count++] = k;
            distance[k] = next;
            if (queued[k]) continue;
            u32 slot = head + size++;
            if (slot >= capacity) slot -= capacity;
            queue[slot] = k;
            queued[k] = 1;
        }
    }
    return count;
}

// Sharpen's connected search. Record a neighbour on first sight even if it
// falls outside the sphere. Count a wall in the average but never cross it.
static inline double min(double a, double b) {
    return __builtin_wasm_min_f64(a, b);
}
static inline double max(double a, double b) {
    return __builtin_wasm_max_f64(a, b);
}
static inline double clamp01(double a) {
    return a > 0 ? min(1, a) : 0;
}

double sharpen(u32 i, double radius2, u32 rings, double strength, double limit,
               const double *restrict p, const double *restrict normal, const u32 *restrict start,
               const u32 *restrict neighbours, u32 *restrict queue, u32 *restrict stamp, u32 layout) {
    const u32 k = 3 * i, mark = i + 1;
    const double x = p[k], y = p[k + 1], z = p[k + 2];
    const double nx = normal[k], ny = normal[k + 1], nz = normal[k + 2];
    double nearest = 1, bend = 0, step = 0, corner = 0, total = 0;
    double sx = 0, sy = 0, sz = 0, spread = 0;
    queue[0] = i;
    stamp[i] = mark;
    u32 head = 0, tail = 1;
    for (u32 r = 0; r < rings && head < tail; r++) {
        const u32 end = tail;
        const u32 candidates = expand(head, end, mark, start, neighbours, queue, stamp, layout);
        head = end;
        for (u32 q = end; q < candidates; q++) {
            const u32 v = queue[q], j = 3 * v;
            const double dx = p[j] - x, dy = p[j + 1] - y, dz = p[j + 2] - z;
            const double d2 = dx * dx + dy * dy + dz * dz;
            if (d2 >= radius2)
                continue;
            const double mx = normal[j], my = normal[j + 1], mz = normal[j + 2];
            const double dot = min(1, nx * mx + ny * my + nz * mz);
            if (!r)
                nearest = min(nearest, dot);
            const double w = 1 - d2 / radius2;
            total += w;
            if (dot <= 0.15)
                continue;
            queue[tail++] = v;
            const double here = -(nx * dx + ny * dy + nz * dz),
                         there = mx * dx + my * dy + mz * dz;
            bend += w * (1 - dot);
            // dot is capped at one, so this ratio is already at most one.
            step += w * max(0, (dot - 0.65) / 0.35) * (here - there) / 2;
            if (dot >= 0.965 || here * there <= 0)
                continue;
            const double turn = w * min(min(1, (0.965 - dot) / 0.1), (dot - 0.15) / 0.25);
            corner += turn * __builtin_copysign(1.0, here) *
                      min(__builtin_fabs(here), __builtin_fabs(there) / dot);
            sx += turn * (mx - dot * nx);
            sy += turn * (my - dot * ny);
            sz += turn * (mz - dot * nz);
            spread += turn * __builtin_sqrt(1 - dot * dot);
        }
    }
    if (!(total > 0 && bend > 0))
        return 0;
    const double balance =
        spread ? clamp01(1 - (sx * sx + sy * sy + sz * sz) / (spread * spread)) : 0;
    const double variation = bend / total;
    const double shallow = min(min(1, variation / 0.01), 0.045 / variation);
    const double height = (2.6 * balance * corner + 3.5 * shallow * step) / total;
    return strength * clamp01((nearest - 0.55) / 0.35) * max(-limit, min(limit, height));
}

typedef double v2 __attribute__((ext_vector_type(2)));
// Two parallel lanes for X and Y, with the same 24-byte stride as the
// caller's double-precision XYZ arrays. Preserve the sum order in each lane.
typedef struct __attribute__((packed, aligned(8))) {
    v2 xy;
    double z;
} Triplet;
_Static_assert(sizeof(Triplet) == 24, "XYZ stride");

// See normalPairs in refine-filter.ts. Record the incoming list in the space
// that will hold pair weights. Each earlier neighbour then has a direct link
// when we visit it in reverse. Return -1 if a reused table is too small.
int pairs(u32 n, u32 capacity, const u32 *restrict row, const u32 *restrict faces,
          const u32 *restrict corner, u32 *restrict start, u32 *restrict ids, u32 *restrict first,
          u32 *restrict incoming, u32 *restrict stamp) {
    u32 *prior = stamp + n, *lookup = stamp + 2 * n;
    for (u32 i = 0; i < n; i++)
        stamp[i] = prior[i] = ~0u;
    u32 count = 0, total = 0;
    start[0] = 0;
    for (u32 f = 0; f < n; f++) {
        for (u32 j = prior[f]; j != ~0u; j = incoming[2 * j + 1])
            lookup[incoming[2 * j]] = j;
        first[f] = total;
        stamp[f] = f;
        for (u32 k = 3 * f; k < 3 * f + 3; k++) {
            const u32 v = corner[k];
            for (u32 i = row[v]; i < row[v + 1]; i++) {
                const u32 g = faces[i];
                if (stamp[g] == f) continue;
                stamp[g] = f;
                if (count >= capacity * 2) return -1;
                if (g > f) {
                    if (total >= capacity || total - first[f] >= 4096) return -1;
                    ids[count] = g;
                    incoming[2 * total] = f;
                    incoming[2 * total + 1] = prior[g];
                    prior[g] = total++;
                } else ids[count] = g | ((lookup[g] - first[g]) << 20);
                count++;
            }
        }
        start[f + 1] = count;
    }
    return total;
}

// The low 20 bits identify the neighbouring face. Reverse visits use the
// high 12 bits to recover its earlier weight without a second lookup table.
// Both bias and logWeights write before conditionally advancing the cursor.
// Only the first visit (g > f) consumes a slot. A later pair overwrites a
// reverse visit, or it lands in the spare double after the last pair.
void bias(u32 n, const u32 *start, const u32 *ids, const double *centre, double spatial, double *bias) {
    u32 cursor = 0;
    for (u32 f = 0; f < n; f++) {
        const double x = centre[3 * f], y = centre[3 * f + 1], z = centre[3 * f + 2];
        for (u32 i = start[f]; i < start[f + 1]; i++) {
            const u32 g = ids[i] & 0xfffff;
            const double dx = centre[3 * g] - x;
            const double dy = centre[3 * g + 1] - y;
            const double dz = centre[3 * g + 2] - z;
            bias[cursor] = -(dx * dx + dy * dy + dz * dz) * spatial;
            cursor += g > f;
        }
    }
}

u32 logWeights(u32 begin, u32 end, const u32 *restrict start, const u32 *restrict ids,
               const u32 *restrict first, const double *restrict bias, double *restrict values,
               double similar, const double *restrict current) {
    u32 cursor = first[begin];
    for (u32 f = begin; f < end; f++) {
        const double x = current[3 * f], y = current[3 * f + 1], z = current[3 * f + 2];
        for (u32 i = start[f]; i < start[f + 1]; i++) {
            const u32 g = ids[i] & 0xfffff;
            const double dx = current[3 * g] - x, dy = current[3 * g + 1] - y,
                         dz = current[3 * g + 2] - z;
            values[cursor] = bias[cursor] - (dx * dx + dy * dy + dz * dz) * similar;
            cursor += g > f;
        }
    }
    return cursor;
}

void bilateral(u32 begin, u32 n, const u32 *restrict start, const u32 *restrict ids,
               const u32 *restrict first, const double *restrict values, const double *restrict area,
               const Triplet *restrict current, Triplet *restrict next) {
    u32 cursor = first[begin];
    for (u32 f = begin; f < n; f++) {
        const Triplet p = current[f];
        v2 xy = area[f] * p.xy;
        double z = area[f] * p.z;
        for (u32 i = start[f]; i < start[f + 1]; i++) {
            const u32 id = ids[i], g = id & 0xfffff;
            const Triplet q = current[g];
            const u32 stored = first[g] + (id >> 20);
            const u32 fresh = g > f;
            const u32 slot = fresh ? cursor : stored;
            cursor += fresh;
            const double w = values[slot] * area[g];
            xy += w * q.xy;
            z += w * q.z;
        }
        const double length = __builtin_sqrt(xy.x * xy.x + xy.y * xy.y + z * z);
        const double scale = length > 0 ? 1 / length : 0;
        next[f] = (Triplet){xy * scale, z * scale};
    }
}

// Freeze the centroids once per pass. Updating positions in place is then
// independent of vertex order. The faces in each row remain in input order.
void fit(u32 n, u32 vertices, u32 rounds, Triplet *restrict p, const Triplet *restrict normal,
         const float *restrict weight, const u32 *restrict corners, const u32 *restrict start,
         const u32 *restrict faces, Triplet *restrict centre) {
    for (u32 r = 0; r < rounds; r++) {
        for (u32 f = 0; f < n; f++) {
            const Triplet a = p[corners[3 * f]], b = p[corners[3 * f + 1]], c = p[corners[3 * f + 2]];
            centre[f] = (Triplet){(a.xy + b.xy + c.xy) / 3.0, (a.z + b.z + c.z) / 3};
        }
        for (u32 v = 0; v < vertices; v++) {
            if (!weight[v]) continue;
            const u32 begin = start[v], end = start[v + 1];
            const Triplet current = p[v];
            v2 xy = {0, 0};
            double z = 0;
            for (u32 j = begin; j < end; j++) {
                const u32 k = faces[j];
                const Triplet m = normal[k], q = centre[k];
                const v2 d = m.xy * (q.xy - current.xy);
                const double depth = d.x + d.y + m.z * (q.z - current.z);
                xy += m.xy * depth;
                z += m.z * depth;
            }
            const double scale = 1.0 / (end - begin);
            p[v] = (Triplet){current.xy + xy * scale, current.z + z * scale};
        }
    }
}

// Normalize through the host to preserve Math.hypot's scaling and rounding.
__attribute__((import_module("env"), import_name("hypot"))) extern double host_hypot(double, double,
                                                                                     double);

// A complete incidence list visits all three corners of every face in
// triangle order. Scatter each cross product once in that same order.
void relax(u32 count, u32 corners, double sign, double *restrict p, const u32 *restrict index,
           const u32 *restrict start, const u32 *restrict neighbours, const float *restrict pin,
           const double *restrict gain, double *restrict sums, float *restrict normal) {
    for (u32 j = 0; j < 3 * count; j++)
        sums[j] = 0;
    for (u32 t = 0; t < corners; t += 3) {
        const u32 a = 3 * index[t], b = 3 * index[t + 1], c = 3 * index[t + 2];
        const double ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
        const double vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
        const double dx = sign * (uy * vz - uz * vy), dy = sign * (uz * vx - ux * vz),
                     dz = sign * (ux * vy - uy * vx);
        sums[a] += dx;
        sums[a + 1] += dy;
        sums[a + 2] += dz;
        sums[b] += dx;
        sums[b + 1] += dy;
        sums[b + 2] += dz;
        sums[c] += dx;
        sums[c + 1] += dy;
        sums[c + 2] += dz;
    }
    for (u32 i = 0; i < 3 * count; i += 3) {
        if (pin[i / 3] > 0.46) continue;
        const double x = sums[i], y = sums[i + 1], z = sums[i + 2], d = host_hypot(x, y, z);
        normal[i] = d > 0 ? x / d : 0;
        normal[i + 1] = d > 0 ? y / d : 0;
        normal[i + 2] = d > 0 ? z / d : 0;
    }
    // The area sums are dead once every normal is known. Reuse the first
    // third for scalar offsets, then update positions simultaneously.
    for (u32 v = 0; v < count; v++) {
        if (!gain[v]) continue;
        const u32 i = v * 3;
        const double nx = normal[i], ny = normal[i + 1], nz = normal[i + 2];
        const double x = p[i], y = p[i + 1], z = p[i + 2];
        double sum = 0, total = 0;
        for (u32 k = start[v]; k < start[v + 1]; k++) {
            const u32 u = neighbours[k], j = 3 * u;
            if (pin[u] > 0.46) continue;
            const double mx = normal[j], my = normal[j + 1], mz = normal[j + 2];
            const double cosine = nx * mx + ny * my + nz * mz;
            if (cosine <= 0.78) continue;
            const double t = (cosine - 0.78) / 0.215, w = t >= 1 ? 1 : t * t * (3 - 2 * t);
            const double dx = p[j] - x, dy = p[j + 1] - y, dz = p[j + 2] - z;
            const double here = dx * nx + dy * ny + dz * nz, there = dx * mx + dy * my + dz * mz;
            sum += w * (there + here) / (1 + cosine);
            total += w;
        }
        sums[v] = gain[v] * sum / max(3, total);
    }
    for (u32 v = 0; v < count; v++) {
        if (!gain[v]) continue;
        for (u32 i = 3 * v; i < 3 * v + 3; i++)
            p[i] += sums[v] * normal[i];
    }
}

// Grow a connected ball in breadth-first order. Rejected samples are
// marked too, so each row is read at most once and thin sheets stay separate.
u32 ball(u32 v, u32 mark, double r2, u32 limit,
         const double *p, const u32 *start, const u32 *neighbours,
         u32 *queue, u32 *stamp, u32 layout) {
    const double px = p[3*v], py = p[3*v+1], pz = p[3*v+2];
    u32 head = 0, tail = 1;
    queue[0] = v;
    stamp[v] = mark;
    while (head < tail && tail < limit) {
        const u32 end = tail;
        const u32 candidates = expand(head, end, mark, start, neighbours, queue, stamp, layout);
        head = end;
        for (u32 q = end; q < candidates && tail < limit; q++) {
            const u32 w = queue[q];
            const double dx = p[3*w]-px, dy = p[3*w+1]-py, dz = p[3*w+2]-pz;
            if (dx*dx + dy*dy + dz*dz <= r2) queue[tail++] = w;
        }
    }
    return tail;
}

// Rows begin with eight slots in vertex order, then a common stream
// holds the extra neighbours of the larger fans. The padding addresses
// the zero immediately after the signal. Keep double accumulation order.
void diffuse(u32 count, const u32 *restrict start, const u32 *restrict neighbours,
             const float *restrict from, float *restrict to, double keep, double spread) {
    u32 extra = 8 * count;
    for (u32 v = 0; v < count; v++) {
        const u32 degree = start[v + 1] - start[v];
        double sum = 0;
        for (u32 k = 0; k < 8; k++)
            sum += from[neighbours[8 * v + k]];
        for (u32 k = 8; k < degree; k++)
            sum += from[neighbours[extra++]];
        to[v] = keep * from[v] + spread * sum / (degree ? degree : 1);
    }
}

// Differential columns for two neighbouring parameter perturbations.
// SIMD works across columns, preserving the addition order over samples.
static inline v2 perturbed(const double *s, const double *p, u32 cylinder) {
    const v2 x = p[0] - (v2){s[0], s[7]};
    const v2 y = p[1] - (v2){s[1], s[8]};
    const v2 z = p[2] - (v2){s[2], s[9]};
    v2 r = {s[3], s[10]};
    v2 d = x * x + y * y + z * z;
    if (cylinder) {
        const v2 h = x * r + y * (v2){s[4], s[11]} + z * (v2){s[5], s[12]};
        d = __builtin_wasm_max_f64x2((v2){0, 0}, d - h * h);
        r = (v2){s[6], s[13]};
    }
    return __builtin_wasm_sqrt_f64x2(d) - r;
}

static inline double round_distance(const double *s, const double *p, u32 cylinder) {
    const double x = p[0] - s[0], y = p[1] - s[1], z = p[2] - s[2];
    double d = x * x + y * y + z * z;
    if (cylinder) {
        const double h = x * s[3] + y * s[4] + z * s[5];
        d = max(0, d - h * h);
    }
    return __builtin_sqrt(d) - s[cylinder ? 6 : 3];
}

// A cone state holds the apex, the oriented axis, and the cosine and
// sine of the opening angle. For points behind the apex, use the
// original host hypot, including its rescaling and rounding.
static inline double cone_distance(const double *s, const double *p) {
    const double x = p[0] - s[0], y = p[1] - s[1], z = p[2] - s[2];
    const double h = x * s[3] + y * s[4] + z * s[5];
    const double radius = __builtin_sqrt(max(0, x * x + y * y + z * z - h * h));
    const double side = radius * s[6] - h * s[7];
    if (h * s[6] + radius * s[7] >= 0)
        return side;
    return (side < 0 ? -1 : 1) * host_hypot(x, y, z);
}

static inline v2 cone_pair(const double *s, const double *p) {
    const v2 x = p[0] - (v2){s[0], s[8]}, y = p[1] - (v2){s[1], s[9]}, z = p[2] - (v2){s[2], s[10]};
    const v2 h = x * (v2){s[3], s[11]} + y * (v2){s[4], s[12]} + z * (v2){s[5], s[13]};
    const v2 radius = __builtin_wasm_sqrt_f64x2(
        __builtin_wasm_max_f64x2((v2){0, 0}, x * x + y * y + z * z - h * h));
    const v2 cos = {s[6], s[14]}, sin = {s[7], s[15]};
    const v2 along = h * cos + radius * sin;
    v2 side = radius * cos - h * sin;
    if (!(along.x >= 0))
        side.x = (side.x < 0 ? -1 : 1) * host_hypot(x.x, y.x, z.x);
    if (!(along.y >= 0))
        side.y = (side.y < 0 ? -1 : 1) * host_hypot(x.y, y.y, z.y);
    return side;
}

// Upper triangle of the six-column system, two columns at a time.
static void cone_equations(u32 count, double step, const double *restrict points,
                           const double *restrict s, const double *restrict w,
                           const double *restrict r, double *restrict m, double *restrict g) {
    v2 rows[6][3] = {0}, grad[3] = {0};
    for (u32 i = 0; i < count; i++) {
        const double *p = points + 3 * i;
        v2 d[3];
#pragma clang loop unroll(full)
        for (u32 col = 0; col < 3; col++) {
            d[col] = (cone_pair(s + 16 * col, p) - r[i]) / step;
        }
#pragma clang loop unroll(full)
        for (u32 row = 0; row < 3; row++) {
            const v2 weighted = w[i] * d[row];
            grad[row] += weighted * r[i];
#pragma clang loop unroll(full)
            for (u32 col = row; col < 3; col++) {
                rows[2 * row][col] += weighted.x * d[col];
                rows[2 * row + 1][col] += weighted.y * d[col];
            }
        }
    }
    for (u32 a = 0; a < 6; a++) {
        g[a] = -grad[a / 2][a % 2];
        for (u32 b = a; b < 6; b++) {
            m[6 * a + b] = m[6 * b + a] = rows[a][b / 2][b % 2];
        }
    }
}

double loss(u32 count, u32 size, const double *restrict points, const double *restrict state,
            const double *restrict weights, double *restrict out) {
    double value = 0;
    for (u32 i = 0; i < count; i++) {
        const double r = size == 6 ? cone_distance(state, points + 3 * i)
                                   : round_distance(state, points + 3 * i, size == 5);
        out[i] = r;
        value += weights[i] * r * r;
    }
    return value;
}

// Trial states start seven doubles apart for spheres and cylinders,
// eight apart for cones. Accumulate J'WJ and -J'Wr
// without storing a point-by-parameter array of partial derivatives.
void equations(u32 count, u32 size, double h, const double *restrict points,
               const double *restrict s, const double *restrict weights,
               const double *restrict residual, double *restrict m, double *restrict g) {
    if (size == 6) {
        cone_equations(count, h, points, s, weights, residual, m, g);
        return;
    }
    const u32 cylinder = size == 5;
    v2 gab = {0, 0}, gcd = {0, 0}, aa_ab = {0, 0}, ac_ad = {0, 0}, bc_bd = {0, 0}, cc_cd = {0, 0},
       ae_be = {0, 0}, ce_de = {0, 0};
    double bb = 0, dd = 0, ge = 0, ee = 0;
    for (u32 i = 0; i < count; i++) {
        const double *p = points + 3 * i;
        const double w = weights[i], r = residual[i];
        const v2 ab = (perturbed(s, p, cylinder) - r) / h,
                 cd = (perturbed(s + 14, p, cylinder) - r) / h;
        const v2 wab = w * ab, wcd = w * cd;
        gab += wab * r;
        gcd += wcd * r;
        aa_ab += wab.x * ab;
        ac_ad += wab.x * cd;
        bb += wab.y * ab.y;
        bc_bd += wab.y * cd;
        cc_cd += wcd.x * cd;
        dd += wcd.y * cd.y;
        if (cylinder) {
            const double e = (round_distance(s + 28, p, 1) - r) / h, we = w * e;
            ae_be += wab * e;
            ce_de += wcd * e;
            ee += we * e;
            ge += we * r;
        }
    }
    g[0] = -gab.x;
    g[1] = -gab.y;
    g[2] = -gcd.x;
    g[3] = -gcd.y;
    m[0] = aa_ab.x;
    m[1] = m[size] = aa_ab.y;
    m[2] = m[2 * size] = ac_ad.x;
    m[3] = m[3 * size] = ac_ad.y;
    m[size + 1] = bb;
    m[size + 2] = m[2 * size + 1] = bc_bd.x;
    m[size + 3] = m[3 * size + 1] = bc_bd.y;
    m[2 * size + 2] = cc_cd.x;
    m[2 * size + 3] = m[3 * size + 2] = cc_cd.y;
    m[3 * size + 3] = dd;
    if (cylinder) {
        m[4] = m[20] = ae_be.x;
        m[9] = m[21] = ae_be.y;
        m[14] = m[22] = ce_de.x;
        m[19] = m[23] = ce_de.y;
        m[24] = ee;
        g[4] = -ge;
    }
}

// Diffuse bend and its confidence on the same graph as the scalar fields.
// A zero share leaves this destination untouched, including isolated vertices.
void bendBlur(u32 count, const u32 *restrict start, const u32 *restrict neighbours,
              const v2 *restrict from, v2 *restrict to, const double *restrict share) {
    u32 extra = 8 * count;
    for (u32 v = 0; v < count; v++) {
        const u32 degree = start[v + 1] - start[v];
        const double mix = share[v];
        if (!mix) {
            if (degree > 8) extra += degree - 8;
            continue;
        }
        v2 sum = {0, 0};
        for (u32 k = 0; k < 8; k++)
            sum += from[neighbours[8 * v + k]];
        for (u32 k = 8; k < degree; k++)
            sum += from[neighbours[extra++]];
        to[v] = from[v] * 0.25 + mix * sum;
    }
}

static inline Triplet neighbours3(const Triplet *field, const u32 *row, const u32 *extra, u32 degree) {
    Triplet sum = {{0, 0}, 0};
    for (u32 k = 0; k < 8; k++) {
        const Triplet p = field[row[k]];
        sum.xy += p.xy;
        sum.z += p.z;
    }
    for (u32 k = 8; k < degree; k++) {
        const Triplet p = field[extra[k - 8]];
        sum.xy += p.xy;
        sum.z += p.z;
    }
    return sum;
}

// One Laplacian pass for the Taubin base. A partial selection has fixed
// vertices along its border. Its neighbours must still see those positions.
void laplace(u32 count, const u32 *restrict start, const u32 *restrict neighbours,
             const unsigned char *restrict fixed, const Triplet *restrict from, Triplet *restrict to,
             double factor) {
    const u32 *tail = neighbours + 8 * count;
    for (u32 v = 0; v < count; v++) {
        const u32 degree = start[v + 1] - start[v];
        const Triplet p = from[v];
        if (!degree || fixed[v]) to[v] = p;
        else {
            const Triplet sum = neighbours3(from, neighbours + 8 * v, tail, degree);
            const double inverse = 1.0 / degree;
            to[v] = (Triplet){p.xy + factor * (sum.xy * inverse - p.xy),
                              p.z + factor * (sum.z * inverse - p.z)};
        }
        if (degree > 8) tail += degree - 8;
    }
}

static inline Triplet adjust(Triplet a, Triplet d, Triplet sum, Triplet goal, double w, double gain,
                             double beta) {
    return (Triplet){(1 - w) * (a.xy + d.xy * gain - beta * sum.xy) + w * goal.xy,
                     (1 - w) * (a.z + d.z * gain - beta * sum.z) + w * goal.z};
}

// Extend displacements, then settle positions. The final smoothing phase
// also needs each neighbour's Laplacian, so it writes the field first.
void fair(u32 count, const u32 *restrict start, const u32 *restrict neighbours,
          const Triplet *restrict original, const Triplet *restrict goal, const float *restrict pin,
          const unsigned char *restrict near, const Triplet *restrict a, Triplet *restrict b,
          Triplet *restrict delta, u32 spread, u32 rolling) {
    if (spread)
        for (u32 v = 0; v < count; v++)
            delta[v] = (Triplet){a[v].xy - original[v].xy, a[v].z - original[v].z};
    const Triplet *field = spread ? delta : a;
    const u32 *tail = neighbours + 8 * count;
    const Triplet zero = {{0, 0}, 0};
    for (u32 v = 0; v < count; v++) {
        const u32 degree = start[v + 1] - start[v];
        Triplet lap = zero;
        if (degree && !(pin[v] > 0.45)) {
            const Triplet sum = neighbours3(field, neighbours + 8 * v, tail, degree);
            lap = (Triplet){sum.xy / (double)degree - a[v].xy + (spread ? original[v].xy : (v2){0, 0}),
                            sum.z / degree - a[v].z + (spread ? original[v].z : 0)};
        }
        if (degree > 8) tail += degree - 8;
        if (rolling) delta[v] = lap;
        else {
            const double gain = spread ? 0.65 : 0.45 * max(0.12, min(1, 1.5 - near[v] * 0.24));
            b[v] = adjust(a[v], lap, zero, goal[v], pin[v], gain, 0);
        }
    }
    if (!rolling) return;
    tail = neighbours + 8 * count;
    for (u32 v = 0; v < count; v++) {
        const u32 degree = start[v + 1] - start[v];
        const Triplet sum = neighbours3(delta, neighbours + 8 * v, tail, degree);
        if (degree > 8) tail += degree - 8;
        b[v] = adjust(a[v], delta[v], sum, goal[v], pin[v], 0.31, 0.31 / (degree ? degree : 1));
    }
}

// Match heightResidual in refine-fit.ts. Swap column pointers and project
// two independent columns at a time, keeping the sum order in each one.
static double heightResidual(double *restrict a, double *restrict z, u32 rows, double tolerance) {
    double *cols[7] = {a, a + rows, a + 2 * rows, a + 3 * rows, a + 4 * rows, a + 5 * rows, z};
    double first = 0;
    u32 rank = 0;
    for (u32 k = 0; k < 6; k++) {
        u32 pivot = k;
        double largest = -1;
        for (u32 c = k; c <= (k < 3 ? k : 5); c++) {
            const double *q = cols[c];
            double sum = 0;
            for (u32 r = k; r < rows; r++) sum += q[r] * q[r];
            if (sum > largest) {
                largest = sum;
                pivot = c;
            }
        }
        const double size = __builtin_sqrt(largest);
        if (!k) first = size;
        if (!(size > tolerance * first)) break;
        double *x = cols[pivot];
        cols[pivot] = cols[k];
        cols[k] = x;
        const double head = x[k];
        x[k] = head - (head > 0 ? -size : size);
        const double length = largest - head * head + x[k] * x[k];
        u32 c = k + 1;
        for (; c + 1 <= 6; c += 2) {
            double *restrict y = cols[c], *restrict w = cols[c + 1];
            double p = 0, q = 0;
            for (u32 r = k; r < rows; r++) {
                p += x[r] * y[r];
                q += x[r] * w[r];
            }
            const double f = (2 * p) / length, g = (2 * q) / length;
            for (u32 r = k; r < rows; r++) {
                y[r] -= f * x[r];
                w[r] -= g * x[r];
            }
        }
        for (; c <= 6; c++) {
            double *y = cols[c];
            double projection = 0;
            for (u32 r = k; r < rows; r++) projection += x[r] * y[r];
            const double f = (2 * projection) / length;
            for (u32 r = k; r < rows; r++) y[r] -= f * x[r];
        }
        rank = k + 1;
    }
    if (rank < 3 || rows <= rank) return __builtin_nan("");
    double squared = 0;
    for (u32 r = rank; r < rows; r++) squared += z[r] * z[r];
    return squared;
}

static void noise_normal(u32 v, double sign, const double *p, const u32 *index, const u32 *start,
                         const u32 *faces, float *normal) {
    double x = 0, y = 0, z = 0;
    for (u32 i = start[v]; i < start[v + 1]; i++) {
        const u32 t = 3 * faces[i];
        const u32 a = 3 * index[t], b = 3 * index[t + 1], c = 3 * index[t + 2];
        const double ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
        const double vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
        x += sign * (uy * vz - uz * vy);
        y += sign * (uz * vx - ux * vz);
        z += sign * (ux * vy - uy * vx);
    }
    const double d = host_hypot(x, y, z);
    normal[v * 3] = d > 0 ? x / d : 0;
    normal[v * 3 + 1] = d > 0 ? y / d : 0;
    normal[v * 3 + 2] = d > 0 ? z / d : 0;
}

// Gather samples, fit a quadric in the local normal frame, and keep
// exactly the finite residuals. The caller selects the lower median.
int noise(u32 n, u32 samples, u32 rings, double sign, double tolerance, const double *p,
          const u32 *index, const u32 *incident, const u32 *faces, const u32 *start,
          const u32 *neighbours, float *normal, unsigned char *known, u32 *queue, u32 *stamp,
          u32 capacity, double *design, double *residuals) {
    const double stride = (double)n / samples;
    u32 used = 0;
    for (u32 s = 0; s < samples; s++) {
        const u32 seed = (u32)(s * stride);
        queue[0] = seed;
        stamp[seed] = s + 1;
        u32 head = 0, count = 1;
        for (u32 r = 0; r < rings && head < count; r++) {
            const u32 end = count;
            count = expand(head, end, s + 1, start, neighbours, queue, stamp, 1);
            head = end;
        }
        if (count <= 3) continue;
        if (count > capacity) return -1;
        double nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0;
        for (u32 g = 0; g < count; g++) {
            const u32 v = queue[g], i = v * 3;
            if (!known[v]) {
                noise_normal(v, sign, p, index, incident, faces, normal);
                known[v] = 1;
            }
            nx += normal[i];
            ny += normal[i + 1];
            nz += normal[i + 2];
            cx += p[i];
            cy += p[i + 1];
            cz += p[i + 2];
        }
        double d = host_hypot(nx, ny, nz);
        if (d < 1e-9) continue;
        nx /= d;
        ny /= d;
        nz /= d;
        // Mirror perpendiculars() including zero terms to preserve signed zeros.
        const double hx = __builtin_fabs(nx) < .6 ? 1 : 0, hy = 1 - hx;
        double ux = ny * 0 - nz * hy, uy = nz * hx - nx * 0, uz = nx * hy - ny * hx;
        d = host_hypot(ux, uy, uz);
        ux /= d;
        uy /= d;
        uz /= d;
        const double wx = ny * uz - nz * uy, wy = nz * ux - nx * uz, wz = nx * uy - ny * ux;
        cx /= count;
        cy /= count;
        cz /= count;
        double spread = 0;
        for (u32 g = 0; g < count; g++) {
            const u32 i = queue[g] * 3;
            const double x = p[i] - cx, y = p[i + 1] - cy, z = p[i + 2] - cz;
            spread += x * x + y * y + z * z;
        }
        double scale = __builtin_sqrt(spread / count);
        if (!(scale > 0)) scale = 1;
        double *heights = design + 6 * count;
        for (u32 g = 0; g < count; g++) {
            const u32 i = queue[g] * 3;
            const double dx = p[i] - cx, dy = p[i + 1] - cy, dz = p[i + 2] - cz;
            const double x = (dx * ux + dy * uy + dz * uz) / scale;
            const double y = (dx * wx + dy * wy + dz * wz) / scale;
            design[g] = 1;
            design[count + g] = x;
            design[count * 2 + g] = y;
            design[count * 3 + g] = x * x;
            design[count * 4 + g] = x * y;
            design[count * 5 + g] = y * y;
            heights[g] = (dx * nx + dy * ny + dz * nz) / scale;
        }
        const double sq = heightResidual(design, heights, count, tolerance);
        if (__builtin_isfinite(sq)) residuals[used++] = __builtin_sqrt(sq / count) * scale;
    }
    return used;
}

// The nearest three distinct patches can share a distance. Keep the source
// vertex for each label so the fitted plane comes from the same side of a tie.
typedef struct { u32 vertex; int patch; } PatchSeed;
_Static_assert(sizeof(PatchSeed) == 8, "Expected an 8-byte patch seed");

static inline int hasPatch(const int *patch, int label) {
    return patch[0] == label || patch[1] == label || patch[2] == label;
}

u32 nearbyPatches(u32 n, double reach, const double *p, const u32 *triangleStart,
                  const u32 *faces, const u32 *start, const u32 *neighbours,
                  const int *label, u32 labels, int *patch, double *distance,
                  int *from, unsigned char *count, DistanceEntry *heap,
                  PatchSeed *seeds, u32 capacity) {
    u32 size = 0;
    for (u32 v = 0; v < n; v++)
        if (triangleStart[v] > triangleStart[v+1] || start[v] > start[v+1]) return 0;
    for (u32 v = 0; v < n; v++) {
        for (u32 i = triangleStart[v]; i < triangleStart[v+1]; i++) {
            if (faces[i] >= labels) return 0;
            const int l = label[faces[i]];
            if (l < 0) continue;
            u32 j = triangleStart[v];
            while (j < i && label[faces[j]] != l) j++;
            if (j < i) continue;
            if (size >= capacity) return 0;
            // All seeds start at zero so no insertion would swap them.
            seeds[size] = (PatchSeed){v, l};
            heap[size+1] = (DistanceEntry){.d = 0, .vertex = v, .node = size};
            size++;
        }
    }
    while (size) {
        const DistanceEntry item = heap[1];
        popDistance(heap, --size);
        const u32 v = item.vertex;
        const PatchSeed seed = seeds[item.node];
        if (count[v] == 3 || hasPatch(patch + v*3, seed.patch)) continue;
        const u32 slot = v*3 + count[v]++;
        distance[slot] = item.d;
        patch[slot] = seed.patch;
        from[slot] = seed.vertex;
        const double x = p[v*3], y = p[v*3+1], z = p[v*3+2];
        for (u32 i = start[v]; i < start[v+1]; i++) {
            const u32 w = neighbours[i];
            if (w >= n) return 0;
            if (count[w] == 3 || hasPatch(patch + w*3, seed.patch)) continue;
            const double next = item.d + host_hypot(p[w*3]-x, p[w*3+1]-y, p[w*3+2]-z);
            if (!(next <= reach)) continue;
            if (size >= capacity) return 0;
            pushDistance(heap, size++, (DistanceEntry){.d = next, .vertex = w, .node = item.node});
        }
    }
    return 1;
}
