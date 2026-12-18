#include <wasm_simd128.h>
#include "position-table.h"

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

// A single out-of-range index invalidates the whole input. Maxima compare
// as unsigned values, including indices with the high bit set.
u32 fits(const void *p, u32 count, u32 limit, u32 width) {
    v128_t top = wasm_i32x4_splat(0);
    u32 i = 0;
    if (width == 4) {
        const u32 *ids = p;
        for (; i + 4 <= count; i += 4)
            top = wasm_u32x4_max(top, wasm_v128_load(ids + i));
        if (wasm_v128_any_true(wasm_u32x4_ge(top, wasm_i32x4_splat(limit))))
            return 0;
        for (; i < count; i++)
            if (ids[i] >= limit)
                return 0;
    } else {
        const unsigned short *ids = p;
        if (limit >= 65536)
            return 1;
        for (; i + 8 <= count; i += 8)
            top = wasm_u16x8_max(top, wasm_v128_load(ids + i));
        if (wasm_v128_any_true(wasm_u16x8_ge(top, wasm_i16x8_splat(limit))))
            return 0;
        for (; i < count; i++)
            if (ids[i] >= limit)
                return 0;
    }
    return 1;
}

// Accumulate each triangle in index order, rounding once per addition.
// A partial check still visits every triangle incident on a sampled vertex.
typedef struct {
    float x, y, z;
} Vec;
static inline u32 accumulate(const Vec *positions, u32 vertices, const u32 *index, u32 count,
                             Vec *out, u32 limit, int sample) {
    for (u32 i = 0; i < count; i += 3) {
        if (sample) {
            while (i + 12 <= count) {
                v128_t low =
                    wasm_u32x4_min(wasm_v128_load(index + i), wasm_v128_load(index + i + 4));
                low = wasm_u32x4_min(low, wasm_v128_load(index + i + 8));
                if (wasm_v128_any_true(wasm_u32x4_lt(low, wasm_i32x4_splat(limit))))
                    break;
                i += 12;
            }
            if (i == count)
                break;
        }
        u32 a = index[i], b = index[i + 1], c = index[i + 2];
        if (sample && a >= limit && b >= limit && c >= limit)
            continue;
        if (a >= vertices || b >= vertices || c >= vertices)
            return 0;
        Vec p = positions[a], q = positions[b], r = positions[c];
        double ux = (double)p.x - q.x, uy = (double)p.y - q.y, uz = (double)p.z - q.z;
        double vx = (double)r.x - q.x, vy = (double)r.y - q.y, vz = (double)r.z - q.z;
        double x = vy * uz - vz * uy, y = vz * ux - vx * uz, z = vx * uy - vy * ux;
        // Repeated indices receive the same sum just once.
        if (!sample || a < limit) {
            out[a].x += x;
            out[a].y += y;
            out[a].z += z;
        }
        if ((!sample || b < limit) && b != a) {
            out[b].x += x;
            out[b].y += y;
            out[b].z += z;
        }
        if ((!sample || c < limit) && c != a && c != b) {
            out[c].x += x;
            out[c].y += y;
            out[c].z += z;
        }
    }
    return 1;
}

u32 normals(const Vec *positions, u32 vertices, const u32 *index, u32 count, Vec *out, u32 limit,
            u32 last) {
    u32 ok = limit == vertices ? accumulate(positions, vertices, index, count, out, limit, 0)
                               : accumulate(positions, vertices, index, count, out, limit, 1);
    if (ok && last) {
        for (u32 i = 0; i < limit; i++) {
            double x = out[i].x, y = out[i].y, z = out[i].z;
            double length = __builtin_sqrt(x * x + y * y + z * z);
            double scale = length > 0 ? 1.0 / length : 1.0;
            out[i] = (Vec){x * scale, y * scale, z * scale};
        }
    }
    return ok;
}
