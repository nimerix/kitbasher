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
// Distances start at +0. All edge lengths are nonnegative and non-NaN.
// Their IEEE-754 bits therefore compare in the same order as the doubles.
// Keep all 64 bits, including when two paths are almost the same length.
typedef struct {
    union { double d; unsigned long long key; };
    u32 vertex, node;
} Entry;
_Static_assert(sizeof(Entry) == 16, "Expected a 16-byte heap entry");

static inline void push(Entry *heap, u32 at, Entry item) {
    // Index 0 is unused so each pair of children starts on a 32-byte boundary.
    u32 i = at + 1;
    while (i > 1) {
        const u32 parent = i >> 1;
        if (heap[parent].key <= item.key) break;
        heap[i] = heap[parent];
        i = parent;
    }
    heap[i] = item;
}

static inline void pop(Entry *heap, u32 size) {
    const Entry item = heap[size+1];
    u32 i = 1;
    // Follow the smaller child through eight complete levels at a time.
    // The rightmost descendant in that block is (i+1)*256 - 1.
    while (i + 1 <= ((size + 1) >> 8)) {
        #pragma clang loop unroll(full)
        for (u32 pass = 0; pass < 8; pass++) {
            u32 child = 2*i;
            child += heap[child+1].key < heap[child].key;
            heap[i] = heap[child];
            i = child;
        }
    }
    // A missing right child is the still-readable last entry. If it
    // wins the comparison the next check ends the sift in place.
    while (i <= (size >> 1)) {
        u32 child = 2*i;
        child += heap[child+1].key < heap[child].key;
        if (heap[child].key >= item.key) break;
        heap[i] = heap[child];
        i = child;
    }
    // Undo any excess descent. Return equal keys to their original
    // slots as the single-level loop stops on equality too.
    while (i > 1 && heap[i >> 1].key >= item.key) {
        heap[i] = heap[i >> 1];
        i >>= 1;
    }
    heap[i] = item;
}

u32 nearest(u32 slots, const u32 *start, const u32 *neighbors,
            const double *lengths, u32 sources, const u32 *nodes,
            unsigned char *count, u32 *found, float *distances,
            Entry *heap, u32 capacity) {
    if (sources > capacity) return 0;
    u32 size = sources;
    for (u32 i = 0; i < sources; i++) heap[i+1] = (Entry){.d = 0, .vertex = nodes[i], .node = i};
    while (size) {
        const Entry next = heap[1];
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
            push(heap, size++, (Entry){.d = next.d + lengths[e], .vertex = u, .node = next.node});
        }
    }
    return 1;
}

// Area-weighted normals in triangle order. Each addition rounds to Float32,
// as when accumulating directly into the render attribute.
typedef struct { float x, y, z; } Vertex;
void normalSum(u32 count, const u32 *corners, const Vertex *positions,
               Vertex *normals, u32 vertexCount) {
    for (u32 i = 0; i < vertexCount; i++) normals[i] = (Vertex){0,0,0};
    for (u32 i = 0; i < count; i += 3) {
        const Vertex a = positions[corners[i]];
        const Vertex b = positions[corners[i+1]];
        const Vertex c = positions[corners[i+2]];
        const double ux = (double)b.x-a.x, uy = (double)b.y-a.y, uz = (double)b.z-a.z;
        const double vx = (double)c.x-a.x, vy = (double)c.y-a.y, vz = (double)c.z-a.z;
        const double x = uy*vz-uz*vy, y = uz*vx-ux*vz, z = ux*vy-uy*vx;
        for (u32 j = i; j < i+3; j++) {
            Vertex *v = normals + corners[j];
            v->x += x; v->y += y; v->z += z;
        }
    }
}

