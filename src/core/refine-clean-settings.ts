/** Shared by the session and panel without loading the worker's geometry code. */
export interface CleanSettings {
  /** How much noise and small unevenness to remove, 0 to 1. */
  smooth: number;
  /** How crisp edges and corners become, 0 to 1. */
  sharpen: number;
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
  smooth: 0.5,
  sharpen: 0.7,
  depth: 0,
  square: 0,
  repairFolds: false,
  size: null,
};
export const maxCleanDepth = 3;
export const autoCleanSize = (step: number) => 8 * step;
export const minCleanSize = 0.05;
export const maxCleanSize = 5;
