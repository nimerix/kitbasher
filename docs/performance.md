# Workbench performance

See the [paired results](performance-results.md) for timings, test coverage and
limitations. The [measurement table](performance-measurements.csv) includes
first uses and slower results.

## How to compare builds

The baseline is `b4afd49`. Use the same machine, browser, GPU, display scale,
versions of dependencies and input data on both sides. Run timing tests one
at a time. Versioned files, live sessions and user documents have different
caching rules, so distinguish fresh visits, repeat visits and repeat edits.

A three-round performance council reviewed the workflow inventory, correctness
requirements and measurement plan. All three reviewers agreed to report each
operation separately. A twofold result means the new median is at most half
the old median for the same work. A fixed wait in a batch import
can overshadow changes in other operations. Check the slow end of
the distribution, first use and output fidelity as well as the median.

The reference machine has an Apple M3, eight CPU cores and 24 GB of memory.
Tests use Node 26.13.1 and Chrome 159.0.8154.110. The included fixtures use
synthetic, deterministic models. They exercise dense meshes, deep assemblies
and many independent parts. A separate diagnostic reads local STL files.
A slower device, different scan topology, physical headset or remote service
can change the results.

### Browser and host

```sh
npm ci
npm run build
KITBASHER_LOAD_RUNS=9 node scripts/benchmark-load.mjs
KITBASHER_LOAD_RUNS=7 KITBASHER_TOUCH_LOAD=1 node scripts/benchmark-load.mjs
KITBASHER_LOAD_RUNS=9 KITBASHER_RESUME_LOAD=1 node scripts/benchmark-load.mjs
KITBASHER_LOAD_RUNS=5 KITBASHER_LIVE_LOAD=1 node scripts/benchmark-load.mjs
KITBASHER_LOAD_RUNS=5 KITBASHER_LIVE_LOAD=1 KITBASHER_LIVE_MANY=1 node scripts/benchmark-load.mjs
npm run test:e2e:workflows
npm run test:e2e:lighting
KITBASHER_ACCELERATION_BENCH=1 npm run test:e2e:acceleration
KITBASHER_SCULPT_VIEWPORT_BENCH=1 npm run test:e2e -- tests/e2e/sculpt-benchmark.spec.ts
KITBASHER_WARP_GRID_BENCH=1 npm run test:e2e -- tests/e2e/warp-grid-benchmark.spec.ts
KITBASHER_XR_BENCH=1 npm run test:e2e -- tests/e2e/xr-benchmark.spec.ts --trace off
```

Pass two production `dist` directories to the load script to alternate builds
within one run. For example, run
`KITBASHER_LOAD_RUNS=9 node scripts/benchmark-load.mjs ../original/dist dist`.
The script defaults to seven trials per build if the count is omitted. For live tests, put each matching `dist-mcp` next to its
`dist` directory. The script creates a disposable server with a fresh Scout
sample and uses the standard MCP client. It never joins an existing session.
The workflow and lighting suites accept `KITBASHER_LIGHTING_ROOT` pointing
at another source tree with the same dependencies. Run both from the
current tree. They use a production Vite build with a test-only entry
point that exposes the store, renderer and worker APIs to Playwright.
The launch comparisons use ordinary production builds without these hooks.
To reproduce the [reported timings](performance-results.md), run the workflow suite
three times per build. Start with the original, reverse the order on the
second pass, then repeat the first order. Pool each metric's repeat samples
before calculating its median and 95th percentile. Keep the first call of
each pass separate from repeats.

The XR, Warp grid and Sculpt viewport diagnostics use the development
server. Run them separately in each tree with matching test files.

- **Readiness** uses fresh 1440 × 1000 browser contexts. The clock starts at
  workbench navigation, includes drawing Scout to the visible WebGL framebuffer
  and ends at the following animation frame. A canvas click must select the
  right shoulder. The pick time includes automation overhead. The network
  simulation uses 10 Mbps down, 5 Mbps up and 40 ms latency. It does not model
  DNS, CDN routing or the whole Internet.
