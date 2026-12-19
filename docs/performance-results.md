# Workbench performance results

The first local frame appeared **2.44× faster**. Opening a 500-part file,
selecting everything, duplicating it and downloading the result went from
**2.62 seconds to 422 ms**. On a simulated 10 Mbps connection, the
first frame took **22% less time**. Large gains came from importing
many files, opening shared assemblies and editing large selections.

Of 106 repeat timings in 17 production browser tests, 83 reached twice
the original speed. The 95th percentile fell by at least half in
76 timings. Both measures cleared that threshold in 74.
In separate tests, 34 of 44 timings for launch, recovery, import and
shared sessions reached twice the original speed. So did 126 of 148 CPU
timings. Lighting stayed close to its original speed.

These timings include overlapping stages of the same tasks. The
three-round council agreed to judge each workflow separately. There
is no single multiplier for the editor.

## Reading the results

We compared `b4afd49` with `52a5799` on an eight-core Apple M3 with
24 GB of memory, Node 26.13.1 and Chrome 159.0.8154.110. The
[measurement guide](performance.md) covers the fixtures, earlier experiments and how
to repeat the tests. The [full table](performance-measurements.csv)
includes first uses, unchanged results and regressions.

Times are **milliseconds, median (95th percentile)**. Lower is faster.
The sample count `n` is per build. With fewer than 20 trials, the 95th
percentile is usually the slowest observation. Speedups divide the original
median by the new median before rounding. A zero count in the CSV marks a
standalone observation in the first-use columns. A median of zero
is below the timer's resolution. We leave its speedup blank and exclude
it from the count of twofold improvements. Lighting reports the 90th
percentile. Short tests can vary with scheduling, display refresh and
garbage collection. The 106 timing comparisons use the unrounded
browser medians. The 18 separate lighting measurements, launch tests,
CPU checks and development builds are excluded from that count.

Both revisions used the same fixtures and settings. Launch trials
alternated the builds. We ran the 17 editing tests three times per build
and reversed the order on the second pass. We kept every repeat and
calculated the median and 95th percentile from the pooled observations.
First-use results for these tests are the medians of the three initial
calls. Other first uses are single observations unless specified. For
example, a Sculpt slice percentile in a first-use column describes the
slices within one dab. The CSV rounds values to four decimal places.

The remaining tests ran one build at a time, alternating which build
went first between suites. The additional checks described below are
separate from the table.

## Opening the workbench

The first frame includes drawing the expected scene. Selection requires
a successful click on Scout's right shoulder. Both start at navigation.
Each new visit uses empty browser storage. Recovery opens a second tab
after importing and saving a part. We require a draw of the imported
box before timing selection.
The simulated connection has 10 Mbps down, 5 Mbps up and 40 ms
latency. Live tests use a local host with the real client and protocol.
The new build reached both the expected frame and the first selection
sooner in all 70 pairs across the ten launch configurations.

| Task                                                |   n |          Before |           Now | Median speedup |
| --------------------------------------------------- | --: | --------------: | ------------: | -------------: |
| Fresh visit, first frame                            |   9 |   539.0 (574.5) | 221.3 (230.7) |          2.44× |
| Fresh visit, first selection                        |   9 |   573.5 (613.4) | 265.1 (278.7) |          2.16× |
| Fresh visit, first frame at 10 Mbps                 |   9 |   1,108 (1,117) | 869.4 (877.1) |          1.27× |
| Fresh visit, first selection at 10 Mbps             |   9 |   1,139 (1,154) | 918.1 (928.8) |          1.24× |
| Recover the local scene, first frame                |   9 |   517.4 (519.7) | 177.4 (180.9) |          2.92× |
| Recover the local scene, first frame at 10 Mbps     |   9 |   650.8 (668.2) | 306.6 (312.8) |          2.12× |
| Recover the local scene, first selection at 10 Mbps |   9 |   684.7 (701.8) | 355.0 (372.0) |          1.93× |
| Import one STL                                      |   9 |     77.8 (78.6) |   13.0 (13.8) |          5.98× |
| Import 20 STLs                                      |   9 |   1,377 (1,411) |   29.2 (29.6) |         47.15× |
| Join Scout, first frame at 10 Mbps                  |   5 |   5,346 (5,371) | 1,024 (1,025) |          5.22× |
| Rejoin Scout, first frame at 10 Mbps                |   5 |   5,331 (5,367) | 400.7 (402.2) |         13.31× |
| Join 200 parts, first frame at 10 Mbps              |   5 | 14,916 (15,034) | 1,115 (1,124) |         13.38× |
| Rejoin 200 parts, first frame at 10 Mbps            |   5 | 14,952 (14,974) | 487.0 (498.1) |         30.70× |
| Upload 20 parts to Scout at 5 Mbps                  |   5 |   3,872 (3,900) | 256.9 (267.3) |         15.07× |
| Rename after import, 220 local parts                |   5 |     37.0 (38.8) |   9.90 (10.1) |          3.74× |
| Rename after import, 220 parts at 10 Mbps           |   5 |   185.2 (188.9) |   41.3 (41.7) |          4.48× |

