# Meshoptimizer 1.3.0 binding

Vendored from `zeux/meshoptimizer`, tag `v1.3`, commit
`9e1f07b159d3cb777f1c67ed31fc11fd117986f4`, under the adjacent MIT license.
The unmodified JavaScript file has SHA-256
`c3098ee4cb4fc242b84f064c88898e76e44bf58b0e1f693507f323c08cdbb5ed`.

Kitbasher's remesh binding accepts an output capacity (at most one million
triangles), allocates once, and rejects overflow before reading the result.
This skips the original count-only call. The shared C++ kernel records
sampled voxels in bit masks, fills enclosed spans and visits only cubes with
both filled and empty corners. It retains the original sample and output
order. Coordinate bytes fit because each row has at most 254 samples
between two empty boundary cells.

On long triangles with an edge at most 1/48 of the longest side, the
default sampler groups runs of points in the same voxel or octant. Rounded
coordinates are monotone along that edge. Binary search finds each boundary
using the same single-precision coordinates as the general sampler. Centroid
updates still visit every sample in the original order.

For dense inputs with at least one triangle corner per two grid cells, the
default sampler can accumulate positions on the first pass if the entire
grid fits the 2,097,152 voxel limit. It reserves the grid, initializes
touched cells and compacts them in row order. This can use more memory than
storing only occupied cells. The two-pass sampler checks the same limit
before allocating its occupied cells.

Centroid and octant data use at most 40 MiB. Only the optional quadric
solver allocates its extra 80 MiB. At resolution 256 the byte grid
takes 16 MiB, both sets of row masks take 4 MiB and the row map and queue
take less than 1 MiB. Including the output arena, remeshing workspace is
bounded to about 96 MiB by default or 176 MiB with the solver, excluding
input, preparation and the returned mesh.

Reduction reuses initial adjacency when every position has a unique index.
Triangles with three manifold corners can emit one candidate per descending
edge. When every vertex is manifold and there are no attributes, the kernel
scores both directions during that traversal. Other edges still use the
upstream seam, border, lock and attribute rules. Keep candidate order, tie
handling, the capacity check and the error limits aligned with upstream.

For the reusable preview worker, two additional WASM exports prepare one
immutable, uncolored source and reduce it to different targets. They require
positions welded by `generatePositionRemap`. The preview therefore skips the
second position hash. The general kernel still accepts duplicate positions.
The worker owns that instance and its entire heap. A change to the source or border
rule invalidates the preparation. Each attempt begins with the same sorted
candidates, copies only the mutable quadrics and boundary loops, and uses
fresh scratch for the later passes. No collapse is shared between targets.

The wrapper in [prepared-reduction.ts](../../core/prepared-reduction.ts)
budgets 32 MiB for the initial data, with a further 32 MiB for scratch.
These limits apply to the private instance. The regular module, original
scene and result buffers are separate. Keep the byte estimates in sync
with the structure sizes and candidate bound in `simplifier.cpp`.
The exports use Clang's WebAssembly export attributes and need no additional
linker flags.

The binding initializes on first use. A dedicated worker may receive the
compiled module from a previous job. Each instance allocates a separate
heap. If cloning the module fails, the worker uses the embedded bytes.

To regenerate the embedded WASM from this repository's root, use a clean
checkout of the pinned upstream commit and WASI SDK 32.0. Set
`meshoptimizer_checkout` and `wasi_sdk_dir` to their absolute paths, then run:

```sh
cp native/meshoptimizer/remesher.cpp "$meshoptimizer_checkout/src/remesher.cpp"
cp native/meshoptimizer/simplifier.cpp "$meshoptimizer_checkout/src/simplifier.cpp"
make -C "$meshoptimizer_checkout" WASI_SDK="$wasi_sdk_dir" build/simplifier.wasm
python3 "$meshoptimizer_checkout/tools/wasmpack.py" patch \
  src/vendor/meshoptimizer/simplifier.js wasm < "$meshoptimizer_checkout/build/simplifier.wasm"
```

Upgrade the WASM and native source together and run kernel equivalence tests.
Keep fast-math and floating-point contraction disabled in native builds.
