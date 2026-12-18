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
KITBASHER_RESUME_LOAD=1 node scripts/benchmark-load.mjs
KITBASHER_LIVE_LOAD=1 node scripts/benchmark-load.mjs
KITBASHER_LIVE_LOAD=1 KITBASHER_LIVE_MANY=1 node scripts/benchmark-load.mjs
npm run test:e2e:workflows
npm run test:e2e:lighting
KITBASHER_ACCELERATION_BENCH=1 npm run test:e2e:acceleration
KITBASHER_SCULPT_VIEWPORT_BENCH=1 npm run test:e2e -- tests/e2e/sculpt-benchmark.spec.ts
KITBASHER_WARP_GRID_BENCH=1 npm run test:e2e -- tests/e2e/warp-grid-benchmark.spec.ts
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
- **Resume** imports one STL into Scout in a fresh context, waits for the
  local save and closes the tab. Time the next tab from navigation through
  drawing the imported box and picking the right shoulder. A frame containing
  only the default sample cannot satisfy the check.
- **Import** starts at the dialog's final Import button. It ends when all rows
  appear. The files each have 1,200 binary STL triangles. A live trial also
  opens the session in a second tab and times transfer from the first mesh
  upload to the host accepting the edit, followed by a rename. The host
  must have all 35 parts. The larger live fixture adds 185 small, independent
  meshes within Scout's bounds for a total of 200 parts before import.
- **Part edits** include updating the store, React, drawing and a GPU pixel
  readback. The fixture moves 500 copies, selects one, then selects all. Each
  observation spans two animation frames and measures elapsed time.
  The benchmark disables clipping for the independent transforms. Scan movement
  with clipping has its own diagnostic.
- **Orbit** times batches of draws, with pixel readback at the end of each
  batch. A separate test moves one part between frames to include the cost
  of updating shadows. Pointer movement has its own event batches. These times per operation
  do not predict the frame rate of a display or headset.
- **Workers** include the time needed to send the data and receive a result.
  Cut and mesh preparation can start while the dialog is open. The tests
  include immediate clicks and a simulated 250 ms or 200 ms settings delay
  respectively. Total time includes the delay. Also compare the time left
  after the click. An adjustment to an existing preview is a separate task.
- **Data exchange** separates local recovery, packed scenes and exports. Check
  the first codec use as well as repeat timings. Browser tests use local
  IndexedDB and actual Blob reads. They omit Drive and physical disk latency.
- **Warm launch** starts the prefetch clock at pointer entry or keyboard focus.
  Timing from the click alone excludes this head start. Only the launch link
  can request the hints. The public site keeps the editor idle until navigation.

### CPU diagnostics

```sh
KITBASHER_WORKFLOW_RUNS=15 npx vitest run tests/unit/workflow-benchmark.test.ts --reporter=verbose
KITBASHER_ASSEMBLY_RUNS=15 npx vitest run tests/unit/assembly-benchmark.test.ts --reporter=verbose
KITBASHER_IMPORT_RUNS=11 npx vitest run tests/unit/model-readers-benchmark.test.ts --reporter=verbose
KITBASHER_PLACEMENT_RUNS=15 npx vitest run tests/unit/placement-benchmark.test.ts --reporter=verbose
KITBASHER_PAINT_RUNS=7 npx vitest run tests/unit/paint-benchmark.test.ts --reporter=verbose
KITBASHER_INSPECT_RUNS=11 npx vitest run tests/unit/inspection-benchmark.test.ts --reporter=verbose
KITBASHER_SCENE_RUNS=13 npx vitest run tests/unit/scene-benchmark.test.ts --reporter=verbose
KITBASHER_INDEX_BENCH=1 npx vitest run tests/unit/spatial-kernel.test.ts --reporter=verbose
KITBASHER_MESH_BENCH=local KITBASHER_DENSE_BENCH=1 npx vitest run tests/unit/mesh-pipeline-benchmark.test.ts --reporter=verbose
KITBASHER_SPARSE_BENCH=1 npx vitest run tests/unit/mesh-pipeline-benchmark.test.ts --reporter=verbose
KITBASHER_BENCH=local KITBASHER_CLIP_RUNS=31 npx vitest run tests/unit/scan-benchmark.test.ts --reporter=verbose
KITBASHER_RECONSTRUCTION_RUNS=7 KITBASHER_CLEAN_RUNS=9 npx vitest run tests/unit/reconstruction-benchmark.test.ts --reporter=verbose
KITBASHER_LARGE_CLEAN_RUNS=3 npx vitest run tests/unit/reconstruction-benchmark.test.ts --reporter=verbose
KITBASHER_REFINE_BENCH=local npx vitest run tests/unit/refine-benchmark.test.ts
KITBASHER_WARP_BENCH=local npx vitest run tests/unit/warp-benchmark.test.ts
KITBASHER_SCULPT_BENCH=1 npx vitest run tests/unit/sculpt-benchmark.test.ts
npm run build:native
KITBASHER_ACCELERATION_BENCH=1 npx vitest run tests/unit/acceleration-benchmark.test.ts
```

