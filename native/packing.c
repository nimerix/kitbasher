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

// The same differences, two float32 round trips and squared tolerance as
// flatNormals and normalsFollowTriangles. A zero-area face is not drawn.
u32 matches(const float *positions, const float *normals, u32 count, double drift) {
    for (u32 i = 0; i < count; i += 9) {
        const float *p = positions + i;
        double ax = (double)p[0] - p[3], ay = (double)p[1] - p[4], az = (double)p[2] - p[5];
        double bx = (double)p[6] - p[3], by = (double)p[7] - p[4], bz = (double)p[8] - p[5];
        double x = (float)(by * az - bz * ay), y = (float)(bz * ax - bx * az),
               z = (float)(bx * ay - by * ax);
        double mag = x * x + y * y + z * z;
        if (mag == 0.0)
            continue;
        double scale = 1.0 / __builtin_sqrt(mag);
        x = (float)(x * scale);
        y = (float)(y * scale);
        z = (float)(z * scale);
        for (u32 k = i; k < i + 9; k += 3) {
            double dx = normals[k] - x, dy = normals[k + 1] - y, dz = normals[k + 2] - z;
            if (!(dx * dx + dy * dy + dz * dz <= drift))
                return 0;
        }
    }
    return 1;
}
