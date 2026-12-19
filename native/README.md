# Optional native mesh kernels

`meshoptimizer/` contains source files from `zeux/meshoptimizer` tag `v1.3`,
commit `9e1f07b159d3cb777f1c67ed31fc11fd117986f4`, under its included MIT license.
The dense remesher uses row masks and checks the 2,097,152 occupied voxel
limit before allocating up to 120 MiB for the surface. The simplifier reuses
adjacency and skips redundant checks on manifold edges. Keep the native and
WebAssembly sources aligned using `src/vendor/meshoptimizer/README.md`.

`mesh-kernel.cpp` is Kitbasher's bounded, one-job binary stdin/stdout adapter.
It reduces indexed meshes, including colors and locked borders, or remeshes into
an arena of at most one million triangles at resolutions 24 through 256. It
validates dimensions, finite data and index bounds before entering the kernel.
It reads no scene files and opens no network connections.

Build with `npm run build:native`. Use `KITBASHER_NATIVE_MESH=1` when launching the
local host to opt into native reduction; `all` additionally enables remeshing
and small inputs for profiling. Missing/failed helpers fall back to WASM.

The parent server owns each native process, so cancellation kills it before
terminating the compute worker. The protocol uses little-endian float32/uint32
on x64 and arm64. Compilation uses `-ffp-contract=off` and no fast-math; run the
native equivalence tests on each supported architecture/compiler before shipping
its binary. Only macOS ARM64 has been validated in this change.

## Geometry WebAssembly

The browser, workers and server bundles use the checked-in modules
`src/core/*-wasm.ts`. Rebuild them with `node scripts/build-geometry-wasm.mjs`
after editing any of the following sources.

- `packing.c` finds identical positions and checks flat normals for scene saves.
  It writes meshoptimizer 1.3 index sequences and level 1 vertex blocks for
  12-byte triples (see [license](../src/vendor/meshoptimizer/LICENSE.md)).
  The encoder reuses the hash buckets after the last lookup. Separate
  attributes use at most 25 MiB per block. On reopen, it expands shared
  positions and computes missing flat normals. Stored normals take precedence.
- `topology.c` checks unsigned triangle indices in 256 KiB tiles and walks
  corners in face order. It computes indexed normals with Float32 rounding
  after each addition. Sampled normals still include triangles anywhere
  in the index buffer. It also measures packed boxes and validates coordinates in
  64 KiB tiles. Minima and maxima preserve signed zero and propagate NaN.
  Sphere distances use double precision and the same addition order as Three.
  Only a synchronous batch shares the scratch page and stack.
  The kernel shares `position-table.h` with the scene encoder
  so editing workers can omit the codec. Exact export, seam welding and Boolean operations use their
  own comparison rules. More than 2.5 million distinct positions or a quantized
  value outside the signed 32-bit range falls back to JavaScript.
- `proximity.c` sweeps distances through a preview grid.
- `refine.c` computes curvature, gathers weighted neighborhoods, filters face
  normals and sharpens bends. Dense reconstruction passes accumulate each
  face in triangle order and use the host's `Math.hypot` to normalize the
  results. Sparse edits and partial topologies retain the local calculation.
  Reconstruction shares one padded adjacency graph between displacement
  and bend smoothing. Compute X and Y together, then pair the signed bend
  and confidence when smoothing across the same edges.
  Sphere, cylinder and cone fits evaluate pairs of finite differences, keeping
  the sample order in every matrix entry. Cone fits use the host's cosine,
  sine and distance behind the apex. Fits can reuse a 128 KiB workspace
  after its previous owner releases it, until the next microtask.
  Whole-mesh noise estimates reuse vertex normals across overlapping
  samples. The quadric fit projects independent columns in pairs, keeping
  each sum in order. The 64 MiB workspace can fit up to 16,384 vertices
  per sample. Larger samples retry in TypeScript.
  Square uses the same binary heap as Warp in `distance-heap.h`. It keeps
  the three nearest distinct plane patches per vertex and remembers the
  source vertex that won each tie. Edge lengths use the host's `Math.hypot`.
  If the search needs more than three queued entries per mesh vertex in
  total, it restarts with the growable TypeScript heap.
- `spatial.c` builds a packed triangle index for three-mesh-bvh 0.9.18.
  It also refits indexed geometry in reverse node order. Only a complete
  refit is copied back to the original tree.
- `warp.c` binds and solves a deformation grid and evaluates drag previews.
  The binding search puts its distance queue at the end of linear memory.
  When full, it grows in place up to 32 MiB within the 128 MiB job limit.
  Read the result through fresh views after growth. An unsuccessful grow
  returns control to the portable search with the same ordering for ties.
  The local step processes two independent rotations at a time, preserving
  the original order of accumulation and each node's convergence test. It
  uses the host sine and cosine functions for larger angles. Edge weights
  and rotation matrices belong to the current rest pose. The matrix and
  rotation workspaces share the 128 MiB kernel allocation limit.

The script needs Clang with a wasm32 target and `wasm-ld`. Set `CLANG` and
`WASM_LD` to override their paths. Keep the default floating-point order
and disable fused multiply-add.

Each job has private memory capped at 128 MiB. All kernels except proximity
use SIMD. Warp shares work vectors with JavaScript across drag frames.
All six fall back to JavaScript if the module cannot run. The separate
meshoptimizer codec used by scene files still requires WebAssembly.

Compare the compiled and fallback paths with
`npx vitest run tests/unit/{scene-format,proximity-kernel,refine-kernel,spatial-kernel,warp-solve}.test.ts`.