On the larger live scene the host sent the same 2.88 MB of decoded mesh
data in eight requests instead of 200. Uploading 20 new parts used two
requests, down from 20. A rename includes the time until the host echoes
the new assembly name on the original stream. For 220 parts the time went
from 37.0 to 9.9 ms locally and from 185.2 to 41.3 ms on the simulated
link. These timings use an existing connection.

The compressed initial JavaScript on a regular visit went from
764,750 to 750,463 bytes. The launch tests use the production bundle.
The 17 editing tests use a separate production build with instrumentation.

### Other loading checks

Across nine pairs of local visits in WebKit 27.2, the median time to the
first frame fell from 555 to 218 ms. The first selection went from 596
to 282 ms. Importing 20 STLs went from 1,410 to 51 ms. All three were
faster in every pair. These trials used separate browser contexts and
no simulated network delay.

We also served each build through its Worker locally using Wrangler
4.171.1. In Chrome we ran seven pairs for each case with the simulated
10 Mbps connection. On a new visit to the workbench, the first frame
went from 1,104.2 to 873.8 ms and the first selection from 1,134.5 to
916.8 ms. In a second tab in the same context, the frame went from
639.6 to 211.6 ms and selection from 667.7 to 264.5 ms. In all seven
pairs, Chrome reported 4,800 bytes of JavaScript transfer on the second
visit to the original build and zero on the new build.

On the home page we moved the pointer onto the launch link, paused
for the indicated time, then clicked and selected the same part.
The new page requests prefetch after 80 ms on the link. The immediate
click triggered no prefetch in any trial. Counting from pointer entry
includes the pause and any work already done by the time of the click.
Both columns show the original and new medians.

| Pause before click | Pointer entry to selection | Click to selection |
| ------------------ | -------------------------: | -----------------: |
| 0 ms               |            1,155 to 908 ms |    1,150 to 900 ms |
| 250 ms             |          1,406 to 1,124 ms |    1,149 to 870 ms |
| 500 ms             |          1,655 to 1,338 ms |    1,148 to 830 ms |
| 950 ms             |          2,106 to 1,234 ms |    1,147 to 275 ms |

### Touch input with CPU throttling

Chrome emulated a 1,280 by 900 touch screen at a device pixel ratio of 2
with a fourfold CPU slowdown. The first tap selects the same shoulder.
The GPU and storage were still those of the test computer.

| Task                   |   n |        Before |           Now | Median speedup |
| ---------------------- | --: | ------------: | ------------: | -------------: |
| First frame, local     |   7 | 821.8 (849.6) | 627.8 (669.5) |          1.31× |
| First tap, local       |   7 | 893.5 (926.4) | 765.2 (806.5) |          1.17× |
| First frame at 10 Mbps |   7 | 1,383 (1,441) | 1,250 (1,283) |          1.11× |
| First tap at 10 Mbps   |   7 | 1,457 (1,518) | 1,394 (1,436) |          1.05× |
| Import 20 files, local |   7 | 1,334 (1,340) | 124.4 (128.4) |         10.73× |

We also isolated script order by changing only the HTML of the same
build. Over 13 pairs per configuration at 10 Mbps, starting the store
first reduced median selection time from 947 to 918 ms on desktop
and from 1,472 to 1,400 ms with throttled touch input. Both improved
in all 13 pairs. All four sets transferred the same 749,981 bytes of
compressed JavaScript. With a local connection the two desktop frame
medians were both 218 ms. The local touch medians were 647 and 650 ms.

