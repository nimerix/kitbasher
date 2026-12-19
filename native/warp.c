// Warp's Jacobi-preconditioned conjugate gradient. Each column has its
// own step size but all three share the sparse row traversal. Preserve
// the order of both the products and the sums in warp-solve.ts.
#include "distance-heap.h"
// Compute x and y together. Align the pair to 8 bytes so the host's
// packed XYZ vectors still have a stride of 24, including odd rows.
typedef double Pair __attribute__((vector_size(16), aligned(8)));
typedef union { struct { double x,y,z; }; struct { Pair xy; double last; }; } Point;
_Static_assert(sizeof(Point) == 24, "Point must be packed");

static inline Point multiply(u32 count, const double *diagonal,
                             const u32 *start, const u32 *columns,
                             const double *values, const Point *p, Point *q) {
    Point dot = {0, 0, 0};
    u32 end = start[0];
    for (u32 i = 0; i < count; i++) {
        const Point a = p[i];
        Point v;
        v.xy = diagonal[i]*a.xy;
        v.z = diagonal[i]*a.z;
        const u32 begin = end;
        end = start[i+1];
        for (u32 e = begin; e < end; e++) {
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


// Use the same functions as the host for the less common large rotations.
__attribute__((import_module("env"), import_name("sin"))) extern double hostSin(double);
__attribute__((import_module("env"), import_name("cos"))) extern double hostCos(double);

typedef struct {
    Point a, b, c;
} Matrix;
typedef struct {
    double x, y, z, w;
} Quaternion;

static inline Matrix toMatrix(Quaternion q) {
    const double x = q.x, y = q.y, z = q.z, w = q.w;
    return (Matrix){
        {1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)},
        {2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)},
        {2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)},
    };
}

static inline double dot(Point a, Point b) {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}

// Include the initial summand to keep the same addition order as the host.
static inline double component(double start, Point r, Point sum, double rest) {
    return start + r.x * sum.x + r.y * sum.y + r.z * sum.z - 2 * rest;
}

// Directed edge terms only. The host adds the handle and guide terms.
void assemble(u32 count, const u32 *free, const u32 *start, const u32 *edges, const Point *weighted,
              const Matrix *rotation, Point *rhs) {
    for (u32 k = 0; k < count; k++) {
        u32 i = free[k];
        Point sum = {0}, value = {0};
        for (u32 e = start[i]; e < start[i + 1]; e++) {
            const Point w = weighted[e];
            const Matrix r = rotation[edges[e]];
            sum.xy += w.xy;
            sum.z += w.z;
            value.x += dot(r.a, w);
            value.y += dot(r.b, w);
            value.z += dot(r.c, w);
        }
        const Matrix r = rotation[i];
        rhs[k] = (Point){component(value.x, r.a, sum, sum.x), component(value.y, r.b, sum, sum.y),
                         component(value.z, r.c, sum, sum.z)};
    }
}

// Compute the three rows of the deformation covariance in edge order.
// Vectorize within a row since different nodes can have different valences.
typedef struct {
    Pair x, y, z;
} PairedRow;
typedef struct {
    Pair x, y, z, w;
} PairedQuaternion;
typedef long long Mask __attribute__((vector_size(16), aligned(8)));
static inline PairedRow pairRows(Point a, Point b) {
    return (PairedRow){{a.x, b.x}, {a.y, b.y}, {a.z, b.z}};
}

static inline Matrix covariance(u32 i, const u32 *start, const u32 *edges, const Point *weighted,
                                const Point *p) {
    const Point pi = p[i];
    Point a = {0}, b = {0}, c = {0};
    for (u32 e = start[i]; e < start[i + 1]; e++) {
        const Point w = weighted[e], pj = p[edges[e]];
        const double dx = pi.x - pj.x, dy = pi.y - pj.y, dz = pi.z - pj.z;
        a.xy += dx * w.xy;
        a.z += dx * w.z;
        b.xy += dy * w.xy;
        b.z += dy * w.z;
        c.xy += dz * w.xy;
        c.z += dz * w.z;
    }
    return (Matrix){a, b, c};
}
// Fit two independent nodes at a time. A converged lane must keep its
// exact quaternion while the other continues to iterate.
static inline Pair keepConverged(Mask stop, Pair old, Pair update) {
    return (Pair)(((Mask)old & stop) | ((Mask)update & ~stop));
}

