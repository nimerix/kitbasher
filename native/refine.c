// Refine's curvature fit over a connected ring. The caller provides typed
// arrays in a private WebAssembly memory. All offsets into them are 32-bit.
typedef unsigned int u32;

// Keep the same neighbour order, precision and order of operations as the
// JavaScript fallback. The compiler must not contract multiply and add.
void ring(u32 v, u32 mark, double limit,
          double ex, double ey, double ez, double fx, double fy, double fz,
          const double *position, const float *normal,
          const u32 *start, const u32 *neighbours,
          u32 *queue, u32 *stamp, double *out) {
    const double px = position[3*v], py = position[3*v+1], pz = position[3*v+2];
    const double nx = normal[3*v], ny = normal[3*v+1], nz = normal[3*v+2];
    double sxx = 0, sxy = 0, syy = 0, sxu = 0, syu = 0, sxw = 0, syw = 0;
    u32 tail = 1;
    queue[0] = v;
    stamp[v] = mark;
    for (u32 head = 0; head < tail; head++) {
        const u32 u = queue[head];
        for (u32 j = start[u]; j < start[u+1]; j++) {
            const u32 w = neighbours[j];
            if (stamp[w] == mark) continue;
            stamp[w] = mark;
            const double dx = position[3*w] - px;
            const double dy = position[3*w+1] - py;
            const double dz = position[3*w+2] - pz;
            if (dx*dx + dy*dy + dz*dz > limit) continue;
            queue[tail++] = w;
            const double x = dx*ex + dy*ey + dz*ez;
            const double y = dx*fx + dy*fy + dz*fz;
            const double mx = normal[3*w] - nx;
            const double my = normal[3*w+1] - ny;
            const double mz = normal[3*w+2] - nz;
            const double du = mx*ex + my*ey + mz*ez;
            const double dw = mx*fx + my*fy + mz*fz;
            sxx += x*x;
            sxy += x*y;
            syy += y*y;
            sxu += x*du;
            syu += y*du;
            sxw += x*dw;
            syw += y*dw;
        }
    }
    out[0] = sxx;
    out[1] = sxy;
    out[2] = syy;
    out[3] = sxu;
    out[4] = syu;
    out[5] = sxw;
    out[6] = syw;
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
               const u32 *restrict neighbours, u32 *restrict queue, u32 *restrict stamp) {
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
        while (head < end) {
            const u32 u = queue[head++];
            for (u32 t = start[u]; t < start[u + 1]; t++) {
                const u32 v = neighbours[t], j = 3 * v;
                if (stamp[v] == mark)
                    continue;
                stamp[v] = mark;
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