## Selecting, editing and moving

The first edit in each suite replaced the sample scene. Its time fell from
0.76 to 0.33 seconds. Later runs replaced a 1,000-part result. The
downloaded scenes matched after normalizing the 500 generated copy IDs.
Movement and selection timings include a rendered frame and a GPU readback.

For the assembly edit, the original build's median varied from
2.31 to 4.51 seconds across the three passes. The new build's medians
ranged from 409 to 436 ms. We kept the slow first pass. The table
includes seven repeats from each pass and excludes the initial edit.

| Task                                 |   n |        Before |           Now | Median speedup |
| ------------------------------------ | --: | ------------: | ------------: | -------------: |
| Open, select all, duplicate and save |  21 | 2,616 (5,305) | 422.5 (448.8) |          6.19× |
| Select all 500 copies                |  63 | 139.8 (173.7) |   36.3 (38.2) |          3.85× |
| Move 500 copies                      |  63 |   77.4 (90.4) |   30.2 (32.1) |          2.56× |
| Duplicate 500 copies                 |  21 | 230.5 (280.2) |   55.1 (56.6) |          4.18× |
| Undo deleting 500 copies             |  21 |  97.6 (114.9) |   34.6 (35.6) |          2.82× |
| Redo deleting 500 copies             |  21 |   52.9 (67.1) |   31.9 (33.0) |          1.66× |
| Orbit 500 copies, per frame          |  45 |   1.35 (1.63) | 0.671 (0.887) |          2.02× |
| Orbit 2,000 copies, per frame        |  45 |   4.79 (6.89) |   1.40 (1.77) |          3.42× |
| Move one of 2,000 shadow casters     |  45 |   17.7 (21.0) |   2.05 (2.40) |          8.65× |
| Draw the imported scan               |  21 | 135.1 (150.1) |   50.2 (59.6) |          2.69× |
| Pick the imported scan               |  21 | 636.1 (652.8) | 107.0 (115.3) |          5.94× |
| Draw the motion mesh                 |  21 | 502.7 (519.5) | 270.5 (287.3) |          1.86× |
| Finish both picking and motion       |  21 | 636.1 (652.8) | 270.5 (287.3) |          2.35× |

All four dense import times start when the editor receives the
786,432-triangle STL. The picking index now runs before preparation of the motion mesh.
Both builds hit the same source face at the same point and returned the
same motion geometry. The per-frame orbit tests use batches with a GPU
readback. The results measure rendering cost independently of display refresh.

Across the lighting tests, 9 of 18 medians were higher. The largest
absolute change was 0.1175 ms per frame. With direct lighting, the large fixture went from
3.413 to 3.430 ms per frame. Adjusting brightness went from
1.750 to 1.725 ms and adjusting the light angle went from
2.008 to 2.117 ms. Shadow passes and triangle counts matched.
The large gains above for repeated parts depend on their eligibility
for grouped draws.

A single lighting run on an earlier revision suggested a brightness
slowdown. Sixteen repeats per build in both orders did not reproduce it.
We then isolated the effect of updating only the changed controls and
lights. Relative to `bb8eb31`, ten desktop trials reduced the median
brightness update from 1.76 to 1.57 ms and the azimuth update from 2.07
to 1.96 ms. With Chrome's CPU slowed fourfold, the corresponding figures
over eight trials were 5.12 to 4.28 ms and 4.96 to 4.56 ms. These are
medians of the individual runs. Each run applied 132 changes per slider.
Brightness needed no new shadow maps. Azimuth needed one per frame.

Eight more runs per build in both orders compared the final version
to the original. Without shadows, Auto motion went from 0.743 to 0.720 ms
and the full scan from 1.061 to 1.056 ms per frame. With shadows on,
the scan went from 1.170 to 1.171 ms. Brightness went from 1.89 to
2.06 ms and azimuth from 2.09 to 2.04 ms. The direction of the slider
changes differed between runs. We saw no consistent speedup for lighting.

## Mesh and modeling tools

