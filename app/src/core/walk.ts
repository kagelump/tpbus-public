// A quick walking-time estimate for search results: straight-line metres to the stop, stretched for the street grid, at an unhurried
// pace. It is an estimate, not a walking route (no streets, crossings or stairs), so the UI always shows it as approximate (約 / ~) and
// says so. Pure: no DOM, no map. Real walking routes over the OSM pedestrian graph are in core/walking/ (#362, #40), whose
// straightWalks() provider is this estimate behind the same contract.

/** An unhurried adult pace: 4.5 km/h. */
export const WALK_M_PER_MIN = 75;
/** Streets are rarely straight to a stop: a grid walk is about 1.3 times the straight line. */
export const WALK_DETOUR = 1.3;
/** Results farther than this many minutes on foot show no walking time. */
export const WALK_MAX_MIN = 20;
/** The straight-line reach of WALK_MAX_MIN (about 1.15 km): no stop farther than this needs measuring. */
export const WALK_MAX_STRAIGHT_M = Math.floor((WALK_MAX_MIN * WALK_M_PER_MIN) / WALK_DETOUR);

/** Whole minutes on foot for a straight-line distance (at least 1), or null beyond WALK_MAX_MIN or for an unknown distance. */
export function walkMinutes(straightM: number | null | undefined): number | null {
  if (straightM === null || straightM === undefined || !Number.isFinite(straightM) || straightM < 0) return null;
  const min = Math.max(1, Math.round((straightM * WALK_DETOUR) / WALK_M_PER_MIN));
  return min > WALK_MAX_MIN ? null : min;
}
