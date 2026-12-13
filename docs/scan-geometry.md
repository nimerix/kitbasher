# Isolating features on a scanned miniature

**Refine → Region → Pick** now follows a feature from a click. Use **Manual** to adjust
its outline or **Seams** to mark a ridge that divides the surface. **Detect** offers
Standard, Wider and Aggressive fits. The [surface picker](../src/core/refine-surface.ts)
uses the scan's measured noise when ranking candidates at every setting.

The results below are from the original feasibility study against Kitbasher `a7c9791`.
The probes used Kitbasher's geometry code and the meshoptimizer binding already in the repo.
[ScanRuler 0.15.0][scan] supplied ideas. No ScanRuler code or scan files are included.

## What the picker adds

[Refine already fits primitives][fit] and [Region already smooths with local quadratic fits][smooth].
[Detect][detect] chooses seeds across the part, avoids proposed edge bands, and grows a region
by distance from the current fit. It filters by area. At the default 1.5 mm minimum length a
region must exceed 2.25 mm².

[ScanRuler's click fitting][grow] asks a second question. Does the surface face the way the
fitted shape predicts **at this point**? A bore wall can pass that test all the way around.
A lip can be close to the same cylinder but turn away from it. A final check trims the
transition where the scanner rounded the edge.

The trial started a local fit around a chosen triangle, then revisited edge-connected
triangles from that click after each refit. It tested each corner against three times
Refine's noise estimate and a 22° direction limit, then trimmed unusually tilted boundary
vertices. It kept the component containing the click. These are experimental settings.

### Known boundaries

The test used 12 cases each of a raised dome, recessed socket, cylinder wall and flat end
cap. Each group varied three feature or fillet sizes and four seeded ripple/noise patterns.
The clean and noisy versions shared triangle IDs. A triangle belonged to the target when
all three clean corners lay on it. The score is the area of the intersection divided by
the area of the union, averaged equally across cases. Each method got the same central
click and the correct shape type.

| Selection rule                |  Dome | Socket |  Wall |   Cap | All 48 |
| ----------------------------- | ----: | -----: | ----: | ----: | -----: |
| Distance only                 | 81.1% |  80.9% | 91.7% | 85.0% |  84.7% |
| Distance and direction        | 88.0% |  88.1% | 92.6% | 87.5% |  89.1% |
| Both checks plus rim trimming | 95.2% |  95.4% | 96.3% | 91.7% |  94.6% |

The first row is a control for the picker. Kitbasher's existing whole-part Detect
received no click or shape hint. At its defaults it proposed the correct shape covering
the center on all 24 walls and caps, and on eight of the 24 domes and sockets.

Keep the result editable. Clicking near the boundary missed three of 48 fits in the
first trial. Retrying a smaller neighborhood recovered those three on the same fixtures.
When deliberately asked for a plane, the picker also accepted a narrow strip on four of
12 cylinder walls at the central click. A plausible local fit can give the wrong shape.

### Real scans

With **Refine → Detect → Surfaces** on the whole part, lowering **Minimum length to 1.25 mm**
found both small studs on each torso. It also increased the proposals from 53 to 92 on
Torso 9 and 55 to 111 on Torso 11. Both settings missed the selected vent on each torso.
Keep the global default and let a local pick bypass the area cutoff.

The sphere picker returned the same surface area on each stud for 17 nearby clicks per
stud. Across those 68 picks the median was about 5 ms once the model and normals were
ready. This measures the local selection calculation only. The two vent picks fitted
inward cylinders with radii of 0.31 and 0.30 mm. Two small gaps remained on Torso 9.
One contained a point 0.050 mm from the fitted cylinder, beyond the 0.047 mm cutoff.
Let the user paint over such gaps after inspecting them.

[Region][region] could preview one vent with automatic blending. The other needed a
narrower blend. Using 0.15 mm on both vents and automatic blending on eight dome and stud
selections moved no vertices shared with unselected triangles. A check for crossings
between nonadjacent triangles found no new pairs on the edited copies. There is no nominal
CAD reference for these scans, so the real examples establish repeatability and scope.

A second idea for curved panels is [ScanRuler's test for joining neighboring strips][runs].
Only join them if one surface still explains the whole group. This remains untested here.

## Reducing triangles without losing a feature

[Decimate][decimate] reports meshoptimizer's estimated error. [ScanRuler measures both
directions][reduce]. Checking the scan against the result catches lost detail. Checking
the result against the scan also catches triangles that bridge a recess.

The trial used `simplifyWithUpdate` on copies, allowing retained vertices to move. It
retried from the original with local vertex locks where measured error exceeded 0.02 mm,
an edge became non-manifold or triangles crossed away from existing intersections.
The 0.02 mm threshold was a test value.

Counting crossings alone missed a problem. On Torso 9, both current Decimate and a first
trial produced 41 crossing pairs at 25%. One trial crossing was 6.2 mm from the nearest
original crossing. The revised trial flagged any crossing whose midpoint was more than
0.02 mm from every original intersection segment. This also flagged every crossing on
inputs that had none. It cannot distinguish two defects within that distance.

At **25% triangles**, with the same 0.1% error setting and open-border preservation, both
methods returned the counts below. RMS is the scan-to-result root mean square distance.
The maximum covers both directions. Distances are in micrometers, current → trial.

| Scan     | Triangles |    RMS (µm) | Sample maximum (µm) | Edges with four faces | Crossing pairs |
| -------- | --------: | ----------: | ------------------: | --------------------: | -------------: |
| Torso 9  |   126,134 | 2.23 → 1.42 |       17.78 → 13.99 |                 0 → 0 |        41 → 40 |
| Torso 11 |   123,484 | 2.21 → 1.43 |       22.53 → 19.17 |                 2 → 0 |        23 → 23 |
| 45       |   215,476 | 1.88 → 1.18 |       21.20 → 16.26 |                 6 → 0 |          0 → 0 |
| 57       |   206,992 | 1.86 → 1.05 |       19.46 → 14.13 |                 0 → 0 |          7 → 0 |

Each STL went through [normal import][import] individually with automatic units, automatic
up axis and centering. Recentering affects the simplifier's collapse order. Each vertex,
triangle center and edge midpoint contributed a nearest-surface sample. At 10% triangles,
edge midpoints exposed misses above 0.02 mm on three scans that passed at vertices and
centers alone. No finite sample set guarantees a maximum over the continuous surface.

At 25%, the revised trial reduced sampled RMS error by 35–43% at matching triangle counts.
All four inputs and all four trial outputs passed [Kitbasher's closed-edge check][closed].
The location check flagged 11 crossing pairs across current Decimate's four outputs
and zero across the trial outputs. The source torsos already had 60 and 33 crossing
pairs. The trial did not repair those areas.

**Keep this optional.** At 10%, Torso 9 had 32 crossing pairs in the trial and 19 with
current Decimate. All 32 were near existing intersections. Protecting a neighborhood
can preserve defects. At 25%, reduction and verification took 7–19 seconds per scan
in Node, excluding import and source analysis. Keep that work off the viewport path.
Browser latency, color fidelity and print quality remain untested.

[scan]: https://github.com/CNCKitchen/ScanRuler/tree/9eec7ae44e5f044f42aaadfa5fce210ade3f9378
[grow]: https://github.com/CNCKitchen/ScanRuler/blob/9eec7ae44e5f044f42aaadfa5fce210ade3f9378/src/core/fit/regionGrow.ts#L200-L393
[runs]: https://github.com/CNCKitchen/ScanRuler/blob/9eec7ae44e5f044f42aaadfa5fce210ade3f9378/src/core/fit/segment.ts#L1051-L1185
[reduce]: https://github.com/CNCKitchen/ScanRuler/blob/9eec7ae44e5f044f42aaadfa5fce210ade3f9378/plugins/mesh-tools/core/reduce.ts#L206-L320
[fit]: ../src/core/refine-fit.ts#L877
[smooth]: ../src/core/refine-smooth.ts#L11
[detect]: ../src/core/refine-detect.ts#L1632
[region]: ../src/core/refine-region.ts#L114
[decimate]: ../src/core/mesh-processing.ts#L142
[closed]: ../src/core/merge.ts#L20
[import]: ../src/core/files.ts#L187