| Task                                  |   n |        Before |           Now | Median speedup |
| ------------------------------------- | --: | ------------: | ------------: | -------------: |
| Inspect 100 parts through the overlay |  21 | 989.6 (1,007) |   97.3 (98.9) |         10.17× |
| Bake proximity on the CPU             |  21 | 205.4 (214.5) |   81.6 (91.8) |          2.52× |
| Bake proximity on WebGPU              |  21 | 156.6 (172.7) |   64.0 (69.1) |          2.45× |
| Apply a contact fit                   |  21 | 127.5 (130.1) |   30.5 (31.6) |          4.18× |
| Apply a flush fit                     |  21 |   90.3 (92.6) |   26.7 (28.0) |          3.38× |
| Change the cut plane                  |  21 | 219.2 (267.6) |   50.3 (54.2) |          4.36× |
| Move an alignment key                 |  21 |   52.2 (60.3) |   43.8 (46.8) |          1.19× |
| Reduce to 25% immediately             |  21 | 102.8 (104.6) |   53.5 (54.7) |          1.92× |
| Change the target to 45%              |  21 |   29.2 (29.9) |   13.2 (13.6) |          2.21× |
| Remesh after reduction                |  21 | 106.1 (107.2) |   30.6 (31.4) |          3.47× |
| Open the first reduction preview      |  21 |   50.4 (52.1) |   50.8 (51.4) |          0.99× |
| Change the reduction percentage       |  21 |   34.1 (34.5) |   17.4 (18.4) |          1.96× |
| Return to an earlier reduction        |  21 |   50.7 (51.5) |   16.5 (16.9) |          3.07× |
| Start Refine                          |  21 | 101.3 (135.4) |   69.4 (71.1) |          1.46× |
| Reconstruct a scan                    |  21 | 557.0 (640.5) | 200.2 (267.2) |          2.78× |
| Adjust reconstruction strength        |  21 | 545.3 (647.6) |   83.1 (83.4) |          6.56× |
| Apply and prepare the next edit       |  21 | 117.7 (121.1) |   34.6 (35.4) |          3.40× |
| Lay out a Warp grid                   |  21 | 307.6 (313.5) | 148.6 (170.1) |          2.07× |
| Resize the grid                       |  21 | 327.1 (339.0) | 123.2 (135.4) |          2.66× |
| Apply the warp                        |  21 |   82.9 (91.8) |   41.7 (46.3) |          1.99× |

In a fresh session, the wait for the first reduction preview fell
from 115.7 to 50.0 ms. The table shows later runs.
Returning to a recently used result avoids computing the same mesh
again when the source and every setting match.

The initial reduction preview on repeat visits was the only higher
median in the 106 browser timings. It went from 50.4 to 50.8 ms, with
a 95th percentile of 52.1 and 51.4 ms respectively. This small difference
appeared in all three passes. Saving a portable file with 200 meshes
had a slightly higher 95th percentile, from 1.9 to 2.0 ms. The other
105 repeat timings were equal or faster at the 95th percentile.

The three passes individually reached the twofold target on 84, 81
and 80 medians. Of the 106 repeat timings, 77 reached the target in
every pass. For 72 of those, the 95th percentile also fell by at least
half in every pass. Some results were close to the threshold. Applying
Warp reached 1.99× and orbiting 500 copies reached 2.02× in the
combined sample.

We also recorded 75 first uses in each pass. Taking the median of
the three initial calls, 50 were at least twice as fast. The only
slower first use was the small GLB export described below.

The immediate reduction and remesh times include worker transfer. The
dialog test includes drawing the Ready state. The CSV also includes
elapsed times with a simulated 200 ms settings change or 250 ms for Cut.
The CPU and WebGPU proximity results matched their respective baselines.

## Sculpt, Warp and headset input

These diagnostics run in the development build. The Sculpt timings
measure input to a changed draw. Warp times include a pixel readback.