void rotate(u32 count, const u32 *free, const u32 *start, const u32 *edges, const Point *weighted,
            Matrix *rotation, const Point *p, Quaternion *quaternions, u32 steps) {
    for (u32 k = 0; k < count; k += 2) {
        // Duplicate the odd final node without touching a sentinel or an extra row.
        const u32 i = free[k], j = free[k + 1 < count ? k + 1 : k];
        const Matrix one = covariance(i, start, edges, weighted, p),
                     two = covariance(j, start, edges, weighted, p);
        const PairedRow a = pairRows(one.a, two.a), b = pairRows(one.b, two.b),
                        c = pairRows(one.c, two.c);
        const Quaternion l = quaternions[i], r = quaternions[j];
        PairedQuaternion q = {{l.x, r.x}, {l.y, r.y}, {l.z, r.z}, {l.w, r.w}};
        for (u32 s = 0; s < steps; s++) {
            const PairedRow x = {1.0 - 2.0 * (q.y * q.y + q.z * q.z), 2.0 * (q.x * q.y - q.z * q.w),
                                 2.0 * (q.x * q.z + q.y * q.w)};
            const PairedRow y = {2.0 * (q.x * q.y + q.z * q.w), 1.0 - 2.0 * (q.x * q.x + q.z * q.z),
                                 2.0 * (q.y * q.z - q.x * q.w)};
            const PairedRow z = {2.0 * (q.x * q.z - q.y * q.w), 2.0 * (q.y * q.z + q.x * q.w),
                                 1.0 - 2.0 * (q.x * q.x + q.y * q.y)};
            // Same rotation update, order of additions and small-angle branch
            // as fitRotations in warp-solve.ts. No contraction or reassociation.
            const Pair scale =
                (Pair){1, 1} / (__builtin_elementwise_abs(x.x * a.x + y.x * b.x + z.x * c.x +
                                                          x.y * a.y + y.y * b.y + z.y * c.y +
                                                          x.z * a.z + y.z * b.z + z.z * c.z) +
                                1e-9);
            const Pair ox =
                (y.x * c.x - z.x * b.x + y.y * c.y - z.y * b.y + y.z * c.z - z.z * b.z) * scale;
            const Pair oy =
                (z.x * a.x - x.x * c.x + z.y * a.y - x.y * c.y + z.z * a.z - x.z * c.z) * scale;
            const Pair oz =
                (x.x * b.x - y.x * a.x + x.y * b.y - y.y * a.y + x.z * b.z - y.z * a.z) * scale;
            const Pair angle = __builtin_elementwise_sqrt(ox * ox + oy * oy + oz * oz);
            const Mask stop = angle < (Pair){1e-9, 1e-9};
            if (stop[0] && stop[1])
                break;
            const Pair square = angle * angle;
            Pair sine = 0.5 - square / 48.0, pw = 1.0 - square / 8.0;
            for (u32 lane = 0; lane < 2; lane++) {
                if (!(angle[lane] < 1e-3)) {
                    sine[lane] = hostSin(angle[lane] / 2) / angle[lane];
                    pw[lane] = hostCos(angle[lane] / 2);
                }
            }
            const Pair px = ox * sine, py = oy * sine, pz = oz * sine;
            const Pair nx = pw * q.x + px * q.w + py * q.z - pz * q.y;
            const Pair ny = pw * q.y - px * q.z + py * q.w + pz * q.x;
            const Pair nz = pw * q.z + px * q.y - py * q.x + pz * q.w;
            const Pair nw = pw * q.w - px * q.x - py * q.y - pz * q.z;
            const Pair length = __builtin_elementwise_sqrt(nx * nx + ny * ny + nz * nz + nw * nw);

            q = (PairedQuaternion){
                keepConverged(stop, q.x, nx / length), keepConverged(stop, q.y, ny / length),
                keepConverged(stop, q.z, nz / length), keepConverged(stop, q.w, nw / length)};
        }
        if (start[i] != start[i + 1]) {
            quaternions[i] = (Quaternion){q.x[0], q.y[0], q.z[0], q.w[0]};
            rotation[i] = toMatrix(quaternions[i]);
        }
        if (j != i && start[j] != start[j + 1]) {
            quaternions[j] = (Quaternion){q.x[1], q.y[1], q.z[1], q.w[1]};
            rotation[j] = toMatrix(quaternions[j]);
        }
    }
}

// Multi-source edge distances for the five closest control nodes.
u32 nearest(u32 slots, const u32 *start, const u32 *neighbors,
            const double *lengths, u32 sources, const u32 *nodes,
            unsigned char *count, u32 *found, float *distances,
            DistanceEntry *heap, u32 capacity, u32 maxPages) {
    if (sources > capacity) return 0;
    u32 size = sources;
    for (u32 i = 0; i < sources; i++) heap[i+1] = (DistanceEntry){.d = 0, .vertex = nodes[i], .node = i};
    while (size) {
        const DistanceEntry next = heap[1];
        popDistance(heap, --size);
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
            if (size == capacity) {
                // The queue is the last allocation in this private instance.
                // Grow in place to preserve distances and equal-key order.
                const u32 pages = __builtin_wasm_memory_size(0);
                if (pages >= maxPages) return 0;
                const u32 entries = 65536 / sizeof(DistanceEntry);
                const u32 more = (capacity + entries - 1) / entries;
                const u32 grow = more < maxPages - pages ? more : maxPages - pages;
                if (__builtin_wasm_memory_grow(0, grow) == (u32)-1) return 0;
                capacity += grow * entries;
            }
            pushDistance(heap, size++, (DistanceEntry){.d = next.d + lengths[e], .vertex = u, .node = next.node});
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
