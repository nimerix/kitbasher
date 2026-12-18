#include <wasm_simd128.h>
#include "position-table.h"

static inline int same(XYZ a, XYZ b) {
    return a.x == b.x && a.y == b.y && a.z == b.z;
}

// A triangle strip often reuses the trailing edge of the previous face
// in reverse order. Return the other corner, or 3 for an unrelated face.
static inline u32 newCorner(const XYZ *p) {
    if (same(p[0], p[-2]) && same(p[2], p[-1]))
        return 1;
    if (same(p[0], p[-1]) && same(p[1], p[-2]))
        return 2;
    return 3;
}

// Scene packing compares bit patterns, so -0 and +0 remain separate coordinates.
u32 search(u32 *table, u32 mask, XYZ *distinct, u32 limit, u32 count, const XYZ *in, u32 *map,
           u32 found) {
    // Sample this tile to choose a lookup order. Both paths verify every
    // coordinate and insert new positions in the original vertex order.
    u32 sample = count < 384 ? count / 3 : 128, edges = 0;
    for (u32 face = 1; face < sample; face++)
        edges += newCorner(in + 3 * face) != 3;

    u32 i = 0;
    if (edges * 6 > sample) {
        for (; i + 3 <= count; i += 3) {
            u32 next = i ? newCorner(in + i) : 3;
            if (next != 3) {
                if (next == 1) {
                    map[i] = map[i - 2];
                    map[i + 2] = map[i - 1];
                } else {
                    map[i] = map[i - 1];
                    map[i + 1] = map[i - 2];
                }
                u32 id = insert(table, mask, distinct, limit, &found, in[i + next]);
                if (!id)
                    return 0;
                map[i + next] = id - 1;
            } else {
                for (u32 j = i; j < i + 3; j++) {
                    u32 id = insert(table, mask, distinct, limit, &found, in[j]);
                    if (!id)
                        return 0;
                    map[j] = id - 1;
                }
            }
        }
    } else {
        // Start each irregular table read eight positions ahead of use.
        u32 slots[8], ids[8];
        for (u32 j = 0; j < count && j < 8; j++) {
            slots[j] = bucket(in[j], mask);
            ids[j] = table[slots[j]];
        }
        for (; i < count; i++) {
            u32 j = i & 7;
            u32 slot = slots[j], id = ids[j];
            if (i + 8 < count) {
                slots[j] = bucket(in[i + 8], mask);
                ids[j] = table[slots[j]];
            }
            id = insertAt(table, mask, distinct, limit, &found, in[i], slot, id);
            if (!id)
                return 0;
            map[i] = id - 1;
        }
    }
    for (; i < count; i++) {
        u32 id = insert(table, mask, distinct, limit, &found, in[i]);
        if (!id)
            return 0;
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
        // Flat shading usually matches exactly at all three corners. Compare
        // each component without branching, keeping the distance test for
        // imported or edited normals that differ even at a single corner.
        const float *q = normals + i;
        if ((q[0] == n[0]) & (q[0] == q[3]) & (q[0] == q[6]) &
            (q[1] == n[1]) & (q[1] == q[4]) & (q[1] == q[7]) &
            (q[2] == n[2]) & (q[2] == q[5]) & (q[2] == q[8]))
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
    if (!n) {
        // Stored normals are part of the model. Only expand positions.
        for (u32 i = 0; i < count; i++) {
            u32 at = map[i];
            if (at >= limit)
                return -1;
            next += at == next;
            p[i * 3] = distinct[at * 3];
            p[i * 3 + 1] = distinct[at * 3 + 1];
            p[i * 3 + 2] = distinct[at * 3 + 2];
        }
        return (int)next;
    }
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

// meshoptimizer 1.3 vertex codec v1, level 1, with 12-byte attributes.
// See src/vendor/meshoptimizer/LICENSE.md. This level always uses the same
// byte-wise predictor, so each lane measures 16 deltas independently.
typedef unsigned char Byte;

typedef struct {
    v128_t data;
    u32 mask1, mask2, mask4;
    u32 cost1, cost2, cost4;
} Group;

// Bit i names the lane whose value must follow the packed bytes in full.
static inline u32 mask(v128_t values, unsigned limit) {
    return wasm_i8x16_bitmask(wasm_u8x16_ge(values, wasm_i8x16_splat(limit)));
}

static inline v128_t gather(const Byte *p) {
    return wasm_i8x16_make(p[0], p[12], p[24], p[36], p[48], p[60], p[72], p[84], p[96], p[108],
                           p[120], p[132], p[144], p[156], p[168], p[180]);
}

static inline Byte *writeGroup(Byte *out, Group *g, int bits) {
    if (bits == 0)
        return out;
    if (bits == 8) {
        wasm_v128_store(out, g->data);
        return out + 16;
    }
    u32 spill;
    // One-bit groups store the lowest index in the low bit. Two- and
    // four-bit groups start at the high end of each byte.
    if (bits == 1) {
        spill = g->mask1;
        out[0] = spill;
        out[1] = spill >> 8;
        out += 2;
    } else {
        Byte b[16];
        wasm_v128_store(b, wasm_u8x16_min(g->data, wasm_i8x16_splat((1 << bits) - 1)));
        if (bits == 2) {
            spill = g->mask2;
            for (u32 i = 0; i < 16; i += 4)
                *out++ = (b[i] << 6) | (b[i + 1] << 4) | (b[i + 2] << 2) | b[i + 3];
        } else {
            spill = g->mask4;
            for (u32 i = 0; i < 16; i += 2)
                *out++ = (b[i] << 4) | b[i + 1];
        }
    }
    while (spill) {
        *out++ = ((const Byte *)&g->data)[__builtin_ctz(spill)];
        spill &= spill - 1;
    }
    return out;
}

// The two coding tables allow widths {0, 1, 2, 4} and {1, 2, 4, 8}.
// Start with the widest entry. Ties prefer the preceding width, except
// that a literal group always wins a tie.
static inline u32 groupBits(const Group *g, u32 mode, u32 previous) {
    if (!mode && !g->mask1)
        return 0;
    u32 bits = mode ? 8 : 4;
    u32 size = mode ? 16 : g->cost4;
    if (g->cost1 < size || (g->cost1 == size && previous == 1 && bits != 8)) {
        bits = 1;
        size = g->cost1;
    }
    if (g->cost2 < size || (g->cost2 == size && previous == 2 && bits != 8)) {
        bits = 2;
        size = g->cost2;
    }
    if (mode && (g->cost4 < size || (g->cost4 == size && previous == 4 && bits != 8)))
        bits = 4;
    return bits;
}

static inline Byte *encodeColumn(const Byte *p, u32 n, Byte last, Byte *out, Byte *ctrl,
                                 u32 shift) {
    Group groups[16];
    const u32 groupCount = (n + 15) >> 4;
    const u32 header = (groupCount + 3) >> 2;
    v128_t any = wasm_i8x16_splat(0);
    u32 size0 = header, size1 = header;
    v128_t previous = wasm_i8x16_splat(last);
    // Convert the signed differences to unsigned zigzag codes. First
    // check the entire column, since constant channels need no payload.
    for (u32 j = 0; j < groupCount; j++) {
        Group *g = &groups[j];
        const u32 i = j * 16;
        v128_t data;
        if (i + 16 <= n) {
            v128_t v = gather(p + 12 * i);
            v128_t delta =
                wasm_i8x16_sub(v, wasm_i8x16_shuffle(previous, v, 15, 16, 17, 18, 19, 20, 21, 22,
                                                     23, 24, 25, 26, 27, 28, 29, 30));
            data = wasm_v128_xor(wasm_i8x16_add(delta, delta), wasm_i8x16_shr(delta, 7));
            previous = v;
        } else {
            // Pad only the final, incomplete group. Never read past a view.
            Byte tmp[16] = {0};
            u32 prev = (Byte)wasm_i8x16_extract_lane(previous, 15);
            for (u32 k = i; k < n; k++) {
                const u32 v = p[k * 12], d = (Byte)(v - prev);
                tmp[k - i] = (d << 1) ^ (0u - (d >> 7));
                prev = v;
            }
            data = wasm_v128_load(tmp);
        }
        g->data = data;
        any = wasm_v128_or(any, data);
    }
    if (!wasm_v128_any_true(any)) {
        *ctrl |= 2 << shift;
        return out;
    }
    // Both coding tables share the 1/2/4-bit costs. Store the spill
    // masks once for both the size estimate and the final encoding.
    for (u32 j = 0; j < groupCount; j++) {
        Group *g = &groups[j];
        v128_t data = g->data;
        const u32 m1 = mask(data, 1), m2 = mask(data, 3), m4 = mask(data, 15);
        g->mask1 = m1;
        g->mask2 = m2;
        g->mask4 = m4;
        const u32 c1 = g->cost1 = 2 + __builtin_popcount(m1);
        const u32 c2 = g->cost2 = 4 + __builtin_popcount(m2);
        const u32 c4 = g->cost4 = 8 + __builtin_popcount(m4);
        u32 best = c1 < c2 ? c1 : c2;
        best = c4 < best ? c4 : best;

        size0 += m1 ? best : 0;
        size1 += best < 16 ? best : 16;
    }

    // Write literal deltas unless a table saves at least one byte.
    if (size0 >= n && size1 >= n) {
        *ctrl |= 3 << shift;
        for (u32 j = 0; j + 1 < groupCount; j++)
            wasm_v128_store(out + 16 * j, groups[j].data);
        for (u32 i = (groupCount - 1) * 16; i < n; i++)
            out[i] = ((Byte *)&groups[groupCount - 1].data)[i % 16];
        return out + n;
    }
    const u32 mode = (size1 <= size0);
    *ctrl |= mode << shift;
    Byte *headers = out;
    for (u32 j = 0; j < header; j++)
        *out++ = 0;
    u32 previousBits = 0;
    for (u32 j = 0; j < groupCount; j++) {
        Group *g = &groups[j];
        const u32 bits = groupBits(g, mode, previousBits);
        u32 code = bits == 8 ? 4 : bits == 4 ? 3 : bits;
        headers[j >> 2] |= (code - mode) << ((j & 3) * 2);
        out = writeGroup(out, g, bits);
        previousBits = bits;
    }
    return out;
}

u32 vertices(const Byte *in, u32 n, Byte *out, u32 room) {
    // Header, at most one byte per delta, three control bytes for each
    // block and a 24-byte tail. Output may occupy the old hash buckets.
    if (!n || n > 1048576 || room < 25 + 12 * n + 3 * ((n + 255) >> 8))
        return 0;
    Byte *start = out;
    *out++ = 0xa1;
    const Byte *previous = in;
    for (u32 i = 0; i < n; i += 256) {
        const u32 count = n - i < 256 ? n - i : 256;
        Byte *control = out;
        out[0] = out[1] = out[2] = 0;
        out += 3;
        for (u32 k = 0; k < 12; k++)
            out = encodeColumn(in + 12 * i + k, count, previous[k], out, control + (k >> 2),
                               2 * (k & 3));
        previous = in + 12 * (i + count - 1);
    }
    // Nine padding bytes, the initial predictor and three channel bytes.
    for (u32 i = 0; i < 9; i++)
        *out++ = 0;
    for (u32 i = 0; i < 12; i++)
        *out++ = in[i];
    for (u32 i = 0; i < 3; i++)
        *out++ = 0;
    return out - start;
}