| Task                                              |   n |        Before |           Now | Median speedup |
| ------------------------------------------------- | --: | ------------: | ------------: | -------------: |
| Sculpt a dense indexed sheet                      |  24 |   18.4 (36.2) |   2.50 (17.3) |          7.36× |
| Sculpt a dense unindexed sheet                    |  24 |   19.9 (38.7) |   3.50 (19.0) |          5.69× |
| Sculpt a coarse sheet                             |  24 |   16.8 (17.3) |   1.80 (3.00) |          9.31× |
| Controller update with one part selected          |  90 |  0.800 (1.00) | 0.600 (0.900) |          1.33× |
| Controller update with 500 selected               |  90 |   1.50 (1.70) | 0.600 (0.700) |          2.50× |
| Controller update with half isolated              |  90 |   2.00 (2.20) | 0.600 (0.700) |          3.33× |
| Controller update while carrying 500 parts        |  90 |   53.2 (56.3) |   1.10 (1.30) |         48.41× |
| Time between updates while carrying 500 parts     |  90 | 141.8 (292.5) |   16.6 (46.8) |          8.54× |
| Drag one handle, 502 nodes and 6,050 vertices     |   5 |   6.60 (10.9) |   6.00 (10.6) |          1.10× |
| Drag one handle, 4,002 nodes and 6,050 vertices   |   5 |   13.5 (39.0) |   8.50 (18.3) |          1.59× |
| Drag one handle, 4,002 nodes and 125,582 vertices |   5 |   14.1 (48.3) |   11.7 (21.5) |          1.21× |

For Sculpt, each subsequent move waits for the previous changed draw.
On the dense unindexed sheet the time to the first changed draw fell from
445.6 to 181.1 ms. The initial press on the coarse sheet took
27.7 ms originally and 28.8 ms on the new build.
Three earlier paired runs on the dense unindexed sheet put later move medians at
19.25 to 19.60 ms before and 3.45 to 3.75 ms after. First-press timing
varied more. An earlier run took 53 ms with the change. Background
preparation can finish before a press.

For Warp, we measured 120 frames in each of five runs per build and
took the median of each statistic. The controller test used desktop
emulation. Both builds delivered 90 distinct positions
during the grab and restored all 500 parts on Undo. Occasional long gaps
remain between updates. The six Warp region sizes also matched the
original distance between the dragged point and its target, as well as
the number of uploaded bytes per frame.

In a separate comparison against `0827adb`, Warp had to restart the
distance search in JavaScript for 62 of 92 grids. A larger fixed queue
still restarted on seven. All 92 searches finished in one pass
when the queue could grow. The grids and binding arrays matched.
For 4,111 nodes, two runs in opposite order put median grid setup at
96 to 97 ms before and 46 to 48 ms after. The largest kernel workspace
in these trials used 61.6 MiB. A separate check compared 3,000 generated
graphs. All 2,444 completed searches matched the reference arrays,
including 2,198 that grew. The other 556 hit intentional limits.

## Saving and exchanging files

| Task                                 |   n |        Before |           Now | Median speedup |
| ------------------------------------ | --: | ------------: | ------------: | -------------: |
| Autosave 200 new meshes              |  21 |  89.8 (135.8) |   9.00 (10.9) |          9.98× |
| Autosave the unchanged meshes        |  21 |   1.00 (1.20) | 0.500 (0.700) |          2.00× |
| Restore the 200 meshes               |  21 |   49.8 (52.1) |   5.90 (6.30) |          8.44× |
| Save a portable file with 200 meshes |  21 |   1.40 (1.90) |   1.30 (2.00) |          1.08× |
| Open that file                       |  21 |   30.6 (34.2) |   1.90 (2.40) |         16.11× |
| Save a 524,288-triangle scan         |  27 |   33.4 (39.0) |   12.7 (13.6) |          2.63× |
| Reopen the scan                      |  27 |   29.7 (33.5) |   10.6 (14.2) |          2.80× |
| Write eight parts to 3MF             |  21 | 135.6 (137.4) |   27.5 (31.5) |          4.93× |
| Read the 3MF                         |  21 | 234.6 (241.2) |   22.4 (26.3) |         10.47× |
| Write eight STLs to a ZIP            |  21 |   44.9 (45.5) |   16.8 (21.2) |          2.67× |
| Export 480,000 triangles to GLB      |  21 | 113.3 (267.9) |   12.0 (14.1) |          9.44× |
| Package the same scan for Blender    |  21 | 604.8 (877.8) | 167.8 (187.8) |          3.60× |
| Open the simulated Drive file        |  21 |   10.1 (16.6) |   3.90 (6.60) |          2.59× |
| Retry an unconfirmed save            |  21 |   72.8 (77.4) |   10.5 (14.3) |          6.93× |
| Detect a last-byte conflict          |  21 |   72.9 (76.6) |   10.2 (16.9) |          7.15× |

