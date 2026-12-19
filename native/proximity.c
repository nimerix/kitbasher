// One slab of the eight ordered sweeps in proximity.ts. Stored seeds and
// distances are Float32, but neighbor comparisons use double precision.
// Ties retain the original priority of self, then X, then Y, then Z.
typedef struct {
    float x, y, z;
} Seed;

static inline double squared(const Seed *s, double x, double y, double z) {
    double a = s->x - x, b = s->y - y, c = s->z - z;
    return a * a + b * b + c * c;
}

void sweep(Seed *seed, float *dist, int nx, int ny, int z, int dx, int dy, int behind) {
    const Seed *empty = seed - 1;
    for (int line = 0; line < ny; line++) {
        int y = dy > 0 ? line : ny - 1 - line;
        int row = nx * (y + ny * z);
        int beside = -dy * nx;
        int i = row + (dx > 0 ? 0 : nx - 1);
        Seed prev = *empty;
        for (int step = 0; step < nx; step++, i += dx) {
            int x = dx > 0 ? step : nx - 1 - step;
            const Seed *side = line ? seed + i + beside : empty;
            const Seed *back = behind ? seed + i + behind : empty;
            // Y and Z are independent of the preceding X step. Compare them
            // first, then test the running X seed without reloading it.
            double b = squared(side, x, y, z);
            double c = squared(back, x, y, z);
            const Seed *candidate = b <= c ? side : back;
            double minBC = b <= c ? b : c;
            double original = dist[i];
            const Seed *from = minBC < original ? candidate : seed + i;
            double best = minBC < original ? minBC : original;
            double a = squared(&prev, x, y, z);
            if (a < original && a <= best) {
                dist[i] = (float)a;
                seed[i] = prev;
            } else {
                dist[i] = (float)best;
                prev = *from;
                seed[i] = prev;
            }
        }
    }
}
