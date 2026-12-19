// This file is part of meshoptimizer library; see meshoptimizer.h for version/license details
#include "meshoptimizer.h"

#include <assert.h>
#include <float.h>
#include <math.h>
#include <string.h>

#ifndef TRACE
#define TRACE 0
#endif

#if TRACE
#include <stdio.h>
#endif

// Note: this is only exposed for development purposes; do *not* use
enum
{
	meshopt_RemeshInternalDebug = 1 << 30
};

// This work is based on:
// William Lorensen, Harvey Cline. Marching Cubes: A High Resolution 3D Surface Construction Algorithm. 1987
// Michael Garland and Paul S. Heckbert. Surface simplification using quadric error metrics. 1997
namespace meshopt
{

// triangles are encoded as three vertex codes in three nibbles
// vertex codes match the bit order XYZ (e.g. 3 maps to X=1 Y=1 Z=0)
struct Case
{
	unsigned char code;
	unsigned char altmode;
	unsigned short triangles[5]; // up to 4 triangles and a null terminator
	unsigned short alternate[5]; // alternate triangulation, restricted to have <= triangles vs primary
};

// the base cases establish a canonical triangulation; unlike classical Marching Cubes, we connect cube *corners* instead of edges
// each case may have an alternate triangulation, used based on deciders; crucially, open boundary edges must stay consistent as decider varies per cell
static const Case kBaseCases[] = {
    {0x00, 0, {}, {}},
    {0x01, 0, {}, {}},
    {0x03, 0, {}, {}},
    {0x06, 0, {}, {}},
    {0x07, 0, {0x120}, {}},
    {0x0f, 2, {0x130, 0x032}, {0x321, 0x120}},
    {0x16, 1, {0x124, 0x142}, {}},
    {0x17, 0, {0x124}, {}},
    {0x18, 0, {}, {}},
    {0x19, 1, {0x043, 0x403}, {}},
    {0x1b, 1, {0x134, 0x430}, {0x410, 0x013}},
    {0x1d, 1, {0x243, 0x340}, {0x320, 0x024}},
    {0x1e, 1, {0x142, 0x432, 0x341}, {0x132}},
    {0x1f, 2, {0x412, 0x213}, {0x134, 0x432}},
    {0x3c, 1, {0x345, 0x324, 0x543, 0x423}, {}},
    {0x3d, 1, {0x253, 0x524, 0x350}, {0x240, 0x504, 0x320}},
    {0x3f, 2, {0x325, 0x524}, {0x243, 0x345}},
    {0x69, 1, {0x035, 0x560, 0x306, 0x536}, {}},
    {0x6b, 1, {0x063, 0x605, 0x365}, {0x305}},
    {0x6f, 1, {0x365, 0x560}, {0x530, 0x036}},
    {0x7e, 0, {0x142, 0x536}, {}},
    {0x7f, 0, {0x365}, {}},
    {0xf0, 2, {0x547, 0x746}, {0x465, 0x567}},
    {0xff, 0, {}, {}},
};

// for each cube case, a triangulation is derived from the base cases via 90 degree rotations
static unsigned short kTriangleTable[256][2][5];
static unsigned char kTriangleCount[256];
static unsigned char kTriangleAlt[256];

static bool buildRemeshTables()
{
	// corner remap for 90 degree rotations around X and Y
	static const unsigned char rotations[2][8] = {{2, 3, 6, 7, 0, 1, 4, 5}, {4, 0, 6, 2, 5, 1, 7, 3}};

	unsigned char filled[256] = {};

	// copy base cases as is; we will generate the rest via rotations
	for (size_t i = 0; i < sizeof(kBaseCases) / sizeof(kBaseCases[0]); ++i)
	{
		const Case& c = kBaseCases[i];
		memcpy(kTriangleTable[c.code][0], c.triangles, sizeof(c.triangles));
		memcpy(kTriangleTable[c.code][1], c.altmode ? c.alternate : c.triangles, sizeof(c.triangles));
		kTriangleAlt[c.code] = c.altmode;
		filled[kBaseCases[i].code] = 1;
	}

	// propagate base cases iteratively to fill all cube cases via rotations
	// note: the worst case is 5 passes but in practice we only need 3 to fill all cases
	for (int pass = 0; pass < 3; ++pass)
		for (int code = 0; code < 256; ++code)
		{
			if (filled[code] != 1)
				continue;

			for (int r = 0; r < 2; ++r)
			{
				unsigned char rotated = 0;
				for (int i = 0; i < 8; ++i)
					rotated |= ((code >> i) & 1) << rotations[r][i];

				if (filled[rotated])
					continue;

				for (int k = 0; k < 2; ++k)
					for (int i = 0; kTriangleTable[code][k][i]; ++i)
					{
						unsigned short tri = kTriangleTable[code][k][i];
						kTriangleTable[rotated][k][i] = (rotations[r][(tri >> 8) & 0xf] << 8) | (rotations[r][(tri >> 4) & 0xf] << 4) | rotations[r][tri & 0xf];
					}

				kTriangleAlt[rotated] = kTriangleAlt[code];
				filled[rotated] = 1; // mark as pending
			}

			filled[code] = 2; // mark as processed
		}

	// finalize auxiliary tables
	for (int code = 0; code < 256; ++code)
	{
		assert(filled[code]);

		int count = 0;
		while (kTriangleTable[code][0][count])
			count++;

		kTriangleCount[code] = (unsigned char)count;

		// counting pass does not use alternate triangulations, so they need to stay at or below primary triangle count
		assert(kTriangleTable[code][1][count] == 0);

		// quadric decider expects a canonical quad encoding (0xabc 0xcbd)
		if (kTriangleAlt[code] == 2)
			assert(count == 2 && (kTriangleTable[code][0][0] & 0xf0) == (kTriangleTable[code][0][1] & 0xf0) && (kTriangleTable[code][0][0] & 0xf) == (kTriangleTable[code][0][1] >> 8));
	}

	return true;
}

static bool gRemeshTablesInitialized = buildRemeshTables();

struct Voxel
{
	// Dense coordinates are at most 253. Keep the row masks within the old
	// workspace budget by packing each coordinate into a byte.
	unsigned char x, y, z, octants;

