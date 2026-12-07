// Launch centring on progressively better fixes. A cached or coarse fix arrives first and is worth showing at once; the map then
// follows the refinement until a fix good enough to decide on arrives. Pure; times are epoch ms.
import { distM } from './geo';
import type { LatLon } from './nearby';

/** A fix this accurate (m) and this recent (ms) settles the launch view: the map centres on it, and nothing moves after it. */
export const LAUNCH_GOOD_ACCURACY_M = 150;
export const LAUNCH_FRESH_MS = 60_000;
/** After the first provisional move, how long later fixes may still move the map. */
export const LAUNCH_REFINE_MS = 20_000;
/** A provisional fix closer than this to where the map was already put does not move it again. */
export const LAUNCH_RECENTER_M = 50;

/** `takenAt` = when the device measured the position (a cached fix is older than its delivery); absent = now. */
export interface LaunchFix extends LatLon {
  accuracy: number | null;
  takenAt?: number;
}
export interface LaunchState {
  centred: LatLon | null;
  deadline: number | null;
}
export const LAUNCH_START: LaunchState = { centred: null, deadline: null };
/** `settle`: decide the launch view from this fix. `preview`: centre on it and stay open. `wait`: nothing to do. `expire`: too late to move the map. */
export type LaunchStep = { kind: 'settle' } | { kind: 'preview'; state: LaunchState } | { kind: 'wait' } | { kind: 'expire' };

export function launchStep(state: LaunchState, fix: LaunchFix, now: number): LaunchStep {
  if (state.deadline !== null && now > state.deadline) return { kind: 'expire' };
  const good = (fix.accuracy === null || fix.accuracy <= LAUNCH_GOOD_ACCURACY_M) && now - (fix.takenAt ?? now) <= LAUNCH_FRESH_MS;
  if (good) return { kind: 'settle' };
  if (state.centred && distM(state.centred.lat, state.centred.lon, fix.lat, fix.lon) < LAUNCH_RECENTER_M) return { kind: 'wait' };
  return { kind: 'preview', state: { centred: { lat: fix.lat, lon: fix.lon }, deadline: state.deadline ?? now + LAUNCH_REFINE_MS } };
}
