// Coming back to an app left open: a rider who travelled while it was away (Taipei in the morning, Taichung after the train) finds the
// map on them once, as at a cold launch. A map nobody has touched since the app opened goes to them after any absence, as soon as the
// sheet does. Everyone else keeps the map they left. Pure; times are epoch ms.
import { distM } from './geo';
import { LAUNCH_FRESH_MS, LAUNCH_GOOD_ACCURACY_M } from './launch';
import type { LatLon } from './nearby';

/** Away for less than this, the map is still the one in use (checking a message on the train). */
export const RETURN_AWAY_MS = 30 * 60_000;
/** The rider is this far (m) from where they were when they left, and from the middle of the map. */
export const RETURN_FAR_M = 5000;
/** A map nobody has touched: this far from its middle, as the sheet ranks again (zero-state HOME_RERANK_M; not imported: sharing it grows the launch). */
export const RETURN_NEAR_M = 75;
/** How long after the return a fix may still move the map: later, someone may be reading it. */
export const RETURN_WAIT_MS = 20_000;

/** When the app went to the background, and the device's position then (null: none, or only a saved one). */
export interface Leave {
  at: number;
  fix: LatLon | null;
}
export interface ReturnFix extends LatLon {
  accuracy: number | null;
  takenAt: number;
  saved: boolean;
}

/** Whether coming back at `now` is worth waiting for a fix: away long enough, from a known position. */
export const awayLong = (left: Leave | null, now: number): left is Leave & { fix: LatLon } =>
  !!left?.fix && now - left.at >= RETURN_AWAY_MS;

/** `wait`: not a fix to decide on. `stay`: the rider did not travel. `move`: they did. */
export function returnStep(from: LatLon, returnedAt: number, f: ReturnFix, farM = RETURN_FAR_M): 'wait' | 'stay' | 'move' {
  if (f.saved || f.takenAt < returnedAt - LAUNCH_FRESH_MS || (f.accuracy !== null && f.accuracy > LAUNCH_GOOD_ACCURACY_M)) return 'wait';
  return distM(from.lat, from.lon, f.lat, f.lon) >= farM ? 'move' : 'stay';
}