	float px, py, pz;
	float w;
};

// Only the optional quadric solver stores these coefficients.
struct Quadric
{
	// a00*x^2 + a11*y^2 + a22*z^2 + 2*a10*xy + 2*a20*xz + 2*a21*yz + 2*b0*x + 2*b1*y + 2*b2*z + c
	float a00, a11, a22;
	float a10, a20, a21;
	float b0, b1, b2, c;
};

static void voxelAccumulate(Voxel& vox, float px, float py, float pz, float w)
{
	vox.px += px * w;
	vox.py += py * w;
	vox.pz += pz * w;
	vox.w += w;
}

static void voxelAccumulateQ(Quadric& q, float a, float b, float c, float d, float w)
{
	float aw = a * w;
	float bw = b * w;
	float cw = c * w;
	float dw = d * w;

	q.a00 += a * aw;
	q.a11 += b * bw;
	q.a22 += c * cw;
	q.a10 += a * bw;
	q.a20 += a * cw;
	q.a21 += b * cw;
	q.b0 += a * dw;
	q.b1 += b * dw;
	q.b2 += c * dw;
	q.c += d * dw;
}

static float voxelError(const Quadric& q, float x, float y, float z)
{
	float rx = (q.b0 + q.a10 * y) * 2.f + q.a00 * x;
	float ry = (q.b1 + q.a21 * z) * 2.f + q.a11 * y;
	float rz = (q.b2 + q.a20 * x) * 2.f + q.a22 * z;

	return fabsf(q.c + rx * x + ry * y + rz * z);
}

static bool voxelSolve(float& rx, float& ry, float& rz, const Voxel& vox, const Quadric& q, float lambda)
{
	// solve A*p = -b where A is the quadric matrix and b is the linear term
	float rw = lambda * vox.w;
	float a00 = rw + q.a00, a11 = rw + q.a11, a22 = rw + q.a22;
	float a10 = q.a10, a20 = q.a20, a21 = q.a21;
	float x0 = lambda * vox.px - q.b0, x1 = lambda * vox.py - q.b1, x2 = lambda * vox.pz - q.b2;

	float eps = 1e-6f * vox.w;

	// LDL decomposition: A = LDL^T
	float d0 = a00;
	float l10 = a10 / d0;
	float l20 = a20 / d0;

	float d1 = a11 - a10 * l10;
	float dl21 = a21 - a20 * l10;
	float l21 = dl21 / d1;

	float d2 = a22 - a20 * l20 - dl21 * l21;

	// solve L*y = x
	float y0 = x0;
	float y1 = x1 - l10 * y0;
	float y2 = x2 - l20 * y0 - l21 * y1;

	// solve D*z = y
	float z0 = y0 / d0;
	float z1 = y1 / d1;
	float z2 = y2 / d2;

	// substitute L^T*p = z
	rz = z2;
	ry = z1 - l21 * rz;
	rx = z0 - l10 * ry - l20 * rz;

	return fabsf(d0) > eps && fabsf(d1) > eps && fabsf(d2) > eps;
}

static float measureGrid(const float* vertex_positions_data, size_t vertex_count, size_t vertex_positions_stride, int resolution, float* out_offset)
{
	size_t vertex_stride_float = vertex_positions_stride / sizeof(float);

	float minv[3] = {FLT_MAX, FLT_MAX, FLT_MAX};
	float maxv[3] = {-FLT_MAX, -FLT_MAX, -FLT_MAX};

	for (size_t i = 0; i < vertex_count; ++i)
	{
		const float* v = vertex_positions_data + i * vertex_stride_float;

		for (int j = 0; j < 3; ++j)
		{
			float vj = v[j];

			minv[j] = minv[j] > vj ? vj : minv[j];
			maxv[j] = maxv[j] < vj ? vj : maxv[j];
		}
	}

	float extent = 0.f;

	extent = (maxv[0] - minv[0]) < extent ? extent : (maxv[0] - minv[0]);
	extent = (maxv[1] - minv[1]) < extent ? extent : (maxv[1] - minv[1]);
	extent = (maxv[2] - minv[2]) < extent ? extent : (maxv[2] - minv[2]);

	// small subvoxel padding keeps vertices inside the last valid voxel to avoid clamping correctness issues
	extent *= (resolution + 1e-2f) / float(resolution);

	// rescale extents to [0..resolution - 2], because the first and last voxels are used as empty padding
	float scale = extent == 0 ? 0.f : (resolution - 2) / extent;

	// center mesh in the grid; this improves voxelization for symmetric inputs
	for (int j = 0; j < 3; ++j)
		out_offset[j] = minv[j] - (extent - (maxv[j] - minv[j])) * 0.5f;

	return scale;
}

// Kitbasher: the dense grid has at most 256 columns, including an empty
// border on each side. The low bit of each word is its leftmost voxel.
struct RowMask
{
	unsigned int bits[8];
};

// The direct grid is already small enough for every voxel. Initialize
// only touched cells. Both grid layouts compact to the same row order.
template <bool Direct>
static unsigned int sampleVoxel(RowMask* mask, const unsigned char* grid, const unsigned int* rowmap, Voxel* voxels, unsigned int row, int column, int resolution)
{
	unsigned int index = row * resolution + column;
	if (Direct)
	{
		unsigned int& word = mask[row].bits[column >> 5];
		unsigned int bit = 1u << (column & 31);
		if (!(word & bit))
		{
			word |= bit;
			memset(&voxels[index], 0, sizeof(Voxel));
		}
		return index;
	}
	assert(grid[index] != 0 && grid[index] != 0xff);
	return rowmap[row] + (grid[index] - 1);
}

// Sample long, narrow triangles. Each rounded coordinate is monotone
// along the short edge. Find the end of a run by comparing the raw
// coordinates, since clamping before comparison could hide a crossing.
// The occupancy pass groups whole voxels, the second pass groups octants.
template <bool Accumulate, bool Direct = false>
static void voxelizeThin(RowMask* mask, const unsigned char* grid, const unsigned int* rowmap, Voxel* voxels, int resolution, float scale, int samples, float sr, float weight, bool along_u, float sx, float sy, float sz, float ex, float ey, float ez, float fx, float fy, float fz)
{
	struct Run
	{
		unsigned int cell;
		int end;
	};
	struct Point
	{
		int x, y, z;
	};
	// t is the fixed long-axis coordinate, k advances along the short axis.
	auto run = [&](int t, int k) -> Run
	{
		auto point = [&](int sample) -> Point
		{
			float su = float(along_u ? sample : t) * sr;
			float sv = float(along_u ? t : sample) * sr;
			float px = (sx + su * ex) + sv * fx;
			float py = (sy + su * ey) + sv * fy;
			float pz = (sz + su * ez) + sv * fz;
			return Point{int(px * (scale * 2)), int(py * (scale * 2)), int(pz * (scale * 2))};
		};
		Point p = point(k);
		auto same = [p](Point q)
		{
			return (((q.x ^ p.x) | (q.y ^ p.y) | (q.z ^ p.z)) >> (Accumulate ? 0 : 1)) == 0;
		};
		int end = samples - t;
		if (same(point(end)))
			end++;
		else
		{
			while (end - k > 1)
			{
				int mid = (end + k) / 2;
				if (same(point(mid)))
					k = mid;
				else
					end = mid;
			}
		}

		int cutoff = resolution - 3;
		int x = p.x >> 1, y = p.y >> 1, z = p.z >> 1;
		x = unsigned(x) < unsigned(cutoff) ? x : cutoff;
		y = unsigned(y) < unsigned(cutoff) ? y : cutoff;
		z = unsigned(z) < unsigned(cutoff) ? z : cutoff;
		unsigned int row = y + 1 + resolution * (z + 1);
		if (!Accumulate)
		{
			mask[row].bits[(x + 1) >> 5] |= 1u << ((x + 1) & 31);
			return Run{0, end};
		}
		unsigned int cell = sampleVoxel<Direct>(mask, grid, rowmap, voxels, row, x + 1, resolution);
		voxels[cell].octants |= 1 << ((p.x & 1) | ((p.y & 1) << 1) | ((p.z & 1) << 2));
		return Run{cell, end};
	};

	// Only the first pass can change iteration order. The centroid needs
	// every multiply and add, in the original u-major order.
	if (!Accumulate)
	{
		for (int t = 0; t <= samples; ++t)
			for (int k = 0; k <= samples - t;)
				k = run(t, k).end;
		return;
	}

	// At most two samples per grid cell, plus the far endpoint. With
	// a short u edge each column keeps its run across successive rows.
	assert(samples <= 2 * 256);
	Run columns[2 * 256 + 1];
	if (along_u)
		for (int v = 0; v <= samples; ++v)
			columns[v] = run(v, 0);
	for (int u = 0; u <= samples; ++u)
	{
		float su = float(u) * sr;
		float rx = sx + su * ex, ry = sy + su * ey, rz = sz + su * ez;
		if (along_u)
		{
			for (int v = 0; v <= samples - u; ++v)
			{
				if (u == columns[v].end)
					columns[v] = run(v, u);
				float sv = float(v) * sr;
				voxelAccumulate(voxels[columns[v].cell], rx + sv * fx, ry + sv * fy, rz + sv * fz, weight);
			}
		}
		else
		{
			for (int v = 0; v <= samples - u;)
			{
				Run r = run(u, v);
				Voxel& vox = voxels[r.cell];
				for (; v < r.end; ++v)
				{
					float sv = float(v) * sr;
					voxelAccumulate(vox, rx + sv * fx, ry + sv * fy, rz + sv * fz, weight);
				}
			}
		}
	}
}

template <bool Accumulate, bool Direct = false>
static void voxelize(RowMask* mask, const unsigned char* grid, const unsigned int* rowmap, Voxel* voxels, Quadric* quadrics, const unsigned int* indices, size_t index_count, const float* vertex_positions, size_t vertex_count, size_t vertex_positions_stride, int resolution, float scale, const float offset[3], unsigned int options)
{
	(void)vertex_count;

	size_t vertex_stride_float = vertex_positions_stride / sizeof(float);

	for (size_t i = 0; i < index_count; i += 3)
	{
		unsigned int a = indices[i + 0], b = indices[i + 1], c = indices[i + 2];
		assert(a < vertex_count && b < vertex_count && c < vertex_count);

		const float* va = vertex_positions + a * vertex_stride_float;
		const float* vb = vertex_positions + b * vertex_stride_float;
		const float* vc = vertex_positions + c * vertex_stride_float;

		float ex = vb[0] - va[0], ey = vb[1] - va[1], ez = vb[2] - va[2];
		float fx = vc[0] - va[0], fy = vc[1] - va[1], fz = vc[2] - va[2];
		float gx = vc[0] - vb[0], gy = vc[1] - vb[1], gz = vc[2] - vb[2];

		// use maximum edge length to establish sampling rate
		float el2 = ex * ex + ey * ey + ez * ez;
		float fl2 = fx * fx + fy * fy + fz * fz;
		float gl2 = gx * gx + gy * gy + gz * gz;

		float max_edge = el2 > fl2 ? el2 : fl2;
		max_edge = max_edge > gl2 ? max_edge : gl2;
		max_edge = sqrtf(max_edge);

		// we target 2 samples per voxel edge which should be enough to hit all voxels at any rotation
		int samples = int(max_edge * scale * 2.f);
		samples = samples > 1 ? samples : 1;
		samples = samples < resolution * 2 ? samples : resolution * 2;

		// normal is used to compute area for weighting as well as for the quadric
		float nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
		float area = sqrtf(nx * nx + ny * ny + nz * nz);

		// skip degenerate triangles; they don't contribute to voxelization and may result in NaN when computing voxel centroid
		if (area == 0.f)
			continue;

		float ns = 1.f / area;
		nx *= ns, ny *= ns, nz *= ns;

		float sx = va[0] - offset[0], sy = va[1] - offset[1], sz = va[2] - offset[2];
		float sr = 1.f;
		float weight = area / float((samples + 1) * (samples + 2));

		// this division is on a critical path, and for dense input meshes the branch is almost never taken so it's worth skipping it
		if (samples > 1)
			sr = 1.f / float(samples);

		// Run lookup pays off on long strips at roughly 48:1 or narrower.
		// Leave the solve and debug passes on the general sampler.
		if (samples >= 32 && options == 0 && (el2 < fl2 ? el2 : fl2) <= max_edge * max_edge / (48.f * 48.f))
		{
			voxelizeThin<Accumulate, Direct>(mask, grid, rowmap, voxels, resolution, scale, samples, sr, weight, el2 < fl2, sx, sy, sz, ex, ey, ez, fx, fy, fz);
			continue;
		}

		// Keep the lookup inline in WASM, including the three-sample case.
		auto sample = [&](float px, float py, float pz) __attribute__((always_inline))
		{
			// compute coordinates with an extra bit to use in octant mask
			int hx = int(px * (scale * 2));
			int hy = int(py * (scale * 2));
			int hz = int(pz * (scale * 2));
			int x = hx >> 1, y = hy >> 1, z = hz >> 1;

			// safety: rounding errors and non-finite inputs may produce out of bounds coordinates, so we clamp them
			int cutoff = resolution - 3;
			x = unsigned(x) < unsigned(cutoff) ? x : cutoff;
			y = unsigned(y) < unsigned(cutoff) ? y : cutoff;
			z = unsigned(z) < unsigned(cutoff) ? z : cutoff;

			unsigned int row = y + 1 + resolution * (z + 1);

			if (Accumulate)
			{
				unsigned int cell = sampleVoxel<Direct>(mask, grid, rowmap, voxels, row, x + 1, resolution);
				Voxel& vox = voxels[cell];

				if (options & (meshopt_RemeshSolve | meshopt_RemeshInternalDebug))
				{
					vox.x = (unsigned char)x;
					vox.y = (unsigned char)y;
					vox.z = (unsigned char)z;
				}
				vox.octants |= 1 << ((hx & 1) | ((hy & 1) << 1) | ((hz & 1) << 2));

				voxelAccumulate(vox, px, py, pz, weight);

				if (options & meshopt_RemeshSolve)
				{
					float distance = nx * px + ny * py + nz * pz;
					voxelAccumulateQ(quadrics[cell], nx, ny, nz, -distance, weight);
				}
			}
			else
			{
				mask[row].bits[(x + 1) >> 5] |= 1u << ((x + 1) & 31);
			}
		};

		// A sub-voxel triangle has only three samples. Keep the order of
		// the nested loops, including the same single-precision rounding.
		if (samples == 1 && options == 0)
		{
			sample(sx, sy, sz);
			sample(sx + fx, sy + fy, sz + fz);
			sample(sx + ex, sy + ey, sz + ez);
		}
		else
		{
			for (int u = 0; u <= samples; ++u)
			{
				float su = float(u) * sr;
				float rx = sx + su * ex, ry = sy + su * ey, rz = sz + su * ez;
				for (int v = 0; v <= samples - u; ++v)
				{
					float sv = float(v) * sr;
					sample(rx + sv * fx, ry + sv * fy, rz + sv * fz);
				}
			}
		}
	}
}

static size_t rowpack(unsigned char* grid, unsigned int* rowmap, const RowMask* mask, int resolution, Voxel* direct)
{
	size_t result = 0;
	size_t slice = size_t(resolution) * size_t(resolution);
	int words = (resolution + 31) / 32;

	// Every occupied voxel receives its original ordinal within the row.
	// An interior cell without samples remains 0xff for the octant decider.
	memset(grid, 0xff, slice * resolution);
	for (size_t i = 0; i < slice; ++i)
	{
		unsigned char* data = grid + i * size_t(resolution);
		int count = 0;
		for (int w = 0; w < words; ++w)
			for (unsigned int v = mask[i].bits[w]; v; v &= v - 1)
				{
					int x = w * 32 + __builtin_ctz(v);
					// Forward traversal never overwrites a later source cell.
					if (direct)
						direct[result + count] = direct[i * resolution + x];
					data[x] = (unsigned char)++count;
				}
		assert(count < 255);
		rowmap[i] = count ? unsigned(result) : ~0u;
		result += count;
	}

	return result;
}

static void solidifyQueue(unsigned int row, unsigned int* worklist, unsigned char* queued, size_t& pending)
{
	if (queued[row])
		return;

	queued[row] = 1;
	worklist[pending++] = row;
}

// Bits strictly before the first occupied cell or after the last.
static unsigned int beforeFirst(unsigned int value)
{
	return (value & -value) - 1;
}

static unsigned int afterLast(unsigned int value)
{
	return value ? ~(~0u >> __builtin_clz(value)) : ~0u;
}

static void solidify(RowMask* solid, const RowMask* mask, const unsigned int* rowmap, unsigned int* worklist, unsigned char* queued, int resolution)
{
	const int words = (resolution + 31) / 32;
	const size_t slice = size_t(resolution) * resolution;
	memset(queued, 0, slice);
	memset(solid, 0, slice * sizeof(RowMask));

	// Only runs between two samples can be enclosed along X.
	size_t pending = 0;
	for (unsigned int row = 0; row < slice; ++row)
	{
		if (rowmap[row] == ~0u)
			continue;

		const unsigned int* surface = mask[row].bits;
		unsigned int* fill = solid[row].bits;
		int lo = 0, hi = words - 1;
		while (!surface[lo])
			++lo;
		while (!surface[hi])
			--hi;
		for (int w = lo; w <= hi; ++w)
			fill[w] = ~0u;
		fill[lo] &= ~beforeFirst(surface[lo]);
		fill[hi] &= ~afterLast(surface[hi]);
		solidifyQueue(row, worklist, queued, pending);
	}

	// A gap is outside as soon as any one cell touches the exterior across
	// Y or Z. Clear the whole gap, and revisit only its neighboring rows.
	while (pending)
	{
		unsigned int row = worklist[--pending];
		queued[row] = 0;
		const unsigned int neighbors[4] = {row - 1, row + 1, row - resolution, row + resolution};
		const unsigned int* surface = mask[row].bits;
		unsigned int* fill = solid[row].bits;
		bool changed = false;
		for (int w = 0; w < words; ++w)
		{
			unsigned int gap = fill[w] & ~surface[w];
			if (!gap)
				continue;
			unsigned int enclosed = solid[row - 1].bits[w] & solid[row + 1].bits[w] & solid[row - resolution].bits[w] & solid[row + resolution].bits[w];
			for (unsigned int outside = gap & ~enclosed; outside; outside &= fill[w])
			{
				int lo = w, hi = w;
				unsigned int left = surface[w] & beforeFirst(outside);
				unsigned int right = surface[w] & ~beforeFirst(outside);
				while (!left)
					left = surface[--lo];
				while (!right)
					right = surface[++hi];
				if (lo == hi)
					fill[lo] &= ~(afterLast(left) & beforeFirst(right));
				else
				{
					fill[lo] &= ~afterLast(left);
					fill[hi] &= ~beforeFirst(right);
					for (int i = lo + 1; i < hi; ++i)
						fill[i] = 0;
				}
				changed = true;
			}
		}
		if (changed)
			for (int k = 0; k < 4; ++k)
				if (rowmap[neighbors[k]] != ~0u)
					solidifyQueue(neighbors[k], worklist, queued, pending);
	}
}

static void solve(Voxel* voxels, const Quadric* quadrics, size_t voxel_count, float scale, unsigned int options)
{
	// regularization factor is a tradeoff between solve stability/uniformity and adherence to the original surface
	float factor = 3e-2f;

	// cutoff is a squared distance in model space; sqrt(3)/scale is the voxel diagonal
	float cutoff = 3.f / (scale * scale);
	float rscale = 1.f / scale;

	size_t solved = 0;

	for (size_t i = 0; i < voxel_count; ++i)
	{
		Voxel& vox = voxels[i];
		float px = vox.px / vox.w, py = vox.py / vox.w, pz = vox.pz / vox.w;

		// voxel corner, used for clamping and debug visualization
		float cx = vox.x * rscale;
		float cy = vox.y * rscale;
		float cz = vox.z * rscale;

		if (options & meshopt_RemeshSolve)
		{
			// compute minimizing point; this includes regularization to stabilize the solve
			float sx, sy, sz;
			if (voxelSolve(sx, sy, sz, vox, quadrics[i], factor))
			{
				float d = (sx - px) * (sx - px) + (sy - py) * (sy - py) + (sz - pz) * (sz - pz);

				// reject solutions that move the vertex too far from voxel centroid; this is a safety net in case regularization is insufficient
				if (d < cutoff)
				{
					// use a clamped solution to reduce intersections
					px = sx > cx ? sx : cx;
					px = px < cx + rscale ? px : cx + rscale;
					py = sy > cy ? sy : cy;
					py = py < cy + rscale ? py : cy + rscale;
					pz = sz > cz ? sz : cz;
					pz = pz < cz + rscale ? pz : cz + rscale;

					solved++;
				}
			}
		}

		if (options & meshopt_RemeshInternalDebug)
		{
			px = cx + 0.5f * rscale;
			py = cy + 0.5f * rscale;
			pz = cz + 0.5f * rscale;
		}

		vox.px = px;
		vox.py = py;
		vox.pz = pz;
	}

	(void)solved;

#if TRACE
	if (options & meshopt_RemeshSolve)
		printf("remesher: solved %zu/%zu voxels\n", solved, voxel_count);
#endif
}

static void emitVertex(float* result, int x, int y, int z, int corner, const unsigned char* grid, const unsigned int* rowmap, const Voxel* voxels, int resolution, const float offset[3])
{
	int ox = corner & 1, oy = (corner >> 1) & 1, oz = (corner >> 2) & 1;

	size_t row = (y + oy) + size_t(resolution) * (z + oz);
	size_t idx = (x + ox) + size_t(resolution) * row;

	assert(grid[idx] != 0 && grid[idx] != 0xff);
	const Voxel& vox = voxels[rowmap[row] + (grid[idx] - 1)];

	result[0] = vox.px + offset[0];
	result[1] = vox.py + offset[1];
	result[2] = vox.pz + offset[2];
}

static bool octantDecider(int x, int y, int z, int cube, const unsigned char* grid, const unsigned int* rowmap, const Voxel* voxels, int resolution)
{
	for (int c = 0; c < 8; ++c)
		if (cube & (1 << c))
		{
			int ox = c & 1, oy = (c >> 1) & 1, oz = (c >> 2) & 1;

			size_t row = (y + oy) + size_t(resolution) * (z + oz);
			size_t idx = (x + ox) + size_t(resolution) * row;

			assert(grid[idx] != 0);

			// note: unlike vertex emission, which never consults interior occupied corners, here we need to skip corners without an occupied voxel
			if (grid[idx] == 0xff)
				continue;

			const Voxel& vox = voxels[rowmap[row] + (grid[idx] - 1)];

			// test octant contained within the cell (opposite of the corner index)
			if (vox.octants & (1 << (7 - c)))
				return false;
		}

	// select alternate configuration if *all* octants are empty
	return true;
}

static bool quadricDecider(int x, int y, int z, int cube, const unsigned char* grid, const unsigned int* rowmap, const Voxel* voxels, const Quadric* quadrics, int resolution, float rscale)
{
	// quads are encoded implicitly as 0xabc 0xcbd
	unsigned int quad = (kTriangleTable[cube][0][0] << 4) | (kTriangleTable[cube][0][1] & 0xf);

	unsigned int corner[4];

	for (int i = 0; i < 4; ++i)
	{
		int c = (quad >> (12 - i * 4)) & 0xf;
		size_t row = (y + ((c >> 1) & 1)) + size_t(resolution) * (z + ((c >> 2) & 1));
		size_t idx = (x + (c & 1)) + size_t(resolution) * row;

		assert(grid[idx] != 0 && grid[idx] != 0xff);
		corner[i] = rowmap[row] + (grid[idx] - 1);
	}

	// accumulate the quadrics of all four corners; we sum (a+d)+(b+c) to get the same results on both sides of thin sheets
	const Quadric *va = &quadrics[corner[0]], *vb = &quadrics[corner[1]], *vc = &quadrics[corner[2]], *vd = &quadrics[corner[3]];

	Quadric sum = {};
	sum.a00 = (va->a00 + vd->a00) + (vb->a00 + vc->a00), sum.a11 = (va->a11 + vd->a11) + (vb->a11 + vc->a11), sum.a22 = (va->a22 + vd->a22) + (vb->a22 + vc->a22);
	sum.a10 = (va->a10 + vd->a10) + (vb->a10 + vc->a10), sum.a20 = (va->a20 + vd->a20) + (vb->a20 + vc->a20), sum.a21 = (va->a21 + vd->a21) + (vb->a21 + vc->a21);
	sum.b0 = (va->b0 + vd->b0) + (vb->b0 + vc->b0), sum.b1 = (va->b1 + vd->b1) + (vb->b1 + vc->b1), sum.b2 = (va->b2 + vd->b2) + (vb->b2 + vc->b2);
	sum.c = (va->c + vd->c) + (vb->c + vc->c);

	// evaluate error for midpoints of primary (bc) and alternate (ad) diagonal
	const Voxel &a = voxels[corner[0]], &b = voxels[corner[1]], &c = voxels[corner[2]], &d = voxels[corner[3]];
	float weight = (a.w + d.w) + (b.w + c.w);
	float error0 = voxelError(sum, (b.px + c.px) * 0.5f, (b.py + c.py) * 0.5f, (b.pz + c.pz) * 0.5f);
	float error1 = voxelError(sum, (a.px + d.px) * 0.5f, (a.py + d.py) * 0.5f, (a.pz + d.pz) * 0.5f);

	// select alternate configuration if it is clearly better and if the primary error is not too small, to avoid excessive flips
	return error0 > weight * (0.1f * 0.1f * rscale * rscale) && error1 < error0 * (0.85f * 0.85f);
}

// Include the next column for cubes crossing a word boundary. At the
// right edge the extra bit is zero because column zero is always empty.
static unsigned long long columns(const RowMask& row, int word)
{
	return row.bits[word] | (static_cast<unsigned long long>(row.bits[(word + 1) & 7]) << 32);
}

static size_t polygonize(const RowMask* solid, float* destination, size_t max_triangle_count, const unsigned char* grid, const unsigned int* rowmap, const Voxel* voxels, const Quadric* quadrics, int resolution, float scale, const float offset[3], unsigned int options)
{
	size_t result = 0;
	float rscale = 1.f / scale;
	int words = (resolution + 31) / 32;

	assert(gRemeshTablesInitialized);

	for (int z = 0; z < resolution - 1; ++z)
		for (int y = 0; y < resolution - 1; ++y)
		{
			size_t row = y + size_t(resolution) * z;
			if ((rowmap[row] & rowmap[row + 1] & rowmap[row + resolution] & rowmap[row + resolution + 1]) == ~0u)
				continue;

			for (int w = 0; w < words; ++w)
			{
				unsigned long long a = columns(solid[row], w), b = columns(solid[row + 1], w);
				unsigned long long c = columns(solid[row + resolution], w), d = columns(solid[row + resolution + 1], w);
				unsigned long long any = a | b | c | d, all = a & b & c & d;
				// Visit only cubes with both filled and empty corners, still in X order.
				unsigned int active = unsigned((any | (any >> 1)) & ~(all & (all >> 1)));
				for (; active; active &= active - 1)
				{
					int bit = __builtin_ctz(active);
					int x = w * 32 + bit;
					int cube = int(((a >> bit) & 3) | (((b >> bit) & 3) << 2) | (((c >> bit) & 3) << 4) | (((d >> bit) & 3) << 6));
					assert(x < resolution - 1 && cube != 0 && cube != 255);

					if (!destination)
					{
						// fast path: we can statically determine the upper bound on triangles the loop below will output based on cube configuration
						result += kTriangleCount[cube];
						continue;
					}

					// deciders are only evaluated for cells with an alternate configuration to reduce overhead
					int alt = 0;

					if (kTriangleAlt[cube] == 1)
						alt = octantDecider(x, y, z, cube, grid, rowmap, voxels, resolution);
					else if (kTriangleAlt[cube] == 2 && (options & meshopt_RemeshSolve))
						alt = quadricDecider(x, y, z, cube, grid, rowmap, voxels, quadrics, resolution, rscale);

					const unsigned short* tris = kTriangleTable[cube][alt];

					for (int i = 0; tris[i]; ++i)
					{
						// note: we only emit the triangle if we have space for it, but we count it regardless for consistent capacity estimation
						if (result < max_triangle_count)
						{
							unsigned short tri = tris[i];

							emitVertex(&destination[result * 9 + 0], x, y, z, (tri >> 8) & 0xf, grid, rowmap, voxels, resolution, offset);
							emitVertex(&destination[result * 9 + 3], x, y, z, (tri >> 4) & 0xf, grid, rowmap, voxels, resolution, offset);
							emitVertex(&destination[result * 9 + 6], x, y, z, (tri >> 0) & 0xf, grid, rowmap, voxels, resolution, offset);
						}

						result++;
					}
				}
			}
		}

	return result;
}

} // namespace meshopt

