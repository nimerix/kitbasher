/** Controls for recovering fitted profiles from the scan, independent of the filter sliders. */
export interface ReconstructionSettings {
  /** Fraction of the proposed displacement, 0 to 1. */
  strength: number;
  /** Independent strength beyond a painted selection. Zero keeps the rest fixed. */
  outside: number;
  /** Distance in mm from the edge of excluded paint to full reconstruction. */
  feather: number;
  /** Restore fine relief away from recovered curves, 0 to 1. */
  detail: number;
  /** Continue matching profiles through breaks and across planar rims. */
  bridge: boolean;
  /** Replace a painted seam using only samples beyond the stroke. */
  heal: boolean;
  /** Add intermediate samples on fitted ribs in a whole-part preview. */
  subdivide: boolean;
}

export const reconstructionDefaults: ReconstructionSettings = {
  strength: 1,
  outside: 0,
  feather: 0.5,
  detail: 1,
  bridge: true,
  heal: false,
  subdivide: false,
};

/** One-based indices in Refine's surface palette. Zero leaves the scan visible.
 * Outer layers take precedence over their inner edge on mixed faces. */
export const fitTint = {
  socket: 1,
  relief: 2,
  slot: 3,
  ball: 4,
  rim: 5,
  bevel: 6,
  cylinder: 7,
  seam: 8,
} as const;

/** Shared by the session and panel without loading the worker's geometry code. */
export interface CleanSettings {
  /** Omitted for the original smoothing and sharpening filters. */
  reconstruction?: ReconstructionSettings;
  /** How much noise and small unevenness to remove, 0 to 1. */
  smooth: number;
  /** How crisp edges and corners become, 0 to 1. */
  sharpen: number;
  /** How far to smooth the faces after aligning sharp edges, 0 to 1. */
  polish?: number;
  /** Extra relief, 0 to maxCleanDepth. A value of 1 doubles it. */
  depth: number;
  /** How far rounded edges between faces at about 90 degrees move to a sharp corner, 0 to 1. */
  square: number;
  /** Untangle small, confirmed local self-intersections after shaping. */
  repairFolds?: boolean;
  /** Width of detail in mm for Sharpen, Depth and Square. Null uses the scan spacing. */
  size: number | null;
}

export const cleanDefaults: CleanSettings = {
  reconstruction: undefined,
  smooth: 0.5,
  sharpen: 0.7,
  polish: 0,
  depth: 0,
  square: 0,
  repairFolds: false,
  size: null,
};
export const hardSurfaceDefaults: CleanSettings = {
  ...cleanDefaults,
  smooth: 0.6,
  sharpen: 0.9,
  polish: 1,
  repairFolds: true,
};
export const maxCleanDepth = 3;
export const autoCleanSize = (step: number) => 8 * step;
export const minCleanSize = 0.05;
export const maxCleanSize = 5;
