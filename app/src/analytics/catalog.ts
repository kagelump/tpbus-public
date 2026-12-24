import { reminderCauses, type OpenList } from '../measurement/causes';
import { WORK_KINDS } from '../measurement/work';
import { RENDERER_STATES } from '../measurement/startup-state';
import { BRIDGE_WAITS } from '../measurement/native-calls';

const sources = ['map', 'search', 'stop_sheet', 'route_sheet', 'favorites', 'reminder'] as const;
// `plan_place`: the trip planner's start or destination box (features/plan/picker).
const searchModes = ['text', 'route_keypad', 'plan_place'] as const;
// Responsiveness (measurement/responsiveness.ts): bucketed durations and the app's phase, never a raw timing or what was on screen.
const phases = ['startup', 'running'] as const;
const stallDurations = ['200_500ms', '500ms_1s', '1s_plus'] as const;
const stallWork = [...WORK_KINDS, 'none'] as const;
const screens = ['map', 'search', 'stop', 'route', 'plan', 'unknown'] as const;
const yesNo = ['yes', 'no', 'unknown'] as const;
const catalogStates = ['loading', 'ready', 'failed', 'unknown'] as const;
// End and failure values are exhaustive on purpose: every way an owner's session can end, or a request can fail, has a value, so a
// failure class is never invisible. `other` closes each list: a value this bundle does not know (a newer native binary, a JS caller)
// is counted as `other`, never dropped. Owners map their own state unions onto these lists in measurement/outcomes.ts.
const watchEnds = ['user', 'unavailable', 'replaced', 'failed', 'other'] as const satisfies OpenList;
const journeyEnds = ['arrived', 'cancelled', 'expired', 'unavailable', 'missed', 'failed', 'other'] as const satisfies OpenList;
// Get-off reminder field telemetry (measurement/reminder-telemetry.ts): bucketed, never a place, a route, a stop or a time of day.
const reminderModes = ['road', 'stop_sequence', 'road_gaps', 'proximity', 'unknown'] as const;
const reminderEndCauses = ['none', ...reminderCauses] as const satisfies OpenList;
const alertKinds = ['next', 'qualified', 'unknown'] as const;
const stopsLeft = ['0', '1', '2', '3_plus', 'unknown'] as const;
const alertDistances = ['0_100m', '100_250m', '250_500m', '500m_1km', '1km_plus', 'unknown'] as const;
const alertLeads = ['0_30s', '30_60s', '60_120s', '120s_plus', 'unknown'] as const;
const fixShares = ['none', 'under_10pct', '10pct_plus', 'unknown'] as const;
const rideFixes = ['0', '1_20', '20_100', '100_plus', 'unknown'] as const;
const rideGaps = ['under_10s', '10_25s', '25s_plus', 'unknown'] as const;
const rideOutcomes = ['triggered', 'expired', 'missed', 'failed', 'replaced', 'cancelled', 'other'] as const satisfies OpenList;

const counts = ['0', '1', '2_4', '5_plus'] as const;

export const ANALYTICS_SCHEMA_VERSION = 1;

