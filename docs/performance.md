# Workbench performance

## How to compare builds

The baseline is `b4afd49`. Use the same machine, browser, GPU, display scale,
versions of dependencies and input data on both sides. Run timing tests one
at a time. Versioned files, live sessions and user documents have different
caching rules, so distinguish fresh visits, repeat visits and repeat edits.

A three-round performance council reviewed the workflow inventory, correctness
requirements and measurement plan. All three reviewers agreed to report each
operation separately. A twofold result means the new median is at most half
the old median for the same work. A long artificial wait in one workflow
must never determine the result for the entire editor. Check the slow end of
the distribution, first use and output fidelity as well as the median.

The reference machine has an Apple M3, eight CPU cores and 24 GB of memory.
Tests use Node 26.13.1 and Chrome 159.0.8154.110. The fixtures are synthetic
and deterministic. They exercise dense meshes, deep assemblies and many
independent parts. A slower device, different scan topology, physical headset
or remote service can change the results.

### Browser and host

```sh
npm ci
npm run build
node scripts/benchmark-load.mjs
KITBASHER_LIVE_LOAD=1 node scripts/benchmark-load.mjs
npm run test:e2e:workflows
npm run test:e2e:lighting
```

Pass two production `dist` directories to the load script to alternate builds
within one run. For live tests, put each matching `dist-mcp` next to its
`dist` directory. The script creates a disposable server with a fresh Scout
sample and uses the standard MCP client. It never joins an existing session.
The workflow and lighting suites accept `KITBASHER_LIGHTING_ROOT` pointing
at another source tree with the same dependencies.

- **Readiness** uses fresh 1440 × 1000 browser contexts. The clock starts at
  workbench navigation, includes drawing Scout to the visible WebGL framebuffer
  and ends at the following animation frame. A canvas click must select the
  right shoulder. The pick time includes automation overhead. The network
  simulation uses 10 Mbps down, 5 Mbps up and 40 ms latency. It does not model
  DNS, CDN routing or the whole Internet.
- **Import** starts at the dialog's final Import button. It ends when all rows
  appear. The files each have 1,200 binary STL triangles. A live trial also
  opens the session in a second tab and times transfer from the first mesh
  upload to the host accepting the edit. The host must have all 35 parts.
- **Interaction** includes updating the store, React, drawing and a GPU pixel
  readback. The fixture moves 500 copies, selects one, then selects all. Each
  observation spans two animation frames and measures elapsed time.
  The benchmark disables clipping for the independent transforms. Scan movement
  with clipping has its own diagnostic.
- **Data exchange** separates local recovery, packed scenes and exports. Check
  the first codec use as well as repeat timings. Browser tests use local
  IndexedDB and actual Blob reads. They omit Drive and physical disk latency.
- **Warm launch** starts the prefetch clock at pointer entry or keyboard focus.
  Timing from the click alone excludes this head start. Only the launch link
  can request the hints. The public site keeps the editor idle until navigation.

### CPU diagnostics

```sh
KITBASHER_WORKFLOW_RUNS=9 npx vitest run tests/unit/workflow-benchmark.test.ts --reporter=verbose
KITBASHER_INDEX_BENCH=1 npx vitest run tests/unit/spatial-kernel.test.ts --reporter=verbose
KITBASHER_MESH_BENCH=local npx vitest run tests/unit/mesh-pipeline-benchmark.test.ts
KITBASHER_BENCH=local npx vitest run tests/unit/scan-benchmark.test.ts
KITBASHER_REFINE_BENCH=local npx vitest run tests/unit/refine-benchmark.test.ts
KITBASHER_WARP_BENCH=local npx vitest run tests/unit/warp-benchmark.test.ts
KITBASHER_SCULPT_BENCH=1 npx vitest run tests/unit/sculpt-benchmark.test.ts
```

Copy the benchmark files into an archive of the baseline to compare the same
fixtures. Use a separate temporary output directory per build. The workflow
test emits JSON with raw observations after one warmup. The mesh, movement,
Warp and Refine diagnostics write JSON under `kitbasher-performance` in
the system temporary directory. Sculpt writes `kitbasher-sculpt-*.json`
directly there. The optional Refine tests include existing time limits for
band creation on a quiet machine. The normal unit suite checks geometry,
history, invalidation and implementation limits independently of these timings.

## What changed and why

### Loading, assembly and interaction

- Load the viewport with the entry point and start thumbnail rendering after
  the main viewport. The previous dynamic import and initial resize delay
  held up the first model. Let file reads yield and give input a turn after
  a busy time slice. Fixed waits on both sides of every import were the
  largest cost of a batch.
- Give the browser a cacheable URL for each content-hashed asset. Revalidate
  HTML and error responses. A wildcard also cached a missing asset in local
  Worker tests, so the build emits explicit rules. See [site checks](site.md).