One autosave of unchanged meshes took 5.5 ms in the third pass. Earlier
seven-repeat tests had also shown occasional spikes. We checked
`0827adb` in both orders with 200 parts and no exports between saves.
Over 80 repeats immediately after replacing the meshes, the median
went from 0.9 to 0.5 ms and the 95th percentile from 1.1 to 0.6 ms.
Over 300 pose edits, the median went from 0.8 to 0.4 ms and the 95th
percentile from 0.9 to 0.6 ms. The last pose and all mesh IDs survived
reopening. The isolated check did not reproduce the spike in the
combined workload.

The Drive test used a 12.6 MB scene and simulated responses. A retry
recognized the previously uploaded bytes and a last-byte conflict stopped
the save. Neither performed another upload. The first GLB export of the
480,000-triangle scan went from 132.3 to 14.9 ms.

For the smaller eight-part GLB, calling the exporter directly before
the codec loaded took 4.9 ms originally and 6.5 ms after the change.
In three extra pairs of runs the first call went from 5.1 to 7.2 ms. Later calls went from
1.9 to 0.5 ms across 21 repeats per build. Opening the export dialog
starts loading the codec. In ten fresh browser contexts per build,
we waited 120 ms after the dialog appeared, then timed confirmation
through the download click. The median went from 9.9 to 4.25 ms
and the 95th percentile from 11.4 to 8.0 ms. Each file contained
eight mesh nodes and occupied 252,720 bytes. These checks used
`03a5f68` for the direct call and `f2f7c91` for the dialog.

- **Reverting to an older build** requires a portable `.kitbash` file
  if the local autosave uses the new inline mesh records. Save the file
  before switching back. The new reader accepts earlier autosaves.
  Temporary WebKit profiles that reject Blob storage can retry batches of
  up to 8 MiB as inline bytes. Larger meshes still need Blob support.
- **3MF compression** trades some size for write speed. The eight-part
  archive grew from 628,650 to 640,687 bytes. One curved mesh grew about
  11%. The separate ZIP of eight STLs shrank from 627,618 to 618,026 bytes.

## Local scans

Two existing STL files contained 504,540 triangles each. These checks
exclude disk reads. All 12 output digests matched across the two files.
Speedups for the 16 medians ranged from 2.13× to 5.29×. The table shows
all results for the first file and three of the six results for the second.
The last two rows use a separate synthetic scan.

| Task                                    |   n |          Before |           Now | Median speedup |
| --------------------------------------- | --: | --------------: | ------------: | -------------: |
| Read a binary STL                       |   7 |   111.4 (130.7) |   28.2 (49.6) |          3.95× |
| Save a scene                            |   7 |    62.3 (113.1) |   25.3 (65.7) |          2.46× |
| Reopen and calculate bounds             |   7 |     37.1 (62.0) |   16.4 (16.9) |          2.26× |
| Export a binary STL                     |   7 |     45.0 (46.8) |   10.8 (39.3) |          4.17× |
| Weld and check closure                  |   7 |   175.5 (180.4) |   33.1 (43.1) |          5.29× |
| Build the Refine model                  |   7 |   397.6 (451.0) | 101.1 (119.5) |          3.93× |
| Detect features                         |   3 |   7,408 (7,420) | 2,601 (2,611) |          2.85× |
| Clean                                   |   3 |   1,861 (2,074) | 777.2 (867.6) |          2.39× |
| Hard surface                            |   3 |   3,700 (4,637) | 1,404 (1,425) |          2.63× |
| Reconstruct                             |   3 | 14,746 (15,056) | 6,575 (6,725) |          2.24× |
| Read the second STL                     |   7 |   101.6 (119.8) |   30.2 (50.7) |          3.37× |
| Export the second STL                   |   7 |     40.9 (44.8) |   9.98 (38.7) |          4.10× |
| Prepare the second model for Refine     |   7 |   340.0 (418.9) | 102.3 (127.9) |          3.32× |
| Clean three million triangles           |   5 |  7,479 (12,935) | 3,632 (3,831) |          2.06× |
| Hard surface on three million triangles |   5 | 14,732 (20,520) | 7,051 (7,375) |          2.09× |

