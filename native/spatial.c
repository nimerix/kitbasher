// Midpoint BVH for triangle picking. Positions and half extents are rounded
// to Float32 by the host. Evaluate spans and split planes in double precision
// to preserve ties. The fourth lane travels with its centroid as an exact ID.
typedef unsigned int u32;
typedef float Lanes __attribute__((vector_size(16)));
typedef union {
    Lanes value;
    struct {
        float xyz[3];
        u32 id;
    };
} Center;
typedef struct {
    float xyz[3];
} Radius;

// three-mesh-bvh 0.9.18 serialized format v1. The high half of the last
// word is 0xffff for a leaf. Internal offsets count nodes from this one.
typedef struct {
    float low[3], high[3];
    u32 offset, axis;
} Node;
_Static_assert(sizeof(Node) == 32 && sizeof(Radius) == 12 && sizeof(Center) == 16,
               "Invalid index layout");
typedef struct {
    Center *centers;
    const Radius *radii;
    Node *nodes;
    u32 next, capacity, leaf;
} Builder;

static inline Lanes lower(Lanes a, Lanes b) { return __builtin_wasm_pmin_f32x4(a, b); }
static inline Lanes upper(Lanes a, Lanes b) { return __builtin_wasm_pmax_f32x4(a, b); }
#define INF __builtin_inff()
#define POSITIVE                                                                                   \
    (Lanes) { INF, INF, INF, INF }
#define NEGATIVE (-POSITIVE)

static int longest(Lanes lo, Lanes hi) {
    int axis = 0;
    double span = (double)hi[0] - lo[0];
    for (int k = 1; k < 3; k++) {
        double size = (double)hi[k] - lo[k];
        if (size > span) {
            axis = k;
            span = size;
        }
    }
    return axis;
}

// Collect each child's centroid bounds as its points are partitioned.
// Only the leaves need to read triangle extents. Their boxes propagate up.
static int split(Builder *job, u32 first, u32 last, Lanes lo, Lanes hi, u32 depth) {
    const u32 at = job->next++;
    if (at >= job->capacity)
        return 0;
    Node *node = job->nodes + at;
    Center *pts = job->centers;
    if (last - first > job->leaf && depth < 40) {
        int k = longest(lo, hi);
        double mid = ((double)hi[k] + lo[k]) * .5;
        Lanes leftLo = POSITIVE, leftHi = NEGATIVE, rightLo = POSITIVE, rightHi = NEGATIVE;
        u32 i = first, j = last;
        while (i < j) {
            for (; i < j; i++) {
                Lanes p = pts[i].value;
                if (p[k] >= mid)
                    break;
                leftLo = lower(leftLo, p);
                leftHi = upper(leftHi, p);
            }
            for (; i < j; j--) {
                Lanes p = pts[j - 1].value;
                if (p[k] < mid)
                    break;
                rightLo = lower(rightLo, p);
                rightHi = upper(rightHi, p);
            }
            if (i < j) {
                Lanes q = pts[--j].value, p = pts[i].value;
                pts[i++].value = q;
                pts[j].value = p;
                leftLo = lower(leftLo, q);
                leftHi = upper(leftHi, q);
                rightLo = lower(rightLo, p);
                rightHi = upper(rightHi, p);
            }
        }
        if (i > first && i < last) {
            if (!split(job, first, i, leftLo, leftHi, depth + 1))
                return 0;
            u32 right = job->next;
            node->offset = right - at;
            node->axis = k;
            if (!split(job, i, last, rightLo, rightHi, depth + 1))
                return 0;
            const Node *a = node + 1, *b = job->nodes + right;
            for (int d = 0; d < 3; d++) {
                node->low[d] = a->low[d] < b->low[d] ? a->low[d] : b->low[d];
                node->high[d] = a->high[d] > b->high[d] ? a->high[d] : b->high[d];
            }
            return 1;
        }
    }

    if (last - first > 65535)
        return 0;
    Lanes minimum = POSITIVE, maximum = NEGATIVE;
    for (u32 i = first; i < last; i++) {
        Lanes center = pts[i].value;
        const Radius extent = job->radii[pts[i].id];
        Lanes r = {extent.xyz[0], extent.xyz[1], extent.xyz[2], 0};
        minimum = lower(minimum, center - r);
        maximum = upper(maximum, center + r);
    }
    for (int k = 0; k < 3; k++) {
        node->low[k] = minimum[k];
        node->high[k] = maximum[k];
    }
    node->offset = first;
    node->axis = 0xffff0000u | (last - first);
    return 1;
}

u32 build(Center *centers, const Radius *radii, Node *nodes, u32 count, u32 capacity, u32 leaf) {
    Lanes lo = POSITIVE, hi = NEGATIVE;
    for (u32 k = 0; k < count; k++) {
        Lanes p = centers[k].value;
        lo = lower(lo, p);
        hi = upper(hi, p);
    }
    Builder job = {centers, radii, nodes, 0, capacity, leaf};
    if (!split(&job, 0, count, lo, hi, 0))
        return 0;
    return job.next;
}

// Read XYZ together. The fourth lane is ignored. The host reserves
// one extra float after the positions for the last load.
typedef float Unaligned __attribute__((vector_size(16), aligned(4), may_alias));
static inline Lanes load3(const float *source) { return *(const Unaligned *)source; }

// pmin and pmax keep their first operand on ties. Match the library's
// corner order, including zero signs, and its right-first parent bounds.
u32 refit(Node *nodes, u32 length, const u32 *order, u32 faces, const u32 *index,
          const float *points, u32 count, unsigned char *changed) {
    for (u32 i = length; i-- > 0;) {
        Node *node = nodes + i;
        Lanes lo, hi;
        if (node->axis < 0xffff0000) {
            u32 right = i + node->offset;
            if (right <= i || right >= length)
                return 0;
            if (!changed[i + 1] && !changed[right])
                continue;
            lo = lower(load3(nodes[right].low), load3(nodes[i + 1].low));
            hi = upper(load3(nodes[right].high), load3(nodes[i + 1].high));
        } else {
            lo = POSITIVE;
            hi = NEGATIVE;
            u32 first = node->offset, end = first + (node->axis & 65535);
            if (end < first || end > faces)
                return 0;
            for (u32 j = first; j < end; j++) {
                u32 f = order[j];
                if (f >= faces)
                    return 0;
                u32 t = f * 3, a = index[t], b = index[t + 1], c = index[t + 2];
                if (a >= count || b >= count || c >= count)
                    return 0;
                Lanes x = load3(points + 3 * a), y = load3(points + 3 * b),
                      z = load3(points + 3 * c);
                lo = lower(lower(lower(lo, x), y), z);
                hi = upper(upper(upper(hi, x), y), z);
            }
            if (lo[0] == node->low[0] && lo[1] == node->low[1] && lo[2] == node->low[2] &&
                hi[0] == node->high[0] && hi[1] == node->high[1] && hi[2] == node->high[2])
                continue;
        }
        for (u32 k = 0; k < 3; k++) {
            node->low[k] = lo[k];
            node->high[k] = hi[k];
        }
        changed[i] = 1;
    }
    return 1;
}