u32 flat(u32 count, const Vertex *positions, Vertex *normals) {
    for (u32 i = 0; i < count; i += 3) {
        const Vertex a = positions[i], b = positions[i+1], c = positions[i+2];
        const double ux = (double)b.x-a.x, uy = (double)b.y-a.y, uz = (double)b.z-a.z;
        const double vx = (double)c.x-a.x, vy = (double)c.y-a.y, vz = (double)c.z-a.z;
        const double x = uy*vz-uz*vy, y = uz*vx-ux*vz, z = ux*vy-uy*vx;
        const double length = __builtin_sqrt(x*x+y*y+z*z);
        if (!(length > 0)) return 0;
        normals[i] = normals[i+1] = normals[i+2] = (Vertex){x/length, y/length, z/length};
    }
    return 1;
}

// Four-node blend in binding order. The one-node case uses the exact
// displacement from the pivot so a handle's own vertex lands on it.
u32 skin(u32 count, const u32 *vertices, const u32 *nodes,
         const float *weights, const Point *base, const Point *half,
         const double *maps, const Point *shifts, const Point *positions,
         Point *world) {
    const u32 none = 0xffffffffu;
    for (u32 i = 0; i < count; i++) {
        const u32 j = i*4, n = nodes[j];
        const Point a = base[i];
        if (nodes[j+1] == none && n != none && weights[j] > 0) {
            const double *r = maps + n*9;
            const Point h = half[n], b = positions[n];
            const double x = a.x-h.x, y = a.y-h.y, z = a.z-h.z;
            world[vertices[i]] = (Point){
                r[0]*x+r[1]*y+r[2]*z+b.x,
                r[3]*x+r[4]*y+r[5]*z+b.y,
                r[6]*x+r[7]*y+r[8]*z+b.z
            };
            continue;
        }
        double sum = 0;
        Point m0 = {0,0,0}, m1 = {0,0,0}, m2 = {0,0,0}, shift = {0,0,0};
        for (u32 k = j; k < j+4; k++) {
            const u32 u = nodes[k];
            if (u == none) continue;
            const double w = weights[k];
            const Point *r = (const Point *)(maps + u*9);
            m0.xy += w*r[0].xy; m0.z += w*r[0].z;
            m1.xy += w*r[1].xy; m1.z += w*r[1].z;
            m2.xy += w*r[2].xy; m2.z += w*r[2].z;
            shift.xy += w*shifts[u].xy; shift.z += w*shifts[u].z;
            sum += w;
        }
        const double x = m0.x*a.x+m0.y*a.y+m0.z*a.z+shift.x;
        const double y = m1.x*a.x+m1.y*a.y+m1.z*a.z+shift.y;
        const double z = m2.x*a.x+m2.y*a.y+m2.z*a.z+shift.z;
        if (!(sum > 0) || !__builtin_isfinite(x+y+z+sum)) return 0;
        world[vertices[i]] = (Point){x/sum, y/sum, z/sum};
    }
    return 1;
}

// Once folds have been tested, the interior slots can store rounded
// mesh-local coordinates until the next evaluation.
void localize(u32 count, const u32 *vertices, Point *world, const double *m, double *box) {
    double minx = __builtin_inf(), miny = __builtin_inf(), minz = __builtin_inf();
    double maxx = -__builtin_inf(), maxy = -__builtin_inf(), maxz = -__builtin_inf();
    for (u32 i = 0; i < count; i++) {
        Point p = world[vertices[i]];
        double x = (float)(m[0]*p.x + m[4]*p.y + m[8]*p.z + m[12]);
        double y = (float)(m[1]*p.x + m[5]*p.y + m[9]*p.z + m[13]);
        double z = (float)(m[2]*p.x + m[6]*p.y + m[10]*p.z + m[14]);
        world[vertices[i]] = (Point){x, y, z};
        minx = x < minx ? x : minx;
        miny = y < miny ? y : miny;
        minz = z < minz ? z : minz;
        maxx = x > maxx ? x : maxx;
        maxy = y > maxy ? y : maxy;
        maxz = z > maxz ? z : maxz;
    }
    box[0]=minx; box[1]=miny; box[2]=minz;
    box[3]=maxx; box[4]=maxy; box[5]=maxz;
}