size_t meshopt_remesh(float* destination, size_t max_triangle_count, const unsigned int* indices, size_t index_count, const float* vertex_positions, size_t vertex_count, size_t vertex_positions_stride, int resolution, unsigned int options)
{
	using namespace meshopt;

	assert(destination || max_triangle_count == 0);
	assert(index_count % 3 == 0);
	assert(vertex_positions_stride >= 12 && vertex_positions_stride <= 256);
	assert(vertex_positions_stride % sizeof(float) == 0);
	assert(resolution >= 4 && resolution <= 256);

	meshopt_Allocator allocator;

	// measure voxel grid to compute position => voxel mapping
	float offset[3] = {};
	float scale = measureGrid(vertex_positions, vertex_count, vertex_positions_stride, resolution, offset);

	// Rasterize triangles into the voxel grid. The two-pass sampler initially tags occupied voxels.
	size_t rows = size_t(resolution) * size_t(resolution);
	unsigned char* grid = allocator.allocate<unsigned char>(rows * resolution);
	RowMask* mask = allocator.allocate<RowMask>(rows);
	memset(mask, 0, rows * sizeof(RowMask));

	// The full grid fits the occupied-voxel budget up through 128 cubed.
	// Prefer one sampling pass for dense inputs with at least one corner per two cells.
	size_t cells = rows * resolution;
	bool direct = destination && options == 0 && cells <= 2097152 && index_count >= cells / 2;
	Voxel* voxels = NULL;
	if (direct)
	{
		voxels = allocator.allocate<Voxel>(cells);
		voxelize<true, true>(mask, NULL, NULL, voxels, NULL, indices, index_count, vertex_positions, vertex_count, vertex_positions_stride, resolution, scale, offset, options);
	}
	else
		voxelize<false>(mask, NULL, NULL, NULL, NULL, indices, index_count, vertex_positions, vertex_count, vertex_positions_stride, resolution, scale, offset, options);

	// compute row offsets for occupied voxels; also stores ~0u for empty rows to accelerate further processing
	unsigned int* rowmap = allocator.allocate<unsigned int>(rows);
	size_t voxel_count = rowpack(grid, rowmap, mask, resolution, voxels);

#if TRACE
	printf("remesher: %zu voxels occupied\n", voxel_count);
#endif

	// A two-pass sampler needs storage only at occupied cells. Count-only calls skip this allocation.
	Quadric* quadrics = NULL;

	if (destination && !direct)
	{
		// Retain the original limit of 128 MiB divided by 64 bytes per voxel.
		static_assert(sizeof(Voxel) <= 20, "Dense voxels must fit in 40 MiB.");
		static_assert(sizeof(Quadric) <= 40, "Optional quadrics must fit in 80 MiB.");
		if (voxel_count > 2097152)
			return size_t(-1);

		voxels = allocator.allocate<Voxel>(voxel_count);
		memset(voxels, 0, voxel_count * sizeof(Voxel));
		if (options & meshopt_RemeshSolve)
		{
			quadrics = allocator.allocate<Quadric>(voxel_count);
			memset(quadrics, 0, voxel_count * sizeof(Quadric));
		}
	}

	RowMask* solid = mask;
	if ((options & meshopt_RemeshShell) == 0)
	{
		solid = allocator.allocate<RowMask>(rows);
		unsigned int* worklist = allocator.allocate<unsigned int>(rows);
		unsigned char* queued = allocator.allocate<unsigned char>(rows);
		solidify(solid, mask, rowmap, worklist, queued, resolution);
	}

	// accumulate voxel positions: in the second pass, this computes enough data in each voxel to calculate positions
	if (voxels && !direct)
		voxelize<true>(NULL, grid, rowmap, voxels, quadrics, indices, index_count, vertex_positions, vertex_count, vertex_positions_stride, resolution, scale, offset, options);

	// compute final voxel positions; each voxel has a single resulting position that will be emitted during polygonization
	if (voxels)
		solve(voxels, quadrics, voxel_count, scale, options);

	// output triangles from the voxel grid; if destination is NULL, this still counts the number of triangles that would be generated
	size_t result = polygonize(solid, destination, max_triangle_count, grid, rowmap, voxels, quadrics, resolution, scale, offset, options);

#if TRACE
	printf("remesher: %zu triangles (%zu capacity)\n", result, max_triangle_count);
#endif

	return result;
}
