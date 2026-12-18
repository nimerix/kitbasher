typedef unsigned u32;
typedef struct {
    u32 x, y, z;
} XYZ;
// The zero-initialized hash table stores first-seen vertex IDs plus one.
// Compare float32 bit patterns, so -0 and +0 remain separate coordinates.
// Stop when distinct values would exceed the version 3 packing limit.
u32 search(u32 *table, u32 mask, XYZ *distinct, u32 limit, u32 count, const XYZ *in, u32 *map,
           u32 found) {
    for (u32 i = 0; i < count; i++) {
        XYZ p = in[i];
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
            if (found == limit)
                return 0;
            distinct[found] = p;
            table[slot] = j = ++found;
        }
        map[i] = j - 1;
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
