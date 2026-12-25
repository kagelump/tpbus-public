// The get-off reminder's planning, pure (refactor step 5.1, from ui/ride-reminder.ts's preflight, bell and start): which evidence a stop
// needs, what the bell would start with that evidence (a tracked snapshot, a draft the rider confirms, a service choice, or the reason it
// can't), and the session the native runtime is asked to start. No DOM, no network, no clock: the caller fetches the evidence
// (services/ride-service-orders, the road shapes) and passes the time and the ids.
import { inferredBoarding } from './journey';
import type { EncodedPattern } from './geometry/roadshapes';
import type { Lang } from './i18n';
import {
  buildAdaptiveRideSnapshot,
  buildRideRoadSnapshot,
  needsRideServiceOrder,
  rideSnapshotForDestination,
  rideSnapshotIndex,
  ridePastWay,
  rideStartsDirectly,
  validRideDestination,
  validRideDisplayedDestination,
  type RideDestinationResult,
  type RideReason,
  type RideRouteSnapshot,
  type RideServiceChoice,
  type RideServiceResult,
  type RideSessionConfig,
} from './ride-reminder';
import type { RouteDetail } from './route-detail';
import type { Direction } from './types';

/** What the native runtime said it can do (`getCapabilities`). */
export interface ReminderCaps {
  stopSequence: boolean;
  /** It can follow a road shape that is a straight line between some stops. Absent: an older app. */
  roadGaps?: boolean;
  proximity: boolean;
}

/** The evidence a plan is made from: the official service orders' verdict and the road shapes, when either was needed. */
export interface ReminderEvidence {
  verdict?: RideServiceResult;
  patterns?: Record<string, EncodedPattern>;
}

/** The route-shape key of a displayed direction. */
export const reminderPatternKey = (detail: RouteDetail, direction: Direction) => `${detail.routeId}:${direction}`;

/**
 * The evidence a preflight must fetch: the official service orders (a route with several services, unless the direction repeats a
 * sequence number), and its source's road shapes (a city's, or the coaches') when nobody handed in this direction's pattern: a started trip
 * never does, and a route view opens before its road is in. A simulated bridge needs none.
 */
export function reminderNeeds(
  detail: RouteDetail,
  direction: Direction,
  patterns: Record<string, EncodedPattern> | undefined,
  simulated: boolean,
): { orders: boolean; road?: string } {
  const orders = !simulated && needsRideServiceOrder(detail) && !detail.directions[direction].duplicateSeq;
  const road = !simulated && !patterns?.[reminderPatternKey(detail, direction)];
  return { orders, ...(road ? { road: detail.routeId.split(':')[0]! } : {}) };
}

export interface ReminderPlan {
  result: RideDestinationResult;
  verdict?: RideServiceResult;
  /** The route-tracked snapshot's reason when there is none (for the debug log). */
  tracking: RideReason | 'available';
  /** How the journey window resolved, when one was asked for (for the debug log). */
  journey?: string;
}

/** What the bell would start for displayed `occurrence`, from the evidence. */
export function planReminder(
  detail: RouteDetail,
  direction: Direction,
  occurrence: number,
  evidence: ReminderEvidence,
  caps: ReminderCaps,
  language: Lang,
): ReminderPlan {
  const { verdict, patterns } = evidence;
  const tracking = buildAdaptiveRideSnapshot(detail, direction, patterns, language, {
    stopSequence: caps.stopSequence,
    roadGaps: caps.roadGaps,
    verdict,
  });
  // The full displayed road: journey windows slice it and the location alert checks earlier passes against it.
  const road =
    'reason' in tracking || !validRideDestination(tracking.snapshot, occurrence)
      ? buildRideRoadSnapshot(detail, direction, patterns, language)
      : undefined;
  const gapped = road && 'reason' in road && caps.roadGaps ? buildRideRoadSnapshot(detail, direction, patterns, language, true) : undefined;
  let journey: string | undefined;
  const result = rideSnapshotForDestination(detail, direction, occurrence, tracking, {
    verdict,
    proximity: caps.proximity,
    displayedRoad: road && 'snapshot' in road ? road.snapshot : undefined,
    gappedRoad: gapped && 'snapshot' in gapped ? gapped.snapshot : undefined,
    stopSequence: caps.stopSequence,
    language,
    onJourney: resolved => (journey = resolved.kind === 'blocked' ? `blocked:${resolved.detail}` : resolved.kind),
  });
  return { result, verdict, tracking: 'reason' in tracking ? tracking.reason : 'available', ...(journey ? { journey } : {}) };
}