To compare the same fixtures, extract `git archive b4afd49` to a clean
directory. Install dependencies and build there before copying the new
`*-benchmark.test.ts` files and `tests/helpers/cut-sphere.ts` into matching paths.
For the old scan benchmark retain the original spy on `tree.closestPointToPoint` and omit the new
`pointQuery` import. The index diagnostic compares the two implementations
directly in the current tree. The native diagnostic needs a matching build
of the compute worker and writes `/tmp/kitbasher-integrated-acceleration.json`.
Save a copy between builds.

To check an existing STL locally, set `KITBASHER_SCAN_FILE` to its path and run
`npx vitest run tests/unit/scan-file-benchmark.test.ts --reporter=verbose`.
The test reads the file once and uses the same in-memory filename and part ID
on both builds. `KITBASHER_SCAN_RUNS` sets the number of repeats after the
first run. Set `KITBASHER_SCAN_DEEP` to a positive repeat count to include
feature detection, Clean, Hard surface and reconstruction. Large scans can
take minutes. Compare the saved scene, export, topology and edit digests
before comparing times. The test never writes to the source file.

Use a separate temporary output directory per build. The workflow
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
- Start recovery before React mounts. If the scene arrives within 20 ms,
  render it directly. A slow or unavailable store still allows the editor
  to open with its recovery overlay. An edit takes priority over a late
  recovery. Shared scenes never read or overwrite the local autosave.
- Group initial React and Three dependencies while keeping the editor off the
  public pages. Reuse corner directions when building the Scout sample. Read
  OBJ and STL coordinates in blocks and avoid creating temporary face arrays
  for each polygon. The reader checks include vertex colors, normals and
  an OBJ file with 1,500 objects.
- Give the browser a cacheable URL for each content-hashed asset. Revalidate
  HTML and error responses. A wildcard also cached a missing asset in local
  Worker tests, so the build emits explicit rules. See [site checks](site.md).
- Negotiate Brotli or gzip for scripts and meshes from the live host.
  Large loopback meshes skip compression. Flush each compressed scene event
  independently. Group up to 32 small meshes in a 1 MiB request, with up to
  four requests in flight and an 8 MiB batch budget. Larger meshes travel
  alone. The client sends grouped uploads and compressed edits only when
  the host advertises support. Gzip must shrink the payload. Limit compressed
  and expanded uploads on this path to 1 MiB for meshes or 256 KiB for edits.
  Large raw uploads keep the previous streaming representation.
- Index joint traversal and tree ranges. Apply independent, unlocked edits in
  one array pass. Preserve sequential handling when constraints, pins or
  dependent transforms can change the result. Reuse the local mesh and row
  content during movement, defer layout of offscreen row groups and share
  selection material within the viewport.
- Group consecutive matching opaque copies for the main desktop draw. Keep
  the individual meshes for picking. The instance data includes the model,
  model-view and normal matrices calculated by Three. Reuse the first material
  across scene changes and share the outline shader. Ground and direct shadows
  can reuse a separate set of model-view matrices, including offscreen casters.
  Fall back to ordinary shadow draws for custom hooks or multiple lights
  updating at once. Verify draw order, shader inputs and shadow passes against
  Three r187 before changing this path. Mirrored meshes, wireframes and XR
  retain their original draws.
- Traverse only the affected joint branches during a drag. Reuse the graph
  for snap targets and eligibility checks. The ordered solver still handles
  coupled movements and constraints. Check undo, grouping, isolation and
  the selected object as well as the final transforms.
- Find connected faces in the area of a dab. Previous paint cannot make a
  bridge across a gap. Each visited page stores one stamp and three edge
  links per face. A link cycles through every face on a non-manifold edge.
  Confirm coordinates on a hash match. Preserve seed-plane checks when a
  corner already proves that the triangle is within brush range.
  Sculpt shares incidence work between opposite triangle edges, while keeping
  the separate sides of seams and the original order of normal accumulation.

### Geometry and files

