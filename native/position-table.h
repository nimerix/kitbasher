#pragma once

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
