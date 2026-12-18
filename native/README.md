# Optional native mesh kernels

`meshoptimizer/` contains source files from `zeux/meshoptimizer` tag `v1.3`,
commit `9e1f07b159d3cb777f1c67ed31fc11fd117986f4`, under its included MIT license.
The remesher has a Kitbasher patch that caps occupied-voxel storage at 128 MiB
before allocation. Keep this patch aligned with `src/vendor/meshoptimizer/`.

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

## Refine WebAssembly

The browser, workers and server bundles use the checked-in bytes in
`src/core/refine-wasm.ts`. Rebuild them after changing `native/refine.c` with
`node scripts/build-refine-wasm.mjs`. The script needs Clang with a wasm32
target and `wasm-ld`. Set `CLANG` and `WASM_LD` to override their paths.
Keep the default floating-point order and disable fused multiply-add.
Run `npx vitest run tests/unit/refine-kernel.test.ts` to compare results with
the JavaScript path. The private working memory is capped at 128 MiB per job.