- **Touch** switches to a 1280 × 900 mobile context at device pixel ratio
  2 and throttles Chrome's CPU to a quarter of its test speed. A touchscreen
  tap must select the same shoulder. The display and GPU are still local.
- **Resume** imports one STL into Scout in a fresh context, waits for the
  local save and closes the tab. Time the next tab from navigation through
  drawing the imported box and picking the right shoulder. A frame containing
  only the default sample cannot satisfy the check.
- **Import** starts at the dialog's final Import button. It ends when all rows
  appear. The files each have 1,200 binary STL triangles. A live trial also
  opens the session in a second tab and times transfer from the first mesh
  upload to the host accepting the edit, followed by a rename. The host
  must have all 35 parts. The larger live fixture adds 185 small, independent
  meshes within Scout's bounds for a total of 200 parts before import and
  220 afterward.
- **Dense import** starts at `importModels` with an in-memory binary STL
  of 786,432 triangles. Every time is cumulative from that call. Record
  decoding, the first camera draw with a GPU readback, a successful hit on
  the source, the first draw with the Auto motion mesh and the time when
  both jobs have finished. Compare the original face ID and hit point
  across builds, along with the hashes of the motion mesh's index, positions
  and normals.
- **Part edits** include updating the store, React, drawing and a GPU pixel
  readback. The fixture moves 500 copies, selects one, then selects all. Each
  observation spans two animation frames and measures elapsed time.
  The benchmark disables clipping for the independent transforms. Scan movement
  with clipping has its own diagnostic.
- **Assembly round trip** starts with a file input change for a saved plate of
  500 independent meshes. Confirm Open scene, select all and duplicate with
  keyboard shortcuts, then use Save scene. Each edit must reach the parts
  list and a rendered frame with a GPU readback. Stop when the browser
  finishes downloading the file. Check the 1,000 parts, mesh sharing and
  output bytes after normalizing only the newly generated part IDs. The
  file lives in memory before the clock starts. Tracing is off on both
  builds so the driver does not copy the entire panel after every shortcut.
- **Orbit** times batches of draws, with pixel readback at the end of each
  batch. A separate test moves one part between frames to include the cost
  of updating shadows. Pointer movement has its own event batches. These times per operation
  do not predict the frame rate of a display or headset.
- **Headset input** measures the time in each update and the interval between
  updates with two emulated controllers in Chrome. After 12 warmup frames,
  collect 90 updates with one part selected, all 500 selected, half isolated
  and all 500 held in a moving hand. Check the face and point under the ray,
  the motion of the group and the result of Undo. IWER runs on the desktop.
- **Sculpt** measures the time from pointer receipt to the first changed
  main-camera draw on a sheet. The first press is separate. Each of the
  next 24 moves waits for the preceding draw, so this measures response
  to a paced stroke. It excludes input queueing and display scanout.
  Separate tests send bursts of input and compare the committed strokes.
  The seam diagnostic times a large mask dab followed by Draw across
  131,072 unindexed triangles. It checks the mask, positions and normals.
- **Warp** measures a grid drag through the rendered frame and GPU readback.
  For the viewport diagnostic, discard the first 10 frames of 130. Run
  five times and use the median of each run's median and 95th percentile.
  Compare the standard grid on both builds. The diagnostic also exercises
  a legacy grid, which is excluded from this comparison.
- **Workers** include the time needed to send the data and receive a result.
  Cut and mesh preparation can start while the dialog is open. The tests
  include immediate clicks and a simulated 250 ms or 200 ms settings delay
  respectively. Total time includes the delay. Also compare the time left
  after the click. An adjustment to an existing preview is a separate task.
- **Mesh settings** times the Prepare mesh click through the first animation
  frame with a Ready message. A 196,608-triangle box is reduced to 25%, then
  45%, then 25% again. Switch to a resolution of 128 in Voxel remesh, back to
  Decimate, then back to Voxel remesh. Check the returned triangle count and
  estimated error. The worker test separately compares the geometry bytes.
