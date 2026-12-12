// Reported crowding on the route view's next bus (Taipei only). Taipei's `BusSeatEvent` feed gives each bus's last reported onboard load
// as one of three levels (0 comfortable, 1 moderate, 2 crowded). data/crowding.ts parses it against the static index; this module
// decides when the feed is polled and whether a report may be shown for the bus the next-bus pick named.
//
// A report is shown only when it is about that very bus (plate), on the same route branch and direction, and is fresh (≤ 90 s old on the
// feed's own clock plus the time since the download). Anything else (stale, missing, invalid level, another branch or direction) shows
// nothing, so a label can never carry over from one bus to the next.
import type { SourceId, VehicleKey } from './prediction/types';
import { tr, type Lang } from './i18n';
import type { City, Id } from './types';

/** The feed's onboard load levels: 0 comfortable, 1 moderate, 2 crowded. */
export type CrowdLevel = 0 | 1 | 2;
export const isCrowdLevel = (n: unknown): n is CrowdLevel => n === 0 || n === 1 || n === 2;

/** One bus's last reported load, with the route and direction its own row named. */
export interface CrowdReport {
  routeId: Id;
  direction: 0 | 1;
  level: CrowdLevel;
  /** The report's time (the row's DataTime), on the feed's clock. */
  t: number;
}
/** One download of a city's crowding feed. */
export interface CrowdSnapshot {
  source: SourceId;
  /** The feed's UpdateTime (its own clock). */
  publishedAt: number;
  /** The device clock when it arrived. */
  receivedAt: number;
  reports: ReadonlyMap<VehicleKey, CrowdReport>;
  dropped: Record<string, number>;
}

export const CROWDING = {
  /** Poll period while the route view is open. The feed changes every few seconds; 30 s keeps the added traffic small. */
  pollMs: 30_000,
  /** A report older than this is not shown. */
  freshMs: 90_000,
  /** A report this far ahead of the feed's own UpdateTime is dropped as invalid. */
  futureMs: 30_000,
} as const;

/** The cities that publish crowding. New Taipei has no such feed (its container has no BusSeatEvent). */
export const CROWDING_CITIES: ReadonlySet<City> = new Set<City>(['tpe']);

/**
 * The city whose crowding feed to poll, or null: only while the route view is open on a route of a city that publishes it with a stop
 * selected (no next-bus line without one), the fleet can name a next bus, and no ride is on (the ride follows its own bus, and the route
 * sheet's next-bus line is not shown).
 */
export function crowdingNeed(s: {
  route: { routeId: string; selectedOccurrence: number | null } | null;
  riding: boolean;
  fleetReady: boolean;
}): City | null {
  if (!s.route || s.route.selectedOccurrence === null || s.riding || !s.fleetReady) return null;
  const city = s.route.routeId.split(':', 1)[0] as City;
  return CROWDING_CITIES.has(city) ? city : null;
}

/**
 * The reported load of `vehicle` on `routeId`'s `direction`, with its age, or null when there is nothing honest to show. The age is the
 * larger of: the feed's own UpdateTime − DataTime plus the device time since the snapshot first arrived (`receivedAt`; services/crowding
 * keeps the first arrival of an unchanged UpdateTime, so a frozen feed ages), and `sourceNow` − DataTime when the city's source clock is
 * known (the GPS feed's, which also catches a feed already frozen at its first download).
 */
export function crowdingOf(
  snap: CrowdSnapshot | null,
  q: { vehicle: VehicleKey; routeId: Id; direction: number },
  now: number,
  sourceNow: number | null = null,
): { level: CrowdLevel; ageMs: number } | null {
  const r = snap?.reports.get(q.vehicle);
  if (!snap || !r || r.routeId !== q.routeId || r.direction !== q.direction) return null;
  const ageMs = Math.max(
    Math.max(0, snap.publishedAt - r.t) + Math.max(0, now - snap.receivedAt),
    sourceNow === null ? 0 : sourceNow - r.t,
  );
  return ageMs > CROWDING.freshMs ? null : { level: r.level, ageMs };
}

/** The words beside the next bus: its load and how long ago it was reported (coarse, so the line is not rewritten every few seconds). */
export function crowdingText(c: { level: CrowdLevel; ageMs: number }, lang: Lang): string {
  const level = [tr(lang, '舒適', 'Comfortable'), tr(lang, '普通', 'Moderate'), tr(lang, '擁擠', 'Crowded')][c.level];
  // In parentheses, so the age is not read as one more part of the next-bus line (whose parts are joined by ' · ').
  return c.ageMs < 60_000
    ? tr(lang, `${level}（1 分鐘內回報）`, `${level} (reported <1 min ago)`)
    : tr(lang, `${level}（約 1 分鐘前回報）`, `${level} (reported ~1 min ago)`);
}