Export time varied by run. In a separate 11-repeat check the first file
went from 41.9 to 19.6 ms and the second from 41.5 to 21.9 ms.
Both builds wrote identical bytes for each exported STL in that check.
The local files are excluded from the repository.

### Importing and reopening the local scans in Chrome

For each file, seven pairs of fresh browser contexts started with an
empty assembly. We submitted the file in the import dialog. At the
first animation frame after drawing all 504,540 triangles to the visible
canvas, the test clicked Save scene. The download time includes the
browser writing the file. Import through download includes the import
and save stages.

We then cleared the scene. The reopen timing starts with the file input
change and includes accepting the Open scene prompt. After both the
draw and the end of surface preparation, we clicked the center of the
viewport and checked that the parts list showed the selection. Drawing
the model can finish well before it can be selected.

| Task | n | Before | Now | Median speedup |
|---|---:|---:|---:|
| A, confirm import to first frame | 7 | 125.7 (130.0) | 55.8 (56.0) | 2.25× |
| A, save to download | 7 | 98.2 (100.4) | 48.2 (48.8) | 2.03× |
| A, confirm import through download | 7 | 225.2 (230.3) | 104.0 (104.7) | 2.17× |
| A, reopen to first frame | 7 | 62.4 (73.8) | 42.0 (51.3) | 1.49× |
| A, reopen to a successful click | 7 | 462.4 (471.2) | 94.3 (98.0) | 4.90× |
| B, confirm import to first frame | 7 | 126.3 (127.9) | 56.3 (57.7) | 2.24× |
| B, save to download | 7 | 100.1 (101.8) | 47.1 (53.8) | 2.12× |
| B, confirm import through download | 7 | 226.6 (228.0) | 104.3 (109.6) | 2.17× |
| B, reopen to first frame | 7 | 62.9 (64.4) | 46.3 (48.4) | 1.36× |
| B, reopen to a successful click | 7 | 464.5 (480.9) | 99.8 (110.5) | 4.65× |

For each scan, all 14 downloads had the same mesh bytes and metadata
after replacing the randomly generated part ID. The file picker and
the time to clear the scene are excluded. These additional timings are
separate from the synthetic browser tests and CPU timings.

## CPU diagnostics

These tests isolate processing without waiting for a frame. The native
worker includes communication with a local process. The brush and Sculpt
checks compare indices, protection, coordinates or normals as applicable.

| Task                                  |   n |        Before |           Now | Median speedup |
| ------------------------------------- | --: | ------------: | ------------: | -------------: |
| Bind 4,002 nodes to 689,760 triangles |   7 | 2,227 (2,389) | 879.0 (927.4) |          2.53× |
| Apply one solved edge to 3M triangles |   7 | 1,322 (1,818) | 313.8 (351.8) |          4.21× |
| Open a 2,000-part chain               |  15 |   21.5 (26.5) |   3.93 (4.31) |          5.46× |
| Move the chain                        |  15 |   42.8 (46.4) |   2.82 (3.31) |         15.18× |
| Solve 499 plane mates                 |  15 |   42.2 (43.4) |   1.07 (1.79) |         39.29× |
| Solve the uneven contact fit          |  15 | 101.5 (105.4) |   21.7 (23.6) |          4.68× |
| Find eligible snap sources            |  15 |   28.4 (32.4) | 0.089 (0.160) |        317.76× |
| Compute headset controls              |  15 |   1.98 (2.03) | 0.089 (0.162) |         22.27× |
| Move past 12 unprepared meshes        |  31 |   2.59 (2.67) | 0.364 (0.430) |          7.11× |
| Drag a dense mesh into contact        |  31 |   11.9 (12.7) |   5.42 (6.27) |          2.20× |
| Paint 30 more dabs at radius 20       |   9 | 350.4 (366.7) |   84.1 (86.1) |          4.17× |
| Mask across unindexed seams           |   9 |   67.4 (73.8) |   21.6 (24.2) |          3.12× |
| Draw across unindexed seams           |   9 | 133.3 (143.2) |   49.1 (57.9) |          2.72× |
| Decimate locally in the native worker |   5 | 117.5 (119.7) |   90.6 (92.5) |          1.30× |
| Combine 540,000 triangles             |  15 | 128.9 (225.1) |   34.4 (75.8) |          3.74× |
| Boolean union of two spheres          |   5 | 320.4 (362.1) | 109.7 (116.3) |          2.92× |
| Flatten a plate with separate details |   5 | 950.8 (1,002) | 345.2 (377.3) |          2.75× |
| Square a stepped surface              |   9 | 541.7 (726.0) | 233.9 (434.0) |          2.32× |
| Warp 100,000 painted faces, per frame |  35 |   4.61 (4.65) |   2.21 (2.28) |          2.08× |
| Arrange parts for printing            |  15 |   6.54 (6.59) | 0.932 (0.979) |          7.02× |