- Read small scene sections together after validating every layout. Keep
  independent transferable arrays. Store up to 16 KiB of sections directly
  in a mesh's recovery record. Recheck and publish pose edits in a single
  transaction, writing missing meshes in bounded batches before retrying.
  See [autosave compatibility](scene-format.md#autosave). Unused positions in a
  packed table must not expand the visible mesh bounds.
- Reuse the position table for meshoptimizer vertex and index encoding.
  On reopen, expand shared positions in tiles. Generate missing flat normals
  only for unindexed faces and validate index ranges before using the mesh.
  Separate the scene encoder from the topology used by editing workers. Yield to
  the page between stages when a slice exceeds 20 ms. A single codec call
  can still take longer than this.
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
- Read the same index for nearest points, clipping, interference and alignment.
  Preserve the tie order of equidistant triangles. Refit changed leaf bounds
  and then parents in reverse node order for full updates. Keep partial
  updates for localized strokes. An explicit inspection starts immediately.
  Repeated automatic requests can coalesce.
- The Boolean builder streams untouched triangles and leaves split faces
  to three-bvh-csg 0.0.18. The cutter reuses a validated solid across planes
  in the same dialog, and the mesh worker can weld while settings change.
  Both limit advance preparation to 500,000 triangles and 32 MiB of input.
  Changed sources and cancelled jobs invalidate prepared state.
- A cut can prepare one plane and keyed preview on pointer or keyboard
  intent for up to 100,000 triangles and 16 keys. Verify the settings before
  using that result. Skip a socket containment subtraction only when every
  source triangle misses the padded guard box and the center has winding
  number one. An uncertain test still uses the full solid operation.
- Dense voxel remeshing tracks occupied rows with bit masks. The sparse
  path reuses storage across slices. Reduction reuses adjacency and skips
  seam classification only when the input qualifies. Rebuild and compare
  [both meshoptimizer targets](../src/vendor/meshoptimizer/README.md) together.
- Sweep proximity distances on the CPU or use three-dimensional groups on
  WebGPU. Check field digests separately for each backend. Compare through
  the completed readback so moving work to a different thread cannot hide it.
- Reuse 3MF mesh XML and print footprints for identical copies. A strict reader
  handles simple meshes and defers unsupported structures to Three's loader.
  ZIP compression level 2 gave faster writes. The eight-box browser fixture
  grew from 628,650 to 640,687 bytes. A curved test mesh grew about 11%.
  Level 1 increased that example by about 18% and was rejected. The geometry stays intact.
- Write packed GLB attributes directly through the Three exporter, preserving
  padding and index width. Browser ZIP exports can compress independent
  blocks on up to four workers. Finalize them in file order and retry with
  the original bytes if a worker cannot start or finish.

### Refine, Warp and Sculpt

- Build compact face and vertex incidence lists. Bound curve searches with
  segment boxes, sample tangents once and share guides and flank lookups.
  Restrict smoothing and blending to the influenced neighborhood. Reuse
  shape-fitting buffers and group features on the selected topology.
- Match both the settings and mesh bytes before reusing a reconstruction
  proposal for a strength change. Recompute blending and fold checks.
  Pair opposite visits in the bilateral filter without changing the order
  of addition. Share the filter workspace with sharpening and rebuild the
  links after a diagonal flip. When a dense scan outgrows the compiled
  workspace, filter connected regions of up to 131,072 interior faces
  with enough neighboring rings for every filter and fit round. Publish
  only after every region succeeds. Regions with more than 262,144 faces
  including the rings fall back to the full scan. Walk fans directly when
  the portable pair table would exceed 64 MiB.
- Square processes eligible seed faces in stable bend order and keeps
  the original tie order in the nearest-patch search. Share scratch arrays
  for fitting and settling planes. A single patch cannot form a corner.
  Return an independent working mesh even when there is nothing to square.
- Let Refine prepare its worker on intent and keep compiled code available
  briefly after Apply. Release the scan and its proposals between sessions.
  Compare the first updated frame and readiness for the next operation.
- Share distances during Warp binding and prepare dense normal and skin
  buffers with the grid. Allocating these on first movement increased a
  100,000-face first drag from about 8 to 18 ms, even though subsequent
  drags were fast. Preparing them with the grid brought the first drag to
  about 5 ms in the same diagnostic.
- A grid resize can reuse the same unfeathered region at the same pose.
  Keep the original mesh read-only and write to private preview buffers.
  Compare the moved hit, committed positions, normals and undo as well as the
  grid itself.
- Refine, Warp, packing, proximity and spatial indexing have optional
  WebAssembly kernels for repeated arithmetic. The wrappers keep the TypeScript path when the input
  is small, memory is unavailable, compilation fails or the runtime lacks
  the needed instructions. The memory cap is 128 MiB per kernel allocation
  including its reserved stack and any related storage counted by the caller.
  The application also holds scene data and rendering buffers. The 3M-face curvature pass used
  about 103 MiB of additional scratch memory on the reference scan.
- Normal builds use checked-in modules. To regenerate them after changing
  [the geometry sources](../native/README.md), run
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
- Welding identical corners before sending a solid to Manifold changed the
  cut output near a seam. The retained fast path preserves every property
  vertex and reproduces Manifold 4.0.0's merge order and tolerance for
  eligible unindexed triangles. Indexed meshes, ambiguous groups and large
  inputs go through Manifold's own merge. Recheck the mapping on upgrades.
- Starting the live connection in a layout effect saved about 14 ms of a
  one-second simulated network load. Local reopen rose from 165 to 172 ms.
  The connection still starts in the normal effect.
- Instancing with the default shader changed pixel values on repeated parts.
  Passing the original matrices preserved the captures. A DEFLATE flush
  shortcut also failed independent inflation on some block boundaries.
  ZIP tests include the failing input and check size and CRC.
