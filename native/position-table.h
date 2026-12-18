#pragma once

typedef unsigned u32;
typedef struct {
    u32 x, y, z;
} XYZ;

static inline u32 bucket(XYZ p, u32 mask) {
    u32 hash = p.x * 0x9e3779b1u ^ p.y * 0x85ebca6bu ^ p.z * 0xc2b2ae35u;
    hash = (hash ^ (hash >> 15)) * 0x2c1b3c6du;
    hash ^= hash >> 12;
    return hash & mask;
}

// Nonempty buckets never change. An earlier point may have filled a
// prefetched empty bucket, so always check an empty one again on insertion.
static inline u32 insertAt(u32 *table, u32 mask, XYZ *distinct, u32 limit, u32 *found, XYZ p,
                           u32 slot, u32 id) {
    if (!id)
        id = table[slot];
    while (id) {
        XYZ q = distinct[id - 1];
        if (q.x == p.x && q.y == p.y && q.z == p.z)
            return id;
        slot = (slot + 1) & mask;
        id = table[slot];
    }
    if (*found == limit)
        return 0;
    distinct[*found] = p;
    table[slot] = ++(*found);
    return *found;
}

// The table stores first-seen vertex ids plus one. Return zero on overflow.
static inline u32 insert(u32 *table, u32 mask, XYZ *distinct, u32 limit, u32 *found, XYZ p) {
    return insertAt(table, mask, distinct, limit, found, p, bucket(p, mask), 0);
}