- **Data exchange** separates local recovery, packed scenes and exports. Check
  the first codec use as well as repeat timings. Browser tests use local
  IndexedDB and actual Blob reads. They omit physical disk latency.
- **Drive** uses the production client with simulated responses in Chrome.
  Time opening a 522,240-triangle scene, retrying an unconfirmed save of
  identical bytes and detecting a change in the very last byte. Each case
  must read the remote revision both before and after the file. All three
  forbid writes. Network transfers and Google service latency are excluded.
- **Lighting** uses an explicit 60 Hz clock for brush strokes. Starting
  from page load time changed the frame on which the 50 ms floor shadow
  interval elapsed. Check triangle and shadow pass counts between builds.
- **Warm launch** starts the prefetch clock at pointer entry or keyboard focus.
  Timing from the click alone excludes this head start. In the local
  [Worker check](site.md#check-the-build) load the home page in a new
  context, move onto the launch link and wait 0, 250, 500 or 950 ms
  before clicking. Compare the first successful selection from pointer
  entry and from the click. Only the launch link can request the hints.
  The public site keeps the editor idle until navigation.

### CPU diagnostics

```sh
KITBASHER_WORKFLOW_RUNS=15 npx vitest run tests/unit/workflow-benchmark.test.ts --reporter=verbose
KITBASHER_ASSEMBLY_RUNS=15 npx vitest run tests/unit/assembly-benchmark.test.ts --reporter=verbose
KITBASHER_IMPORT_RUNS=11 npx vitest run tests/unit/model-readers-benchmark.test.ts --reporter=verbose
KITBASHER_PLACEMENT_RUNS=15 npx vitest run tests/unit/placement-benchmark.test.ts --reporter=verbose
KITBASHER_PAINT_RUNS=9 npx vitest run tests/unit/paint-benchmark.test.ts --reporter=verbose
KITBASHER_INSPECT_RUNS=11 npx vitest run tests/unit/inspection-benchmark.test.ts --reporter=verbose
KITBASHER_SCENE_RUNS=13 npx vitest run tests/unit/scene-benchmark.test.ts --reporter=verbose
KITBASHER_INDEX_BENCH=1 npx vitest run tests/unit/spatial-kernel.test.ts --reporter=verbose
KITBASHER_MESH_BENCH=local KITBASHER_DENSE_BENCH=1 npx vitest run tests/unit/mesh-pipeline-benchmark.test.ts --reporter=verbose
KITBASHER_SPARSE_BENCH=1 npx vitest run tests/unit/mesh-pipeline-benchmark.test.ts --reporter=verbose
KITBASHER_BENCH=local KITBASHER_CLIP_RUNS=31 npx vitest run tests/unit/scan-benchmark.test.ts --reporter=verbose
KITBASHER_RECONSTRUCTION_RUNS=7 KITBASHER_CLEAN_RUNS=9 npx vitest run tests/unit/reconstruction-benchmark.test.ts --reporter=verbose
KITBASHER_LARGE_CLEAN_RUNS=5 npx vitest run tests/unit/reconstruction-benchmark.test.ts --reporter=verbose
KITBASHER_REFINE_BENCH=local npx vitest run tests/unit/refine-benchmark.test.ts
KITBASHER_REFINE_BENCH=local npx vitest run tests/unit/refine-preview.test.ts
KITBASHER_EDIT_RUNS=7 npx vitest run tests/unit/edit-benchmark.test.ts --reporter=verbose
KITBASHER_WARP_BENCH=local npx vitest run tests/unit/warp-benchmark.test.ts
KITBASHER_SCULPT_BENCH=1 npx vitest run tests/unit/sculpt-benchmark.test.ts
KITBASHER_SCULPT_SEAM_RUNS=9 npx vitest run tests/unit/sculpt-seams-benchmark.test.ts --reporter=verbose
npm run build:native
KITBASHER_ACCELERATION_BENCH=1 npx vitest run tests/unit/acceleration-benchmark.test.ts
```

To compare the same fixtures, extract `git archive b4afd49` to a clean
directory. Install dependencies and build there before copying the new
`*-benchmark.test.ts` files and `tests/helpers/cut-sphere.ts` into matching paths.
For the distant-move test, the first trial and all repeats discard the
12 fixed meshes' boxes and placement records before moving the small box.
For the old scan benchmark, retain the original spy on
`tree.closestPointToPoint` and omit the new `pointQuery` import. The index diagnostic compares the two implementations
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
test emits JSON with raw observations after one warmup.

The dense edit tests measure Warp binding on a 689,760-triangle sphere after
placing the grid. They also apply the same solved edge to fresh copies of a
three-million-triangle scan. Include copying for Undo, trimming for storage,
rebuilding the topology and writing the preview. Hash the arrays outside
the timed sections and compare both digests across revisions. The two byte
counts cover working and trimmed mesh arrays, excluding source geometry,
topology, preview and other temporary storage.

The mesh, movement, Warp and Refine diagnostics write JSON under
`kitbasher-performance` in the system temporary directory. Sculpt writes
`kitbasher-sculpt-*.json` directly there. The optional Refine tests include
existing time limits for band creation on a quiet machine. The normal unit suite checks geometry,
history, invalidation and implementation limits independently of these timings.

### Checking a change

1. Choose the visible result the change should speed up. For example, time
   a scan through the first successful pick and through readiness for motion.
   Use the same fixture on both builds, including the same number of parts,
   source triangles, display settings and browser storage state.
2. Compare the geometry hashes, hit coordinates, file contents and undo
   results first. A smaller model or a missing shadow can look like a win.
   For a worker or cache change, include a cold request, a repeat and an edit
   that must invalidate the result.
3. Compare the median and the slow end separately. If two results are close,
   reverse the order of the builds and repeat before drawing a conclusion.
   A busy frame or memory collection can dominate a short run. Never add
   cumulative timings or use a timer reading of zero as a divisor.
4. Keep geometry, operation counts and memory limits in ordinary tests.
   For example, the drag tests check how many queries touch a dense scan,
   and the recovery tests count mesh writes. Leave elapsed-time comparisons
   in the opt-in suites. The existing Refine diagnostic checks 300 and
   1,000 ms limits for band creation and a 40 ms limit for the cut.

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
- Change the editor store's preload to a module script ahead of the entry
  on the workbench. Both defer until the document has parsed. This overlaps
  store initialization with the rest of the download and keeps the same URL
  in the home page's prefetch list.
- Group initial React and Three dependencies while keeping the editor off the
  public pages. Reuse corner directions when building the Scout sample. Read
  OBJ and STL coordinates in blocks and avoid creating temporary face arrays
  for each polygon. Drop binary STL faces with repeated corners and compute
  bounds while decoding. Invalid vertices still trigger an error, even on a
  collapsed face. The reader checks include vertex colors, normals and an
  OBJ file with 1,500 objects.
- Queue the full-resolution picking index before reducing the motion mesh.
  On a single worker queue this can delay the motion mesh. The dense import
  diagnostic covers the whole wait and the first use of each result.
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
- After an idle period, send the newest scene on the next turn of the host
  event loop. During a burst, combine edits within 30 ms of the last
  broadcast. If nobody is watching, the next viewer gets the current scene
  when they connect.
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
- Update exposure separately from the scene lights. Keep unchanged rows,
  preset controls and default buttons stable during a slider drag. A light's
  name and color affect its row. Its direction only needs to update the
  editor, viewport handle and light. Read the current settings when the
  user saves a new lighting default.
- Traverse only the affected joint branches during a drag. Reuse the graph
  for snap targets and eligibility checks. The ordered solver still handles
  coupled movements and constraints. Check undo, grouping, isolation and
  the selected object as well as the final transforms.
- In XR, check for a visible selection before enabling Focus. Compute world
  bounds when the action needs them. Look up the parts in a large grab once
  per update so an edit from another user can still interrupt the grab.
- Find connected faces in the area of a dab. Previous paint cannot make a
  bridge across a gap. Each visited page stores one stamp and three edge
  links per face. A link cycles through every face on a non-manifold edge.
  A link that points straight back needs only one neighbor test. Sort
  larger groups of painted faces in a typed array.
  Confirm coordinates on a hash match. Preserve seed-plane checks when a
  corner already proves that the triangle is within brush range.

### Geometry and files

- Read small scene sections together after validating every layout. Keep
  independent transferable arrays. Store up to 16 KiB of sections directly
  in a mesh's recovery record. Recheck and publish pose edits in a single
  transaction, writing missing meshes in bounded batches before retrying.
  On a Blob-specific IndexedDB error in WebKit, retry batches up to 8 MiB
  once as inline bytes. A quota error still stops the save.
  See [autosave compatibility](scene-format.md#autosave). Unused positions in a
  packed table must not expand the visible mesh bounds.
- Reuse the position table for meshoptimizer vertex and index encoding.
  On indexed files, sample up to 65,536 positions before building the full
  table. For large indexed meshes, accumulate normals in triangle order in
  blocks of 16,384 faces. Reuse immutable mesh Blobs from 256 KiB to 64 MiB
  while the browser holds them. A failed read invalidates the weak references.
  Combine 128 or more small sections into one buffer if their total size
  is at most 8 MiB and none of them is already a Blob.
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
- Reuse existing bounding boxes for pivots, clipping, snapping and tool
  previews. For at least 32,768 packed positions, scan 64 KiB tiles using
  SIMD minima and maxima that preserve signed zero and invalid coordinates.
  The sphere pass measures distances in double precision. Keep the scratch
  space for synchronous work only. Morphs, custom attributes and custom
  geometry methods keep Three's box calculation.
- Check indexed vertex coverage once for copies of the same geometry in a
  merge. Expand the referenced corners if an unused vertex could change the
  bounds. Check again on the next merge.
- Compare the stored bytes of Drive retries and Refine proposals in 32-bit
  words on aligned buffers. Unaligned views and trailing bytes still use
  byte comparisons. A different bit pattern, including a signed zero, must
  invalidate a match.
- Build full-mesh midpoint indexes by collecting child centroids during the
  partition and propagating triangle bounds up from the leaves. The packed
  format targets three-mesh-bvh 0.9.18, version 1. The index diagnostic
  alternates the library and the kernel on the same three million triangles
  and compares serialized nodes and original face IDs. Repeat it on dependency
  upgrades. Partial draws, unsupported attributes and unbalanced trees that
  exceed the allocation continue through the library.
- Read the same index for nearest points, clipping, interference and alignment.
  Preserve the tie order of equidistant triangles. Refit changed leaf bounds
  and then parents in reverse node order for full updates. Read all three
  coordinates together for dense indexed refits. Keep partial updates for
  localized strokes. An explicit inspection starts immediately.
  Repeated automatic requests can coalesce.
- The Boolean builder streams untouched triangles and leaves split faces
  to three-bvh-csg 0.0.18. The cutter reuses a validated solid across planes
  in the same dialog, and the mesh worker can weld while settings change.
  Both limit advance preparation to 500,000 triangles and 32 MiB of input.
  Changed sources and cancelled jobs invalidate prepared state.
- The Decimate or remesh dialog keeps up to two discarded results with a
  combined buffer limit of 16 MiB. Both the original geometry revision and
  all processing settings must match. Closing the dialog frees unused results.
  Apply transfers ownership of the chosen geometry to the scene.
- For uncolored models with at least 100,000 indices after welding, a
  reusable worker can also retain the initial edge scores and order.
  Every target runs its own collapses. The worker discards this data
  on remesh, a source or border change, disposal or 30 seconds of idle
  time. The private instance budgets 32 MiB for the initial state and
  up to 32 MiB for later passes. On the 196,608-triangle box its heap
  grew from 21.9 to 36.6 MiB. Large or unsupported inputs use the normal
  simplifier.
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
  Fit cones by pairing finite differences while retaining the original order
  of summation. For a local cut or repair, rebuild incidence lists and reuse
  neighbor lists only for vertices outside the edited faces. If more than
  one eighth of the faces change, rebuild all the links.
- Scan faces and welds in blocks of 32,768. A single long loop could take
  an extra 150 ms on the second or third large cut while the JavaScript
  engine optimized it. Compare repeated cuts as well as the first one.
  Grow arrays of 1 MiB or more by one eighth, rounded to whole items.
  Trim to the actual counts before adding to Undo.
- Index a cut's band directly when the vertex range spans at most eight
  times the sample count. Use a map for scattered vertices. Keep the last
  value of each repeated sample. Cache the three edge splits of each face
  while checking the proposed subdivision. To avoid merging vertices on
  export, visit the cells that intersect each planned vertex's clearance
  box and check the exact distance in plan order. Even a vertex outside
  the band can block a placement.
- Copy packed positions and normals in bulk for large Refine previews.
  Rewrite moved and reordered vertices, preserving original bits when a
  touched point returns to its starting position. Resolve each source
  slot directly instead of storing a separate copy index per vertex.
  General attributes keep their original storage and per-item copy rules.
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
  the original tie order in the nearest-patch search. It shares Warp's
  compiled priority queue. Keep the source vertex for each plane and
  restart with the growable queue if the fixed workspace fills up. Share
  scratch arrays for fitting and settling planes. A single patch cannot form a corner.
  Return an independent working mesh even when there is nothing to square.
- Let Refine prepare its worker on intent and keep compiled code available
  briefly after Apply. Release the scan and its proposals between sessions.
  Compare the first updated frame and readiness for the next operation.
- Share distances during Warp binding and prepare dense normal and skin
  buffers with the grid. Allocating these on first movement increased a
  100,000-face first drag from about 8 to 18 ms, even though subsequent
  drags were fast. Preparing them with the grid brought the first drag to
  about 5 ms in the same diagnostic.
- Grow the Warp distance queue in place so a dense grid does not have to
  restart the search. Cap the queue at 32 MiB inside the existing 128 MiB
  limit for a job. Restart in TypeScript if the queue reaches its limit or
  the browser denies a memory increase. Preserve the order of equal distances.
- With 128 or more movable nodes, precompute weighted rest edges and fit
  rotations in pairs. Preserve the original summation order, the independent
  stop test for each node and the large-angle sine and cosine calls. Rebind
  both the matrix and the rotations if the rest pose changes. A small or
  unsupported grid uses the portable solver.
- A grid resize can reuse the same unfeathered region at the same pose.
  Keep the original mesh read-only and write to private preview buffers.
  Compare the moved hit, committed positions, normals and undo as well as the
  grid itself.
- Give the first short Sculpt move up to 3 ms of the 6 ms work interval.
  Use the rest at the next animation frame for unfinished work or a burst
  of input. Long strokes still run in slices. Keep the last point, finish
  every queued dab and commit the stroke as one undo step.
- Visit the corners that share a welded vertex directly in Sculpt.
  Reuse the rotation computed for an unindexed face without merging
  distinct corner normals or protection values across seams. Keep the
  original accumulation order and recalculate links after subdivision.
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
- Reading the three packed STL corners in place avoids a scratch copy on
  ordinary meshes. Keep the transformed values at double precision until
  the final write. Reflected geometry still rounds through float32 before
  the print-axis rotation. A helper that took all nine coordinates as
  separate arguments lost the gain on the reference scan.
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
