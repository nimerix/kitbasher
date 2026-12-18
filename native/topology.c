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
