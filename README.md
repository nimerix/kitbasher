<img src="assets/kitbasher.svg" width="64" height="64" alt="Kitbasher">

# Kitbasher

**Digital kitbashing for tabletop miniatures.** Assemble your own STL parts, swap a head,
change a pose or clean up a 3D scan. Work locally in a WebGL browser without an account,
or connect Google Drive for automatic cloud saves.

[Open the workbench](https://kitbasher.app/workbench/) ·
[See a miniature conversion](https://kitbasher.app/docs/?guide=joints) ·
[Clean up a scan](https://kitbasher.app/docs/?guide=refine) ·
[Read the manual](https://kitbasher.app/docs/)

<a href="https://kitbasher.app/docs/?guide=joints">
  <img src="public/docs/images/scout-assembled-640.webp" width="34%" alt="Scout with one blue lens and both arms down.">
  <img src="public/docs/images/scout-converted-640.webp" width="34%" alt="Scout with a visor fitted and one arm raised.">
</a>

Try both builds in the [editable Scout scene](public/docs/examples/scout-conversion.kitbash).
Save any work in progress, then choose **File → Open scene**.

## Run

Requires Node.js 22.12 or newer and npm.

```sh
npm install
npm run dev
```

Open the local URL printed by Vite, usually http://localhost:5173.
Bookmark http://localhost:5173/workbench/ to go straight to the editor.

```sh
npm run build        # TypeScript checks, static production build, and MCP server
npm run preview      # Serve the production build locally
npm run headset      # Share a scene with a headset on your network
npm test             # Geometry, constraints, scene and export tests
npm run test:e2e     # Interaction and WebGL tests in installed Google Chrome
npm run test:e2e:drive # Drive autosave UI tests with mocked Google services
npm run test:e2e:lighting # Production lighting and viewport benchmark in Chrome
npm run test:e2e:workflows # Production editing, file and geometry benchmarks
npm run format       # Format source and tests
```

See [workbench performance](docs/performance.md) to compare startup,
interaction and processing times with the same models on two builds.

Deploy the `dist/` directory to any static web host, at the site root or under a
subpath such as a GitHub Pages project site. It also runs over plain HTTP on a local
network, for example when testing on a tablet. Fonts and application assets are
bundled locally. This is a browser application; native desktop installers are not
included.

## Documentation

Open **Documentation** in the status bar or help dialog for the illustrated
user manual. During development it lives at `http://localhost:5173/docs/`; the
production build includes the same `/docs/` entry alongside the editor.

The manual covers first assemblies, every assembly tool, inspection, imports and
exports, saves and Drive recovery, display settings, shortcuts, headset sessions,
and MCP automation. It includes full-text search, direct links to individual guides
and sections, and a mobile layout. On the hosted site each guide is readable
without JavaScript. Static mirrors use JavaScript to select a guide by its query string.

See [maintaining the documentation](docs/documentation.md) to update articles and
recapture images. The [site release checklist](docs/site.md) covers the public URLs,
search metadata, Cloudflare routing and local recovery.

## Privacy

The website's [Privacy Policy](public/privacy.html) explains local processing,
browser storage, Cloudflare hosting, and optional Google Drive and shared sessions.
It is served at [kitbasher.app/privacy](https://kitbasher.app/privacy) and included as
`privacy.html` in the static build. Keep hosting analytics
and tracking disabled to preserve the policy's no-tracking commitments, and update
the policy before changing data handling or adding third-party services.

## Assemble

The initial workspace contains **Scout · MK.04**, an original 15-part robot.
Every visible piece is actual editable mesh geometry. Use **File → New assembly**
for an empty workbench or to reload the sample.

1. Drop STL, OBJ, GLB, embedded GLTF, or 3MF files into the editor. Source units
   and up axis can be overridden. Automatic mode uses meters / Y up for glTF,
   millimeters / Z up for STL and OBJ, and declared 3MF units / Z up.
2. Select parts in the viewport or the searchable part tree. Ctrl/⌘-click selects
   several parts, as does Shift-click in the viewport; Shift-click in the part tree
   selects a range. **Ctrl/⌘ + G** groups the selection, and clicking a grouped part
   in the viewport selects its whole group. Move, rotate, and scale using gizmos or numeric fields. The
   inspector’s **Move** and **Rotate** controls also offer X/Y/Z −/+ buttons for
   precise adjustments, including whole selections. Enter a **Step** in millimeters
   or degrees. Turn on **Steps** to use the same increment for the handles. The
   toolbar shows distance for Move, angle for Rotate, and 10% for Scale.
   World/Local applies to handles and step buttons; absolute numeric fields show
   their coordinate system separately. Connected joints use their joint axes,
   and groups use world axes. Rotation shows the pivot in use, and unavailable
   controls explain the selection, lock, or view restriction.
   Hold **Shift** during a gizmo drag for one-tenth movement, rotation, or scale
   sensitivity. Press or release it mid-drag without jumping; the whole drag is
   one undo step. Each −/+ adjustment is also one undo step. Undo and redo keep
   Move, Rotate, or Scale active so you can continue adjusting.
   Gizmos sit on the visible geometry, including scans with distant scanner
   origins. Press **P** (or **Pick surface pivot** on the right of the viewport), then click a
   spot on a model to set its rotation, scale, and orbit pivot. A visible marker
   follows the part. **Reset custom pivot** returns to the mesh center. Custom
   pivots are undoable and survive scene save, recovery, and reopen; active joints
   retain their own rotation anchors. Numeric rotation and scale use the same
   pivot. Imports rebase each mesh around its center while preserving the original
   world placement.

   In **Snap guides**, place a **Point** on the moving part. Mark a point, line,
   curve or painted area on another part, or enable **Snap to surface**. With
   **Model snapping** on, select the moving part and use **Move** to bring its
   point within the capture distance (1 mm by default). Drag to pivot around a
   point or slide along the other targets. Alt-drag to pull free, or choose
   **Release snap** to disconnect in place. Use **Steps** in the toolbar for fixed
   increments. It works independently of **Model snapping**. Try the
   [Scout shoulder practice scene](public/docs/examples/snap-guides.kitbash).

   Use the **Camera** controls in the viewport for **Orbit (O)** and **Pan (H)**.
   In either mode, left-drag anywhere or use the directional buttons; **Esc**
   returns to editing without clearing picked alignment pairs. One-finger touch
   gestures use the active camera mode; two fingers pan and zoom.
   **Orbit selection** uses the selected part's custom pivot, or the visible center
   of the selected parts, whenever you orbit. This preference starts on and is
   saved in this browser.
   Toggle it in the camera controls or with **Shift + .**. Press **.** (also numpad
   decimal) to center the orbit on the selection once, keeping the current zoom
   and view direction. **F** frames the selection; **Home** frames everything.
   Camera tools work with perspective and orthographic views. Panning moves the
   camera freely. Orbiting then carries the panned view around the selection without
   snapping it back to the center. This also works with clicked custom pivots and
   the directional buttons; only explicit centering or framing recenters the view.

   **Pin** holds points on a part in world space. Select a part, choose **Pin** in
   the toolbar, then click its surface to add hard pins. One pin allows rotation
   around that point; two distinct pins allow rotation around their shared axis;
   three noncollinear pins hold the full pose. Choose **Soft pin** to add elastic
   resistance instead. Each soft pin has a **Priority** slider and numeric value
   from 0 (free) to 100 (strongest). Higher-priority pins stretch less while weaker
   pins give way as you move or rotate. Pins never deform the mesh or change its
   scale automatically. Orange P markers identify hard pins; teal S markers and
   connecting lines show soft pins and their stretch.

   Choose **Finish placing pins**, then use Move, Rotate, Transform, or numeric
   adjustments. Pins remain active after leaving the Pin tool. The part stays at
   the achieved pose when released; the resting points remain fixed. **Reset
   resting points** rebases them onto the current placement. Switching a soft pin
   to hard fixes its current surface point without a jump. Pins, priorities, and
   resting points survive save/reopen, recovery, and shared sessions, and edits
   support undo/redo. Copies receive their own pins at the copied position.
   Joints, locked parts, and retained planes still apply; conflicting hard pins
   block a placement rather than drifting. Remove a pin with its trash button.

   **Anchors (K)** provides fine rigid fitting for imperfect scanned interfaces.
   Select a moving part, click **Add anchors on surface**, and place three points
   around the interface. Click **Finish adding anchors**, select a numbered target,
   and drag its XYZ handle, or edit its world coordinates in 0.01 mm increments.
   Hold **Shift** while dragging for 10× finer movement. The **Steps** and
   World/Local settings also apply. One or two anchors work too, retaining the
   current orientation wherever the points do not determine it.

   All targets participate equally in a best fit. Moving one target leaves the
   other targets fixed, while the part translates and rotates to minimize the
   combined gaps. A reachable adjustment can pivot around the other anchors;
   incompatible targets leave residual gaps rather than stretching the mesh.
   Numbered circles mark targets, surface dots mark actual attachment points,
   and connecting lines and per-anchor millimeter values show the difference.
   Existing joints, locked parts, and retained plane constraints remain
   authoritative. **Hold current positions** resets all targets to the achieved
   placement for another adjustment. Anchors are undoable, each drag is one undo
   step, and anchors survive scene save/recovery/reopen. Other transform tools
   leave their world targets unchanged; use **Hold current positions** to rebase
   after moving the part with those tools. **Esc** leaves anchor editing while
   keeping the anchors and adjustments.

3. Choose **Align** and a method. Click a source surface and its matching target.
   Targets can be another part or a world reference plane:
   - **Point to point:** translate the picked point to the matching target.
   - **Point to plane:** project onto the picked target plane along its normal.
   - **Plane to plane:** orient by face normals and seat the picked points.
     Opposing normals and a positive outward surface offset are available.
   - **3+ point fit:** alternate source and target picks for any number of
     non-collinear matching pairs (at least three). Keep clicking to add a fourth,
     fifth, or more; there is no three-pair cap. The inspector numbers every pair,
     shows a pending source, supports removing individual pairs, and previews the
     RMS error of the result. Every completed pair contributes to the fit; scale
     stays unchanged. Finish or clear a pending source before applying.

   With two parts selected (or chosen as **Moving part** and **Target**), use
   **Alignment view** to clear the workspace: **Isolate both parts** hides the
   rest, **Active part only** shows the part for the next pick or painted patch,
   and **Ghost other part** keeps the other part translucent and click-through.
   Active views follow source/target steps automatically; when a single pair is
   complete, both parts appear for review. **Full scene**, finishing, or canceling
   returns to the previous scene view, including any existing isolation. These
   views do not change saved visibility, exported parts, or undo history.

   **Contact paint (B)** also opens the surface-paint method directly. Select the
   moving part and target, paint a moving patch, choose **Next: paint target**, and
   paint the matching contact area. Finish the pair, add another, and repeat for
   at least three complete pairs. There is no fixed limit on the pair count.
   Brush radius is in millimeters; **[ / ]** resize it, **Erase** or **Alt** removes
   paint, and **Undo last paint stroke** (also Ctrl/⌘ Z) restores the last stroke.
   **Right-click** in the viewport opens brush settings for radius, paint/erase,
   stroke undo, and seed-plane limits. Changes also update the inspector; click
   **Done**, press **Esc**, or click outside to continue painting.
   **Middle-drag** or hold **Space** and left-drag to orbit while keeping the paint
   tool and all picks. **Right-drag** pans and the wheel zooms. These gestures also
   work during point alignment. **O** / **H** select persistent camera tools;
   **Esc** returns to the alignment workflow.

   Each painted patch grows through shared mesh edges and stays contiguous,
   including across separate strokes. Nearby disconnected coplanar surfaces are
   excluded. Erasing a bridge keeps the seeded component, or the largest remaining
   component if the seed was erased. Use a separate pair for each disconnected
   contact area. Enable **Stay on seed plane** to limit face angles and distances
   from the patch's first hit with tolerances in degrees and millimeters. Clear
   the patch to start with a different seed plane.

   **Fit contact surfaces** seeds a rigid fit from the patch centers and normals,
   then refines symmetric closest-surface matches within each numbered pair.
   Samples are distributed by surface area, with opposing normals by default.
   Paint marks whole mesh triangles, so brush detail follows mesh resolution.
   Contact RMS measures sampled distances to the actual matching painted surfaces,
   after joint constraints. This is a local fit; spread pairs around the join to
   distinguish similar or symmetric surfaces. It preserves scale and does not
   deform the scan. With [No clip](#avoid-clipping) on, the fit stops at the surfaces
   of other parts. Unfinished pairs must be
   completed or removed before fitting.

   **Paint flush:** press **B**, then choose **Paint flush · across seams** in
   **Surface relationship**. Choose the moving part and drag from its outer
   surface across a gap onto the neighboring part. The stroke automatically
   paints both sides, without a separate target-paint step. With the moving part
   chosen, strokes can also start on the neighbor. Use **Add seam** for every
   additional connection you want to keep aligned; each seam can reference a
   different stationary neighbor. Repaint either side to extend it, or use
   **Alt / Erase** and stroke undo to revise it.

   Flush fitting balances all painted regions in one rigid rotation/translation,
   matching local surface-plane height and outward normal direction rather than
   pulling patch centers together. Free sideways spacing is preserved, and a
   small motion penalty favors minimal corrections. This is a local adjustment,
   limited to 30° from the starting orientation. Paint small, locally flat areas
   near the seam; broad curved areas only supply approximate fitted planes.
   The cyan ghost previews the result without moving the original geometry.
   Per-seam height and tilt errors, plus overall height RMS / maximum tilt,
   describe the achieved fit. Conflicting seams or existing constraints can
   leave a compromise; residuals above 0.05 mm or 1° are flagged, not called exact.

   **Apply flush fit** makes one undoable edit. All painted neighbors stay fixed,
   and existing joints, locked parts, and retained plane constraints remain
   authoritative. Connected descendants may follow the moving part. Unpainted
   connections without joints or constraints are not automatically protected.
   This does not scale, deform, weld, or fill gaps. Painted
   regions are temporary and reset on apply, cancel, or switching into/out of
   flush mode; the applied transforms are saved normally with the scene. Use
   retained plane constraints or joints for relationships that must persist
   through future edits.

   For coarse placement, choose a **Surface relationship** using one or more
   complete painted pairs. Planes are fitted across each patch by triangle area,
   so dense scan tessellation does not bias the orientation:
   - **Mate planes:** match the normal direction and seat the moving plane at a
     signed offset. Sliding in the plane and twisting around its normal remain free.
   - **Parallel:** orient the normals in the same or opposing direction.
   - **Perpendicular:** set a 90° angle between the normals.
   - **Angle:** set an explicit 0–180° normal angle.

   The angle-only methods rotate around the painted moving patch and leave its
   position free. Turn on **Keep constraint active** to retain these relationships
   through moves, rotations, and later alignments. The **Constraints** tab lets
   you rename, edit, suppress, or delete them and inspect their residual errors.
   Targets drive moving parts; multiple compatible plane equations can reduce
   the remaining movement freedom. Joints and fixed part locks also apply. A
   conflicting or circular relationship produces an error and keeps the previous
   scene. Suppress a constraint to position the part freely.

4. Choose **Joint**, pick moving and target anchors, and choose rotation locks.
   **Keep connected** is available when creating the joint and in the child
   part's **Connections** inspector:
   - **On:** rotation and scale pivot around the joint anchor; chosen rotation
     axes remain locked. Translating a child carries the connected assembly.
     A fixed connected part pins translation, while free hinge rotation remains
     available. Moving a parent carries its active descendants.
   - **Off:** parts move, rotate, and align independently. Anchors and rotation
     lock settings are retained. Turning it back on seats the child at its parent
     anchor in its current orientation. The toggle and transforms are undoable.
     Alignment works with active joints. It keeps anchors connected, applies axis
     locks, and holds the target stationary; connected parts may move with the source.
     The displayed RMS measures the achieved result, including constraint limits.
     If a fixed anchor prevents an exact fit, the result is labeled constrained.
     Locking a free rotation axis captures the current pose. Numeric rotation uses
     joint axes for connected parts. A part can have one parent; cycles are prevented.
5. Multiselect parts and **Merge**. **Combine meshes** preserves triangles and
   vertex colors in one object. **Boolean union** fuses overlapping volumes in a
   worker, first checking for open/non-manifold edges. Both are undoable.

World reference planes, wireframe, an exploded view, distance measurement,
orthographic views, framing, [isolation](#isolate-a-part), visibility, and fixed part locks
are included.
Larger meshes use BVH-accelerated picking; rendering pauses when the view is idle. Above
100,000 triangles, picking is prepared in the background: the mesh draws and can be selected
in the parts list straight away, and can be clicked when the status bar notice clears.

## Cut a model into printable pieces

Select one visible, unlocked solid and choose **Cut**. On a phone, open **More tools**.

1. Pick an axis and click the model to place the plane. Adjust **Offset**, **Pitch** and
   **Yaw**, then choose **Set plane**. When the plane crosses several detachable pieces,
   use **Cut through** to isolate just one, such as a single leg.
2. Leave the face flat or click it to add matching keys and sockets. A D-shaped key
   resists twisting. You can also use two round keys. Set the diameter, depth and
   clearance in millimeters. The default 0.15 mm clearance applies on each side and
   at the tip. Adjust it for your printer and material.
3. Choose **Preview cut** to check the pieces separately or together. **Apply cut**
   selects both pieces in their original positions. Select either piece to cut it again.
   Undo restores the original. A linked original stays hidden with its assembly links.
4. Choose **Export → Print-ready geometry → Selected parts → One STL per part (ZIP)**.
   Unzip the STLs and check each piece in your slicer. For one 3MF, use **Multipart
   model → Selected parts → Space parts apart for printing**. This puts copies on
   the bed with at least 10 mm between them and keeps the scene assembled.

Cut model needs a closed, consistently oriented mesh. It checks for overlapping
sockets and keys that would break through a surface. Check wall thickness and test the
fit before printing the full model.

## High-poly scans

**Display → Scan detail** defaults to **Automatic**. Scans with at least 100,000 triangles
get a lightweight display mesh in a background worker. While moving the camera or parts, and
throughout a VR session, the viewport uses that mesh. At rest on desktop it returns to the
original. **Fast** keeps lightweight meshes visible; **Full** disables them. Proxies target
50,000 triangles with an approximate 0.2% size error limit; topology and borders can prevent
that target. VR shares an approximate 300,000-triangle display budget across visible parts,
choosing lower proxy targets for larger assemblies while keeping the same error limit.
The headset readout shows drawn and source triangle counts when they differ. Originals remain
visible while processing or if a proxy cannot be built.

These meshes are display-only. Picking, No clip, mating, anchors, saved scenes, and exports
use the original geometry. Desktop surface tools, wireframe, and interference inspection draw full
detail. On desktop, shadows stay visible while moving. Camera motion reuses full-detail shadows
even when Automatic draws a lightweight mesh. If an edit changes a shadow during movement, the
viewport updates it again when full detail returns. Headsets have [separate limits](#assemble-in-a-headset).
See [lighting checks and timings](docs/verification.md#shadow-stability-and-performance) for
the test scenes and how to compare two builds.

Collision checks reject distant parts by their bounds before building or querying surface
indexes. Repeated moves reuse transforms and proven exterior clearance; no contact samples
are removed by this cache. Stationary viewport meshes also skip React work during another
part's movement. Index jobs stop when their source mesh is disposed.

To profile the synthetic dense-contact and cold-start scenarios, run
`KITBASHER_BENCH=current npx vitest run tests/unit/scan-benchmark.test.ts`.
Results are written to `kitbasher-performance/current.json` under the OS temporary directory.
These CPU measurements are separate from physical-headset FPS.

Select one unlocked part, then choose **Mesh details → Decimate or remesh…** in the inspector
to change geometry explicitly:

- **Decimate** reduces triangles toward a percentage target within an approximate error limit
  expressed as a percentage of mesh size. Open borders are preserved by default. Vertex colors
  are retained, but this is not a guarantee that a precision mating surface remains unchanged.
- **Voxel remesh** rebuilds a closed, manifold mesh at a resolution of 24–256 (default 128).
  Higher values use smaller voxels and can preserve finer features. Lower the resolution if the
  job reaches the voxel memory or one-million-triangle limit. Remeshing can remove thin details
  and change mating surfaces. It removes vertex colors and retains material tint.

**Prepare mesh** processes in a worker and reports the actual triangle count before applying.
Cancel stops the worker. By default, applying creates an independent part in the same position
and keeps the original hidden in the parts list. Parts with pins, anchors, joints, or constraints
always use this copy workflow, retaining those links on the original. Undo restores the entire
change in one step. Hidden originals remain in saved scenes and in exports scoped to all parts;
choose visible or selected parts to export only the processed result.

## Refine a scan

Select a visible, unlocked part and press **E**. Start with the full-resolution scan.
Check the scale before working on details measured in millimetres.

1. In **Clean**, keep the defaults for rounded or textured parts. For panels and recessed
   rims, choose **Hard surface**. Leave Size on Automatic and choose **Clean surface**.
2. Zoom in on a lip and the face beside it. **Hold for original** shows the start of the
   session. If a rim still looks soft, raise Sharpen. Lower Polish if fine texture fades.
   Choose **Update clean** to try a different setting or preset on the same input.
   **Clean again** adds another pass to the current result.
3. For individual edges, choose **Edge → Fit to scan** and trace the rounding. Use
   **Detect** on a painted area to find edges or surfaces and review them one at a time.
   Use **Region → Smooth** with **Keep detail** for wavy panels. Reserve **Square** for
   painted corners between faces that meet at about 90°.
4. Accept the guides and regions you want, inspect seams and thin edges, then choose
   **Apply** before exporting. Undo steps back within Refine. Apply records one scene edit.

**Hard surface** sets Smooth to 60%, Sharpen to 90% and Polish to 100%. Polish evens out
triangle spacing and smooths each side of a rim after sharpening. The preset also turns on
**Repair folds** for small patches where a surface crosses itself. Repair skips separate
sheets and large intersections. It leaves holes open. To run it alone, turn the sliders
down to zero and leave Repair folds on.

## Isolate a part

Press **I** to draw only the selected parts, and **I** again to show everything. The isolate
button beside the zoom controls, **View ▸ Isolate selected**, and the context menu do the
same. Isolation changes the view and nothing else. It is not saved, undone, or shared, and
part visibility is untouched. The other parts stay in the assembly, so
[No clip](#avoid-clipping), joints, and constraints still act on them.

- Select another part in the Parts panel and press **I** to move the isolation to it. With
  nothing new selected, **I** exits. Parts outside the isolated view are dimmed in the list.
- **Frame all** (Home) frames the isolated parts, and the interference view compares only
  them. Parts you paste, duplicate, import, or merge while isolating join the view.
- **Hide others** in the context menu is the lasting version. It changes part visibility in
  the scene, is undoable, and affects exports of visible parts.

**Nearby surfaces** keeps the surroundings of the isolated part in view. Press **Shift + I**,
or use the switch in the bar at the top of the viewport, to also draw the other parts
wherever their surface comes within a set distance of an isolated part. **I** always starts
without them, and the switch stays as set while you move the isolation between parts. The distance is in
millimeters, 2 by default and up to 200. Everything farther is cut away, so a socket, seam,
or mating face stays visible around the part you are fitting, without the rest of the model
in the way. A cut-away part is drawn on both sides, because its facing surface is often seen
from behind.

- The cut follows the part as you move, rotate, or fit it, and follows its neighbors as they
  move, with no delay, including on dense scans.
- Nearby surfaces can be clicked, picked for alignment, joints, and measurement, and painted.
  Cut-away surfaces cannot, and a click passes through them to whatever is drawn behind.
- Distances are read from a grid around the isolated parts with cells about a hundredth of
  their size, 0.4 mm for a 40 mm part. The cut is accurate to about one cell, and the
  tooltip on the distance shows the size. A surface in contact always shows, even with the
  distance at 0.
- The grid is measured once, when you isolate, without holding the viewport. In testing it
  took about 0.2 seconds for a simple part and 0.7 seconds for a 10-million-triangle scan.
  It is measured again when the isolated parts, their scale, or the range of the distance
  change.
- Nearby surfaces pause in the exploded and interference views.

## Avoid clipping

**No clip** in the toolbar keeps parts from passing through each other, the way physical
pieces cannot. It starts on, is saved in this browser, and applies to every move and fit:

- **Dragging** a move, rotate, or scale gizmo, or an anchor target, slides the part along the
  surfaces it meets instead of pushing into them. It never jumps through a thin part,
  however fast the pointer moves. Turning or scaling a part against another shifts it clear.
  A dragged part can trail the pointer briefly on dense scans and settles when you release.
- **Typed values** and every **alignment** (point, plane, 3+ point, contact fit, flush fit,
  plane relationships) and **anchor fit** land on the nearest placement to the request that
  stays clear. The preview, residuals, and RMS describe that achieved placement, and a note
  says how far it moved and which parts were in the way.

The field beside the toggle is the **allowed overlap** in millimeters, 0.1 by default and up
to 5. Parts may sink into each other by that much and no farther, which lets imperfect
scanned interfaces seat, like fitting with a file. Raise it for rough scans or a snug socket;
set it to 0 for hard contact.

- Every visible part is solid, including locked ones. **Hide a part** to work through it, for
  example parts still piled where they were imported.
- Overlap that already exists is never forced apart by a drag or a typed move, and can
  always be pulled out, but cannot be pushed deeper. An alignment or anchor fit is a fresh
  placement, so it does clear existing overlap.
- Jointed parts may keep the overlap they have around their anchor, like a ball in a
  socket, so they still pose freely. The rest of the part stops at its parent.
- Joints, locks, and kept plane constraints stay authoritative. When one of them, or a fit
  tighter than the allowance, holds parts together, the result says how much overlap remains.
- Creating a joint or editing a kept constraint seats parts exactly as asked, without this check.

Contact is measured from about 3,000 points spread evenly over each part, plus the edges of
coarse meshes, against the exact surface of the other part. Features much finer than that
spacing, or thinner than twice the allowed overlap, can slip through. Open scans block from
both sides, except within a hair of their open rim. Meshes above 100,000 triangles join in
once they are prepared for clicking. Until then, No clip holds nearby moves at their current
position; moves in open space remain available. Retry a held move when preparation finishes.
This does not replace
[interference inspection](#inspect-contact-and-interference), which measures exact overlap volume.
During a dense-mesh drag, a smaller set of about 256 original-surface samples reduces contact
work. Releasing the part checks the placement with the full sample set. Very thin details can
still evade sampling; use interference inspection for the final fit.

## Background activity and notifications

The **Background activity** button in the header shows queued and running interference
checks, surface indexing, viewport optimization, mesh processing, model cuts, Boolean merges, and
Drive uploads. Each job shows its current stage, elapsed time, and measured progress
when available. Percentages describe the named stage; operations without measurable
progress show an indeterminate bar. Cancel supported jobs from the panel. Mesh and
merge dialogs also show progress while open.

The **Notifications** bell keeps completion messages and errors after their banners
close. Errors remain on screen until dismissed. Mark messages read, remove individual
messages, or clear the history. Routine mesh preparation and Drive autosaves finish
quietly, while failures still alert you. History belongs to this tab's current session
and retains the latest 50 finished jobs and 100 notifications.

## Inspect contact and interference

Click **Interference** beside the projection selector to inspect the assembled
positions. The view shows **red solid overlap volumes** and **amber surfaces near
another part**. Set **Within distance** in millimeters and press Enter or leave the
field to update the band. For example, 0.5 mm highlights surfaces no more than
about half a millimeter from the other part's surface, including near an interface.

- Compare **All visible parts**, or select two or more parts and choose
  **Selected parts (2+)** to focus on their interfaces.
- Toggle **Solid overlap** and **Nearby surfaces** separately. Turn off **Show
  surrounding parts** to isolate the inspection geometry.
- **Closest-point markers** show the nearest pair of surface points and their gap
  for every pair within the distance threshold.
- Part movement, alignment, undo/redo, and visibility changes update the analysis.
  Superseded analysis is canceled and its old overlays are cleared. Camera tools
  remain available; the inspection panel can be collapsed for more viewport space.
- Detailed checks continue without a fixed time cutoff. Follow the current stage
  in the inspection controls or Background activity, and use **Cancel inspection**
  to stop the worker. **Retry** starts a fresh check.

This inspection preserves the editable source meshes and scene history. It uses a
background worker, with a short pause after dragging before recalculating. The
near-surface band is an adaptive sampled estimate; its approximate detail is shown
in the panel. A detail budget prevents extremely dense contact bands from growing
without bound and is explicitly reported if reached. Solid overlap uses mesh
intersection and assumes closed, consistently wound geometry. Open or non-manifold
scans show a partial-analysis warning and retain proximity checks. Self-intersecting
or incorrectly wound scans can affect solid results. Reported overlap volume is
summed **per pair**, so a region shared by three parts is counted in each relevant
pair. Exploded view is disabled until inspection is closed.

## Close gaps with Warp

Scanned pieces that fit perfectly in real life often leave small gaps where they meet,
because the scan lost a little surface. **Warp** bends the surface of one part toward its
neighbour so the two touch or slightly overlap along the join. It is also a general way to
reshape a scan locally without leaving Kitbasher. Warp is desktop only.

1. Select one visible, unlocked part and choose **Warp** in the toolbar, or press `W`.
2. Choose the **Region**. With **Painted**, paint the area to bend with the usual surface
   brush. Its edge stays fixed unless you enable **Feather edge** to blend the bend into the
   surrounding surface. With nothing painted, or
   with **Whole part**, every surface of the part can bend. Then choose **Lay grid**.
3. A coarse grid appears over the region. **Density** sets how coarse it is: coarser grids
   bend broadly, finer grids bend locally. Changing Density or the region lays a new grid
   and clears any earlier Close gap result.
4. Click the surface to add a **control point**. Click a point to select it, or
   `Shift` + click to add it to the selection. Move selected points with the same tools as
   parts: the move arrows, the combined Transform tool, `Shift + G` / `Shift + R` pointer
   placement, `Shift` for fine adjustment, and step buttons. While warping, `G` / `R` / `S` /
   `T` and the Move, Rotate, Scale and Transform buttons beside the viewport switch how points move. A
   single point only moves; rotate and scale need two or more points. `Delete` removes the
   selected points, and `Ctrl/⌘ + Z` steps back through your strokes and point edits without
   touching the scene's undo history.
5. A control point you have not moved holds its spot, which keeps the warp from spreading
   past where you want it.
6. Turn on **Snap to neighbour** and a dragged point locks onto the nearest surface of
   another visible part within 5 mm, pushed in by the **Overlap** depth (0.1 mm by default).
7. **Close gap** pulls the surfaces that face the neighbour, within 60 degrees and within
   5 mm of it, onto the neighbour's surface at the Overlap depth. Keep adjusting with
   control points afterwards. Between grid nodes a small residual gap can remain; raise
   Density or add points there.
8. **Gap to neighbour** shows the largest gap that remains along the seam, or **Closed**,
   and coloured dots mark where it is. It appears when another part is near the region.
9. Folded triangles are highlighted with a warning. They do not block **Apply**.
10. **Apply** is disabled until you move a point or close a gap, then bakes the result into
    the part as one undo step. **Cancel**, or leaving the tool, discards an unapplied warp.

Applying a warp changes only the part's surface. Pins, anchors and joints on the part, and
every other part, stay exactly as they were, so an anchor can sit slightly off the surface
it was placed on. Vertices outside the region keep their exact values. Pasted copies that
shared the mesh keep the original.

Warp works on parts of up to 10 million triangles. On a large region the grid lines follow
your drag, and the surface updates when you release.

## Sculpt a part

Select a visible, unlocked part and choose **Sculpt**. Draw builds or removes material, Clay
Buildup layers broad strokes, and Inflate/Deflate changes the volume of rounded details. Grab
moves a patch, Crease carves a groove, Ridge raises and pinches an edge, and Smooth and Flatten
clean up the surface. The brush adds mesh detail locally as needed. Adjust **Detail** to change
the density.

Use **Spot heal** to click a dent or drag along a softened edge. Set **Radius** wide enough to
include intact surface on both sides. With **Fill openings** on, click inside a small hole or
cover the whole gap in one stroke. The orange tint shows how much you have covered. Mask the
rim or turn off **Fill openings** to preserve an intentional opening.

- Hold **Alt** to invert an applicable brush and **Shift** for temporary smoothing.
- Use **Mask** to protect areas. Hold **Alt** to erase protection or **Shift** to soften it.
  Masks stay with the active Sculpt session. Saved scenes contain the sculpted mesh.
- Open **Advanced** for falloff, stroke spacing, stabilization, pen pressure, and brush-specific
  controls. When a Wacom tablet reports pen data through the browser, Sculpt can use pressure,
  tilt, twist, the eraser, and the barrel button. Available signals depend on the tablet, driver,
  and browser.
- Each completed stroke is one undo step, including any triangles it added. Press **Escape**
  during a stroke to discard it.

## Part colors and lighting

Editor colors and lighting change only how the scene looks here. Both are undoable, are saved
in the `.kitbash` file, and are never exported.

**Editor colors.** Select one or more parts and pick an **Editor color** under **Appearance**
in the inspector. **Material tint**, above it, is the color the part exports with. The **×**
beside the editor color clears it, and **Clear all editor colors** in the display menu clears
every part's. Copies keep their editor color; a merged part has none.

The display menu beside **Interference**, or the **View** menu, chooses how parts are shown:

- **Material:** the colors parts export with, including vertex colors.
- **Editor**, the default: editor colors where set, material colors elsewhere.
- **Distinct:** a different color for every part, by its place in the parts list. Editor
  colors still win. Deleting or merging parts recolors the parts listed after them.

An editor or distinct color replaces a part's vertex colors in the view. Picking an editor
color while showing Material switches to Editor. The mode is saved in this browser, not in the
scene. Each row of the parts list has a swatch of the part's shown color, and the interference
view keeps its grey parts.

**Lighting.** The display menu's button shows the color mode and the lighting preset, for example
**Editor · Studio**, or **Custom** once the lighting has been changed. The menu offers four presets,
**Studio**, **Soft**, **Headlight**, and **Dramatic**, and a **Brightness** slider.
**Edit lights…** there, or **View ▸ Lighting…**, opens the lighting panel over the viewport,
or along its bottom on narrow windows. **Esc** closes it.

- **Brightness**, **Ambient**, and **Sky fill**, with the sky fill's **Sky** and **Ground**
  colors. Each slider has a field for an exact value.
- **Shadows** turns on shadows from directional lights that have **Cast shadows** on, and the
  soft shadow on the ground.
- Up to 8 lights, added with **Add directional** and **Add point**. Each has an on/off switch, a
  name, a color, and an intensity. Click one in the list to edit it.
- A directional light shines at the center of the visible parts from a direction set by
  **Azimuth**, 0° from the front and 90° from the right, and **Elevation**.
- A point light sits at an X, Y, Z position in millimeters and is equally bright at any
  distance. **Range** fades it out by that distance; 0 reaches everything.
- **Follow camera** attaches a light to the view, like a headlight, so it lights whatever you
  face. Its direction or position is then relative to the camera. Turning it on or off keeps
  the light where it is at that moment.

While the panel is open, each light that does not follow the camera has a handle in the
viewport: a dot in the light's color, with a dashed line to the center for directional lights.
Click a handle to edit that light; this never changes the part selection. With the **Select**
tool, drag the arrows on the active light to move it; other tools keep their own gizmos.
Turn on **Steps** for fixed increments. **Shift** gives one-tenth movement, and each drag
is one undo step. Only a directional light's direction matters, so its handle sits just
outside the parts, where it stays in view.

A scene uses your default lighting until you change it, and **Reset to default** in the panel
returns to it. The default is Studio, the editor's original lighting, until you save another
with **Use as default**. That is kept in this browser and applies to every scene without
lighting of its own. **Restore built-in default** goes back to Studio.

## Save and export

**Google Drive** connects your account and saves the current assembly automatically
after you choose **Save this scene to Drive**. Later edits update the same file;
the header shows saving, failures, and **Saved to Drive**. Open saved
assemblies from the Drive dialog. Local recovery continues offline. A Google OAuth
client ID must be configured for the installation; see [Google Drive setup and
autosave behavior](docs/google-drive.md).

**Save scene** downloads a self-contained `.kitbash` file when Drive is not attached.
For a Drive scene, **Save** / **Cmd/Ctrl+S** flushes pending cloud edits and
**File → Download scene copy** downloads a portable copy. Scene files include geometry,
surface normals, vertex colors, part transforms, names, visibility, fixed locks,
joints, pins, editable plane constraints, and [editor colors and lighting](#part-colors-and-lighting).
Files are binary, so scene size is limited by
device memory rather than a file format limit. Meshes are packed: values that repeat are
stored once, so an assembly of STL parts with 7.7 million triangles takes 55 MB where it took
832 MB, and opens in half the time. Each mesh is packed the first time it is saved, and later
saves and Drive autosaves reuse it. Positions, colors, and triangles reopen exactly, so STL and
3MF exports are the same bytes after reopening. Normals that the triangles alone give are
computed again rather than stored. Pasted copies share one mesh, in memory and in the file. Private windows
cannot hold files above roughly 1.5 to 2 GiB and report an error; use a normal window for
larger scenes. Scene files from earlier versions still open. See the
[scene format](docs/scene-format.md).
**File → Open scene** restores it. Changes also recover through IndexedDB in the
same browser and origin. Each mesh is stored once, so edits stay fast at any scene size.
Recovery is not a replacement for a downloaded or Drive-saved scene; clearing browser storage removes
it. View and camera preferences, including the part color mode and your default lighting,
are not in scene files.
If the editor ever hits an unexpected error, it offers to reload from that local
save, or to discard the save if it keeps failing.

| Format         | Contents                                                                                                  |
| -------------- | --------------------------------------------------------------------------------------------------------- |
| `.kitbash`     | Complete editable assembly, joint definitions, plane constraints, editor colors, and lighting             |
| `.glb`         | Separate named meshes, colors, and transforms; opens in Blender                                           |
| Blender `.zip` | GLB plus `import_assembly.py`, which rebuilds joint anchors and rotation locks and saves `assembly.blend` |
| `.3mf`         | Separate mesh objects and placement at millimeter scale                                                   |
| `.stl`         | Binary triangles in millimeters, converted to Z up                                                        |

For the Blender package, extract the ZIP, open the included Python file in
Blender's Scripting workspace, and run it. It creates a new assembly scene and
saves `assembly.blend` beside the script. It supports Blender 4.x / 5.x; verified
in Blender 5.2.2. Blender's Z-up rotation locks are mapped from the editor's Y-up
axes. Plain GLB import retains meshes and materials; use the package for joints.
In Blender, select the named joint empty to pose a connected part. Free axes
rotate around that pivot while its surface anchor stays connected; mesh
transforms are fixed to the pivot. Joints with **Keep connected** off retain their
metadata but are exported without constraint parenting, leaving their parts free.
Existing `.kitbash` scenes without this toggle load with Keep connected on.
Painted plane constraints are retained as metadata in GLB and the Blender package;
their current solved placement is exported, while live plane solving remains in
Kitbasher. Older scenes without plane constraints open normally.

Export defaults to **All parts**. Expand **Review** to see the part names and any
hidden parts. **Selected parts** includes hidden selections. **Visible parts** follows
the eye controls across the assembly. During isolation, choose **Isolated parts** for
just the visible isolated pieces, excluding nearby surfaces.

Formats that carry color use each part's material tint. Editor colors and lighting
are never exported. Joints and plane constraints are kept only
when both of their parts are included. GLB uses meters as required by glTF. 3MF
retains separate objects but does not store colors or joints in this exporter. 3MF
is XML text, so very dense assemblies report an error (one of 5 million triangles did
in testing); use GLB or STL for those.
STL contains no names, colors, or joint data and does not automatically union
overlapping geometry. With multiple parts, **One STL per part (ZIP)** keeps
their names in the filenames and preserves their scale and placement.

## Navigation and shortcuts

Press **T** or select **Transform** for a combined gizmo: arrows move, squares move
within a plane, rings rotate, and cubes scale. The white cube scales uniformly.
In the inspector, uncheck **Enable scaling** to remove every scale handle while
keeping movement and rotation available. This choice is saved in this browser
and also appears in Preferences → Navigation → Transform tool. The separate
Scale tool and numeric scale fields remain available for deliberate resizing.
World/Local axes, custom pivots, joints, Steps, Model snapping and Shift fine adjustment
apply. Each drag is one undo step. Move and Rotate preserve the exact scale values.

Select a part, place the pointer over the viewport, and press **Shift + G** for free
movement or **Shift + R** for free rotation. Release the shortcut keys, then move the
pointer without holding a mouse button. Move follows the view plane; rotation behaves
like a trackball around the selected pivot. **X**, **Y**, or **Z** constrains an axis;
press the same axis again to return to free movement. The current World/Local or joint
axes, Steps, Model snapping, joints and Avoid clipping still apply. Include a snapped
part’s parent in a group move or release the snap to move the part independently.

Press **Enter** or **left-click** to confirm one undo step. **Esc** or **right-click**
restores the starting poses and keeps redo available. Clicking another interface control,
changing window focus, resizing the viewport, or receiving a changed shared scene cancels
the preview. After releasing the shortcut, hold **Shift** for 10× finer adjustment.
The viewport prompt also provides Confirm and Cancel buttons. Previews stay local until
confirmed; recovery, Drive, and shared sessions retain the committed poses. Rebind
**Free move with pointer** and **Free rotate with pointer** in Preferences → Keyboard.

Use `⌘` on macOS or `Ctrl` on Windows/Linux for the standard shortcuts below.
Both modifiers are accepted in the workbench. These are the defaults; every key can
be changed in [Preferences](#preferences), and menus, tooltips, and help follow. Text fields retain native selection,
copy, cut, paste, and undo behavior; Save and Open also work while editing a field.
Controls reached with `Tab` activate with `Space` and `Enter` as usual. Pressing a
tool's shortcut again keeps unfinished picks and painted patches; `Esc` discards them.
During contact painting, undo removes the last brush stroke before scene changes.

| Action                                | Control                                                                          |
| ------------------------------------- | -------------------------------------------------------------------------------- |
| Orbit                                 | Middle drag; hold Space + left drag; left drag outside painting; one-finger drag |
| Pan                                   | Right drag; Shift + left drag; two-finger gesture                                |
| Zoom                                  | Scroll, pinch, or viewport buttons; tune it in Preferences                       |
| Fine gizmo adjustment                 | Hold `Shift` during move / rotate / scale (10× finer)                            |
| Select multiple                       | Shift / Ctrl / ⌘ + click                                                         |
| Focus / frame all                     | `F` / `Home`                                                                     |
| Isolate / with nearby surfaces        | `I` / `Shift + I`                                                                |
| Center orbit / toggle orbit selection | `.` / `Shift + .`                                                                |
| Select / move / rotate / scale        | `V` / `G` / `R` / `S`                                                            |
| Combined Transform tool               | `T`                                                                              |
| Free move / free rotate with pointer  | `Shift + G` / `Shift + R`                                                        |
| Constrain free placement to an axis   | `X` / `Y` / `Z`; press again to release                                          |
| Confirm / cancel free placement       | `Enter` or left-click / `Esc` or right-click                                     |
| Align / joint / measure               | `A` / `J` / `D`                                                                  |
| Warp                                  | `W`                                                                              |
| Paint contacts / pick pivot           | `B` / `P`                                                                        |
| Front / right / top / projection      | `1` / `3` / `7` / `5`                                                            |
| Apply / cancel active operation       | `Enter` / `Esc`                                                                  |
| Context menu                          | Right-click / `Shift + F10` / Menu key                                           |
| Keyboard shortcut help                | `F1` / `?`                                                                       |
| Preferences                           | `Ctrl/⌘ + ,`                                                                     |

| Standard action                | Shortcut                                        |
| ------------------------------ | ----------------------------------------------- |
| Select all components          | `Ctrl/⌘ + A`                                    |
| Deselect all                   | `Ctrl/⌘ + Shift + A`; `Esc` in Select mode      |
| Copy / cut / paste components  | `Ctrl/⌘ + C` / `X` / `V`                        |
| Duplicate selected             | `Ctrl/⌘ + D`                                    |
| Group / ungroup                | `Ctrl/⌘ + G` / `Ctrl/⌘ + Shift + G`             |
| Rename one component           | `F2`                                            |
| Delete unlocked selection      | `Delete` / `Backspace`                          |
| Undo / redo                    | `Ctrl/⌘ + Z` / `Ctrl/⌘ + Shift + Z`; `Ctrl + Y` |
| New assembly / import parts    | `Ctrl/⌘ + N` / `Ctrl/⌘ + I`                     |
| Save / save another scene copy | `Ctrl/⌘ + S` / `Ctrl/⌘ + Shift + S`             |
| Open scene                     | `Ctrl/⌘ + O`                                    |
| Export assembly                | `Ctrl/⌘ + Shift + E`                            |
| Find a component               | `Ctrl/⌘ + F`                                    |
| Select all matches             | `Shift + Enter` in Parts search                 |

Search by part or group name and filter by visibility or lock state. Press **Enter**
in search for the first match or **Shift + Enter** for all matches. **Reveal selection**
clears filters and opens folders containing selected parts. **Select all** includes
every part, even those outside the results.

The inspector shows how many selected parts are hidden or locked. Show, hide,
lock, or unlock the selection in one undoable step. Moving, cutting, and deleting
respect locks. Unlock all selected parts before merging.

Component copy/cut/paste uses a clipboard within the
open editor, which survives opening another scene and clears on page reload.
It retains geometry, colors, transforms, pivots, joints, and plane constraints
between copied parts. Relationships to parts outside the selection are omitted. Copies paste with a
12 mm X offset, with an additional 12 mm for each paste. The first paste after a
cut restores the original placement. Pasted parts are visible, unlocked, and
selected, and scene changes can be undone.

Right-click a component in the viewport or Parts panel for transform, clipboard,
rename/delete, alignment, contact painting, joint, merge, interface inspection,
isolation, visibility, and lock actions. Right-clicking a selected part retains the whole
selection; right-clicking another part selects it. A model surface menu also
offers **Set pivot here** at the clicked point. Right-drag continues to pan the
camera. The menu supports arrow keys, Home/End, typing an action name, Enter/Space,
and Escape, and fits within small windows. Editable fields keep their native
context menu. The File and Edit menus expose the same commands and shortcuts.

## Preferences

Open Preferences from the bottom-right controls, **File ▸ Preferences…**, or `Ctrl/⌘ + ,`.
It opens as a side panel rather than a dialog, so the viewport stays usable and each
change can be tried immediately. Settings are saved in this browser, apply to every
scene, and sync between open tabs.

- **Scroll zoom.** The wheel glides smoothly toward each step instead of jumping.
  _Sensitivity_ scales every step. _Response curve_ shapes how wheel distance becomes
  zoom: below 1, small and large steps zoom more evenly (useful on macOS, where slow
  wheel notches are reported as tiny scrolls); 1 follows scroll distance exactly, which
  suits trackpads; above 1, fast scrolling accelerates. A chart shows the zoom for one
  notch and for a fine step. _Smoothing_ sets how long the glide lasts, or turns it off.
  The direction can be inverted. A trackpad pinch always follows your fingers.
- **Orbit.** The same _Orbit around selection_ preference as the camera controls beside the viewport.
- **Point markers.** Anchors, pivots, picked points, measurements, joints, and painted
  patches share one size, set in screen pixels, so they stay the same size at any zoom.
  Labels can sit beside their point or appear as CAD-style callouts: the label sits
  away from the model with a leader line back to the point, always straight above it on
  screen. Callouts can stay a set clearance above the model's outline or use a fixed
  leader length, and overlapping labels stack outward instead of covering each other.
- **Keyboard.** Every tool, camera, editing, and file shortcut can be changed, given a
  second key, removed, or reset. A key belongs to one action at a time, so assigning it
  moves it and says where it came from. Bindings use the physical key when a layout or
  `Alt` changes the typed character.

## Build with an agent

Coding agents can build models directly through the included MCP server. It adds, places, and
joins parts, checks them for interference, renders views the agent can see, and saves `.kitbash`
files that open here. It runs locally, without a browser or GPU. Its live view opens the agent's
scene here, where you can look around freely and edit alongside the agent: each tab keeps its own
camera and selection, edits from both sides merge, and undo reverts only your own changes.

```sh
npm run build
claude mcp add --scope user kitbasher -- node "$PWD/dist-mcp/kitbasher-mcp.js"
codex mcp add kitbasher -- node "$PWD/dist-mcp/kitbasher-mcp.js"
```

See [Building with agents](docs/mcp.md) for the tools, the live view, and limits.

## Assemble in a headset

In a WebXR headset such as a Meta Quest, you pick parts up and place them by hand, and choose
how large the model looks. The headset and a tab on your computer work on one scene together,
so each does what it suits: import, fit, paint, and export on the computer, and place parts by
hand in the headset. Edits from both merge, and undo on each side reverts only its own changes.

```sh
npm run headset                            # starts with the sample
npm run headset -- path/to/scene.kitbash   # or with a scene of yours
```

This builds Kitbasher, opens the scene in your browser, and prints an address and a six-digit
code. Both also show under **Headset** at the top of the viewport on the computer. If the
computer's firewall asks, allow Node to accept incoming connections.

1. With the headset on the same network as the computer, open the address in the headset's
   browser, for example `https://192.168.1.20:8443`. The browser warns that the connection is
   not private, because the computer makes its own certificate. Choose **Advanced**, then
   **Proceed**. The address usually stays the same from one session to the next, so it is
   worth a bookmark.
2. Enter the code.
3. Choose **Headset** at the top of the viewport, then **In your room**, which shows the model
   in the room around you, or **Virtual space**, which shows it on the workbench grid.

Open or import models on the computer at any time, and the headset shows them. Save from the
computer: the scene ends with the session, and nothing is kept on the headset. `Ctrl + C` in
the terminal ends the session.

The model starts within reach, about 40 cm across. In the headset:

- **Trigger on a part with Grab, Move, Rotate, or Scale selected** holds it, and letting go puts it down. Touch the part, or point at it
  from a distance. Either way it moves exactly as far as your hand does and turns with your
  wrist, about the point you took it by. The part a press would take is tinted.
- [No clip](#avoid-clipping) applies as it does to a drag: a held part stops at the surface of
  other parts and slides along them, and the controller taps when it is first held back. Joints,
  locks, and kept plane constraints hold too. A part on a joint turns about its anchor and
  carries its connected assembly with it.
- **Grip anywhere** holds the world, which follows the physical controller grip one-to-one.
  Gripping ends an active part grab or paint stroke without clearing alignment picks. Controller
  trigger misses leave the world still; a trigger on a locked part selects it for unlocking.
  **Trigger drags empty space**, off by default in World settings, restores the older behavior
  for empty space and locked parts in grab tools.
- **Both hands** holding the world resize it, turn it, and carry it. Move them apart to make
  everything larger, which also makes your hands steadier in the model's own millimeters. The
  scale shows between your hands. Scaling and turning pause when hands nearly meet or cross,
  then resume from their new positions without a jump. Keep level pauses ambiguous yaw when
  the hands align vertically. Precision slows two-hand scaling and turning, while dragging
  stays one-to-one.
- **One controller:** hold grip and use its thumbstick up/down to zoom, left/right to turn one
  step. Center the stick before turning again. The zoom pivot is captured from the aimed surface,
  the visible selection, or the visible assembly. Zoom stops immediately on release.
- **Bare hands** use pinch as the trigger. Pinching empty space in Grab, Move, Rotate, or Scale
  holds the world; surface-tool misses remain inert. View buttons provide one-handed zoom/turn.

A panel hangs to your lower left. Its **View** page has **Zoom −/+**, stepped turns, **1:1**,
**Frame visible**, **Focus selection**, **Previous view**, **Undo/Redo**, **No clip**, **Keep level**,
and **Leave headset view**. Framing respects isolation. Previous view restores the last navigation
gesture or view command, including its Keep level setting, without using scene undo. View changes end any held edit before moving
the world, and the wrist palette hides during navigation. Point at a control
and pull the trigger. Take the panel by its background to move it, and click the **left
thumbstick** to bring it back in front of you. **Keep level**, on to start, keeps the model upright while two
hands turn it, like a turntable. Turn it off to tip the model over and look underneath.
**World settings** controls zoom speed, 15°/30°/45° turns, and legacy trigger navigation. These
settings persist in this browser and also appear under **Preferences → Headset**. You can bind
**World zoom / turn** to either stick for navigation without holding grip, or bind buttons to
**Frame visible** and **Previous view**. Normal edit bindings remain unchanged. Release navigation
and return sticks to neutral before editing resumes. The headset pose is never smoothed and
world movement has no inertia. Losing session focus or hand tracking ends the gesture;
release and press again to resume from the current view.

The [VR navigation review](docs/vr-navigation-review.md) records the independent feedback,
tradeoffs, regression coverage, and remaining physical-headset checks.

The **off-hand wrist palette** selects Grab, Move, Rotate, Scale, Align / paint, Joint,
Measure, and Anchors. Point with the other controller and pull its trigger. **Y** toggles the
palette. The panel's **Active tool** page shows the current source/target stage and controls:

- **Align / paint:** cycle point, point-to-plane, plane, 3+ point, and painted surface modes.
  Trigger or **A** picks the moving point, then the matching target. **B** steps back.
  Once enough pairs are ready, **A** or **Apply fit** applies the fit. More point pairs can
  still be added with the trigger. In surface mode, hold the trigger to paint; **A** advances
  moving patch → target patch → finished pair → new pair. **Apply fit** is explicit for paint.
  Contact fits need three complete pairs; flush seams and plane methods need one.
- **Joint:** pick the moving and target anchors, set rotation locks and connectivity, then
  create the joint. **Measure:** pick two surfaces to read the distance in millimeters.
- **Anchors:** add fixed attachment points, finish adding, then pick a target surface or nudge
  the selected anchor. Fitting remains rigid; markers show attachment and target positions.
- **Selection tools:** duplicate, isolate, lock/unlock, hide, or show all. **Multi-select** lets
  trigger clicks add/remove selections. **Precision** slows grabs and stick adjustments to 10%.

Quest controller defaults (also work with the Quest 3S Touch Plus controllers):

| Control                  | Default action                                                              |
| ------------------------ | --------------------------------------------------------------------------- |
| A / B                    | Advance or confirm / step back                                              |
| X / Y                    | Undo (paint stroke when painting) / toggle wrist tools                      |
| Left / right stick click | Bring panel here / toggle precision                                         |
| Left stick               | Move selection: horizontal X, vertical chosen axis                          |
| Right stick              | Active tool: rotate selection, move, scale, brush size, or alignment offset |

**Axis** cycles X/Y/Z for adjustments. Rotation uses that axis horizontally and a perpendicular
axis vertically. Paint's context stick changes radius vertically and surface offset horizontally;
for angled planes, horizontal changes the angle. Both sticks share one undo step until released.
The original meshes supply picks even when the headset draws lightweight display meshes.

Change face-button and stick-click actions, both stick modes, and the main hand from the panel's
**Bindings** page. The same controls, plus the stick deadzone, are under **Preferences → Headset**
on desktop. Changes save in this browser; **Reset bindings** restores defaults. The palette
moves to the other hand when the main hand changes. Trigger/pinch and grip keep their fixed roles.

The last line of the panel shows how the headset is coping: frames per second, the slowest
frame in the last second, the time spent moving a held part, and the triangles drawn.

Without `npm run headset`, a copy of Kitbasher served over HTTPS also offers **Headset** when
opened in the headset's browser. It works on that browser's own scene, with nothing shared.

Limits in a headset:

- **Some desktop operations remain on the computer:** file import/save, merging and mesh
  processing, colors, lighting, typed numeric entry, and reference-plane selection. The headset
  exposes the assembly tools above; it does not mirror every desktop inspector control.
- **A headset draws far less than a computer.** Expect it to keep up with hundreds of thousands
  of triangles, not the millions a desktop shows. Ground shadows are off in a headset, and other
  shadows are off above 300,000 triangles. Automatic scan detail uses display proxies;
  [decimation and remeshing](#high-poly-scans) can further reduce a model when needed.
- **A held part can trail a fast hand** against other parts, more than a mouse drag does,
  because a headset frame leaves less time to keep it clear. It catches up when your hand slows.
- **Anyone on your network with the code can edit the scene** while the session runs. Five wrong
  codes replace it with a new one. The connection is encrypted, with a certificate the headset
  cannot verify, which is why its browser warns. The certificate is kept in `.kitbasher` in
  your home folder. Set `KITBASHER_SHARE_PORT` to change the port.
- **Checked with an emulated headset.** Everything above runs against Meta's WebXR emulator in
  the tests. It has not yet been measured on a physical headset.

## Large files

Mesh reduction/remeshing and merging run in cancellable workers. Remeshing skips a redundant
voxelization pass, and repeated Booleans reuse prepared topology. Nearby-surface isolation can
use WebGPU compute with a CPU-worker fallback. Optional native kernels and parallel BVH builds
are described in [mesh acceleration](docs/acceleration-opportunities.md).

Imports have no fixed size limit. STL and OBJ are read in pieces into typed arrays, so
they are not bound by the browser's limits on strings or its JavaScript heap. An import
shows its progress, and failing for lack of memory reports that instead of a damaged file.

These were measured once in Chrome on an Apple M4 Max with 36 GB of memory:

| File                   | Triangles | Import | Clickable after | Orbit  |
| ---------------------- | --------- | ------ | --------------- | ------ |
| Binary STL, 1.1 GiB    | 24M       | 1.6 s  | 2.5 s           | 60 fps |
| OBJ, 1.9 GiB           | 48M       | 13.5 s | 8.2 s           | 30 fps |
| Binary STL, 2.8 GiB    | 59M       | 4.5 s  | 10.6 s          | 30 fps |
| GLB (indexed), 3.4 GiB | 150M      | 7.4 s  | parts list only | 30 fps |

Limits that remain, each reported with an explanation:

- **One mesh:** a browser accepts at most 2 GB in one GPU buffer, about 59 million triangles
  in STL or OBJ. Indexed GLB meshes share vertices, so they go further.
- **Text formats:** embedded `.gltf` files and the model text inside a `.3mf` are limited to
  512 MiB. A 3MF near that limit holds the interface for about 26 seconds. Prefer GLB.
- **Cut model, contact paint and Boolean union:** 10 million triangles per part. The first paint stroke
  on a mesh near that limit holds the interface for about 13 seconds.
- **Clicking a mesh:** preparing one failed at 150 million triangles (120 million worked).
  It still draws, and can be selected in the parts list.
- **GLB export:** 2 GB of mesh data, about 29 million triangles of STL or OBJ. STL and `.kitbash`
  exports have no such limit.
- **3MF export:** about 2 million triangles of STL or OBJ, because the format is XML text.

Interference inspection reports a partial analysis on very dense meshes. The large-file numbers
above predate the current background merge pipeline; maximum-size merges have not been
remeasured. These limits were not measured in Firefox or Safari.

## Scope and limitations

- Geometry, vertex colors, and material tints are retained. Texture maps,
  animation, rigging, and advanced glTF compression are not retained/supported.
  Use self-contained GLB files; external `.gltf` resources are not bundled.
- There is no fixed limit on file size, but this is not an out-of-core mesh editor: every
  mesh stays in memory and on the GPU while open. See [large files](#large-files).
- Boolean union expects repaired closed, consistently oriented inputs without
  self-intersections. It does not repair scans or guarantee print watertightness.
  The original scene remains unchanged on failure; active jobs can be cancelled.
- Joints use a parent/child constraint tree, not a physics solver. There are no
  closed-loop assemblies or joint angle limits. Turn Keep connected off to bypass
  a joint temporarily; alignment can also run with the joint active.
- Point-based plane alignment uses the picked triangle's face normal. Painted
  plane relationships use an area-weighted fitted plane; paint a flatter patch
  when the surface does not define a stable plane. Multi-point registration
  assumes the source and target share the same scale.
- Plane constraints are an initial mesh assembly constraint system, with directed
  dependencies and bounded projection. They do not provide a complete Fusion
  sketch/B-rep solver or solve cyclic mechanisms. Angle-only constraints allow
  translation; a single mate still allows planar sliding and twist.
- Lighting is for viewing in the editor. A scene has at most 8 lights. Only directional
  lights that do not follow the camera cast shadows; point lights do not.
- Undo history retains up to 120 changes in the current session.

## Source

`src/core/` owns geometry, rigid registration, constraints, serialization, imports,
exports, and the Boolean worker. `src/components/` owns the viewport, part tree,
inspector, and dialogs. `src/hooks/` owns keyboard controls and local recovery.
`src/xr/` owns the headset session. State lives in a typed Zustand store. `mcp/` holds the
[MCP server](docs/mcp.md) and the headset session's host, which reuse `src/core/`. Tests are
in `tests/unit/` and `tests/e2e/`.

See [design specification](docs/design.md) and [verification notes](docs/verification.md).

## Contributing

Pull request titles start with a type in parentheses, such as `(feat)` or `(fix)`,
and descriptions follow the template's Summary and Testing sections. Checks on pull
requests enforce both and make sure the app type-checks and builds. The app's version
is the short hash of the commit it was built from. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Copyright © 2026 Michael Pearce. Licensed under the [MIT License](LICENSE).
