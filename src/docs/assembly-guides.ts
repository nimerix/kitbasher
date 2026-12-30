import type { DocArticle } from './types';
import { referenceImages } from './reference-images';

export const assemblyGuides: DocArticle[] = [
  {
    id: 'transforms',
    title: 'Move, rotate & scale',
    searchTitle: 'Move, rotate and scale a mesh',
    description:
      'Set an exact position in millimeters, rotate a part around a surface point or use fine steps to line up a seam. Check which axes the inspector uses.',
    group: 'Build & assemble',
    icon: 'move',
    intro:
      'Use transforms for coarse placement, posing, and precise finishing. The same parts can be adjusted with a combined gizmo, separate tools, numeric fields, or free pointer movement. Joints, retained plane constraints, and No clip continue to govern the achieved placement.',
    image: {
      src: './images/transform.webp',
      alt: 'A selected Kitbasher part with transform handles and the transform inspector.',
      caption:
        'Handles provide direct placement; the inspector exposes the axes, pivot, and exact adjustment controls.',
    },
    sections: [
      {
        id: 'choose-tool',
        title: 'Choose a transform tool',
        paragraphs: [
          'Select a part in the viewport or Parts panel. Shift-click adds parts to a selection so they can move together. Choose Move, Rotate, or Scale beside the viewport, or use the default shortcuts G, R, and S. Use T for Transform, which combines movement, rotation, and scaling in one gizmo.',
        ],
        table: {
          headers: ['Handle', 'Action'],
          rows: [
            ['Arrow', 'Move along one axis.'],
            ['Square between axes', 'Move within that plane.'],
            ['Rotation ring', 'Rotate about its axis.'],
            ['Axis cube', 'Scale along its axis.'],
            ['White center cube', 'Scale uniformly.'],
          ],
        },
        note: {
          title: 'Keep assembly scale intentional',
          text: 'Uncheck Enable scaling in the Transform inspector to hide scale handles. This browser preference also appears under Preferences → Navigation → Transform tool. The separate Scale tool and numeric scale fields remain available.',
        },
      },
      {
        id: 'precise-steps',
        title: 'Use exact values and repeatable steps',
        image: referenceImages.precisionControls,
        tutorials: ['tutorial-precision'],
        steps: [
          'Choose Move or Rotate and set Step in the inspector, in millimeters or degrees.',
          'Click the X, Y, or Z −/+ buttons to adjust the whole selection by that amount.',
          'Switch Steps on to use the same increment when dragging handles.',
          'Use the absolute position, rotation, and scale fields when a specific final value is required. Read their coordinate-system label before entering values.',
        ],
        paragraphs: [
          'To shift a loose part 0.5 mm along world X, set Move step to 0.5 mm and click X + once. If Position X started at 12 mm, check that it now reads 12.5 mm. If it stops short, inspect the next surface and the No clip setting.',
          'The combined Transform tool has separate Move step and Rotation step values. With Steps on, Scale uses 10% increments. Each step-button adjustment is one undo step, and one continuous handle drag is one undo step. Undo and redo keep the transform tool active so you can continue refining the pose.',
        ],
      },
      {
        id: 'axes-and-pivot',
        title: 'Choose axes and a useful pivot',
        paragraphs: [
          'World axes stay aligned with the scene. Local axes follow a single part’s orientation. Multiple selected parts use world axes, and connected parts use their joint axes. The inspector identifies the active axes and rotation pivot rather than assuming every selection behaves the same way.',
          'For a custom pivot, press P or choose Pick surface pivot in the Camera controls, then click a spot on the model. Rotation, scaling, and orbiting can use this point. The marker follows its part; Reset custom pivot returns to the mesh center. Active joints retain their own rotation anchors. Custom pivots are undoable and saved with the scene.',
        ],
      },
      {
        id: 'fine-movement',
        title: 'Make fine adjustments',
        paragraphs: [
          'Hold Shift during a gizmo drag for one-tenth sensitivity. Press or release it during the same gesture without jumping to another pose. This is useful for small seam corrections after rough placement.',
          'For a scan with a distant scanner origin, the gizmo is placed on the visible geometry. Imported meshes are rebased around their centers while their original world placement is preserved, so you can work near the actual part.',
        ],
      },
      {
        id: 'free-pointer',
        title: 'Move and rotate without holding a button',
        steps: [
          'Select the part, place the pointer over the viewport, and press Shift + G for free movement or Shift + R for free rotation.',
          'Release the shortcut, then move the pointer. Movement follows the view plane; rotation acts like a trackball around the selected pivot.',
          'Press X, Y, or Z to constrain an axis. Press the same axis again to return to free movement. Hold Shift after releasing the shortcut for fine control.',
          'Press Enter or left-click to confirm. Press Esc or right-click to restore the starting poses. The viewport prompt also has Confirm and Cancel buttons.',
        ],
        paragraphs: [
          'Free transforms respect the current axes, Steps, Model snapping, joints and No clip. Preview movement remains local until confirmed. Clicking another interface control, losing window focus, resizing the viewport, or receiving a changed shared scene cancels the preview.',
        ],
      },
      {
        id: 'blocked-movement',
        reference: {
          guide: 'no-clip',
          section: 'enable-and-tolerance',
          label: 'Check the allowed overlap',
        },
        title: 'Understand a blocked adjustment',
        bullets: [
          'Locked or hidden parts, exploded view, and active camera or picking modes can make transform controls unavailable. Read the explanation in the inspector.',
          'A connected joint may carry neighboring parts or pin translation through a fixed part. Free the appropriate joint axis or change Keep connected if independent positioning is intended.',
          'An active plane constraint preserves its relationship through later transforms. Suppress the relationship in Constraints when you need free placement.',
          'No clip may stop or shift the requested placement at another visible surface. Check the allowed overlap and the reported obstruction.',
        ],
      },
    ],
    related: [
      'tutorial-precision',
      'snap-guides',
      'alignment',
      'pins',
      'anchors',
      'joints',
      'no-clip',
    ],
  },
  {
    id: 'snap-guides',
    title: 'Snap guides',
    searchTitle: 'Snap a part to a point, line, curve or surface',
    description:
      'Place a pivot on a model or paint where another part can slide. Move a snap point into place, adjust the pose and pull the parts apart again.',
    group: 'Build & assemble',
    icon: 'crosshair',
    intro:
      'A snap starts with a point on the part you move. Bring it close to a target on another part. A green ring marks the connection. Keep dragging to pivot at a point or slide along a path or surface.',
    practiceScene: './examples/snap-guides.kitbash',
    image: {
      src: './images/snap-guides.webp',
      alt: 'Scout’s shoulder has a mint point opposite an orange point and a short vertical line on the selected torso.',
      caption:
        'The torso has two targets. The upper point lets the shoulder pivot. The line below it lets the shoulder slide.',
    },
    sections: [
      {
        id: 'place-guides',
        title: 'Set up a connection',
        steps: [
          'Choose Snap guides in the toolbar. On a phone, open More tools first.',
          'Choose Point and click the moving part where it should touch the other part. Orbit to reach the inside face if needed.',
          'Mark a target on another part, or turn on Snap to surface to use an unmarked mesh.',
          'Check that Model snapping is on. Capture distance starts at 1 mm and measures the gap in the scene.',
          'Under Part guides, choose the moving part marked (snap point) and click Move part. Drag a handle to bring the point near the target. You can also select the part in Parts and press G for Move, use the move handles in Transform or press Shift+G for free movement.',
        ],
        note: {
          title: 'Which part is moving?',
          text: 'The selected part’s guides are orange. Other guides are mint. A locked part can receive a snap, but you need to unlock it to edit its guides.',
        },
      },
      {
        id: 'snap-targets',
        title: 'Choose what the point can do',
        table: {
          headers: ['Target', 'How to place it', 'Movement after contact'],
          rows: [
            ['Point', 'Click a spot on the target.', 'Drag to rotate around that spot.'],
            [
              'Line',
              'Pick two ends on the same part.',
              'Slide along the straight segment up to either end.',
            ],
            [
              'Curve',
              'Pick at least three spots on the same part. Press Enter or choose Finish curve.',
              'Follow the smooth path through the picks.',
            ],
            [
              'Paint area',
              'Drag over the faces you want to use. Set Brush radius or use the bracket keys. Hold Alt to erase.',
              'Slide over the painted triangles. On a coarse mesh, a single face can cover a large area.',
            ],
            [
              'Snap to surface',
              'Turn on the switch in Snap guides. Only the moving part needs a point.',
              'Slide on another visible part’s mesh.',
            ],
          ],
        },
        paragraphs: [
          'Within reach, a marked point takes priority over paths and paint. A whole surface comes last. Turn off Snap to surface if only marked areas should catch the point.',
          'At a point pivot, drag to turn the part or enter an angle under Rotation. Position and the Move step buttons stay disabled until you release the snap or switch off Model snapping.',
          'Use Rotate to turn around the current contact on a line, curve or surface. Moving the target carries the attached part with it.',
          'When you move several parts, a snapped part stays with its parent. Include the parent in the move or release the snap first. The inspector identifies parts that will stay behind.',
        ],
      },
      {
        id: 'scout-shoulder',
        title: 'Try the Scout shoulder',
        steps: [
          'Open the practice scene and press 1 for the front view. Select Right shoulder and press G. Leave No clip on and set the capture distance to 1 mm.',
          'Drag left toward the upper point, or enter 22 for Position X. The shoulder seats at X 21.5 mm. Set Rotation X to 15° to see the shoulder pivot, then return it to 0°.',
          'Choose Release snap. Set Position X to 34, then Y to 71, then X to 22. This time the point catches the vertical line.',
          'Move up or set Position Y to 80. The shoulder stops at the top of the line at Y 74 mm.',
        ],
        image: {
          src: './images/snapped-shoulder.webp',
          alt: 'A green ring joins Scout’s right shoulder to the torso. The inspector identifies the point and shows Release snap.',
          caption:
            'The shoulder is connected at X 21.5 mm. The green ring stays on the torso as the shoulder turns.',
        },
      },
      {
        id: 'release-snap',
        title: 'Release or edit a snap',
        bullets: [
          'Hold Alt and drag with Move to pull the part away. The rest of that drag stays free. Release snap in the inspector disconnects the part in place.',
          'Turning off Model snapping lets the next Move detach the part. Use Steps in the toolbar for fixed increments. It works independently of Model snapping.',
          'Use Undo pick or Escape while drawing to remove the last pick or cancel the whole draft. A finished guide or paint stroke takes one undo step.',
          'In Snap guides, choose a part under Part guides. Select a guide to highlight it. Removing it releases connections that use it.',
          'Save the .kitbash scene to keep guides and connections. They do not change the printable mesh.',
        ],
        note: {
          title: 'If the part stops short',
          text: 'Check the capture distance, depth and No clip. A hard pin or plane constraint can block contact. A part can have only one parent joint, so release that connection before choosing another target.',
        },
      },
    ],
    related: ['transforms', 'joints', 'pins', 'no-clip'],
  },
  {
    id: 'alignment',
    title: 'Align parts',
    searchTitle: 'Align two STL files by points or faces',
    description:
      'Match flat faces, pick three landmarks or paint contact areas to fit two STL parts. Check the alignment error before applying the fit.',
    group: 'Build & assemble',
    icon: 'align',
    intro:
      'Use Plane to plane for a flat foot and base. For a keyed shoulder, mark three matching landmarks. If a rough scan makes the landmarks hard to pick, paint matching patches instead. Alignment moves the part without changing its shape or scale.',
    image: {
      src: './images/alignment.webp',
      alt: 'Kitbasher alignment inspector showing alignment methods and moving and target part selectors.',
      caption: 'Choose the method and the two parts before picking corresponding features.',
    },
    sections: [
      {
        id: 'pick-a-method',
        title: 'Choose the relationship you need',
        table: {
          headers: ['Method', 'What it solves', 'Useful for'],
          rows: [
            [
              'Point to point',
              'Translates the picked moving point to the target point; rotation stays unchanged.',
              'Coarse seating and moving a known landmark.',
            ],
            [
              'Point to plane',
              'Projects the source point along the target plane normal; rotation stays unchanged.',
              'Bringing a point to a flat supporting surface.',
            ],
            [
              'Plane to plane',
              'Orients picked face normals and seats the picked points.',
              'Flat mating faces and bases.',
            ],
            [
              '3+ point fit',
              'Uses all matching pairs to solve one rigid translation and rotation.',
              'Scanned interfaces with several recognizable landmarks.',
            ],
            [
              'Paint contact surfaces',
              'Fits matching painted surface regions.',
              'Broad or irregular contacts that are difficult to identify with exact points.',
            ],
          ],
        },
        image: {
          src: './images/alignment-methods.svg',
          width: 1200,
          height: 480,
          alt: 'Diagrams comparing point translation, point projection onto a plane, and plane alignment.',
          caption: 'A point match controls location; plane methods also use surface direction.',
        },
      },
      {
        id: 'first-alignment',
        title: 'Apply a point or plane alignment',
        tutorials: [
          'tutorial-point-to-point',
          'tutorial-point-to-plane',
          'tutorial-plane-to-plane',
        ],
        steps: [
          'Select the moving part, choose Align in the toolbar, or press A.',
          'Choose an Alignment method. Check Moving part and Target part or plane in the inspector. A world reference plane can be the target for point and plane methods.',
          'Click a surface point on the moving part, then its matching point or plane on the target.',
          'Review the matching pair. For Plane to plane, choose the face-normal direction and any Surface offset needed.',
          'Click Apply alignment or press Enter. Undo restores the previous placement.',
        ],
        paragraphs: [
          'Opposing face normals is appropriate when two mating faces should look toward one another. A positive outward surface offset can leave clearance rather than seating exactly on the target surface.',
        ],
      },
      {
        id: 'multi-point',
        title: 'Build a stable 3+ point fit',
        tutorials: ['tutorial-multi-point'],
        paragraphs: [
          'Choose 3+ point fit, then alternate source and target clicks for at least three matching pairs. Keep adding fourth, fifth, or later pairs when they provide meaningful information; there is no three-pair cap. Spread landmarks across the interface and avoid points on one line.',
          'The inspector numbers every pair, shows an unfinished source pick, and lets you remove individual pairs. Finish or clear a pending source before applying. All completed pairs contribute to the rigid best fit; adding poor correspondences can make the result worse.',
        ],
        note: {
          title: 'RMS describes the achieved fit',
          text: 'A low RMS means the chosen point correspondences agree closely after fitting. It does not prove that unpicked surfaces match, that the pose matches a reference image, or that the assembly has no interference.',
        },
      },
      {
        id: 'clear-view',
        title: 'Expose the surfaces you need to pick',
        bullets: [
          'Full scene keeps the ordinary workspace visible.',
          'Isolate both parts temporarily hides the rest of the scene.',
          'Active part only shows the part needed for the next source or target pick and follows the workflow automatically.',
          'Ghost other part makes the other part translucent and click-through while keeping the active part solid.',
        ],
        paragraphs: [
          'Focused alignment views require two visible parts. After completing a single pair, both parts appear for review. Returning to Full scene, finishing, or canceling restores the previous view, including earlier isolation. These views do not change saved part visibility or export scope.',
        ],
      },
      {
        id: 'navigate-between-picks',
        title: 'Inspect from another angle without losing picks',
        paragraphs: [
          'Middle-drag or hold Space while left-dragging to orbit. Right-drag pans and the wheel zooms. O and H select persistent Orbit and Pan tools; Esc returns to the alignment workflow without clearing its picked pairs. Use these controls to reach a hidden underside rather than guessing its location through another part.',
          'Review the result from several angles. One correct silhouette can conceal a rotated interface or an offset join on the opposite side.',
        ],
      },
      {
        id: 'constraints-and-errors',
        title: 'Interpret constrained results',
        paragraphs: [
          'Existing joints and plane constraints stay authoritative. An alignment can carry connected parts while keeping the target stationary. Joint axes, fixed anchors, and No clip may prevent the unconstrained solution; the preview and displayed RMS describe the achieved result.',
          'If the fit is constrained, inspect the active relationships and collision note before adding more pairs. For a rough scan, a small allowed overlap may help seat the surfaces. For a persistent mechanical relationship, use a retained plane constraint instead of repeatedly applying a one-time fit.',
        ],
      },
    ],
    related: [
      'workflows',
      'importing',
      'alignment-tutorials',
      'tutorial-point-to-point',
      'tutorial-point-to-plane',
      'tutorial-plane-to-plane',
      'tutorial-multi-point',
      'contact-paint',
      'planes',
      'anchors',
      'no-clip',
    ],
  },
  {
    id: 'contact-paint',
    title: 'Paint contact surfaces',
    searchTitle: 'Fit scanned miniature parts with contact paint',
    description:
      'Mark matching patches on a scanned arm and shoulder socket, preview the fit and check the join without deforming either part.',
    group: 'Build & assemble',
    icon: 'paint',
    intro:
      'A scan can leave the edges of a shoulder socket too soft to pick an exact point. Mark small matching patches near the front, back and top of the socket and on the corresponding faces of the arm. Avoid a single ring of paint around the whole socket. Separate pairs tell the fitter which way the arm should face.',
    image: {
      src: './images/contact-paint.webp',
      alt: 'Kitbasher contact-paint tool with surface relationship, painted pairs, and brush controls.',
      caption: 'Paint paired regions on the moving and target parts, then review the contact fit.',
    },
    sections: [
      {
        id: 'paint-first-pair',
        title: 'Paint your first matching pair',
        tutorials: ['tutorial-contact'],
        steps: [
          'Select the moving part and press B, or choose Contact paint in the toolbar.',
          'Choose the Moving part and Target part. Keep the contact-fitting surface relationship selected.',
          'Paint a small contact area on the moving part.',
          'Choose Next: paint target and paint the matching contact area on the target.',
          'Finish the pair, add another, and repeat until at least three complete pairs describe the interface.',
          'Review the preview and Contact RMS, then choose Fit contact surfaces.',
        ],
        paragraphs: [
          'There is no fixed maximum pair count. Unfinished pairs must be completed or removed before fitting. Three widely separated, useful regions are generally more informative than several nearly identical patches beside one another.',
        ],
      },
      {
        id: 'brush',
        title: 'Control and revise the brush',
        image: referenceImages.brushSettings,
        table: {
          headers: ['Control', 'Action'],
          rows: [
            ['Brush radius', 'Sets the radius in millimeters.'],
            ['[ and ]', 'Shrink or grow the brush.'],
            ['Erase or Alt while painting', 'Removes triangles from the active patch.'],
            [
              'Undo last paint stroke',
              'Restores the previous paint stroke; Ctrl/⌘ + Z also undoes paint.',
            ],
            [
              'Right-click in the viewport',
              'Opens brush settings, including radius, paint/erase, stroke undo, and seed-plane limits.',
            ],
          ],
        },
        paragraphs: [
          'The right-click menu and inspector share the same settings. Choose Done, press Esc, or click outside the menu to continue painting. Brush marks follow whole triangles, so a smaller brush cannot add detail that the mesh itself does not contain.',
        ],
      },
      {
        id: 'contiguous-patches',
        title: 'Keep each patch on one connected region',
        paragraphs: [
          'A patch grows through shared mesh edges and remains contiguous across strokes. A disconnected surface will not join the same patch merely because it is nearby or lies in the same plane. Use another matching pair for a separate island of contact.',
          'Erasing a bridge keeps the seeded connected component, or the largest remaining component if the seed was erased. If a stroke appears to remove more than expected, check whether it separated the painted region into disconnected pieces.',
        ],
      },
      {
        id: 'seed-plane',
        title: 'Limit paint to a locally flat interface',
        paragraphs: [
          'Enable Stay on seed plane when paint should remain close to the first hit’s orientation and plane. Normal tolerance is measured in degrees; plane tolerance is measured in millimeters. These limits help avoid spilling onto steep socket walls or a nearby raised detail.',
          'The first hit defines the seed plane. Clear the patch before painting when you need a different seed. Use small, locally useful areas rather than covering broad curved geometry simply to increase the painted area.',
        ],
      },
      {
        id: 'surface-fit',
        title: 'Understand what the fit measures',
        paragraphs: [
          'Fit contact surfaces starts from patch centers and normals, then refines symmetric closest-surface matches within each numbered pair. Samples are spread by surface area, and opposing normals are the default for mating contact.',
          'Contact RMS measures sampled distances to the actual matching painted surfaces after joint constraints. The solve preserves scale and does not bend or stretch the scan. It is a local fit: rough placement and distinct correspondences matter, especially for round, repeated, or symmetric interfaces.',
        ],
        note: {
          title: 'Check the rest of the assembly',
          text: 'A close painted fit can still collide with an unpainted neighbor. Keep No clip on when appropriate, and inspect solid interference before exporting a finished assembly.',
        },
      },
      {
        id: 'navigate-or-change-method',
        title: 'Reach hidden contacts and choose other relationships',
        paragraphs: [
          'Use Alignment view to isolate both parts, show the active part only, or ghost the other part. Middle-drag or Space + left-drag orbits without losing paint; right-drag pans and the wheel zooms.',
          'For an outer surface continuing across an intentional gap, choose Paint flush · across seams. For flat mechanical relationships that should persist through future edits, choose Mate planes, Parallel, Perpendicular, or Angle and enable Keep constraint active. These methods solve different relationships from the three-pair contact fit.',
        ],
      },
    ],
    related: [
      'tutorial-contact',
      'workflows',
      'refine',
      'alignment',
      'flush-fit',
      'planes',
      'no-clip',
    ],
  },
  {
    id: 'warp',
    title: 'Close a gap with Warp',
    searchTitle: 'Close a gap between scanned parts with Warp',
    description:
      'Bend the edge of one scan toward its neighbor. Paint the area that can move, check the seam for folds and compare the result before applying it.',
    group: 'Build & assemble',
    icon: 'layers',
    intro:
      'Use Warp when the parts are in position but their surfaces leave a gap. Applying it changes the mesh. Save an editable copy first, then bend just the seam or reshape the whole part.',
    image: referenceImages.warp,
    sections: [
      {
        id: 'region',
        title: 'Choose where the part can bend',
        steps: [
          'Select a visible, unlocked part and press W to open Warp.',
          'Choose Painted and brush over the surface that should bend. Its boundary stays fixed. Turn on Feather edge to let the bend taper into the surrounding surface.',
          'For a bend across the entire part, choose Whole part. Leave Place points automatically on to start with handles spread across the surface.',
          'Choose Lay grid. Use a coarse Density for broad bends or a finer grid for local adjustments.',
        ],
      },
      {
        id: 'handles',
        title: 'Pull the surface into shape',
        paragraphs: [
          'Under Control points, choose Point and click the surface, or choose Line or Area and drag. A line or painted area moves as one handle. Drag a selected handle with the move arrows. Points you leave in place hold the surrounding surface.',
          'Radius sets the reach of a handle. Falloff controls how the bend fades across that reach. Shift-click to select additional points, or use Distribute points to spread new handles over the region.',
        ],
      },
      {
        id: 'close-gap',
        reference: {
          guide: 'inspection',
          section: 'run-a-check',
          label: 'Inspect the join after applying Warp',
        },
        title: 'Fit and apply the seam',
        steps: [
          'Choose Close gap to pull the facing surface toward a nearby visible part. Overlap sets how far the surface enters its neighbor. For a manual fit, turn on Snap to neighbour and drag a point toward the seam.',
          'Check Gap to neighbour and the markers along the seam. Adjust the handles and inspect any folded triangles before applying.',
          'Use Undo to step back through your warp edits. Choose Apply to keep the resulting mesh as one scene undo step, or Cancel to discard the preview.',
        ],
      },
    ],
    related: ['sculpt', 'refine', 'flush-fit', 'inspection'],
  },
  {
    id: 'cut-model',
    title: 'Cut a model',
    searchTitle: 'Split a model with alignment keys for 3D printing',
    description:
      'Detach a limb or split a miniature into smaller pieces. Add matching pegs and sockets, set the clearance and export a separate STL for each piece.',
    group: 'Build & assemble',
    icon: 'cut',
    intro:
      'Cut model divides a closed solid into two parts that keep their original positions. Try it on the Torso shell in the Scout sample. You can cut either piece again to make more parts.',
    image: {
      src: './images/cut-review.webp',
      alt: 'Scout’s torso split horizontally with a D-shaped peg on the orange lower piece and the blue upper piece lifted away.',
      caption:
        'Separate pieces opens a gap for inspection. Apply cut puts the two pieces back together.',
    },
    sections: [
      {
        id: 'set-plane',
        title: 'Choose where to cut',
        steps: [
          'Select one visible, unlocked part. Choose Cut in the toolbar or right-click the part and choose Cut model. On a phone, open More tools.',
          'Choose a world axis. Click the model to position the plane or set Offset in millimeters from the center. Adjust Pitch and Yaw for a slanted seam.',
          'Drag to orbit and check both sides, then choose Set plane. The outline shows where the plane passes through solid material.',
          'If Cut through appears, choose All sections or a single highlighted section. For example, a plane through two legs can detach one leg and leave the other attached.',
        ],
        paragraphs: [
          'Use a closed mesh with consistent face directions. Repair open or non-manifold edges first. A plane passing through a gap or just touching the outside cannot split the model.',
        ],
      },
      {
        id: 'alignment-keys',
        title: 'Fit the pieces together',
        image: {
          src: './images/cut-keys.webp',
          alt: 'A numbered D-shaped key on the gridded torso cut face, with diameter and depth set to 4 mm and clearance to 0.15 mm.',
          caption: 'The orange shape is the peg. The outer outline shows the socket opening.',
        },
        steps: [
          'For a flat joint, leave the face empty. To add a key, click the face or choose Add key. Drag a numbered key or enter its X and Y coordinates to move it.',
          'Choose D-shaped for a flat edge that resists twisting. To prevent rotation with round keys, place two apart from each other.',
          'Set Diameter, Depth and Clearance in millimeters. These settings apply to every key on this cut. The keys start on piece A and the matching sockets on B. Choose Put keys on piece B to swap them.',
          'Choose Preview cut. If sockets overlap or one would break through a wall, move the indicated key, reduce its size or switch sides.',
        ],
        note: {
          title: 'Allow for your printer',
          text: 'Clearance adds space on each side and at the tip. At 0.15 mm, a 4 mm round peg gets a socket about 4.3 mm across and 0.15 mm deeper than the peg. Adjust the clearance for your printer and material. Test the fit before printing a full set.',
        },
      },
      {
        id: 'save-pieces',
        title: 'Inspect and print the pieces',
        steps: [
          'Select Piece A or Piece B to inspect each face. Choose Both and slide Separate pieces to Together to check the seam. Back lets you revise a key or the plane.',
          'Choose Apply cut. Both parts are selected. Undo restores the original in one step. If you want another cut, select just the piece you need.',
          'For separate files, choose Export → Print-ready geometry. Set Include to Selected parts, check One STL per part (ZIP) and choose Export assembly. Unzip the files and check the scale, orientation and walls in your slicer.',
          'For a single 3MF, choose Multipart model → Selected parts and check Space parts apart for printing. Check that the layout fits your printer and adjust support settings in your slicer.',
        ],
        paragraphs: [
          'Keep hidden original retains the source in the scene. It stays on when the source has anchors, pins, joints or plane constraints. Those links stay on the original. All parts includes hidden originals, so check the part count before exporting.',
        ],
        reference: { guide: 'export', section: 'choose-a-format', label: 'Compare export formats' },
      },
    ],
    related: ['parts', 'transforms', 'measurement', 'export'],
  },
  {
    id: 'sculpt',
    title: 'Sculpt a part',
    searchTitle: 'Sculpt details on a miniature STL in your browser',
    description:
      'Protect trim with Mask, repair dents and gaps with Spot heal and undo individual strokes. Compare the effects of the sculpting brushes.',
    group: 'Build & assemble',
    icon: 'paint',
    intro:
      'Select one visible, unlocked part and choose Sculpt. To smooth a shoulder pad without rounding its trim, paint the trim with Mask. Switch to Smooth and drag once across the rough face. Release, turn the part sideways and check the edge. Undo the stroke if the rim changed shape.',
    practiceScene: './examples/spot-heal.kitbash',
    image: referenceImages.sculpt,
    sections: [
      {
        id: 'brushes',
        title: 'Choose a brush',
        paragraphs: [
          'To change the outline, use Grab. To build or cut relief, try Draw, Clay Buildup, Crease, Ridge or Inflate/Deflate. Use Smooth for ripples, Flatten for a level patch, Spot heal to repair damage and Mask to protect a detail. Each illustrated example shows the same view before and after the stroke.',
        ],
      },
      {
        id: 'stroke',
        title: 'Control the stroke',
        paragraphs: [
          'Radius sets the brush size in millimeters. Strength controls the effect of each dab. Raise Detail for finer triangles under the brush. Turn on Local X symmetry to brush both sides at once. The mirror plane is at X = 0 in the part’s own coordinates.',
          'Open Advanced brush settings to change how the stroke feels. Falloff controls the transition at the brush edge. Reduce Dab spacing for closer dabs or increase Stroke stabilization to steady the pointer path. Minimum edge size limits how small new edges can be.',
          'With a pressure-sensitive pen, enable pressure for strength, radius, or both and adjust Pressure curve. For Draw, choose an Elliptical footprint to set roundness and rotation. A pen that reports tilt or twist can orient the ellipse as you draw. Use the pen eraser to carve with Draw or erase protection with Mask.',
        ],
      },
      {
        id: 'draw',
        title: 'Draw',
        paragraphs: [
          'Drag across a flat face to raise a ridge. Hold Alt during the stroke to carve a channel.',
        ],
        image: {
          src: './images/sculpt/draw.webp',
          width: 1186,
          height: 466,
          alt: 'Flat tile before Draw and the same tile with a raised diagonal ridge afterward.',
          caption: 'One Draw stroke raises a narrow ridge along the pointer path.',
        },
      },
      {
        id: 'grab',
        title: 'Grab',
        paragraphs: [
          'Start just inside an edge and drag outward. Increase Radius to carry a wider patch with the pointer.',
        ],
        image: {
          src: './images/sculpt/grab.webp',
          width: 1186,
          height: 466,
          alt: 'A straight top edge before Grab and a raised peak near its right end afterward.',
          caption: 'Dragging the upper edge changes the outline of the tile.',
        },
      },
      {
        id: 'smooth',
        title: 'Smooth',
        paragraphs: [
          'Brush across the ripples in overlapping passes. You can also hold Shift while using a shaping brush to smooth temporarily.',
        ],
        image: {
          src: './images/sculpt/smooth.webp',
          width: 1186,
          height: 466,
          alt: 'A patch of closely spaced ripples before Smooth and the same patch with most of the ripples softened afterward.',
          caption: 'The ripples fade where the brush passes over them.',
        },
      },
      {
        id: 'flatten',
        title: 'Flatten',
        paragraphs: [
          'Center a wide brush on the crown of a rounded bump and drag a short distance across it.',
        ],
        image: {
          src: './images/sculpt/flatten.webp',
          width: 1186,
          height: 466,
          alt: 'A gently rounded bump before Flatten and a broad, flatter face on the bump afterward.',
          caption: 'The stroke gives the bump a flatter top and a more distinct shoulder.',
        },
      },
      {
        id: 'crease',
        title: 'Crease',
        paragraphs: [
          'Drag where you want the groove to run. Adjust Pinch to tighten the groove, or hold Alt to form a raised ridge.',
        ],
        image: {
          src: './images/sculpt/crease.webp',
          width: 1186,
          height: 466,
          alt: 'Flat tile before Crease and a recessed diagonal groove afterward.',
          caption: 'The surface draws inward along the stroke.',
        },
      },
      {
        id: 'ridge',
        title: 'Ridge',
        paragraphs: [
          'Drag along an outer edge or where you want to raise a ridge. Increase Pinch to draw the surface closer to the stroke. Hold Alt to carve a groove.',
        ],
      },
      {
        id: 'clay',
        title: 'Clay Buildup',
        paragraphs: [
          'Lay down several short strokes side by side, overlapping their edges. Hold Alt to cut material back.',
        ],
        image: {
          src: './images/sculpt/clay.webp',
          width: 1186,
          height: 466,
          alt: 'Flat tile before Clay Buildup and a broad raised patch made by three overlapping strokes afterward.',
          caption: 'Overlapping passes build a wider pad of material.',
        },
      },
      {
        id: 'inflate',
        title: 'Inflate/Deflate',
        paragraphs: [
          'Brush over one rounded detail to swell it. Hold Alt while brushing the other to shrink it.',
        ],
        image: {
          src: './images/sculpt/inflate.webp',
          width: 1186,
          height: 466,
          alt: 'Two matching bumps before brushing. Afterward the left bump protrudes farther and the right one is smaller.',
          caption: 'The left bump was inflated. The right was brushed with Alt held.',
        },
      },
      {
        id: 'spot-heal',
        title: 'Spot heal',
        paragraphs: [
          'Click a dent or drag along a softened edge. Set Radius wide enough to reach intact surface on both sides. Spot heal uses that surface to estimate the missing shape. Lower Strength for a lighter pass.',
          'Fill openings is on by default. Hover over a hole to see its orange outline. Click inside if the brush covers the whole hole, or drag along a longer gap without releasing. The orange tint shows where you have brushed. Cover the entire opening, including its rim, in one stroke to close it.',
          'To try the example below, open the practice scene and select Practice tile. Press 1 for the front view. Choose Sculpt, then Spot heal. Set Radius to 0.9 mm and drag from the lower left end of the gap to the upper right end.',
          'To keep a hole open, mask its rim or turn off Fill openings. Spot heal can patch a single enclosed opening with up to 512 rim edges. It leaves separate parts and hidden internal cavities alone.',
          'If a patch would take the part over 1.2 million triangles, use Decimate with Preserve open borders enabled and try the repair on the reduced copy.',
        ],
        image: {
          src: './images/sculpt/heal.webp',
          width: 1230,
          height: 481,
          alt: 'A tile with a jagged diagonal gap on the left and the same tile with a continuous surface on the right.',
          caption: 'One Spot heal stroke closes the gap across the face of the tile.',
        },
      },
      {
        id: 'mask',
        title: 'Mask',
        image: {
          src: './images/sculpt/mask.webp',
          width: 1186,
          height: 466,
          alt: 'Unmarked tile before Mask and the same tile with a dark diagonal band of protection afterward.',
          caption: 'The dark overlay marks the strip protected from subsequent shaping strokes.',
        },
        steps: [
          'Choose Mask and paint over the area to protect. Hold Alt to erase protection or Shift to soften the mask edge.',
          'Switch back to a shaping brush and work beside the protected area. Show mask toggles the overlay while keeping the protection active.',
          'Use Invert mask to swap the protected and exposed areas, or Clear mask to remove protection. The mask lasts for the active Sculpt session.',
        ],
      },
      {
        id: 'undo',
        title: 'Undo a stroke and save the result',
        paragraphs: [
          'Each stroke that changes the surface commits on release. Undo restores the previous shape, including any triangles the brush added. Mask edits can also be undone during the Sculpt session.',
          'History holds up to 120 changes. Large mesh edits can reach the memory limit sooner. Save a .kitbash scene to keep the sculpted surface after closing the workbench.',
        ],
      },
    ],
    related: ['joints', 'warp', 'refine', 'saving'],
  },
  {
    id: 'refine',
    preview: {
      src: '/refine-preview.png',
      alt: 'A simulated scan of a six-rivet panel before and after smoothing the surface.',
    },
    title: 'Refine edges and surfaces on a scan',
    searchTitle: 'Clean up a 3D scan of a miniature',
    description:
      'Smooth a rough panel, sharpen a soft rim and compare the result with the original. Practice on a simulated scan and check the rivets before applying changes.',
    group: 'Build & assemble',
    icon: 'zap',
    intro:
      'Start on one part. Pick a broad face where ripples are easy to see and a nearby detail you want to keep. Refine lets you compare both at the same zoom before you commit the edit.',
    practiceScene: './examples/riveted-plate.kitbash',
    image: {
      src: './images/plate-before.webp',
      alt: 'A practice plate with surface noise around six raised rivets.',
      width: 1320,
      height: 990,
      comparison: {
        src: './images/plate-after.webp',
        alt: 'The same plate after smoothing, with the raised rivets still visible.',
      },
      caption:
        'A simulated scan before and after one Clean surface pass at the same magnification. Compare the flat areas between the rivets and the edges of the rivets themselves.',
    },
    sections: [
      {
        id: 'practice-plate',
        title: 'Clean the riveted practice plate',
        steps: [
          'Save your work first. Download the practice scene and choose File → Open scene in the workbench. The plate has simulated scan noise so you can repeat this comparison.',
          'Select Riveted plate, press E and choose Clean → Filters. Set Area to Whole part and leave Size on Automatic.',
          'For this example set Smooth to 85% and Sharpen to 30%. Leave Polish, Depth and Square at zero and Repair folds off. Choose Clean surface.',
          'Zoom in on a rivet and use Hold for original. Look for a smoother face with the same rivet shape. On your own scan, lower Smooth or limit the pass to a painted area if the edge starts to disappear.',
          'Choose Apply when you are satisfied and save the result under a new name. Keep the original scan for comparison.',
        ],
      },
      {
        id: 'start',
        title: 'Start a Refine session',
        image: referenceImages.refine,
        paragraphs: [
          'Refine works on one part at a time. Until you choose Apply, its changes stay in the session and the part itself is unchanged.',
        ],
        steps: [
          'Select one visible, unlocked part and press E, or choose Refine (the sparkles button) in the toolbar.',
          'Wait while the panel shows Preparing the surface…',
          'Choose Clean. For a wavy curve or softened rim, choose Reconstruct and then Reconstruct surface. For lighter cleanup, choose Filters and then Clean surface. Zoom in on a rim and the face beside it. Hold for original shows the surface at the start of this session. Release to inspect the result at the same angle.',
          'If a recess needs a crisper edge, use Edge with Fit to scan, or trace it with the Crease brush. To reduce ripples on a curved panel, paint just that panel in Region and use Smooth with Keep detail. Use Flatten only on a face that should be planar.',
          'Use Detect to find more edges or surfaces in a painted area. Preview and accept the proposals you want. Check thin rims and gaps from several angles, then choose Apply before exporting.',
        ],
        note: {
          title: 'What the settings change',
          text: 'Feature settings edit selected pending guides in Edge or selected pending regions in Region. With no matching pending selection, they set the defaults for the next feature. Different values show Mixed. If treatments differ, no Treatment option is selected. The line above Cancel and Apply, such as 1 accepted · 1 proposed, counts what the session holds.',
        },
      },
      {
        id: 'guide-an-edge',
        title: 'Guide an edge',
        paragraphs: [
          'Choose Fit to scan to mark a rounding and let Refine find where its sides meet. Choose Exact path to put the corner on the guide itself. These choices set Position, Fit and Use guide path together. You can still adjust them individually.',
        ],
        steps: [
          'In Edge mode, choose Line, Arc, or Spline under Guide.',
          'Click points along the edge. A line takes two points and an arc three. For a spline, place at least two points, then press Enter to finish it. To place points exactly, draw on a sketch plane (see Draw on a sketch plane).',
          'Review the preview while the guide is selected. The solved edge is dashed, and the area the guide affects is tinted.',
          'Press Enter or choose Accept to keep the edge, or choose Dismiss to discard it. Accept keeps the change in this session, and the edge is then drawn along the mesh edges that were cut. The preview shows the fit, not the cut. If the edge was cut in more than one piece, the breaks are marked and the panel says so, for example The edge was cut in 3 pieces. Undo to adjust the guide, or keep it.',
          'Choose Apply to save the accepted changes to the part.',
        ],
        note: {
          title: 'When no edge is found',
          text: 'The tool shows No edge found under this guide. Move it onto the rounded edge or change Width. The guide stays in the session so you can move its points or change Width. If the panel warns that triangles fold over, undo the last step or reduce Width. A very long spline on a fine mesh is refused with This guide is too long for this mesh. Try a shorter guide. Accept leaves a guide or region pending when it would change nothing, for example at 0 % strength, and says so.',
        },
      },
      {
        id: 'guide-settings',
        title: 'Say where the guide lies',
        paragraphs: [
          'The Edge panel sets these for each selected guide, or for the next guide when none is selected. The two faces either side of the edge are the surface and the wall. On a sketch plane the surface is the face nearer to parallel with the plane; otherwise it is the face nearer to parallel with the plane the guide’s points lie in, or, for a single straight guide, the face with more of the scan.',
        ],
        table: {
          headers: ['Setting', 'Effect'],
          rows: [
            [
              'Position',
              'Where the guide lies on the rounded edge. Corner: the guide is the sharp edge itself, even where it runs in the air over the rounding. Top: the guide lies on the surface where the rounding starts. Bottom: it lies on the wall where the rounding ends. Along: it lies somewhere on the rounding, and the edge is where the two faces meet. The result is always a sharp edge.',
            ],
            [
              'Fit',
              'How far, in mm, the edge may move off the guide to fit the scan. At 0 the edge is exactly the guide (Corner), or the guide carried across the rounding (Top, Bottom). Automatic fit reaches as far as the rounding, as Detect and the Crease brush do.',
            ],
            [
              'Use guide path',
              'Keeps the guide’s shape. A line stays a line in its direction, an arc keeps its centre and plane, and a spline keeps its shape; any move is one offset for the whole segment. Off, each place along the edge moves on its own and the segment is fitted again.',
            ],
            [
              'Use guide plane',
              'For a guide on a sketch plane. With Corner or Top the surface is the plane itself; with Bottom or Along it is fitted from the scan, parallel to the plane.',
            ],
            [
              'Wall angle',
              'The angle between the surface and the wall: 90 for a square edge, outside or at the rim of a slot. Automatic reads it from the scan. A set angle builds a straight wall as a plane through the edge, and an arc’s wall round the arc’s axis.',
            ],
          ],
        },
        note: {
          title: 'Today’s solve',
          text: 'New hand-drawn guides start on Exact path, with Position set to Corner, Fit at 0 and Use guide path on. Fit to scan sets Position to Along, Fit to Automatic and Use guide path off. If a guide cannot be fitted, the panel and the status line suggest what to change.',
        },
      },
      {
        id: 'sketch-planes',
        title: 'Draw on a sketch plane',
        paragraphs: [
          'A sketch plane holds a guide’s points in one flat plane, so a point can sit on the true corner of a rounded edge, off the scan. Planes last until you choose Apply or Cancel, and making one is a step you can undo.',
          'While a guide on a plane is selected, its plane shows as a faint grid round it, with its u axis in red and its v axis in green.',
        ],
        steps: [
          'In the Edge panel, open Plane and choose New plane from 3 points, then click three points on the part; or choose New plane from a face, then click a flat face. The first two of three points set the plane’s u axis.',
          'The new plane, Plane 1 and so on, is chosen for the next guide. Choose None to draw on the part again.',
          'Click to place points. Each lands where the pointer’s line of sight meets the plane, also where it misses the part.',
        ],
        note: {
          title: 'Moving a guide onto a plane',
          text: 'With guides selected, choosing a plane under Plane moves their points onto it. Lock in a point’s menu does the same for that point’s guide. If the new plane conflicts with locks or constraints, the guide stays where it is. While Refine waits for points, the status line says what to click and how many you have picked. Press Esc to stop picking points for a plane.',
        },
      },
      {
        id: 'point-locks',
        title: 'Lock, move and align points',
        paragraphs: [
          'Right-click a guide point for its menu. Lock puts the guide on a plane (To Plane 1, or To a new plane), slides the point along a line through two points you click on the part or on guide points (To a line), or holds it still (Fixed). Unlock clears the point’s own lock. Align, on a guide on a plane, moves the point level with another point you click: Horizontal takes that point’s v, Vertical its u, and the two stay aligned. Constrain adds a constraint between the two segments that meet at the point. Delete removes the point, as Remove point does.',
          'Click a point to choose it: a move widget appears on it. A free point has arrows along the world axes; a point on a plane has arrows along u and v and a square that moves it in the plane; a point on a line has one arrow along the line; a fixed point has none. Dragging the point itself slides it over the part, on its plane, or along its line. Each drag is one undo step, and Esc during a drag puts the point back.',
        ],
      },
      {
        id: 'constraints',
        title: 'Constrain segments',
        paragraphs: [
          'On a guide on a sketch plane, constraints hold its segments in relation to each other, as in a CAD sketch. Right-click a segment’s line, choose a constraint, then click the other segment. Horizontal and Vertical apply to the line at once. From a point’s menu, Constrain applies to the two segments meeting there.',
          'Whenever a point moves, the guide is solved again: the moved point follows the pointer, the rest move as little as they can, and every constraint holds. Where a drag cannot be followed the point stops. A constraint that conflicts with the others is refused and nothing changes.',
          'Each constraint shows a small symbol beside its segment or point, and a fixed point shows an anchor. Right-click a symbol to delete its constraint. Constraints are part of undo, and taking a guide off its plane removes them in the same undo step.',
        ],
        table: {
          headers: ['Constraint', 'Holds'],
          rows: [
            ['Parallel ∥, Perpendicular ⊥', 'Two lines at that angle.'],
            ['Collinear ⋯', 'Two lines on one straight line.'],
            ['Equal =', 'Two lines of one length, or two arcs of one radius.'],
            ['Tangent ⌒', 'A line and an arc, or two arcs, that meet, smoothly.'],
            ['Concentric ◎', 'Two arcs about one centre.'],
            ['Horizontal H, Vertical V', 'A line along the plane’s u or v axis.'],
            ['Align ⇹', 'A point level with another, from the point menu.'],
          ],
        },
      },
      {
        id: 'adjust-a-guide',
        title: 'Shape and adjust a guide',
        paragraphs: [
          'With one open pending guide selected, finish its current segment, pressing Enter for a spline. Click farther along the edge to start the next segment. Guide and Joints set how the next segment is drawn. The panel shows Applies to the next segment. Joints sets whether each new joint is Sharp, a corner, or Smooth.',
          'Click the first handle of the selected open guide to close it. A single line cannot close. A three-point arc can close directly, and a spline you are still drawing can close after three points. On a multi-segment path, the starting point can finish the segment you are still drawing. If Refine needs to add a closing segment to a finished path, choose Line or Spline under Guide. Press Esc while placing an unfinished guide to discard it.',
          'Drag the points of a selected guide to adjust it: along the surface, or on the guide’s plane or line. The preview updates when the pointer rests and when you let go, and Accept waits for it. Each completed drag that moves a handle is one undo step. Click a point of a selected guide to choose it; the chosen point is highlighted. Clicking the first point of an open guide that can close closes it instead. Remove point, Delete, or Backspace removes the chosen point when the guide stays complete, as one undo step. Remove point is in the Edge panel, and in Detect while a point is chosen. Choosing a point needs the pointer. Esc clears the choice first. With no point chosen, Delete dismisses the guide. Width is measured from the edge set by Position, before Fit moves it. Along measures from where the scan faces meet. Automatic width lets the tool estimate how far to either side of that edge it reads and rebuilds the surface, up to 1 mm unless the edge cannot be read within 1 mm. Turn it off to set Width yourself. Strength sets how loosely the edge follows the guide’s line, arc or spline, from no change to fully on it.',
          'Ends sets Start and End separately for an open guide; the larger point marks the start. Choose Hold when Auto fades an edge that should run sharp into a corner, and Fade when Auto holds one that should die away.',
        ],
        table: {
          headers: ['Ends', 'Effect'],
          rows: [
            [
              'Auto',
              'The tool chooses Fade or Hold for that end. When one selected guide has a fit, it names its choice, such as Auto (Fade).',
            ],
            ['Fade', 'Tapers the sharpness out along the edge toward that end.'],
            ['Hold', 'Keeps the edge sharp to the end of the guide.'],
          ],
        },
      },
      {
        id: 'pick-a-surface',
        title: 'Pick a surface',
        paragraphs: [
          'Use Region → Pick for a feature such as a stud, socket or vent. Click inside the feature, away from its rim. Refine follows connected triangles and previews a correction. The pick works even if Detect missed the feature.',
          'Look for starts on Auto, which tries a plane, cylinder and sphere. Choose a specific shape to guide the next pick, including Cone for a tapered wall. Try Wider if the selection stops short. Aggressive tolerates larger deviations and can include nearby detail.',
          'To correct the outline, keep one region selected and switch to Manual. Paint the triangles to change, then choose Add paint or Subtract paint. Review the treatment and choose Accept. Apply saves accepted changes to the part.',
        ],
      },
      {
        id: 'repair-scan-seams',
        title: 'Brush out a scan seam',
        paragraphs: [
          'A raised line or groove can split a single curved surface into several colored patches. Mark the defect so Refine can fit a shape from the surfaces on either side. This works on connected triangles. It leaves open gaps between separate pieces alone.',
        ],
        image: referenceImages.refineSeams,
        steps: [
          'Choose Region → Seams. Use Find surfaces on part to see the patches, or start painting right away. If you already ran Detect, choose Edit seams.',
          'Use a narrow brush and paint along the seam, covering both sides. Keep intentional details out of the amber marks. Hold Alt or choose Erase to trim a stroke. Seam marks and ordinary paint are separate.',
          'Choose Fit across seams. The brush starts on Aggressive. Leave Only near strokes on to blend the repair into the surrounding scan, or turn it off to treat the full fitted region.',
          'Turn off Surface colors to inspect the preview. Hold for original compares it with the start of the session. To retry, choose Edit marks, adjust the strokes or the fit, then choose Fit across seams again.',
          'Choose Accept to keep the preview in Refine, then Apply to update the part. Amber marks that did not fit stay available to edit or clear.',
        ],
        note: {
          title: 'Protect intentional detail',
          text: 'Keep detail protects raised and recessed features outside the marked seam. Brush only the line you want to remove. If the fit spreads around a rim, try a narrower brush, Standard or a specific shape.',
        },
      },
      {
        id: 'treat-a-region',
        title: 'Treat a painted region',
        paragraphs: [
          'A region cleans up an area you paint: it smooths it, flattens it, or snaps it to a shape.',
        ],
        steps: [
          'In Region → Manual, paint the area to treat. Hold Alt or choose Erase to remove paint. Use [ and ] to shrink or grow the brush.',
          'Choose Make region.',
          'Choose a Treatment: Smooth, Flatten, or Shape.',
          'Adjust Strength, Keep detail, and Blend, then review the preview. To set Blend, turn off Automatic blend.',
          'Choose Accept, or Dismiss.',
        ],
        note: {
          title: 'When the area is too small',
          text: 'Select one pending region, paint around it in Manual, then choose Add paint. If a sweep still cannot fit, try a different shape.',
        },
      },
      {
        id: 'region-settings',
        title: 'Choose a treatment and keep detail',
        paragraphs: [
          'Strength sets how loosely the area follows the treatment, from no change to fully on it. Keep detail is on by default, and the raised and recessed details it will keep in the selected region are outlined. Offset sets how far a feature must deviate from the surface, raised or recessed, to be preserved. If the outline misses shallow engraving or low rivets, turn off Automatic offset and lower Offset.',
          'Blend sets how wide the transition at the region’s border is. If Blend, Offset or Reach shows Mixed, the current values stay in effect until you choose a value for the selection. This also happens when a patch has no fit, an automatic value falls outside the manual range or the offset changes as the fit improves.',
          'In Region and Detect, the preview counts regions that could not be fitted separately from missed patches in the other regions. After you accept a region, the panel reports any patches it could not fit, even if the preview was off. To retry, undo and try a narrower blend or paint a larger area.',
        ],
        table: {
          headers: ['Treatment', 'Result'],
          rows: [
            [
              'Smooth',
              'Smooths ripples while following the surface’s curvature. Reach sets the longest ripple it removes: raise it for long waves, and leave Automatic reach on otherwise.',
            ],
            ['Flatten', 'Fits the area toward a true plane.'],
            [
              'Shape',
              'Choose Cylinder, Cone, or Sphere to set the shape, or Auto to let the tool choose. Auto can also choose a plane. For one selected region with a fit, the panel names it, for example Fits a cylinder.',
            ],
            [
              'Shape → Sweep',
              'Fits the area toward a constant cross-section carried along a curve, for pipes and hoses. Choose it yourself: Auto never picks it. It can refuse a tube whose cross-section swells or tapers.',
            ],
          ],
        },
      },
      {
        id: 'brushes',
        title: 'Use the brushes',
        paragraphs: [
          'In Brush mode, choose Crease, Flatten, or Smooth, set Brush radius and Strength, and drag across the surface. [ and ] shrink or grow the brush. Brushes and paint act only on the surface in front of you.',
          'Drag Crease along an edge the scan rounded off, on the rounding or beside it on either face, with the rounding inside the brush. The stroke can be rough: Refine finds the rounded edge under it and fits the edge as lines and arcs where they fit, and as a spline where they do not. A straight edge becomes one line, and the end of a slot a line, an arc and a line. Where the edge turns sharply, as at the corner of a box, the guide has a sharp corner. A stroke that comes back round to where it started closes the guide.',
          'Crease sharpens on release if it can fit the edge within the brush width. If the edge needs a wider fit, Refine leaves a selected pending guide and shows The edge is wider than the brush. Check the preview, then accept it. In Brush mode, choose Accept or press Enter to keep the change. Choose Dismiss or press Delete to remove the guide. Press Esc to deselect it and keep it pending. If the stroke finds no edge, the tool shows the no-edge notice and nothing changes.',
          'Flatten flattens the surface under the brush, and Smooth smooths it; edges the tool has rebuilt are held. A stroke that changes the surface is one step you can undo within the session. A stroke that finds nothing adds no step. A wide Crease stroke that leaves a pending guide adds one session undo step.',
        ],
      },
      {
        id: 'detect',
        title: 'Let Refine propose',
        paragraphs: [
          'Detect looks for softened edges and surfaces and proposes guides and regions for you to review. New proposals are drawn on the part: edges as dashed guides and surfaces as tinted regions with a treatment already chosen.',
        ],
        steps: [
          'Under Find, choose Edges, Surfaces or Both. Under Look in, choose Whole part or Painted area. On a detailed scan, paint one feature and its surroundings to keep the list short.',
          'For surfaces, start with Standard. If a seam divides one surface into several patches, choose Wider or Aggressive and run the search again. Inspect the new boundaries around rims and small details.',
          'Raise Sensitivity to include softer edges. Raise Minimum length to leave out smaller features.',
          'Choose Find edges, Find surfaces or Find edges and surfaces. Cancel below the progress bar stops the search.',
          'Use Next and Previous to preview one proposal at a time, or click a proposal on the part. Shift-click adds or removes a proposal from the selection. Select all proposed includes every pending guide and region.',
          'To change a proposal’s settings, select it here, then switch to Edge for a guide or Region for a region.',
          'In Detect, choose Accept selected or Dismiss selected. In Edge or Region, choose Accept or Dismiss for the selected features of that mode.',
        ],
        note: {
          title: 'Previewing and keeping proposals',
          text: 'Select a pending proposal to preview its fit on the part. If more than 8 pending proposals are selected for the current mode, the panel says Preview is off while more than 8 are selected. Accepting still works. Accept selected keeps the changes that fit in the session’s working surface as one undo step. Each press of Accept or Accept selected shows at most one notice. Apply saves the working surface to the part. A completed search replaces untouched pending proposals from Detect. It keeps accepted features, edited proposals and guides or regions you made. It skips edges and regions those features already mostly cover.',
        },
      },
      {
        id: 'reconstruct',
        title: 'Reconstruct curves and rims',
        paragraphs: [
          'Use Reconstruct when a circular socket looks uneven, a raised edge wanders or a scan seam interrupts a curve. Start with the full-resolution mesh. The fit uses the surrounding surface to estimate the missing shape.',
        ],
        image: referenceImages.reconstruct,
        steps: [
          'Select the part and press E. Choose Clean → Reconstruct, leave Whole part selected and choose Reconstruct surface. You can cancel while it runs.',
          'Turn on Fit colors to see the shapes it found. The key lists the colors on this preview. Uncolored areas can still be smoothed. Turn the colors off to judge the edges in the light.',
          'Orbit to look across the rim, then look straight into the opening. Use Hold for original to check both views against the start of the session.',
          'If the fit adds a crease to a smooth cable or changes a small detail, choose Exclude. Brush over the area to keep and set Feather to control how far the repair blends in.',
          'For a local repair, choose Painted area and brush across the seam and a little of the surface on both sides. Hold Alt to erase. Set Fit strength for the painted area. Keep Outside paint at zero to leave the rest untouched, or raise it for a lighter pass elsewhere.',
          'If the fit keeps a seam as detail, turn on Rebuild under paint. Use a narrow stroke and avoid crossing a rim you want to keep. The paint hides after fitting so you can inspect the repair. Show paint brings it back.',
          'Choose Update reconstruction to repeat the fit from the same input with your new settings and paint. Undo steps back through the fit and brush strokes. Apply keeps the surface on the part. The colors stay out of the export.',
        ],
        table: {
          headers: ['Setting', 'When to adjust it'],
          rows: [
            [
              'Fit strength',
              'At 100% the fit can move all the way to the estimated surface. Lower it to keep more of the scan. Excluded paint stays fixed at every strength.',
            ],
            [
              'Fine detail',
              'Keep this high for shallow engraving, ribs and rounded relief. Lower it if the scan texture still shows through.',
            ],
            [
              'Subdivide ribs',
              'If a ribbed cable still looks faceted, use Whole part or Exclude with Fine detail above zero. This adds triangles along fitted ribs outside any exclusions. Updating with Painted area returns to the original triangle count.',
            ],
            [
              'Bridge seams',
              'Continue matching profiles through interruptions and fit transitions between rims. Turn it off if a break is intentional.',
            ],
            [
              'Rebuild under paint',
              'Replace a ridge or groove using the surrounding surface. This can remove real detail. Raise Outside paint to fit the rest of the part after rebuilding the strip.',
            ],
            [
              'Repair folds',
              'Try this for tiny folded triangles or local crossings. Inspect thin walls afterward. It leaves separate pieces and open gaps alone.',
            ],
            [
              'Remove specks on apply',
              'After a whole-part fit, this appears if the scan contains tiny detached fragments. Check the count and turn it on to drop them when you apply this preview. Leave it off to keep every triangle.',
            ],
          ],
        },
        note: {
          title: 'Check the fit',
          text: 'A scan can lose the original dimensions. Measure mating features before printing. If one seam still divides a surface, choose Region → Seams to mark it directly.',
        },
      },
      {
        id: 'exclude',
        title: 'Protect details during reconstruction',
        image: referenceImages.exclude,
        steps: [
          'In Clean → Reconstruct, choose Exclude. You can paint on the scan or on a fitted preview. Exclude and Painted area share the same strokes.',
          'Brush over the detail. Solid orange keeps the original surface. Hold Alt to erase, or choose Clear exclusions to start over.',
          'Set Feather in millimeters. The fade starts outside the paint and follows the surface. Increase it to soften the transition. Reduce it to keep more of the fit nearby.',
          'Choose Reconstruct surface or Update reconstruction. Show paint reveals the mask again. Check the transition from the side, then choose Apply.',
        ],
      },
      {
        id: 'clean',
        title: 'Clean and sharpen a scan',
        paragraphs: [
          'Clean reduces noise on broad faces and tightens rounded transitions by fitting the surface on both sides. Start on the full-resolution scan so small grooves and raised details still have enough triangles to work with.',
        ],
        steps: [
          'In Clean mode, choose Filters. Choose Whole part or Painted area under Area. For Painted area, paint where to clean.',
          'For curved or textured parts, start with Smooth at 50% and Sharpen at 70%. For panels and recessed rims, choose Hard surface. It sets Smooth to 60%, Sharpen to 90% and Polish to 100%, turns on Repair folds and leaves Depth and Square at zero. Both use Automatic size, based on the spacing of the scan.',
          'Choose Clean surface. Progress shows in the panel, and the Cancel button below it stops the clean.',
          'Hold for original compares against the start of this session. Check the width of recessed lines, the smoothness of broad faces and the outline of the part. You can hold Space or Enter with the button focused.',
          'Try another setting or preset and choose Update clean to replace the last pass in the same undo step. This is available while the area, paint and features are unchanged. Clean again adds a separate pass to the current surface. Reset restores the default settings and keeps your paint.',
          'For a local pass, choose Painted area and brush over the detail and both sides of its edge. Hold Alt to erase paint. Choose Clean surface, then Apply when you want to keep the result.',
        ],
        table: {
          headers: ['Setting', 'Result'],
          rows: [
            [
              'Smooth',
              'Removes noise and small unevenness while keeping edges. Higher values also soften gentle edges and remove more small detail.',
            ],
            [
              'Sharpen',
              'Tightens the bend at a rounded lip or groove. Lower Sharpen if it brings out texture on the adjacent face. Raise it if the edge still looks soft.',
            ],
            [
              'Polish',
              'Evens out triangle spacing and smooths the faces on each side of a sharpened rim. Lower it if fine texture fades, or paint only the panel you want to polish.',
            ],
            [
              'Depth',
              'Deepens recesses and raises relief that stands out above the scan noise. Try it on painted details such as shallow engraving. Leave it off to preserve the original relief on a broad face.',
            ],
            [
              'Square',
              'Rebuilds inside and outside corners between flat faces meeting at about 90°. Higher values move the sides farther toward a sharp intersection. Use a painted area to keep the effect away from cables and rounded trim.',
            ],
            [
              'Size',
              'Sets the width Sharpen samples, the scale of relief for Depth and the reach of Square. Turn off Automatic size and match Size to the width of a softened edge. Reduce it if nearby details start to change.',
            ],
            [
              'Repair folds',
              'Checks small patches where a surface doubles back and crosses itself. Paint the entire fold and a margin around it. To repair folds alone, set Smooth, Sharpen, Polish, Depth and Square to zero. A notice reports how many triangle crossings were repaired.',
            ],
          ],
        },
        note: {
          title: 'What Clean keeps',
          text: 'The effect fades at the edge of the paint. Clean holds open borders and rebuilt edges in place. It protects thin folded seams during shaping and can turn triangles to follow an edge. Square can add triangles along a new cut. Repair folds skips large intersections and separate sheets. It leaves holes open. Inspect the result before export.',
        },
      },
      {
        id: 'apply-or-cancel',
        title: 'Apply or cancel',
        paragraphs: [
          'While the tool is open, Ctrl/⌘ + Z and Ctrl/⌘ + Shift + Z undo and redo session steps, such as placing or dragging guide points, painting, accepting, strokes that change the surface, and cleaning. These shortcuts use session history first. Changing a setting is not a step. Pressing Esc, or switching to another window, during a brush stroke or a drag of a guide point discards that stroke or drag, leaving nothing to undo.',
          'Apply saves the working surface to the part as one undo step in the scene. It becomes available once you have accepted a feature, made a stroke that changed the surface, or cleaned it. Pins, anchors, joints, and other parts are not modified, and Refine stays open so you can continue.',
          'Cancel discards the work you have not applied and leaves the tool. When Esc has nothing else to end, such as a stroke, a drag, an unfinished guide, or a waiting Crease guide, it returns to Select, unless the session holds work. Then Esc stays in Refine and the status line shows Apply to keep your changes, or Cancel to discard them. Leaving Refine another way, such as choosing another tool, discards this session. If you leave that way while the session holds work you made, such as accepted changes, guides you drew, proposals you edited, or paint, the app shows Refinement discarded. Use Apply to keep it. Cancel shows no notice. Changes you applied earlier stay on the part.',
        ],
      },
      {
        id: 'good-results',
        title: 'Getting good results',
        bullets: [
          'If a face still looks wavy after cleaning, use Region to work on the face separately. Keep detail preserves raised or recessed features that stand out from the fitted surface.',
          'Use Square on parts built from flat faces, or paint the area to square. On rounded shapes such as faces, skulls or cables it can cut ledges where faces happen to meet near 90°. Where a face is only a few triangles wide, the scan has too little to fit, and Square leaves the edge rounded or eases off along it.',
          'Restore edges before smoothing or flattening across them. Smoothing or flattening across an edge that has not been rebuilt can soften it further; rebuilt edges are held.',
          'On a plate with rivets, use a painted region with Flatten and Keep detail rather than the Flatten brush. The brush can flatten rivets, and clipping one can leave a step at its rim.',
          'A guide needs surface on both sides to work with. Lay it along the rounded edge itself or close beside it. A line laid along an edge that clearly curves follows the curve instead of cutting straight across it. If the tool says no edge was found, move the guide onto the rounding or change Width. A lip or rib rounded right over, with no flat top left, has no edge for the tool to find.',
          'Where three faces meet, in a pocket or at a box corner, guide the edges separately if a path through the corner leaves a mark there.',
          'Treat proposals as a starting point. Check them before accepting many at once. Where Detect proposes a guide on a smooth tube or across a scan dent, dismiss it.',
          'Small hardware such as clips, flanges, and buckle lips is often shorter than Minimum length. Lower it to pick those up, and expect more short guides to check.',
          'Detect finds plates, domes, and barrels it can see whole. Paint hoses, and any area Detect misses or splits, such as a surface crossed by straps or belts, by hand in sections.',
          'Apply a Sweep once over an area. Re-applying the same Sweep to the same area can shift the surface slightly each time. If Keep detail outlines irregularities you want Sweep to remove, turn it off and compare the preview.',
          'If a proposal or handle on the far side of the part or behind another part will not respond, turn the view so it faces you: only what is visible can be picked.',
          'A very large painted region can take a moment to preview after each change.',
          'After you accept an edge on a very large part, the cursor can briefly show busy while Refine prepares the surface for picking. Wait before starting a brush stroke, painting a region, or dragging a handle. Single clicks to place points or select proposals still work.',
        ],
      },
    ],
    related: [
      'workflows',
      'sculpt',
      'warp',
      'contact-paint',
      'parts',
      'inspection',
      'keyboard-shortcuts',
    ],
  },
  {
    id: 'flush-fit',
    title: 'Fit surfaces across seams',
    searchTitle: 'Align the surfaces on either side of a seam',
    description:
      'Paint across a raised seam and adjust the height and tilt of the moving part. Check the surface while keeping the mesh rigid.',
    group: 'Build & assemble',
    icon: 'layers',
    intro:
      'Paint flush is for surfaces that should continue smoothly from one part to the next, such as armor panels or a scan split into separate pieces. Paint across the seam to describe both sides. Kitbasher makes a small rigid correction to the moving part while keeping painted neighbors stationary.',
    image: {
      src: './images/flush-seams.svg',
      width: 1200,
      height: 480,
      alt: 'A moving surface is adjusted in height and tilt to continue across seams with stationary neighboring surfaces.',
      caption:
        'Flush fitting balances height and tilt at the seams without pulling patch centers together.',
    },
    sections: [
      {
        id: 'when-to-use',
        title: 'Choose flush fitting for surface continuity',
        paragraphs: [
          'Use this method when the outside faces should have matching height and outward direction, while the gap or sideways position should remain. It differs from mating contact surfaces, where corresponding regions are brought together.',
          'Begin near the intended pose. Flush fitting is a local adjustment limited to 30° from the starting orientation, with a small motion penalty that favors minimal corrections. If a part is far away or turned backward, place it roughly with transforms or alignment first.',
        ],
      },
      {
        id: 'paint-seam',
        title: 'Paint and apply a seam',
        tutorials: ['tutorial-flush'],
        steps: [
          'Select the moving part and press B to open Contact paint.',
          'Under Surface relationship, choose Paint flush · across seams.',
          'Drag from a small outer surface on the moving part, across the gap, and onto its stationary neighbor. The stroke paints both sides automatically.',
          'With the moving part chosen, strokes can also start on a neighbor. Repaint either side to extend the region, or use Alt / Erase and stroke undo to revise it.',
          'Inspect the cyan preview, height error, and tilt error.',
          'Choose Apply flush fit to commit one undoable edit.',
        ],
        paragraphs: [
          'In Full scene or Isolate both parts, a stroke can paint both sides without a separate target stage. In Active part only or Ghost other part, paint the moving side, choose Next: paint target, paint the target, then Finish pair. One complete seam is sufficient; add more seams when several connections should remain aligned together.',
        ],
      },
      {
        id: 'multiple-neighbors',
        title: 'Balance several seams in one fit',
        paragraphs: [
          'Choose Add seam for every additional connection the moving part should satisfy. Each seam can reference a different stationary neighbor. All painted regions participate in one translation and rotation, so a correction at one edge is balanced against the other painted edges.',
          'Paint every important interface explicitly. An unpainted connection without a joint or retained constraint is not automatically preserved by the fit. For a central panel surrounded by several parts, include seams around the panel rather than checking only its most visible edge.',
        ],
      },
      {
        id: 'read-residuals',
        title: 'Read the preview and remaining errors',
        paragraphs: [
          'The cyan ghost previews the solved placement without moving the original geometry. Per-seam height and tilt errors describe each connection. Overall height RMS and maximum tilt summarize how well all seams agree.',
          'Residuals above 0.05 mm or 1° are flagged rather than described as exact. Conflicting seams, curved patches, joints, fixed locks, and retained plane constraints can require a compromise. A remaining error is a reason to inspect the setup, not to assume the mesh has deformed to satisfy it.',
        ],
        note: {
          title: 'Paint locally flat regions',
          text: 'Small patches beside a seam give a meaningful fitted plane. A broad curved patch supplies only an approximate plane and can hide the surface detail you actually want to match.',
        },
      },
      {
        id: 'what-changes',
        title: 'Understand the limits of a flush fit',
        bullets: [
          'The moving part translates and rotates; its scale and mesh shape remain unchanged.',
          'Painted neighbors stay fixed. Connected descendants may follow the moving part.',
          'Existing joints, fixed part locks, and retained plane constraints remain authoritative.',
          'No clip can limit the achieved correction at another part’s surface.',
          'The operation does not weld surfaces, fill a gap, or create new geometry.',
        ],
      },
      {
        id: 'save-and-continue',
        title: 'Keep the placement and plan later edits',
        paragraphs: [
          'Apply flush fit saves the resulting transforms normally with the scene. Painted regions are temporary and reset when applying, canceling, or switching into or out of flush mode. Undo restores the previous placement.',
          'Use joints or retained plane constraints for relationships that must continue to govern later changes. After the fit, inspect the assembly from several angles and run interference inspection when physical clearance matters.',
        ],
      },
    ],
    related: ['tutorial-flush', 'contact-paint', 'planes', 'joints', 'no-clip'],
  },
  {
    id: 'pins',
    title: 'Pins and soft pins',
    description: 'Hold surface points in space or add elastic resistance with adjustable priority.',
    group: 'Build & assemble',
    icon: 'pin',
    intro:
      'Pins resist movement while you position a rigid part. Hard pins fix an exact point in world space; soft pins act like rubber bands of different strengths. The mesh keeps its shape.',
    image: {
      src: './images/pins.webp',
      width: 1440,
      height: 1000,
      alt: 'Kitbasher Pin tool with an isolated torso rotated around the orange P1 hard pin and the fixed-point controls visible.',
      caption:
        'A hard pin holds P1 in world space while the torso rotates around it. The Pins panel shows the fixed point and controls to reset or remove it.',
    },
    sections: [
      {
        id: 'place-pins',
        title: 'Place pins on a part',
        tutorials: ['tutorial-hard-pins'],
        steps: [
          'Select a visible, unlocked part and choose Pin in the toolbar.',
          'Choose Pin for a hard pin or Soft pin for elastic resistance.',
          'Click the selected part’s surface to place one or more pins, then choose Finish placing pins.',
          'Use Move, Rotate, Transform, or numeric adjustments. Pins stay active after leaving the Pin tool.',
        ],
        paragraphs: [
          'One hard pin allows rotation around its point. Two distinct hard pins leave rotation around their shared axis. Three noncollinear hard pins hold the complete pose. Existing joints, locks, and plane constraints still apply; conflicting hard pins block a placement.',
        ],
      },
      {
        id: 'soft-priority',
        title: 'Adjust soft-pin priority',
        tutorials: ['tutorial-soft-pins'],
        paragraphs: [
          'Select a soft pin in the viewport or Pins list. Set Priority using the slider or numeric field, from 0 (free) to 100 (strongest). Resistance rises exponentially across this range, so stronger pins give less while weaker pins stretch farther.',
          'Orange P markers show hard pins. Teal S markers show soft-pin resting points, with lines to their current surface attachments. The Pins panel reports the stretch in millimeters.',
          'The part stays where you release it. Resting points remain fixed, so later movements still feel their resistance. This is a positioning aid; it does not animate a spring returning to rest.',
        ],
        image: {
          src: './images/soft-pins.webp',
          width: 1440,
          height: 1000,
          alt: 'Two soft pins on the rotated torso: priority 85 has 0.03 mm of stretch, priority 15 has 8.86 mm, with the priority slider, numeric field, and teal stretch line visible.',
          caption:
            'In this example, S1 at priority 85 stretches only 0.03 mm, while S2 at priority 15 gives 8.86 mm. Select a pin to change its priority with the slider or numeric field.',
        },
      },
      {
        id: 'manage-pins',
        title: 'Reset, remove, and save',
        bullets: [
          'Reset resting points places all the selected part’s targets at their current attachments.',
          'Switching a stretched soft pin to hard locks its current attachment without moving the part.',
          'Remove an individual pin with its trash button. A soft pin at priority 0 exerts no resistance.',
          'Pin edits and movement support undo/redo. Pins survive scene save, recovery, reopen, and shared editing. Copies receive independent pins at the copied position.',
          'Reset Explode to zero and choose a visible, unlocked part before editing pins.',
        ],
      },
    ],
    related: [
      'tutorial-hard-pins',
      'tutorial-soft-pins',
      'transforms',
      'anchors',
      'joints',
      'planes',
    ],
  },
  {
    id: 'anchors',
    title: 'Rigid anchor fitting',
    searchTitle: 'Fit a scanned part with multiple anchors',
    description:
      'Set several target points on a joint and read the remaining gaps. Adjust an anchor to improve the fit while preserving the shape of the part.',
    group: 'Build & assemble',
    icon: 'crosshair',
    intro:
      'Anchors provide fine control over a rigid part without changing its shape. Place attachment points on the part, then move their world-space targets. Every target participates equally in one best fit, letting you refine a join while seeing exactly where incompatible targets leave a gap.',
    image: {
      src: './images/anchors.webp',
      alt: 'Kitbasher rigid anchor controls showing the moving part, anchor targets, and fit gaps.',
      caption:
        'Select an anchor target to adjust it; the part is fitted against all retained targets.',
    },
    sections: [
      {
        id: 'create-anchors',
        title: 'Place attachment points around the interface',
        steps: [
          'Select a visible, unlocked moving part and choose Anchors in the toolbar, or press K.',
          'Choose Add anchors on surface.',
          'Click three points around the part’s interface. Spread them apart to describe the placement well.',
          'Choose Finish adding anchors.',
          'Select a numbered target in the viewport or the Fit anchors list.',
        ],
        paragraphs: [
          'One or two anchors also work. Where the selected points do not fully determine an orientation, the current orientation is retained as far as possible. Three well-spread points usually make the intended adjustment easier to understand than several nearly coincident anchors.',
        ],
      },
      {
        id: 'move-target',
        title: 'Adjust a target with handles or coordinates',
        tutorials: ['tutorial-anchors'],
        paragraphs: [
          'Drag the selected target’s XYZ handle, or edit Anchor target X, Y, and Z in the inspector. Target numeric coordinates are always world millimeters, with 0.01 mm input steps. Handle axes follow the available World/Local setting. Turn on Steps for fixed increments.',
          'Hold Shift while dragging for ten times finer movement. Moving one target keeps the other targets fixed; Kitbasher then recomputes the part’s rigid translation and rotation to minimize their combined gaps. Each drag is one undo step.',
        ],
      },
      {
        id: 'attachment-vs-target',
        title: 'Distinguish a target from the achieved attachment',
        paragraphs: [
          'Numbered circles mark target positions. Surface dots mark the attachment points after the part has moved, and lines connect each attachment to its target. Per-anchor millimeter values show the remaining distance; Fit gap reports their RMS.',
          'A reachable adjustment can pivot around other targets. If the targets cannot all be satisfied by one rigid body, the part reaches a compromise and the residual lines remain. Kitbasher never stretches the mesh to conceal that disagreement.',
        ],
        image: {
          src: './images/rigid-fit.svg',
          width: 1200,
          height: 480,
          alt: 'Three target points and corresponding rigid-part attachment points, with lines showing residual gaps.',
          caption:
            'Targets remain fixed in world space; the achieved surface points reveal the residual fit.',
        },
      },
      {
        id: 'rebase',
        title: 'Use Hold current positions for another adjustment',
        paragraphs: [
          'Hold current positions sets every target to the part’s achieved attachment position. Use it when you are happy with the present pose and want a new adjustment to start from there, without carrying the old residual gaps forward.',
          'Other transform tools leave the world targets unchanged. After moving a part with Move or Rotate, return to Anchors and use Hold current positions when that new pose should become the baseline. Otherwise, the next anchor adjustment still tries to satisfy the earlier targets.',
        ],
      },
      {
        id: 'respect-relationships',
        title: 'Check joints, constraints, and collisions',
        paragraphs: [
          'Existing joints, locked parts, and retained plane constraints stay authoritative. No clip also influences anchor fits and target drags. If moving a target appears to have little effect, inspect the active connection, plane equations, and collision report before placing more targets.',
          'A residual can describe incompatible target geometry or a movement restriction. It is useful feedback about the setup. Compare per-anchor gaps and the visible join rather than treating a low overall RMS as proof that every interface is seated.',
        ],
      },
      {
        id: 'finish-and-save',
        title: 'Finish, remove, and preserve anchors',
        bullets: [
          'Press Esc to leave anchor editing while keeping anchors and adjustments.',
          'Remove an individual anchor with its remove button in the list.',
          'Anchor changes are undoable and anchors survive scene save, local recovery, and reopen.',
          'Reset Explode to zero before editing anchors. Hidden or locked moving parts cannot be edited.',
          'Use point alignment for known landmark pairs, contact paint for broad mating patches, and anchors for deliberate fine target adjustments.',
        ],
      },
    ],
    related: ['tutorial-anchors', 'transforms', 'alignment', 'planes', 'no-clip'],
  },
  {
    id: 'joints',
    preview: {
      src: '/joints-preview.png',
      alt: 'Scout with its original head and lowered arms beside the visor conversion with one arm raised.',
    },
    title: 'Joints & connected parts',
    searchTitle: 'Kitbash a miniature with a head swap and a new pose',
    description:
      'Try two heads on the same miniature, pose an arm around a shoulder joint and export the visible parts. Download the editable Scout conversion.',
    group: 'Build & assemble',
    icon: 'link',
    intro:
      'A joint keeps two points together while you turn a part. In this conversion, both heads have their own neck pivot. A hinge lets the right arm swing at the shoulder. You can switch between the builds without deleting either head.',
    practiceScene: './examples/scout-conversion.kitbash',
    image: {
      src: './images/scout-assembled.webp',
      preview640: './images/scout-assembled-640.webp',
      alt: 'Scout with a single blue lens, one antenna and both arms down.',
      width: 1320,
      height: 1320,
      comparison: {
        src: './images/scout-converted.webp',
        preview640: './images/scout-converted-640.webp',
        alt: 'The same robot with a twin-antenna visor head and its right arm raised.',
      },
      caption:
        'Two builds from one kit. The practice scene opens with the visor fitted and the original head hidden.',
    },
    sections: [
      {
        id: 'head-swap',
        reference: {
          guide: 'export',
          section: 'export-steps',
          label: 'Export just the visible parts',
        },
        title: 'Swap Scout’s head and change the pose',
        steps: [
          'Save your work before opening another scene. Download the practice scene above, choose File → Open scene in the workbench and open scout-conversion.kitbash.',
          'In Parts, hide Visor head and show Optics & head. Turn the figure around and check where the neck sits against the torso.',
          'Select Right arm. In the inspector change Rotation Z from 119° to 0° and press Enter. The arm swings down while the shoulder joint stays connected. Save this pose as a separate .kitbash file.',
          'Hide Optics & head, show Visor head and set the arm’s Rotation Z back to 119°. Select the visor and adjust Rotation Y to change where Scout looks.',
          'Check the pose from behind and run Interference on the parts around the join. Save the second build. For a print export choose Visible parts and check the count. All parts would include both heads.',
        ],
        note: {
          title: 'Try it with your own STLs',
          text: 'Import the two heads as separate parts. For each one, create a joint from the base of the neck to the same spot on the torso. Leave the axis along the neck free. For an arm, pick the shoulder pivot and leave just the hinge axis free.',
        },
      },
      {
        id: 'create-joint',
        title: 'Connect two parts',
        image: {
          src: './images/joints.webp',
          alt: 'Kitbasher joint creation inspector with moving and target anchors, Keep connected, and axis locks.',
          caption:
            'Pick both anchors, then choose connectivity and rotational freedom before creating the joint.',
        },
        steps: [
          'Select the moving part and choose Joint in the toolbar, or press J.',
          'Confirm the Moving part and the target part in the Joint anchors section.',
          'Pick the moving anchor on the child, then the matching anchor on the target parent.',
          'Choose Keep connected and the rotation axes to lock.',
          'Choose Create joint or press Enter.',
        ],
        paragraphs: [
          'A part can have one parent, and circular parent-child connections are prevented. Choose the target as the part that should drive the relationship. For example, an arm can be the child of a torso, and a hand can be the child of the arm.',
        ],
      },
      {
        id: 'rotation-freedom',
        title: 'Make a hinge or fixed attachment',
        tutorials: ['tutorial-joints'],
        paragraphs: [
          'Leave one rotation axis free for a hinge-like connection. Lock all three axes for a fixed joint. Locking a previously free axis captures the current pose, so position the part at the desired angle before locking it.',
          'Connected parts use joint axes for rotation controls, including numeric rotation. Rotation and scaling pivot around the joint anchor. A surface pivot can be useful for ordinary parts, but an active joint retains its connection anchor as the rotation pivot.',
        ],
      },
      {
        id: 'keep-connected',
        title: 'Choose whether the connection is active',
        table: {
          headers: ['Keep connected', 'Behavior'],
          rows: [
            [
              'On',
              'Anchors stay together. Rotation locks apply, and connected movement can carry other parts.',
            ],
            [
              'Off',
              'Parts move, rotate, and align independently while the stored anchors and lock settings are retained.',
            ],
            [
              'Turned back on',
              'The child is seated at its parent anchor in its current orientation.',
            ],
          ],
        },
        paragraphs: [
          'Change Keep connected when creating the joint or later in the child part’s Connections inspector. The toggle and transforms are undoable. A disconnected joint can preserve a useful connection definition while you perform independent placement.',
        ],
      },
      {
        id: 'assembly-motion',
        title: 'Predict which parts will follow',
        paragraphs: [
          'Moving a parent carries its active descendants. Translating a connected child can carry its connected assembly rather than pulling its anchor apart. A fixed connected part pins translation while free hinge rotation can remain available.',
          'Before moving a large connected model, inspect the connection structure and fixed locks. If you intend to adjust only one part independently, disconnect its relationship temporarily instead of trying to force a connected anchor away from its parent.',
        ],
      },
      {
        id: 'align-with-joints',
        title: 'Align a connected part',
        paragraphs: [
          'Alignment works while joints are active. It preserves connected anchors and rotation locks, holds the target stationary, and may move connected parts with the source. The displayed RMS describes the achieved fit, including these limits.',
          'A fixed anchor can make an exact requested fit impossible. Kitbasher labels that result constrained. Review which rotation axes remain free and whether the target can be reached with that freedom. Disconnecting is a deliberate change to the assembly relationship, not a requirement for every alignment.',
        ],
      },
      {
        id: 'collision-and-persistence',
        title: 'Check contact and save the editable assembly',
        paragraphs: [
          'Jointed parts may keep existing overlap around an anchor, as a ball must sit inside its socket, while No clip still stops the rest of the part at its parent. Creating a joint seats its anchors directly rather than applying the normal collision-placement check. Inspect the resulting join when clearance matters.',
          'Keep a .kitbash scene to preserve editable parts and their relationships. A geometry export is a separate delivery format; do not expect every exported model format to retain Kitbasher joint behavior.',
        ],
        note: {
          title: 'Use the right persistent relationship',
          text: 'Joints preserve point connections and rotational freedom. Retained plane constraints preserve planar offsets or angles. An anchor fit provides target-based placement without creating a parent-child joint.',
        },
      },
    ],
    related: [
      'tutorial-joints',
      'workflows',
      'transforms',
      'alignment',
      'sculpt',
      'inspection',
      'export',
    ],
  },
  {
    id: 'planes',
    title: 'Planes & persistent constraints',
    searchTitle: 'Keep mesh faces aligned as you move parts',
    description:
      'Choose a one-time placement or keep two planes mated, parallel, perpendicular or at a fixed angle through later edits.',
    group: 'Build & assemble',
    icon: 'grid',
    intro:
      'Use a world reference plane for a one-time placement against the scene, or paint planar regions to define a relationship between parts. Retained plane constraints keep compatible offsets and angles active as you continue moving and posing the assembly.',
    image: {
      src: './images/alignment-methods.svg',
      width: 1200,
      height: 480,
      alt: 'Point-to-plane and plane-to-plane diagrams showing a source point, target plane, and surface directions.',
      caption:
        'Planar relationships control distance, direction, or both, while leaving other movement free.',
    },
    sections: [
      {
        id: 'reference-plane',
        title: 'Use a world reference plane',
        image: referenceImages.referencePlane,
        paragraphs: [
          'Choose Align and a point or plane method. In Target part or plane, select a reference plane instead of another mesh. This provides a stable scene-level target when placing a base or organizing parts against a common orientation.',
          'The built-in planes are Ground · XZ, Front · XY, and Side · YZ. Their rows under Reference planes in the Parts panel let you toggle their visibility. They provide named world targets without adding an exported mesh.',
          'Point to plane moves a picked source point onto the target plane along its normal without changing rotation. Plane to plane also uses the moving face’s normal to orient the part. These picked alignments are one-time placement operations.',
        ],
      },
      {
        id: 'plane-methods',
        title: 'Choose a painted plane relationship',
        tutorials: [
          'tutorial-mate',
          'tutorial-parallel',
          'tutorial-perpendicular',
          'tutorial-angle',
        ],
        table: {
          headers: ['Relationship', 'What remains controlled'],
          rows: [
            [
              'Mate planes',
              'Normal direction and signed offset. Sliding within the plane and twisting around its normal remain free.',
            ],
            ['Parallel', 'Same or opposing normal directions, with position free.'],
            ['Perpendicular', 'A 90° angle between the plane normals, with position free.'],
            ['Angle', 'An explicit 0–180° angle between normals, with position free.'],
          ],
        },
        paragraphs: [
          'These relationships use planes fitted over the painted patches by triangle area, so a densely tessellated corner does not dominate just because it contains more triangles. Angle-only methods rotate around the painted moving patch rather than pulling patch centers together.',
        ],
      },
      {
        id: 'create-constraint',
        title: 'Create an active relationship',
        steps: [
          'Press B and choose the moving and target parts.',
          'Paint a matching pair of locally flat regions. One complete pair is sufficient for a plane relationship.',
          'Choose Mate planes, Parallel, Perpendicular, or Angle in Surface relationship.',
          'Set the Surface offset, normal direction, or Normal angle when that relationship exposes the option.',
          'Enable Keep constraint active.',
          'Choose Create plane constraints and review the achieved relationship.',
        ],
        paragraphs: [
          'Leave Keep constraint active off when you only want the current placement. Use a sufficiently wide, flat patch to define a stable plane. Extremely narrow or strongly curved patches may not define a unique plane and should be repainted.',
        ],
      },
      {
        id: 'edit-constraint',
        title: 'Manage relationships in the Constraints tab',
        image: {
          src: './images/tutorials/mate-5.webp',
          width: 1440,
          height: 1000,
          alt: 'Constraints tab with an active Mate planes relationship between Moving block and Target block, showing offset, face direction, and residual.',
          caption:
            'The Mate planes practice scene after creation: edit the relationship in the Constraints tab on the left and read its achieved residual.',
        },
        paragraphs: [
          'The Constraints tab lists the moving and target parts and provides a name, relationship selector, Active switch, and residual readout. Rename a relationship to describe its purpose, change its type, or adjust the offset or angle directly.',
          'Mate and Parallel relationships expose Face direction for same or opposing normals. Suppress a constraint to place its moving part freely, then enable it again when the relationship should apply. Removing a constraint deletes that relationship; suppressing keeps its definition.',
        ],
      },
      {
        id: 'degrees-of-freedom',
        title: 'Combine compatible constraints',
        paragraphs: [
          'Targets drive moving parts. Multiple compatible plane equations can reduce the remaining movement freedom: one mate can keep a part seated while another relationship controls its tilt. Joints and fixed part locks also apply.',
          'A relationship constrains only what it describes. A single mate does not prevent sliding sideways, and an angle relationship does not fix translation. If a part can still move in an unexpected direction, check whether that degree of freedom is intentionally left open.',
        ],
      },
      {
        id: 'resolve-conflicts',
        title: 'Resolve incompatible or circular relationships',
        paragraphs: [
          'A conflicting or circular relationship produces an error and retains the previous scene. Do not add more constraints to overcome an existing conflict. Review the target direction, offset sign, active joints, and locks, then suppress or edit the relationship that contradicts the intended pose.',
          'Residual readouts show the achieved normal angle and, for a mate, distance. Retained constraints remain authoritative during later transforms and fits. Creating a joint or editing a kept constraint seats parts directly, so run interference inspection afterward when contact quality matters.',
        ],
      },
    ],
    related: [
      'tutorial-mate',
      'tutorial-parallel',
      'tutorial-perpendicular',
      'tutorial-angle',
      'alignment',
      'contact-paint',
      'flush-fit',
      'joints',
    ],
  },
  {
    id: 'no-clip',
    title: 'Avoid clipping',
    searchTitle: 'Avoid overlaps when positioning miniature parts',
    description:
      'Slide one part along another, set an overlap tolerance and learn what the collision samples can miss. Check the final pose with Interference.',
    group: 'Build & assemble',
    icon: 'shield',
    intro:
      'No clip keeps parts from passing through other visible parts during placement. It is enabled by default and saved as a browser preference. Use it while assembling realistic interfaces, with a small allowed overlap when imperfect scans need to seat slightly inside one another.',
    image: {
      src: './images/transform.webp',
      alt: 'Kitbasher workbench with transform tools beside the viewport and No clip in the toolbar.',
      caption:
        'No clip works with direct movement and fitting; the allowed overlap sets the contact tolerance.',
    },
    sections: [
      {
        id: 'enable-and-tolerance',
        title: 'Set a useful contact tolerance',
        image: referenceImages.placementSettings,
        steps: [
          'Keep No clip enabled in the toolbar while assembling against neighboring surfaces.',
          'Set Allowed overlap beside the toggle in millimeters.',
          'Use 0 for hard contact, or a small allowance for rough scans and snug sockets.',
          'Make the adjustment and read any placement note describing an obstruction or remaining overlap.',
        ],
        paragraphs: [
          'Allowed overlap defaults to 0.1 mm and can be raised up to 5 mm. Parts may sink into each other by that amount and no farther. Increase it only as much as the interface needs; a larger allowance is not a repair for incorrect scale or a poorly chosen fit.',
        ],
      },
      {
        id: 'dragging',
        title: 'Drag along surfaces',
        paragraphs: [
          'Move, Rotate, Scale, and anchor-target drags slide along encountered surfaces rather than simply pushing into them. Turning or scaling a part against a neighbor can shift it clear. On dense scans the part may trail the pointer briefly while contact is resolved, then settle when released.',
          'The movement check follows the path, helping prevent a fast gesture from jumping through a thin part. Fine contact still depends on the sampled features and tolerance, so inspect small or unusually thin details after placement.',
        ],
      },
      {
        id: 'typed-and-fit',
        title: 'Understand typed values and fitted placement',
        paragraphs: [
          'Typed transforms and point, plane, 3+ point, contact, flush, plane-relationship, and anchor fits seek the nearest placement to the request that remains clear. The preview, residuals, and RMS describe that achieved placement.',
          'A placement note explains how far the result shifted and which parts obstructed it. If the result differs from your requested numeric value, inspect that note, the active constraints, and the overlap setting before repeating the same request.',
        ],
      },
      {
        id: 'visibility-and-existing-overlap',
        title: 'Know which parts block movement',
        bullets: [
          'Every visible part is solid for No clip, including fixed parts.',
          'Hide a part when you need to work through it, such as a pile of freshly imported pieces.',
          'Isolation changes the view and does not remove the rest of the assembly from collision handling.',
          'Existing overlap is not forced apart by a drag or typed move. You can pull a part out, but cannot push it deeper.',
          'An alignment or anchor fit is treated as a fresh placement and can clear existing overlap.',
        ],
      },
      {
        id: 'joints-and-preparation',
        title: 'Account for joints and dense-mesh preparation',
        paragraphs: [
          'Jointed parts may retain overlap around their anchor so a socket or ball can still pose. The rest of the part stops against its parent. Joints, fixed locks, and retained plane constraints remain authoritative; when they require overlap, the result reports it.',
          'Creating a joint or editing a retained constraint seats parts directly without the ordinary collision check. Large meshes join precise contact handling once their surface indexes are prepared. While a nearby dense mesh is still preparing, a move can be held at its current position; movement in open space remains available. Retry the held move after preparation finishes.',
        ],
      },
      {
        id: 'limitations',
        reference: {
          guide: 'inspection',
          section: 'run-a-check',
          label: 'Check for gaps and overlaps in the final pose',
        },
        title: 'Inspect the final fit',
        paragraphs: [
          'Contact checks use approximately 3,000 evenly spread original-surface samples per part, plus coarse-mesh edges. During a dense drag a smaller set of roughly 256 samples reduces the work, and releasing checks the placement with the full set. Features much finer than the sample spacing or thinner than twice the allowed overlap can evade detection.',
          'Open scans block from both sides except very near an open rim. No clip is a placement aid, not a final geometry guarantee. Use interference inspection to assess exact solid overlap volume where closed, consistently wound geometry supports it, and examine the actual joins from several angles.',
        ],
      },
    ],
    related: ['transforms', 'alignment', 'anchors', 'joints'],
  },
  {
    id: 'measurement',
    title: 'Measure & read point markers',
    searchTitle: 'Measure distances on an STL model',
    description:
      'Pick two surface points to check a dimension in millimeters. Learn when to use Interference to find the closest points between parts.',
    group: 'Inspect & finish',
    icon: 'ruler',
    intro:
      'The Measure tool reads the straight-line distance between two picked mesh-surface points in millimeters. Use it to inspect a gap, compare recognizable landmarks, or check the scale of an imported part. Shared marker preferences keep picked points and fitting targets legible as you zoom.',
    image: {
      src: './images/measurement.webp',
      alt: 'Kitbasher Measure tool with two picked surface points and their distance shown in millimeters.',
      caption:
        'The Measure tool reports the distance between two picked surface points in millimeters.',
    },
    sections: [
      {
        id: 'take-measurement',
        title: 'Measure between two surface points',
        steps: [
          'Choose the Measure distance tool in the toolbar, or press D.',
          'Click the first surface point on a mesh.',
          'Click the second surface point. The viewport prompt shows the distance in millimeters to three decimal places.',
          'Click again to begin another measurement. Press Esc when you want to leave the tool.',
        ],
        paragraphs: [
          'The points can be on the same part or on different parts. Frame and orient the relevant region before clicking so each pick lands on the intended surface rather than a closer object in front of it.',
        ],
      },
      {
        id: 'what-distance-means',
        reference: {
          guide: 'inspection',
          section: 'read-the-overlays',
          label: 'Read the closest-point markers',
        },
        title: 'Know what the value represents',
        paragraphs: [
          'The result is the direct spatial distance between the two picked points. It is not a path length over the surface, a wall-thickness analysis, or an automatic minimum clearance between entire parts.',
          'For a deliberate landmark-to-landmark comparison, pick the same identifiable features each time. To inspect the nearest region between two parts, use interference inspection and its Closest-point markers. Contact RMS and anchor gaps describe fitting residuals and should be read in that fitting context.',
        ],
      },
      {
        id: 'accurate-picks',
        title: 'Expose the point you want to inspect',
        paragraphs: [
          'Orbit to see the surface clearly, and use framing or orthographic views when they make the geometry easier to read. Temporary isolation removes visual clutter without changing saved visibility. With Nearby surfaces, the surrounding contact region remains pickable where it is actually drawn.',
          'Exploded view separates the parts visually. Reset it before measuring an assembled join. On dense scans, wait for background surface preparation to finish before relying on viewport picking; display proxies do not replace the authoritative original geometry used for surface tools.',
        ],
      },
      {
        id: 'marker-size',
        title: 'Adjust point and label size',
        paragraphs: [
          'Open Preferences and find Point markers. Point size and Label size are measured in screen pixels, so markers keep a consistent visible size at any zoom.',
          'These preferences apply to anchors, pivots, picked surface points, measurements, joints, and painted patches. Increase marker size when precise points are difficult to see, or reduce it when nearby markers obscure a small interface.',
        ],
      },
      {
        id: 'callouts',
        title: 'Use compact callouts',
        image: referenceImages.markerPreferences,
        steps: [
          'In Point markers, change Labels from Beside point to Callout.',
          'Use Label spacing to set a short gap between each point and its label.',
          'Orbit and zoom: labels follow their points, keeping their local position unless a nearby label or viewport edge needs room.',
          'Review the preference panel’s marker preview, then inspect the actual interface at your working zoom.',
        ],
        paragraphs: [
          'Callouts use compact dark badges with light text, a subtle edge, and a short thin connector to the point. Crowded labels adjust locally rather than moving to the edge of the model. Selected pins and anchors have a subtle colored edge, and labels stay readable while navigating. These display preferences do not create additional constraints or change the measured geometry.',
        ],
      },
      {
        id: 'interpret-fit-markers',
        title: 'Read the other fitting markers',
        bullets: [
          'Alignment pairs identify source and target picks, making it possible to review or remove a mistaken correspondence.',
          'Anchor target circles and attachment dots are separate positions. Their connecting lines show the remaining rigid-fit gap.',
          'A custom pivot marker identifies the selected part’s rotation, scale, and orbit point; an active joint keeps its own anchor behavior.',
          'Painted patch markers identify the numbered fitting regions. Check both members of a pair when a fit behaves unexpectedly.',
        ],
        note: {
          title: 'Visible precision and geometric certainty differ',
          text: 'A result displayed to 0.001 mm does not mean a rough scan or a hand-picked landmark is accurate to that amount. Judge the source geometry, pick location, and remaining residuals together.',
        },
      },
    ],
    related: ['alignment', 'anchors', 'transforms', 'no-clip'],
  },
];
