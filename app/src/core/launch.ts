// Launch centring on progressively better fixes. A cached or coarse fix arrives first and is worth showing at once; the map then
// follows the refinement until a fix good enough to decide on arrives. A first fix from another city (the position saved there, a cached one)
// never keeps the map there. Pure; times are epoch ms.
import { distM } from './geo';
import type { LatLon } from './nearby';

/**
 * A fix this accurate (m) and this recent (ms) settles the launch view: the map centres on it, and nothing moves after it. Recent means
 * measured about now: a position saved or cached before the app opened may be another city's.
 */
export const LAUNCH_GOOD_ACCURACY_M = 150;
export const LAUNCH_FRESH_MS = 10_000;
/** After the first provisional move, how long later fixes may still move the map. */
export const LAUNCH_REFINE_MS = 20_000;
/** A fix this far from where the map was put (and twice its own accuracy) moves it however late: what it shows is not where you are. */
export const LAUNCH_FAR_M = 2000;
/** A provisional fix closer than this to where the map was already put does not move it again. */
export const LAUNCH_RECENTER_M = 50;

/** `takenAt` = when the device measured the position (a cached fix is older than its delivery); absent = now. */
export interface LaunchFix extends LatLon {
  accuracy: number | null;
  takenAt?: number;
  /** The last launch's position, kept on the device: shown, never settled on. */
  saved?: boolean;
}
export interface LaunchState {
  centred: LatLon | null;
  deadline: number | null;
}
export const LAUNCH_START: LaunchState = { centred: null, deadline: null };
/** `settle`: decide the launch view from this fix. `preview`: centre on it and stay open. `wait`: nothing to do. `expire`: too late to move the map. */
export type LaunchStep = { kind: 'settle' } | { kind: 'preview'; state: LaunchState } | { kind: 'wait' } | { kind: 'expire' };

export function launchStep(state: LaunchState, fix: LaunchFix, now: number): LaunchStep {
  const fresh = !fix.saved && now - (fix.takenAt ?? now) <= LAUNCH_FRESH_MS;
  const moved = state.centred ? distM(state.centred.lat, state.centred.lon, fix.lat, fix.lon) : Infinity;
  const late = state.deadline !== null && now > state.deadline;
  if (late && moved < Math.max(LAUNCH_FAR_M, 2 * (fix.accuracy ?? 0))) return { kind: fresh ? 'expire' : 'wait' };
  if (fresh && (fix.accuracy === null || fix.accuracy <= LAUNCH_GOOD_ACCURACY_M)) return { kind: 'settle' };
  if (moved < LAUNCH_RECENTER_M) return { kind: 'wait' };
  const deadline = late ? null : state.deadline;
  return { kind: 'preview', state: { centred: { lat: fix.lat, lon: fix.lon }, deadline: deadline ?? now + LAUNCH_REFINE_MS } };
}