export const CATALOG_FIELDS = {
  app_opened: {},
  // One summary per foreground session (measurement/session-summary.ts), sent as the app goes to the background. Replaces `ui_stall`
  // and `search_tap_unresponsive` in release builds (2026-12-15), and is the active-user and feature-use count.
  app_session: {
    start: ['cold', 'warm'],
    duration: ['under_10s', '10s_1m', '1_5m', '5_15m', '15m_plus', 'unknown'],
    launch: ['under_1s', '1_2s', '2_4s', '4s_plus', 'none', 'unknown'],
    used_search: ['yes', 'no'],
    used_stop: ['yes', 'no'],
    used_route: ['yes', 'no'],
    used_plan: ['yes', 'no'],
    used_timetable: ['yes', 'no'],
    used_bikes: ['yes', 'no'],
    used_metro: ['yes', 'no'],
    used_reminder: ['yes', 'no'],
    searches: counts,
    stalls: counts,
    worst_stall: [...stallDurations, 'none'],
    stall_work: stallWork,
    stall_screen: [...screens, 'none'],
    // The worst stall's start-up context, as ui_stall carries it ('none' without a stall; bridge 'none' also means no wait).
    stall_phase: [...phases, 'none'],
    stall_before: stallWork,
    stall_renderer: [...RENDERER_STATES, 'none'],
    stall_bridge: BRIDGE_WAITS,
    stall_fresh: [...yesNo, 'none'],
    tap_issues: ['0', '1_plus'],
    location: ['ok', 'off', 'denied', 'unsupported', 'unknown'],
    lang: ['zh', 'en'],
    low_power: ['yes', 'no'],
    favorites: ['0', '1_5', '6_plus'],
    // How the summary was sent: as the app went to the background, as the page was left, or at the next launch from the copy kept
    // while the session ran (the app was killed or crashed in the foreground; its duration then runs to the last copy).
    ended: ['hidden', 'left', 'restored'],
    // The screen's shorter side in CSS pixels: under 480 (phone), 480 to 600 (large phone, folded-out foldable), 600 and up (tablet).
    form_factor: ['phone', 'large', 'tablet', 'unknown'],
    reduced_motion: ['yes', 'no'],
    // The device clock was clearly wrong (#263): riders saw "check the device clock" instead of times.
    clock_off: ['yes', 'no', 'unknown'],
  },
  // One event per search attempt (replaced search_started, _results_shown, _no_results, _abandoned and _unavailable on 2026-12-15; never reuse those names): how it ended, what kind
  // of result was chosen and how far down, and what the list showed last. "No results" is `abandoned` with `last: empty`.
  search_ended: {
    mode: searchModes,
    outcome: ['chose', 'abandoned', 'unavailable', 'other'],
    chosen: ['stop', 'route', 'place', 'metro', 'none'],
    rank: ['1', '2_3', '4_plus', 'none'],
    last: ['results', 'empty', 'loading', 'none'],
    saw_empty: ['yes', 'no'],
  },
  // One per visit to the trip planner (features/plan/telemetry), when the rider leaves it or starts the trip: the best answer it gave,
  // why there was none, how many options, whether the rider picked another than the first, whether live times came in.
  plan_ended: {
    outcome: ['started', 'left', 'other'],
    result: ['options', 'no_stops_near_start', 'no_stops_near_end', 'no_route', 'blocked', 'not_planned'],
    problem: ['no_origin', 'no_destination', 'no_location', 'location_denied', 'same', 'none'],
    options: counts,
    changed_option: ['yes', 'no'],
    live: ['yes', 'no'],
    metro: ['yes', 'no'],
  },
  // One per trip (after Start), at its end: how it started (guided now, or armed until the rider was in position), how far it got,
  // whether the rider was seen boarding, how often it re-planned.
  trip_ended: {
    outcome: ['arrived', 'ended', 'other'],
    start: ['now', 'armed'],
    furthest: ['armed', 'walk', 'wait', 'ride', 'get_off', 'final_walk', 'arrived'],
    boarded: ['yes', 'no'],
    replans: ['0', '1', '2_plus'],
    rides: ['0', '1', '2_plus'],
    rail: ['yes', 'no'],
    duration: ['under_5m', '5_15m', '15_30m', '30_60m', '60m_plus'],
  },
  stop_selected: { source: sources },
  route_selected: { source: sources },
  bus_selected: { source: sources },
  favorite_added: { kind: ['stop', 'route'] },
  favorite_removed: { kind: ['stop', 'route'] },
  bus_watch_started: { source: sources },
  bus_watch_ended: { reason: watchEnds },
  arrival_tracking_started: { source: sources },
  arrival_tracking_ended: { reason: watchEnds },
  journey_started: {},
  journey_ended: { reason: journeyEnds },
  reminder_start_failed: { cause: reminderCauses },
  // One event per ride, at its end (replaced reminder_armed, _alerted, _ride_quality, _ended and _cancelled on 2026-12-15; never reuse those names).
  // An unalerted ride says `none` for the alert's buckets; a ride whose end the page never read says `unknown`.
  reminder_ride: {
    mode: reminderModes,
    outcome: rideOutcomes,
    cause: reminderEndCauses,
    alert: [...alertKinds, 'none'],
    stops_left: [...stopsLeft, 'none'],
    distance: [...alertDistances, 'none'],
    lead: [...alertLeads, 'none'],
    fixes: rideFixes,
    stale: fixShares,
    inaccurate: fixShares,
    off_route: fixShares,
    ambiguous: fixShares,
    longest_gap: rideGaps,
  },
  low_power_changed: { setting: ['enabled', 'disabled'] },
  ui_stall: {
    duration: stallDurations,
    phase: phases,
    work: stallWork,
    screen: screens,
    riding: yesNo,
    camera_moving: yesNo,
    catalog: catalogStates,
    work_before: stallWork,
    renderer_state: RENDERER_STATES,
    bridge_wait: BRIDGE_WAITS,
    fresh_build: yesNo,
  },
  search_tap_unresponsive: { symptom: ['late', 'no_focus'], phase: phases, work: stallWork },
} as const satisfies Record<string, Record<string, readonly string[]>>;

/**
 * Fields whose list ends in `other`. An unknown value, a missing value or a non-string one is counted there instead of dropping the
 * whole event (tests/outcomes.test.ts checks every such list ends in `other`). Other fields stay strict: an unknown value drops it.
 */
export const OPEN_ENDED_FIELDS: ReadonlySet<string> = new Set(['reason', 'outcome', 'cause']);

type Fields = typeof CATALOG_FIELDS;
type Properties<F> = { readonly [P in keyof F]: F[P] extends readonly (infer V)[] ? V : never };
export type AnalyticsEvent = {
  [K in keyof Fields]: keyof Fields[K] extends never
    ? { readonly name: K; readonly properties?: never }
    : { readonly name: K; readonly properties: Properties<Fields[K]> };
}[keyof Fields];

/** Runtime projection protects adapters from extra data in structurally typed objects or JS callers. */
export function cleanEvent(event: AnalyticsEvent): AnalyticsEvent | null {
  const name = event?.name;
  if (typeof name !== 'string' || !Object.hasOwn(CATALOG_FIELDS, name)) return null;
  const definition = Object.entries<readonly string[]>(CATALOG_FIELDS[name]);
  if (!definition.length) return { name } as AnalyticsEvent;
  const properties: Record<string, string> = {};
  for (const [key, choices] of definition) {
    const value = (event.properties as Record<string, unknown> | undefined)?.[key];
    if (typeof value === 'string' && choices.includes(value)) properties[key] = value;
    else if (OPEN_ENDED_FIELDS.has(key) && choices.includes('other')) properties[key] = 'other';
    else return null;
  }
  return { name, properties } as AnalyticsEvent;
}
