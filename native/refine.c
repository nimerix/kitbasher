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
