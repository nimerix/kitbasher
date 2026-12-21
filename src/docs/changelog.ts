export type ChangeKind = 'new' | 'improved' | 'fixed';

export interface ReleaseChange {
  kind: ChangeKind;
  text: string;
  guide?: string;
}

export interface Release {
  date: string;
  title: string;
  /**
   * The short hash of the commit on main that shipped the release. New entries leave it out:
   * the build finds the commit that added them.
   */
  commit?: string;
  changes: ReleaseChange[];
}

// Newest first. Each title must be unique: it names the release's link.
export const releases: Release[] = [
  {
    date: '2026-12-20',
    title: 'Spot heal in Sculpt',
    changes: [
      {
        kind: 'new',
        text: 'Click a dent, brush along a softened edge or cover an enclosed gap in one stroke. Turn off Fill openings to keep intentional holes open.',
        guide: 'sculpt',
      },
    ],
  },
  {
    date: '2026-12-19',
    title: 'Select and export matching parts',
    changes: [
      {
        kind: 'new',
        text: 'Search or filter the Parts panel and choose all matches with Shift + Enter in the search field. Reveal selection brings selected rows back into view.',
        guide: 'parts',
      },
      {
        kind: 'improved',
        text: 'Show, hide, lock or unlock several parts in one step. The inspector counts hidden and locked parts and explains when a lock prevents merging.',
        guide: 'parts',
      },
      {
        kind: 'new',
        text: 'Review the names of included parts before downloading. During isolation, choose Isolated parts to export just the visible pieces in that set.',
        guide: 'export',
      },
    ],
  },
  {
    date: '2026-12-18',
    title: 'Faster loading and editing',
    changes: [
      {
        kind: 'improved',
        text: 'The workbench opens sooner and imports batches of parts faster. On large scans, you can pick surfaces while the lightweight display mesh is still loading.',
        guide: 'importing',
      },
      {
        kind: 'improved',
        text: 'Selecting, moving and duplicating hundreds of parts takes less time.',
        guide: 'parts',
      },
      {
        kind: 'improved',
        text: 'Refine updates the preview faster when you adjust reconstruction strength.',
        guide: 'refine',
      },
      {
        kind: 'improved',
        text: 'Local saves and recovery are faster. Before switching back to an older build, download a .kitbash file. Older builds may be unable to read the new local save.',
        guide: 'saving',
      },
    ],
  },
  {
    date: '2026-12-17',
    title: 'Snap parts together',
    changes: [
      {
        kind: 'new',
        text: 'Use Snap guides to place points on two parts. Move one close to the other and keep dragging to pivot. Alt-drag to pull them apart.',
        guide: 'snap-guides',
      },
      {
        kind: 'new',
        text: 'Guide a point along a line or curve, paint where it can slide, or turn on Snap to surface to use an unmarked mesh.',
        guide: 'snap-guides',
      },
    ],
  },
  {
    date: '2026-12-16',
    title: 'Cut models with alignment keys',
    changes: [
      {
        kind: 'new',
        text: 'Use Cut to detach a limb or split a model for printing. Add D-shaped or round keys, set the socket clearance and preview the fit before applying the cut.',
        guide: 'cut-model',
      },
      {
        kind: 'new',
        text: 'In Export, space the pieces apart for printing in one 3MF or download a ZIP with one STL per part.',
        guide: 'export',
      },
    ],
  },
  {
    date: '2026-12-16',
    title: 'Miniature conversions and scan cleanup',
    changes: [
      {
        kind: 'new',
        text: 'Compare two builds of Scout on the homepage. Download the conversion scene to swap heads and pose an arm around a shoulder joint.',
        guide: 'joints',
      },
      {
        kind: 'new',
        text: 'Try Refine on a simulated scan. Compare the surface around six rivets before and after cleanup.',
        guide: 'refine',
      },
      {
        kind: 'improved',
        text: 'Use Open workbench on the homepage or bookmark the workbench directly. Your local recovery copy stays in the same browser.',
        guide: 'saving',
      },
    ],
  },
  {
    date: '2026-12-13',
    title: 'Reconstruct curves and rims on scans',
    changes: [
      {
        kind: 'new',
        text: 'Choose Refine → Clean → Reconstruct for uneven curves, rounded rims and sockets. Preview the fitted geometry and use Hold for original to check the shape before applying it.',
        guide: 'refine',
      },
      {
        kind: 'new',
        text: 'Turn on Fit colors to see the recovered surfaces. Set separate fit strengths inside and outside the paint, or use Rebuild under paint to remove a seam.',
        guide: 'refine',
      },
      {
        kind: 'new',
        text: 'Reconstruct follows ribbed cables around bends. Turn on Subdivide ribs to add triangles along the fitted curves.',
        guide: 'refine',
      },
      {
        kind: 'new',
        text: 'Choose Exclude and brush over details to keep their scanned shape. Set Feather to blend the repair back in, then choose Update reconstruction.',
        guide: 'refine',
      },
    ],
  },
  {
    date: '2026-12-12',
    title: 'Pick surfaces and brush out scan seams',
    changes: [
      {
        kind: 'new',
        text: 'In Refine → Region, choose Pick and click a feature to preview its shape. Switch to Manual to add or subtract painted areas.',
        guide: 'refine',
      },
      {
        kind: 'new',
        text: 'Choose Seams to brush over a ridge or groove that splits a surface. Preview the repair near your strokes or across the fitted region.',
        guide: 'refine',
      },
      {
        kind: 'improved',
        text: 'Detect colors surface proposals and offers Standard, Wider and Aggressive fits. Turn off Surface colors to check the result.',
        guide: 'refine',
      },
    ],
  },
  {
    date: '2026-12-11',
    title: 'Sharper scan edges and adjustable cleanup',
    changes: [
      {
        kind: 'improved',
        text: 'Clean smooths broad faces and tightens rounded edges while protecting thin folded seams. Depth now starts at zero, and Automatic size shows the width in mm.',
        guide: 'refine',
      },
      {
        kind: 'new',
        text: 'Try Hard surface for panels and recessed rims. Polish evens out the faces after sharpening. Repair folds untangles small patches of a scan that cross themselves.',
        guide: 'refine',
      },
      {
        kind: 'new',
        text: 'Hold for original compares the surface with the start of your Refine session. Update clean lets you try different settings without adding another pass.',
        guide: 'refine',
      },
      {
        kind: 'new',
        text: 'Choose Fit to scan to trace a rounded edge. Detect can now find edges or surfaces separately and step through proposals one at a time.',
        guide: 'refine',
      },
      {
        kind: 'fixed',
        text: 'STL import skips triangles with repeated corners that could interfere with surface cleanup.',
        guide: 'refine',
      },
    ],
  },
  {
    date: '2026-12-11',
    title: 'A new workbench layout',
    changes: [
      {
        kind: 'improved',
        text: 'Select and transform parts on the left of the viewport. Orbit and pan on the right. On a phone, open Tools for more operations.',
        guide: 'interface',
      },
      {
        kind: 'new',
        text: 'Preview shapes in the Parts panel, filter by visibility or lock state, and press Enter to select the first search result.',
        guide: 'parts',
      },
      {
        kind: 'new',
        text: 'Drag a panel edge to resize it or double-click to reset it. Use the sun or moon button to switch the viewport background. This browser remembers both choices.',
        guide: 'interface',
      },
    ],
  },
  {
    date: '2026-11-25',
    title: 'Groups and range selection',
    changes: [
      {
        kind: 'new',
        text: 'Group parts with Ctrl/⌘ + G and ungroup them with Ctrl/⌘ + Shift + G, or from the context menu. A group shows as a folder in the Parts panel, and clicking any of its parts in the viewport selects the whole group.',
        guide: 'parts',
      },
      {
        kind: 'new',
        text: 'Shift + click in the Parts panel selects every part between the last one you clicked and this one. Ctrl or ⌘ + click still adds or removes one part.',
        guide: 'parts',
      },
      {
        kind: 'improved',
        text: 'The eye on a row of a larger selection hides or shows every selected part.',
        guide: 'parts',
      },
      {
        kind: 'improved',
        text: 'The view menu names the projection it switches to: Orthographic view or Perspective view.',
        guide: 'navigation',
      },
    ],
  },
  {
    date: '2026-11-25',
    title: 'Rename Drive scenes in place',
    changes: [
      {
        kind: 'fixed',
        text: 'Renaming an assembly saved to Google Drive now renames its Drive file without uploading the whole scene again. Opening a Drive scene uses its Drive name.',
        guide: 'google-drive',
      },
    ],
  },
  {
    date: '2026-11-25',
    title: 'Clean and sharpen scans',
    changes: [
      {
        kind: 'new',
        text: 'Refine has a Clean mode that treats the whole part, or a painted area, the way sharpening treats a photo. Smooth removes scan noise while keeping edges, Sharpen makes softened edges turn more crisply, and Depth makes recessed and raised detail deeper, up to a Size you can set.',
        guide: 'refine',
      },
      {
        kind: 'new',
        text: 'Clean can square corners: Square rebuilds rounded edges where faces meet at about 90°, outside and inside, as sharp corners, and box corners where three faces meet.',
        guide: 'refine',
      },
    ],
  },
  {
    date: '2026-11-24',
    title: 'Crease finds the edge',
    changes: [
      {
        kind: 'improved',
        text: 'The Refine Crease brush finds the rounded edge under a rough stroke, drawn on the rounding or beside it on either face. It fits the edge as lines and arcs, with sharp corners where the edge turns, and a stroke that comes back to its start closes the guide.',
        guide: 'refine',
      },
    ],
  },
  {
    date: '2026-11-24',
    title: 'Guides you can place exactly',
    changes: [
      {
        kind: 'improved',
        text: 'A Refine edge guide is now the edge itself. Position, Fit, Use guide path and Wall angle say where the guide lies on a rounded edge and how far the result may move to fit the scan. Width follows the guide’s edge around narrow slots. Choose Along with Automatic fit and Use guide path off for the earlier behaviour.',
        guide: 'refine',
      },
      {
        kind: 'new',
        text: 'Draw guides on sketch planes made from 3 points or a flat face. Lock points to a plane or a line or fix them, move them with a widget, and right-click a point for Lock, Align, Constrain and Delete.',
        guide: 'refine',
      },
      {
        kind: 'new',
        text: 'Constrain segments of a guide on a plane as in a CAD sketch: parallel, perpendicular, collinear, equal, tangent, concentric, horizontal and vertical. The guide stays in place if moving it to another plane would break a lock or constraint.',
        guide: 'refine',
      },
    ],
  },
  {
    date: '2026-11-24',
    title: 'Longer undo history',
    commit: 'e578cea',
    changes: [
      {
        kind: 'improved',
        text: 'Undo now keeps up to 120 changes, up from 40. Sculpt strokes share unchanged mesh data so more strokes fit in the available memory.',
        guide: 'sculpt',
      },
    ],
  },
  {
    date: '2026-11-24',
    title: 'Shared scene reconnection',
    commit: '367b020',
    changes: [
      {
        kind: 'fixed',
        text: 'When a shared scene loses its connection, the editor reconnects and checks which sculpt edits reached the scene before retrying.',
        guide: 'automation',
      },
    ],
  },
  {
    date: '2026-11-23',
    title: 'Sculpt directly on a part',
    commit: '35dab3f',
    changes: [
      {
        kind: 'new',
        text: 'Drag a brush to build up clay, carve a crease or pull a patch into shape. Sculpt adds triangles where the stroke needs detail. Each finished stroke is one undo step.',
        guide: 'sculpt',
      },
      {
        kind: 'new',
        text: 'Paint a mask to protect nearby details, mirror strokes with Local X symmetry, or use pen pressure to vary brush strength and radius.',
        guide: 'sculpt',
      },
    ],
  },
  {
    date: '2026-11-21',
    title: 'Refine edges and surfaces on scans',
    changes: [
      {
        kind: 'new',
        text: 'Refine rebuilds softened edges from a line, arc or spline laid along them, smooths, flattens or shape-snaps a painted area while keeping rivets and other detail, adds crease, flatten and smooth brushes, and can propose guides and regions for you to accept or adjust. A guide may be laid beside the edge rather than on it, and narrow lips and rims are read.',
        guide: 'refine',
      },
    ],
  },
  {
    date: '2026-11-19',
    title: 'Smoother warp pulls and finer voxel remeshing',
    changes: [
      {
        kind: 'fixed',
        text: 'Long point pulls on flat surfaces have a smoother base, including at 0% falloff.',
        guide: 'warp',
      },
      {
        kind: 'improved',
        text: 'Voxel remesh now uses a default resolution of 128 and goes up to 1024. Above 256 it fits each vertex to the original surface, so dense scans keep their detail.',
        guide: 'performance',
      },
    ],
  },
  {
    date: '2026-11-18',
    title: 'Warp handles, lines and a clearer grid',
    changes: [
      {
        kind: 'improved',
        text: 'The warp grid is drawn in dark lines that follow the surface and stay readable on any part color. Lines lighten as the grid gets denser, so the model stays visible underneath.',
      },
      {
        kind: 'improved',
        text: 'Warp has its own brush, with a size slider fitted to the part you are warping.',
      },
      {
        kind: 'new',
        text: 'A whole-part warp can place control points automatically, so moving one bends the part and no longer carries it away. Distribute points spreads more points over any region.',
      },
      {
        kind: 'new',
        text: 'Each control point has a radius and a falloff, so one point can move a wide, smooth area.',
      },
      {
        kind: 'new',
        text: 'Feather edge softens the edge of a painted region by letting the surface just beyond it bend too.',
      },
      {
        kind: 'new',
        text: 'Draw a line or paint an area on the surface and move it as one handle, without a peak at each point.',
        guide: 'warp',
      },
      {
        kind: 'improved',
        text: 'Warped surfaces fold far less on dense scans, a density or region change is one undo step, and Apply waits for the surface to settle.',
      },
    ],
  },
  {
    date: '2026-11-17',
    title: 'Commit versions',
    changes: [
      {
        kind: 'improved',
        text: 'The version shown in the What’s new button and the documentation is the short hash of the commit the app was built from, and each release names the commit it shipped in. Quote it when you report a bug.',
      },
    ],
  },
  {
    date: '2026-11-17',
    title: 'Painting a warp region',
    commit: 'a5b7f6f',
    changes: [
      {
        kind: 'fixed',
        text: 'Dragging the brush while painting a warp region paints a stroke instead of orbiting the camera.',
      },
    ],
  },
  {
    date: '2026-11-17',
    title: 'Release notes',
    commit: '7ca14d6',
    changes: [
      {
        kind: 'new',
        text: 'A What’s new page in the documentation lists the features and changes in every release.',
      },
      {
        kind: 'new',
        text: 'The sparkle button in the workbench header shows the latest releases, with a dot when there is one you haven’t seen.',
      },
    ],
  },
  {
    date: '2026-11-17',
    title: 'Warp for scanned parts',
    commit: '198b3f2',
    changes: [
      {
        kind: 'new',
        text: 'Warp deforms a painted region or a whole part with an adjustable grid of control points, then applies the result as one undo step.',
        guide: 'warp',
      },
      {
        kind: 'new',
        text: 'Close gap snaps a warped surface to a neighbouring part, with seam and fold feedback while you work.',
      },
      {
        kind: 'improved',
        text: 'Pins, anchors, joints, other parts, and mesh data outside the warped region stay unchanged.',
      },
      {
        kind: 'improved',
        text: 'Undo history is capped by mesh memory, so long sessions with large scans stay responsive.',
      },
    ],
  },
];

export const latestRelease = releases[0];

// The build's list of the commits that added each title, for releases that name none. Tests
// that import this file outside Vite have no environment.
const addedIn: Record<string, string> = JSON.parse(import.meta.env?.VITE_RELEASE_COMMITS || '{}');

/** The short hash of the commit a release shipped in, or undefined before it is committed. */
export const releaseCommit = (release: Release): string | undefined =>
  release.commit ?? addedIn[release.title];

/** The release's anchor on the What's new page, from its title. */
export const releaseId = (release: Release) =>
  release.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