Two of the 148 repeat CPU timings had higher medians. Dragging a
Warp handle on a 140,000-face selection went from 0.190 to 0.193 ms
per frame and on a 200,000-face selection from 0.223 to 0.229 ms.
The 95th percentile for 140,000 faces went from 0.207 to 0.370 ms.
The three rows marked Spatial library comparison in the CSV compare
two implementations on the new build. They are separate from the
148 comparisons with the original build.

In a single Refine pass on three million triangles, model preparation fell
from 2,251.5 to 311.5 ms and feature detection from 28.97 to 9.68 seconds.
Both passes proposed 1,876 features. The original build exceeded
the 300 and 1,000 ms limits for two Refine bands. Times went from
327 to 193 ms and 1,325 to 755 ms.
The cut itself went from 18.6 to 10.6 ms. The time limits are unchanged.

The small cut result is the best of three attempts in the existing
diagnostic. Eight extra comparisons on an intermediate revision
showed a small slowdown from 18.17 to 18.97 ms. We restricted the
search to cells within reach of the proposed cut and reused split
indices within a face. In both orders against `0bacea9`, the new cut
took 10.9 to 11.0 ms instead of 18.8 to 18.9 ms. The entire edit of three
million triangles took 305 to 308 ms before and 299 to 303 ms after.
On 4,500 generated cases, the output arrays, triangle assignments and
calls to the placement function matched the previous version.

The solved edge starts from the same proposal each time. It includes
the copy for Undo, cutting, trimming, rebuilding the topology and writing
the preview. The working mesh arrays shrank from 212 to 119 MiB.
Both trimmed copies used 106 MiB. These sizes exclude the source,
topology and output geometry. In a separate eight-cut check in Chrome,
splitting long scans into blocks and bulk copying packed vertices
reduced the slowest cut from 685 to 314 ms relative to `0827adb`.
We also checked 1,320 cases against the previous writer. Fresh output
and bounds matched. Both writers refilled 720 previews and declined
the same 600 layouts.

The 120-stroke Sculpt history retained all 120 steps and 4,361,696
bytes of history arrays on each build.

## Verification and limits

Formatting, TypeScript, the production build and the MCP builds passed.
The build check used Node 22.24.0. We also ran the following checks.

- The default suites passed 2,536 unit tests and 425 browser tests.
  They skipped 36 and 9, respectively. Separate runs covered the
  opt-in timings, including the Refine preview limits, and the isolated
  browser checks. Three existing narrow-edge tests remain disabled.
  The Crawler scan and two private Refine reference scans were unavailable.
- All 19 simulated Drive tests, five acceleration checks and 11 site
  tests against the local Worker passed. All 17 browser workflow tests
  passed in each of the six runs.
- The comparisons matched 48 CPU output digests, 12 local scan digests
  and 28 browser checks of hits, sizes or output digests. The controller
  hits, motion samples and Undo result matched as well.
- We compared all 849 × 862 pixels of 20 distinct frames per browser in
  Chrome and WebKit. The original and new builds matched in each browser
  for Scout and two 500-part layouts, including different selections,
  shadows, exposure and light directions.
- Chrome and WebKit both recovered a save with 16 older Blob records,
  added 20 inline meshes and restored all 36. The older build opened
  the portable file saved by the new build.

We used local servers, simulated network limits and simulated Drive
responses. The numbers do not predict performance on a physical headset,
tablet or slower computer. We did not measure a deployed site, a remote
collaborator or the real Google Drive service.
