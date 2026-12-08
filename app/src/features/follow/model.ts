// Suspending the follow view (step 2.4, decision 2026-12-07). Leaving the route screen for a stop, a search result or anything else that
// is not an end of the ride suspends it: the ride is torn down as before, and an in-memory memo of it is kept. Back to the same route and
// direction arms it once the route has mounted; it resumes only if the route view's next bus to the selected stop is still the bus that
// was followed. That is decided within RESUME_WAIT_MS of the mount: no answer by then, a touch, a wheel or a key first, another route
// mount or an end of the ride drops the memo. A resume the ride cannot start yet (no catalog or route detail) stays armed, and a later
// highlight decides again within the same window. Pure.
import type { Detent } from '../../core/navigation';
import type { VehicleKey } from '../../core/prediction/types';
import type { StickyAxes } from '../../presentation/camera-director';

/** How long after Back an armed memo may wait for the route view to name its next bus (the predictor still holds the buses: about a frame). */
export const RESUME_WAIT_MS = 4000;

/**
 * What a suspended follow view resumes with: the bus, the sheet's detent from before following, and a snapshot of the camera director's
 * sticky axes (the zoom the rider gave the ride), which the resume gives back (`CameraDirector.restoreSticky`).
 */
export interface FollowMemo {
  routeId: string;
  direction: 0 | 1;
  vehicle: VehicleKey;
  sticky: StickyAxes;
  detent: Detent;
}
/** `held`: kept while away from the route. `armed`: back on its route, waiting (until `until`) for the route view's next bus. */
export type FollowSuspend = { kind: 'none' } | { kind: 'held'; memo: FollowMemo } | { kind: 'armed'; memo: FollowMemo; until: number };
export const NO_SUSPEND: FollowSuspend = { kind: 'none' };

export function suspendFollow(r: Omit<FollowMemo, 'sticky'>, sticky: StickyAxes): FollowSuspend {
  const { routeId, direction, vehicle, detent } = r;
  return { kind: 'held', memo: { routeId, direction, vehicle, sticky: { ...sticky }, detent } };
}

/** The route screen mounted: only Back to the same route and direction arms the memo; any other mount drops it. */
export function suspendOnRouteMount(
  s: FollowSuspend,
  mount: { reason: 'navigate' | 'back' | 'close' | 'refresh' | 'direction'; routeId: string; direction: 0 | 1 },
  now: number,
): FollowSuspend {
  if (s.kind !== 'held') return NO_SUSPEND;
  const same = mount.routeId === s.memo.routeId && mount.direction === s.memo.direction;
  return mount.reason === 'back' && same ? { kind: 'armed', memo: s.memo, until: now + RESUME_WAIT_MS } : NO_SUSPEND;
}

/** The armed route view's highlight decides once it knows: when it names a next bus to the selected stop, or the followed bus is drawn
 *  again with none named (it is not the next bus). It resumes only on the same bus; until then it waits, and past `until` it drops. */
export function resumeVerdict(
  s: FollowSuspend,
  at: { next: VehicleKey | undefined; drawn: boolean; now: number },
): { resume: FollowMemo | null; state: FollowSuspend } {
  if (s.kind !== 'armed') return { resume: null, state: s };
  if (at.now > s.until) return { resume: null, state: NO_SUSPEND };
  if (at.next === undefined && !at.drawn) return { resume: null, state: s };
  return { resume: at.next === s.memo.vehicle ? s.memo : null, state: NO_SUSPEND };
}

/** A touch, wheel or key while armed: the rider has started using the route view, so it is not taken away from them. Held memos wait. */
export function suspendOnInput(s: FollowSuspend): FollowSuspend {
  return s.kind === 'armed' ? NO_SUSPEND : s;
}

/** For diagnostics (`__tpbus.diagnostics.followSuspended()`): what a suspended view would resume, without the vehicle id. */
export function suspendSummary(s: FollowSuspend) {
  return s.kind === 'none' ? null : { state: s.kind, routeId: s.memo.routeId, direction: s.memo.direction };
}