/** What the rider must see or decide under the stop before the alert can start. */
export interface ReminderProblem {
  reason?: RideReason;
  /** A snapshot that can start once the rider confirms (a location alert, or stop order from older official data). */
  draft?: RideRouteSnapshot;
  /** Services to choose from before a draft exists. */
  selection?: { choices: RideServiceChoice[]; skipped: string[]; untracked: string[]; chosen?: string };
}

/** A plan's outcome: start at once with a route-tracked snapshot, or show a problem (never an empty one). */
export function reminderOutcome(
  plan: Pick<ReminderPlan, 'result' | 'verdict'>,
  occurrence: number,
): { start: RideRouteSnapshot } | { problem: ReminderProblem } {
  const result = plan.result;
  if (rideStartsDirectly(result, occurrence, false, plan.verdict)) return { start: result.snapshot };
  // Typed afresh: the guard's false branch narrows `result` past what the checks below need.
  const outcome: RideDestinationResult = plan.result;
  const problem: ReminderProblem = {
    reason: 'reason' in outcome ? outcome.reason : undefined,
    draft: 'snapshot' in outcome && validRideDisplayedDestination(outcome.snapshot, occurrence) ? outcome.snapshot : undefined,
    selection: 'select' in outcome ? { choices: outcome.select, skipped: outcome.skipped, untracked: outcome.untracked } : undefined,
  };
  if (!problem.reason && !problem.draft && !problem.selection) problem.reason = 'invalid-destination';
  return { problem };
}

/** How long a reminder session runs before the native runtime expires it. */
export const REMINDER_SESSION_MS = 3 * 60 * 60_000;

/**
 * The session the native runtime is asked to start for `route` at displayed `occurrence` (`index` overrides its snapshot index: a chosen
 * service window). The boarding stop is the rider's clue: standing at the stop the route was opened from (`context`) means the ride
 * starts there.
 */
export function reminderSessionConfig(o: {
  route: RideRouteSnapshot;
  occurrence: number;
  index?: number;
  /** The route view and the stop it was opened from, for the boarding clue. */
  detail?: RouteDetail;
  direction?: Direction;
  context?: number | null;
  /** Which stops all of the route's services share, when that was read. */
  verdict?: RideServiceResult;
  riderFix: { lat: number; lon: number; at: number; accuracy?: number | null } | null;
  now: number;
  sessionId: string;
  language: Lang;
  replaceSessionId?: string;
  alertVia?: 'notification';
  trace?: boolean;
}): RideSessionConfig {
  const { route, context } = o;
  const destination = o.index ?? rideSnapshotIndex(route, o.occurrence);
  const contextStop =
    context == null || !o.detail || o.direction === undefined
      ? undefined
      : o.detail.directions[o.direction].stops.find(s => s.occurrence === context);
  const boardingShown = inferredBoarding(
    contextStop?.location ? { occurrence: context!, lat: contextStop.location.lat, lon: contextStop.location.lon } : null,
    o.occurrence,
    o.riderFix,
    o.now,
  );
  const boarding = boardingShown === undefined || route.mode === 'proximity' ? undefined : rideSnapshotIndex(route, boardingShown);
  const way =
    o.detail && o.direction !== undefined
      ? ridePastWay(o.detail, o.direction, o.occurrence, o.verdict, route.journey?.firstOccurrence)
      : route.way; // an Undo: the same ride again
  return {
    sessionId: o.sessionId,
    route: way ? { ...route, way } : route,
    destinationOccurrence: destination,
    expiresAtMs: o.now + REMINDER_SESSION_MS,
    language: o.language,
    ...(boarding !== undefined && boarding >= 0 && validRideDestination(route, destination, boarding)
      ? { boardingOccurrence: boarding }
      : {}),
    ...(o.replaceSessionId ? { replaceSessionId: o.replaceSessionId } : {}),
    ...(o.alertVia ? { alertVia: o.alertVia } : {}),
    ...(o.trace ? { trace: true as const } : {}),
  };
}
