typedef unsigned u32;
typedef struct {
    u32 x, y, z;
} XYZ;
// The table stores first-seen vertex ids plus one. Return zero on overflow.
static inline u32 insert(u32 *table, u32 mask, XYZ *distinct, u32 limit, u32 *found, XYZ p) {
    u32 hash = p.x * 0x9e3779b1u ^ p.y * 0x85ebca6bu ^ p.z * 0xc2b2ae35u;
    hash = (hash ^ (hash >> 15)) * 0x2c1b3c6du;
    hash ^= hash >> 12;
    u32 slot = hash & mask;
    u32 j;
    while ((j = table[slot])) {
        XYZ q = distinct[j - 1];
        if (q.x == p.x && q.y == p.y && q.z == p.z)
            break;
        slot = (slot + 1) & mask;
    }
    if (!j) {
        if (*found == limit)
            return 0;
        distinct[*found] = p;
        table[slot] = j = ++(*found);
    }
    return j;
}

// Scene packing compares bit patterns, so -0 and +0 remain separate coordinates.
u32 search(u32 *table, u32 mask, XYZ *distinct, u32 limit, u32 count, const XYZ *in, u32 *map,
           u32 found) {
    for (u32 i = 0; i < count; i++) {
        u32 id = insert(table, mask, distinct, limit, &found, in[i]);
        if (!id)
            return 0;
        map[i] = id - 1;
    }
    return found;
}

static inline double value(u32 bits) {
    union { u32 word; float number; } v = {bits};
    return v.number;
}

// Traverse in face order. For indexed input, the map starts with source
// indices and seen caches the result of each referenced position.
u32 weld(u32 *table, u32 mask, XYZ *distinct, u32 limit, u32 count, const XYZ *in, u32 *map,
         u32 found, double scale, u32 vertices, u32 *seen) {
    for (u32 i = 0; i < count; i++) {
        u32 at = i;
        if (seen) {
            at = map[i];
            if (at >= vertices)
                return ~0u;
            if (seen[at]) {
                map[i] = seen[at] - 1;
                continue;
            }
        }
        XYZ p = in[at];
        if (scale == 0.) {
            // Exact topology compares numbers. Treat signed zeros as one and
            // defer NaNs to the portable path since they never equal themselves.
            if ((p.x & 0x7fffffffu) > 0x7f800000u || (p.y & 0x7fffffffu) > 0x7f800000u ||
                (p.z & 0x7fffffffu) > 0x7f800000u)
                return 0;
            p.x = p.x == 0x80000000u ? 0 : p.x;
            p.y = p.y == 0x80000000u ? 0 : p.y;
            p.z = p.z == 0x80000000u ? 0 : p.z;
        } else {
            // Match the original double-precision multiply, addition and truncation.
            // The caller handles larger values, including int32 wrapping for CSG.
            double x = value(p.x) * scale + .5, y = value(p.y) * scale + .5, z = value(p.z) * scale + .5;
            if (!(x >= -2147483648. && x < 2147483648. && y >= -2147483648. &&
                  y < 2147483648. && z >= -2147483648. && z < 2147483648.))
                return 0;
            p.x = (int)x;
            p.y = (int)y;
            p.z = (int)z;
        }
        u32 id = insert(table, mask, distinct, limit, &found, p);
        if (!id)
            return 0;
        if (seen)
            seen[at] = id;
        map[i] = id - 1;
    }
    return found;
}

// Match flatNormals' two float32 round trips, even for signed zero.
static inline double triangleNormal(const float *p, float *n) {
    double ax = (double)p[0] - p[3], ay = (double)p[1] - p[4], az = (double)p[2] - p[5];
    double bx = (double)p[6] - p[3], by = (double)p[7] - p[4], bz = (double)p[8] - p[5];
    double x = (float)(by * az - bz * ay), y = (float)(bz * ax - bx * az),
           z = (float)(bx * ay - by * ax);
    double mag = x * x + y * y + z * z;
    double scale = mag == 0.0 ? 1.0 : 1.0 / __builtin_sqrt(mag);
    n[0] = (float)(x * scale);
    n[1] = (float)(y * scale);
    n[2] = (float)(z * scale);
    return mag;
}

// Compare squared distances as in normalsFollowTriangles. A zero-area face is not drawn.
u32 matches(const float *positions, const float *normals, u32 count, double drift) {
    for (u32 i = 0; i < count; i += 9) {
        float n[3];
        if (triangleNormal(positions + i, n) == 0.0)
            continue;
        for (u32 k = i; k < i + 9; k += 3) {
            double dx = (double)normals[k] - n[0], dy = (double)normals[k + 1] - n[1],
                   dz = (double)normals[k + 2] - n[2];
            if (!(dx * dx + dy * dy + dz * dz <= drift))
                return 0;
        }
    }
    return 1;
}

// Expand a tile in source order. Check every id before reading a vertex.
// The caller uses the first missing id to decide which positions to include in bounds.
int faces(const float *distinct, u32 limit, const u32 *map, u32 count, float *p, float *n, u32 next) {
    for (u32 i = 0; i < count; i += 3, p += 9, n += 9) {
        for (u32 j = 0; j < 3; j++) {
            u32 at = map[i + j];
            if (at >= limit)
                return -1;
            next += at == next;
            const float *v = distinct + at * 3;
            p[j * 3] = v[0];
            p[j * 3 + 1] = v[1];
            p[j * 3 + 2] = v[2];
        }
        triangleNormal(p, n);
        for (u32 j = 0; j < 3; j++)
            n[j + 3] = n[j + 6] = n[j];
    }
    return (int)next;
}

// meshoptimizer 1.3 index sequence v1. See src/vendor/meshoptimizer/LICENSE.md.
// The position table already owns the indices. Encode into its spent hash
// buckets, using a separate predictor for long jumps across a triangle strip.
u32 sequence(const u32 *map, u32 count, unsigned char *out, u32 room) {
    if (room < 5) return 0;
    u32 at = 0, last = 0, alt = 0, lane = 0;
    out[at++] = 0xd1;
    for (u32 i = 0; i < count; i++) {
        const u32 id = map[i];
        // Unsigned wrap puts deltas -29 through +29 in [0, 58].
        if (id - last + 29 >= 59) {
            const u32 tmp = last;
            last = alt;
            alt = tmp;
            lane ^= 1;
        }
        const u32 delta = id - last;
        last = id;
        u32 value = ((delta << 1) ^ (0u - (delta >> 31))) << 1 | lane;
        if (at > room - 5) return 0;
        while (value > 127) {
            out[at++] = (unsigned char)(value | 128);
            value >>= 7;
        }
        out[at++] = (unsigned char)value;
    }
    if (at > room - 4) return 0;
    out[at] = out[at + 1] = out[at + 2] = out[at + 3] = 0;
    return at + 4;
}
