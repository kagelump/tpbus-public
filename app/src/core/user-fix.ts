import { FRESHNESS } from './freshness';

/** Freshness and accuracy for using a device fix as a geographic origin. */
export const USER_FIX_MAX_AGE_MS = FRESHNESS.originFixMs;
/** The journey planner still plans from a fix this old, saying when it was taken (features/plan, trip setup design 2.1). */
export const LAST_FIX_MAX_MS = 30 * 60_000;
export const USER_FIX_MAX_ACCURACY_M = 120; // a coarser fix could put the user on the wrong block
export interface UserFix {
  lat: number;
  lon: number;
  accuracy: number | null;
  at: number;
}
/** Compass heading (degrees clockwise from north, 0–360) of the straight line from A to B. */
export function headingDeg(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dE = (bLon - aLon) * Math.cos((((aLat + bLat) / 2) * Math.PI) / 180),
    dN = bLat - aLat;
  return ((Math.atan2(dE, dN) * 180) / Math.PI + 360) % 360;
}
export const userFixUsable = (fix: UserFix | null | undefined, now: number): fix is UserFix =>
  !!fix &&
  Number.isFinite(fix.lat) &&
  Number.isFinite(fix.lon) &&
  now - fix.at <= USER_FIX_MAX_AGE_MS &&
  now >= fix.at - 1000 &&
  (fix.accuracy === null || (Number.isFinite(fix.accuracy) && fix.accuracy <= USER_FIX_MAX_ACCURACY_M));