- Stream accepted gzip responses for versioned scripts and meshes in the live
  host. Large loopback meshes skip compression. Transfer up to four independent
  meshes with an 8 MiB batch budget. Larger meshes travel alone. Small uploads
  can use gzip only if the host advertises support and the bytes shrink.
  Both compressed and expanded upload sizes on this path are limited to 1 MiB.
  Raw uploads keep the previous streaming representation.
- Index joint traversal and tree ranges. Apply independent, unlocked edits in
  one array pass. Preserve sequential handling when constraints, pins or
  dependent transforms can change the result. Reuse the local mesh and row
  content during movement, defer layout of offscreen row groups and share
  selection material within the viewport.
- Find connected faces in the area of a dab. Previous paint cannot make a
  bridge across a gap. Reuse visit stamps and update edited normals locally.
  Sculpt shares incidence work between opposite triangle edges, while keeping
  the separate sides of seams and the original order of normal accumulation.

### Geometry and files

- Read small scene sections together after validating every layout. Keep
  independent transferable arrays. Batch local recovery writes and publish
  the replacement only when its meshes are ready. Unused positions in a
  packed table must not expand the visible mesh bounds.
- Count edge incidences by endpoint. Closedness checks and Boolean preparation
  keep different coordinate tolerances and degeneracy rules. The common packed
  format writes transformed coordinates, normals, colors and mirrored winding
  directly to the merge or STL destination. Other attribute layouts retain the
  general path.
- Build full-mesh midpoint indexes by collecting child centroids during the
  partition and propagating triangle bounds up from the leaves. The packed
  format targets three-mesh-bvh 0.9.18, version 1. The index diagnostic
  alternates the library and the kernel on the same three million triangles
  and compares serialized nodes and original face IDs. Repeat it on dependency
  upgrades. Partial draws, unsupported attributes and unbalanced trees that
  exceed the allocation continue through the library.
- Reuse 3MF mesh XML and print footprints for identical copies. A strict reader
  handles simple meshes and defers unsupported structures to Three's loader.
  ZIP compression level 2 gave faster writes. The eight-box browser fixture
  grew from 628,650 to 640,291 bytes. A curved test mesh grew about 11%.
  Level 1 increased that example by about 18% and was rejected. The geometry stays intact.

### Refine, Warp and Sculpt

- Build compact face and vertex incidence lists. Bound curve searches with
  segment boxes, sample tangents once and share guides and flank lookups.
  Restrict smoothing and blending to the influenced neighborhood. Reuse
  shape-fitting buffers and group features on the selected topology.
- Share distances during Warp binding and prepare dense normal and skin
  buffers with the grid. Allocating these on first movement increased a
  100,000-face first drag from about 8 to 18 ms, even though subsequent
  drags were fast. Preparing them with the grid brought the first drag to
  about 5 ms in the same diagnostic.
- Refine, Warp and spatial indexing have optional WebAssembly kernels for the most
  repeated arithmetic. The wrappers keep the TypeScript path when the input
  is small, memory is unavailable, compilation fails or the runtime lacks
  the needed instructions. The memory cap is 128 MiB per kernel allocation
  including its reserved stack and any related storage counted by the caller.
  The application also holds scene data and rendering buffers. The 3M-face curvature pass used
  about 103 MiB of additional scratch memory on the reference scan.
- Normal builds use checked-in modules. To regenerate them after changing
  [Refine](../native/refine.c), [Warp](../native/warp.c) or
  [spatial indexing](../native/spatial.c), run
  `node scripts/build-geometry-wasm.mjs` with a WebAssembly-capable Clang
  and wasm-ld on PATH, or set `CLANG` and `WASM_LD`. The script disables
  floating-point contraction and verifies the stack reservation. Test
  the compiled and fallback paths together when changing a kernel.

## Experiments that informed the implementation

- Deferring the optional tool panels saved 35 KB of initial compressed
  JavaScript in one build. First openings rose from 15–25 ms to roughly
  310 ms. The panels stay available synchronously. Deferring the initial
  viewport or scheduling all thumbnails immediately also lost time.
- Skipping layout one row at a time slowed movement even though selection
  improved. Groups of 24 rows worked for both. On the reference Chrome GPU,
  unselected, singly selected and fully selected captures of the 500-part
  fixture matched the original after preserving outline draw order.
- A vector-object merge loop regressed from 127 to 356 ms in the 540,000-face
  test. Direct arithmetic into the output buffers brought it near 35 ms.
  The STL path checks byte equality against the general exporter, including
  mirrored and degenerate triangles.
- Recursive curve searches helped long guides and hurt short guides. A
  bounded traversal with a linear path for the shortest guides maintained
  short-guide speed. An early Warp heap shortcut could alter tie order, so
  the retained implementation reproduces the original ordering.
