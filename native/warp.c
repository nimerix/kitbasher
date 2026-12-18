// Warp's Jacobi-preconditioned conjugate gradient. Each column has its
// own step size but all three share the sparse row traversal. Preserve
// the order of both the products and the sums in warp-solve.ts.
typedef unsigned int u32;
// Compute x and y together. Align the pair to 8 bytes so the host's
// packed XYZ vectors still have a stride of 24, including odd rows.
typedef double Pair __attribute__((vector_size(16), aligned(8)));
typedef union { struct { double x,y,z; }; struct { Pair xy; double last; }; } Point;
_Static_assert(sizeof(Point) == 24, "Point must be packed");

static inline Point multiply(u32 count, const double *diagonal,
                             const u32 *start, const u32 *columns,
                             const double *values, const Point *p, Point *q) {
    Point dot = {0, 0, 0};
    for (u32 i = 0; i < count; i++) {
        const Point a = p[i];
        Point v;
        v.xy = diagonal[i]*a.xy;
        v.z = diagonal[i]*a.z;
        for (u32 e = start[i]; e < start[i+1]; e++) {
            const Point b = p[columns[e]];
            v.xy += values[e]*b.xy;
            v.z += values[e]*b.z;
        }
        q[i] = v;
        dot.xy += a.xy*v.xy;
        dot.z += a.z*v.z;
    }
    return dot;
}

void solve(u32 count, const double *diagonal, const double *inverse,
           const u32 *start, const u32 *columns, const double *values,
           const Point *rhs, Point *x, Point *r, Point *p, Point *q,
           u32 iterations, double tolerance) {
    multiply(count, diagonal, start, columns, values, x, q);
    Point rz = {0, 0, 0};
    double rr = 0, bb = 0;
    for (u32 i = 0; i < count; i++) {
        const Point b = rhs[i];
        const Point t = {b.x-q[i].x, b.y-q[i].y, b.z-q[i].z};
        const Point u = {t.x*inverse[i], t.y*inverse[i], t.z*inverse[i]};
        r[i] = t;
        p[i] = u;
        rz.x += t.x*u.x;
        rz.y += t.y*u.y;
        rz.z += t.z*u.z;
        rr += t.x*t.x + t.y*t.y + t.z*t.z;
        bb += b.x*b.x + b.y*b.y + b.z*b.z;
    }
    const double limit = tolerance*tolerance*bb;
    int on0 = 1, on1 = 1, on2 = 1;
    for (u32 step = 0; step < iterations; step++) {
        if (rr <= limit) return;
        on0 &= rz.x > 0;
        on1 &= rz.y > 0;
        on2 &= rz.z > 0;
        if (!(on0 | on1 | on2)) return;
        const Point dot = multiply(count, diagonal, start, columns, values, p, q);
        on0 &= dot.x > 0;
        on1 &= dot.y > 0;
        on2 &= dot.z > 0;
        const double ax = on0 ? rz.x/dot.x : 0;
        const double ay = on1 ? rz.y/dot.y : 0;
        const double az = on2 ? rz.z/dot.z : 0;
        Point n = {0, 0, 0};
        rr = 0;
        for (u32 i = 0; i < count; i++) {
            x[i].xy += (Pair){ax,ay}*p[i].xy;
            x[i].z += az*p[i].z;
            Point t;
            t.xy = r[i].xy-(Pair){ax,ay}*q[i].xy;
            t.z = r[i].z-az*q[i].z;
            Point u;
            u.xy=t.xy*inverse[i];
            u.z=t.z*inverse[i];
            r[i] = t;
            q[i] = u; // The product is consumed. Reuse its slot for M^-1 r.
            n.xy += t.xy*u.xy;
            n.z += t.z*u.z;
            rr += t.x*t.x + t.y*t.y + t.z*t.z;
        }
        const double bx = on0 ? n.x/rz.x : 0;
        const double by = on1 ? n.y/rz.y : 0;
        const double bz = on2 ? n.z/rz.z : 0;
        rz = n;
        for (u32 i = 0; i < count; i++) {
            p[i].xy = q[i].xy+(Pair){bx,by}*p[i].xy;
            p[i].z = q[i].z + bz*p[i].z;
        }
    }
}

// Multi-source edge distances for the five closest control nodes.
// Match the exact heap order of the JS fallback, including equal distances.
typedef struct { double d; u32 vertex, node; } Entry;

static inline void push(Entry *heap, u32 i, Entry item) {
    while (i) {
        const u32 parent = (i - 1) >> 1;
        if (heap[parent].d <= item.d) break;
        heap[i] = heap[parent];
        i = parent;
    }
    heap[i] = item;
}

static inline void pop(Entry *heap, u32 size) {
    const Entry item = heap[size];
    u32 i = 0;
    for (;;) {
        u32 child = 2*i + 1;
        if (child >= size) break;
        // A missing right child is the still-readable last entry. If it
        // wins the comparison the next check ends the sift in place.
        child += heap[child+1].d < heap[child].d;
        if (heap[child].d >= item.d) break;
        heap[i] = heap[child];
        i = child;
    }
    heap[i] = item;
}

u32 nearest(u32 slots, const u32 *start, const u32 *neighbors,
            const double *lengths, u32 sources, const u32 *nodes,
            unsigned char *count, u32 *found, float *distances,
            Entry *heap, u32 capacity) {
    if (sources > capacity) return 0;
    u32 size = sources;
    for (u32 i = 0; i < sources; i++) heap[i] = (Entry){0, nodes[i], i};
    while (size) {
        const Entry next = heap[0];
        pop(heap, --size);
        const u32 v = next.vertex, base = v*slots;
        if (count[v] >= slots) continue;
        u32 j = 0;
        while (j < count[v] && found[base+j] != next.node) j++;
        if (j < count[v]) continue;
        found[base+j] = next.node;
        distances[base+j] = (float)next.d;
        count[v]++;
        for (u32 e = start[v]; e < start[v+1]; e++) {
            const u32 u = neighbors[e];
            if (count[u] >= slots) continue;
            if (size >= capacity) return 0;
            push(heap, size++, (Entry){next.d+lengths[e], u, next.node});
        }
    }
    return 1;
}
