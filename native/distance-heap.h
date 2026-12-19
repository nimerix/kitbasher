#pragma once

typedef unsigned int u32;

// Match the exact heap order of the JS fallback, including equal distances.
// Distances start at +0. All edge lengths are nonnegative and non-NaN.
// Their IEEE-754 bits therefore compare in the same order as the doubles.
// Keep all 64 bits, including when two paths are almost the same length.
typedef struct {
    union { double d; unsigned long long key; };
    u32 vertex, node;
} DistanceEntry;
_Static_assert(sizeof(DistanceEntry) == 16, "Expected a 16-byte heap entry");

static inline void pushDistance(DistanceEntry *heap, u32 at, DistanceEntry item) {
    // Index 0 is unused so each pair of children starts on a 32-byte boundary.
    u32 i = at + 1;
    while (i > 1) {
        const u32 parent = i >> 1;
        if (heap[parent].key <= item.key) break;
        heap[i] = heap[parent];
        i = parent;
    }
    heap[i] = item;
}

static inline void popDistance(DistanceEntry *heap, u32 size) {
    const DistanceEntry item = heap[size+1];
    u32 i = 1;
    // Follow the smaller child through eight complete levels at a time.
    // The rightmost descendant in that block is (i+1)*256 - 1.
    while (i + 1 <= ((size + 1) >> 8)) {
        #pragma clang loop unroll(full)
        for (u32 pass = 0; pass < 8; pass++) {
            u32 child = 2*i;
            child += heap[child+1].key < heap[child].key;
            heap[i] = heap[child];
            i = child;
        }
    }
    // A missing right child is the still-readable last entry. If it
    // wins the comparison the next check ends the sift in place.
    while (i <= (size >> 1)) {
        u32 child = 2*i;
        child += heap[child+1].key < heap[child].key;
        if (heap[child].key >= item.key) break;
        heap[i] = heap[child];
        i = child;
    }
    // Undo any excess descent. Return equal keys to their original
    // slots as the single-level loop stops on equality too.
    while (i > 1 && heap[i >> 1].key >= item.key) {
        heap[i] = heap[i >> 1];
        i >>= 1;
    }
    heap[i] = item;
}
