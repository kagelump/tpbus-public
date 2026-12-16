// Exhaustive mappings from each owner's own state and failure unions onto the measurement vocabulary (analytics/catalog.ts,
// observability/index.ts). Every table is a `Record` over the source union, so a new state, reason or failure that nobody maps is a
// type error, not a silent blind spot. A value is `null` only where the source value is not an end or a failure (an active state, a
// healthy load). Owners call these when they add their hooks; nothing here is wired into the app.
//
// Owners whose unions are not in code yet (the follow view, the candidate service, feed and OTA failure classes)
// get their tables with the extraction that creates them; the mapping they must follow is in docs/architecture.
import type { HomeLoadStatus } from '../core/home-store';
import type { JourneyEnd } from '../core/journey-controller';
import type { RideBridgeRejection, RideReason, RideState } from '../core/ride-reminder';
import type { SceneRejectionReason } from '../renderer-api';
import type { AnalyticsEvent } from '../analytics';
import type { ErrorCause } from '../observability';

type ReminderEnd = Exclude<Extract<AnalyticsEvent, { name: 'reminder_ride' }>['properties']['outcome'], 'cancelled'>;
type JourneyEndReason = Extract<AnalyticsEvent, { name: 'journey_ended' }>['properties']['reason'];
export type ReminderCause = ErrorCause<'reminder_failed'>;

/**
 * What a reminder state means for `reminder_ride`'s outcome. `cancelled` is always a user's stop (in the app or the notification's
 * Stop action); active states are not ends.
 */
export const REMINDER_END: Readonly<Record<RideState, ReminderEnd | 'cancelled' | null>> = {
  acquiring: null,
  tracking: null,
  approaching: null,
  uncertain: null,
  alerted: 'triggered',
  expired: 'expired',
  missed: 'missed',
  failed: 'failed',
  cancelled: 'cancelled',
};

/**
 * What a journey's end (core/journey-controller `JourneyState['ended']`) means for `journey_ended`. `reminder`: the reminder's own end
 * decides it (`JOURNEY_END_BY_REMINDER`).
 */
export const JOURNEY_END: Readonly<Record<JourneyEnd, JourneyEndReason | 'reminder'>> = {
  user: 'cancelled',
  arrived: 'arrived',
  expired: 'expired',
  routeGone: 'unavailable',
  reminderTerminal: 'reminder',
};

/** A journey that ended with its reminder: the reminder's end as the journey's. */
export const JOURNEY_END_BY_REMINDER: Readonly<Record<ReminderEnd, JourneyEndReason>> = {
  triggered: 'arrived',
  expired: 'expired',
  missed: 'missed',
  failed: 'failed',
  replaced: 'cancelled',
  other: 'other',
};

/** The `journey_ended` reason for an end, with the reminder's state when the reminder ended it (a state this bundle does not know is `other`). */
export function journeyEndReason(ended: JourneyEnd, reminderState?: string): JourneyEndReason {
  const reason = JOURNEY_END[ended];
  if (reason !== 'reminder') return reason;
  const end = reminderState === undefined ? null : reminderEnd(reminderState);
  return end === null || end === 'unrecognized' ? 'other' : end === 'cancelled' ? 'cancelled' : JOURNEY_END_BY_REMINDER[end];
}

/** Every RideReason, as the bounded cause reported for a refused arm or a failed reminder. */
export const REMINDER_CAUSE: Readonly<Record<RideReason, ReminderCause>> = {
  'permission-location': 'permission',
  'permission-precise': 'permission',
  'permission-notification': 'notification',
  'notification-failed': 'notification',
  'submission-unknown': 'notification',
  'location-disabled': 'location_off',
  'invalid-destination': 'destination',
  'destination-passed': 'destination',
  'unsupported-snapshot': 'route_unsupported',
  'ambiguous-branch': 'route_unsupported',
  'ambiguous-proximity': 'route_unsupported',
  'early-pass': 'route_unsupported',
  'missing-stops': 'route_unsupported',
  'unsupported-geometry': 'route_unsupported',
  'stop-alignment': 'route_unsupported',
  'service-unavailable': 'service_data',
  'service-incomplete': 'service_data',
  'service-mismatch': 'service_data',
  'location-stale': 'tracking',
  'location-inaccurate': 'tracking',
  'off-route': 'tracking',
  ambiguous: 'tracking',
  'implausible-motion': 'tracking',
  'session-conflict': 'conflict',
  'session-interrupted': 'interrupted',
  'start-failed': 'platform',
};

/** A native rejection (`call.reject(code)`) as a reminder cause. */
export const REMINDER_REJECTION_CAUSE: Readonly<Record<RideBridgeRejection, ReminderCause>> = {
  'settings-unavailable': 'settings',
};

/**
 * The cause for a reason or rejection code that arrived over the bridge. A value this bundle does not know (a newer binary) is
 * `other`, and the owner also reports `bridge_mismatch` (`reminder_reason` or `reminder_rejection`), so version skew is visible.
 */
export function reminderCause(reason: string | null | undefined): ReminderCause {
  if (reason && Object.hasOwn(REMINDER_CAUSE, reason)) return REMINDER_CAUSE[reason as RideReason];
  if (reason && Object.hasOwn(REMINDER_REJECTION_CAUSE, reason)) return REMINDER_REJECTION_CAUSE[reason as RideBridgeRejection];
  return 'other';
}

/**
 * The end for a state that arrived over the bridge. A state this bundle does not know is `unrecognized`, not an end: a newer binary's
 * new state may be an active one, and counting it as an end would also use up the session's single `reminder_ride`. The owner
 * reports it as `bridge_mismatch` / `reminder_state` instead, so it is still counted, and emits `reminder_ride` when a known terminal
 * state arrives.
 */
export function reminderEnd(state: string): ReminderEnd | 'cancelled' | 'unrecognized' | null {
  return Object.hasOwn(REMINDER_END, state) ? REMINDER_END[state as RideState] : 'unrecognized';
}

/** Saved favourites and recents: a load that lost the user's data is a storage failure. */
export const STORAGE_CAUSE: Readonly<Record<HomeLoadStatus, ErrorCause<'storage_failed'> | null>> = {
  empty: null,
  ok: null,
  migrated: null,
  unrecognized: 'unrecognized',
  corrupt: 'corrupt',
};

/** A scene the renderer refused. A stale generation is an expected race, not a failure. */
export const SCENE_REJECTION_CAUSE: Readonly<Record<SceneRejectionReason, ErrorCause<'renderer_failed'> | null>> = {
  missingPath: 'scene_rejected',
  missingRouteShape: 'scene_rejected',
  invalidPayload: 'scene_rejected',
  internalError: 'internal',
  staleGeneration: null,
};

/**
 * Why a location request failed: ui/nearby's NearbyFailure (lint keeps measurement/ from importing ui/, so tests/outcomes.test.ts
 * checks that the two unions are equal), and the location service's `problem` once it lands.
 */
export type LocationFailure = 'denied' | 'off' | 'unavailable' | 'timeout' | 'unsupported' | 'invalid';
export const LOCATION_CAUSE: Readonly<Record<LocationFailure, ErrorCause<'location_failed'>>> = {
  denied: 'denied',
  off: 'unavailable', // location services switched off: the catalog's unavailable
  unavailable: 'unavailable',
  timeout: 'timeout',
  unsupported: 'unsupported',
  invalid: 'invalid',
};
