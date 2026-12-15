import { reminderCauses, type OpenList } from '../measurement/causes';
import { WORK_KINDS } from '../measurement/work';
import { RENDERER_STATES } from '../measurement/startup-state';
import { BRIDGE_WAITS } from '../measurement/native-calls';

const sources = ['map', 'search', 'stop_sheet', 'route_sheet', 'favorites', 'reminder'] as const;
const searchModes = ['text', 'route_keypad'] as const;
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
const reminderEnds = ['triggered', 'expired', 'missed', 'failed', 'replaced', 'other'] as const satisfies OpenList;
// Get-off reminder field telemetry (measurement/reminder-telemetry.ts): bucketed, never a place, a route, a stop or a time of day.
const reminderModes = ['road', 'stop_sequence', 'proximity', 'unknown'] as const;
const reminderEndCauses = ['none', ...reminderCauses] as const satisfies OpenList;
const alertKinds = ['next', 'qualified', 'unknown'] as const;
const stopsLeft = ['0', '1', '2', '3_plus', 'unknown'] as const;
const alertDistances = ['0_100m', '100_250m', '250_500m', '500m_1km', '1km_plus', 'unknown'] as const;
const alertLeads = ['0_30s', '30_60s', '60_120s', '120s_plus', 'unknown'] as const;
const fixShares = ['none', 'under_10pct', '10pct_plus', 'unknown'] as const;

export const ANALYTICS_SCHEMA_VERSION = 1;

export const CATALOG_FIELDS = {
  app_opened: {},
  search_started: { mode: searchModes },
  search_results_shown: { mode: searchModes },
  search_no_results: { mode: searchModes },
  search_abandoned: { mode: searchModes },
  search_unavailable: { mode: searchModes },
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
  reminder_armed: { mode: reminderModes },
  reminder_start_failed: { cause: reminderCauses },
  reminder_cancelled: {},
  reminder_alerted: { kind: alertKinds, stops_left: stopsLeft, distance: alertDistances, lead: alertLeads },
  reminder_ride_quality: {
    fixes: ['0', '1_20', '20_100', '100_plus', 'unknown'],
    stale: fixShares,
    inaccurate: fixShares,
    off_route: fixShares,
    ambiguous: fixShares,
    longest_gap: ['under_10s', '10_25s', '25s_plus', 'unknown'],
  },
  reminder_ended: { outcome: reminderEnds, cause: reminderEndCauses },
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
