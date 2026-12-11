// The ETA feeds' source clocks (step 4.5, docs/architecture/data-services.md#arrivals): one judgement of a city's clock against the device,
// shared by payload acceptance (data/taipei-eta, data/ntpc-eta), display freshness (core/status) and the arrivals service's per-city
// `FeedClock`s. The device clock is untrusted (the HTTP Date header is not CORS-readable), so a clock too far ahead of it is never
// read as fresh.
//
// What each city does with a clock it cannot vouch for is the ingest policy below, one table: both cities show such a feed with 時間未知
// and never build history on it (docs/data-failure-scenarios.md, U4), so a bad stamp reads as an honest unknown, not a city failure.
import type { Arrival, ArrivalsResult, City, Id, StaticIndex } from './types';
import { deviceClockBehind, type DeviceClockEstimate } from './device-clock';
import { isCityRow, isScheduledId } from './intercity';

/** How far a source clock may run ahead of the device before it is unverifiable (latency jitter, a slightly slow device clock). */
export const SKEW_TOLERANCE_MS = 30_000;

/**
 * Why a source clock reads `ahead` of the device, when a trusted-time estimate (core/device-clock) can tell (#264):
 * - `source`: the stamp is ahead of trusted time too, beyond SKEW_TOLERANCE_MS even at the estimate's far end: the feed's clock is wrong,
 *   and the device clock is not to blame;
 * - `device`: the device clock is clearly behind (core/device-clock `deviceClockBehind`) and the stamp agrees with trusted time;
 * - null: no estimate, or it cannot settle it; the notice then keeps its device-clock advice, as without one.
 * It only chooses the advice: the clock stays `ahead` (時間未知, no history) whatever the cause, since the estimate never makes data fresher.
 */
export type AheadClockCause = 'source' | 'device';
export function aheadClockCause(
  sourceUpdatedAt: number | null | undefined,
  now: number,
  clock: DeviceClockEstimate | null | undefined,
): AheadClockCause | null {
  if (!clock || judgeFeedClock(sourceUpdatedAt, now) !== 'ahead') return null;
  const trustedLatest = now - (clock.offsetMs - clock.errorMs); // the latest trusted time the estimate allows at device time `now`
  if (sourceUpdatedAt! > trustedLatest + SKEW_TOLERANCE_MS) return 'source';
  return deviceClockBehind(clock) ? 'device' : null;
}

/** `ok`: usable; `missing`: the source gave no readable clock; `ahead`: more than SKEW_TOLERANCE_MS ahead of the device time `at`. */
export type FeedClockVerdict = 'ok' | 'missing' | 'ahead';

/** One city's ETA feed clock as received: the source's own stamp, the device time it arrived, and the verdict on it at receipt. */
export interface FeedClock {
  city: City;
  sourceUpdatedAt: number | null;
  receivedAt: number;
  verdict: FeedClockVerdict;
}

/** The one future-clock rule: judge a source clock against a device time (receipt for ingest, now for display). */
export function judgeFeedClock(sourceUpdatedAt: number | null | undefined, at: number): FeedClockVerdict {
  if (sourceUpdatedAt === null || sourceUpdatedAt === undefined || !Number.isFinite(sourceUpdatedAt)) return 'missing';
  return sourceUpdatedAt > at + SKEW_TOLERANCE_MS ? 'ahead' : 'ok';
}

/**
 * What ingest does with a downloaded city feed, by its clock's verdict at receipt:
 * - `accept`: the feed is used and remembered (history, the out-of-order check);
 * - `display-only`: its rows are shown, reading 時間未知 with the matching notice, but it is never remembered or compared against, so one
 *   bad stamp cannot hide the real feeds after it;
 * - `reject`: the download counts as failed (backoff; the last good rows are kept and age on their own clock, with the failure named).
 */
export type FeedClockAction = 'accept' | 'display-only' | 'reject';
export const FEED_CLOCK_POLICY: Readonly<Record<City, Readonly<Record<FeedClockVerdict, FeedClockAction>>>> = {
  tpe: { ok: 'accept', missing: 'display-only', ahead: 'display-only' },
  ntpc: { ok: 'accept', missing: 'display-only', ahead: 'display-only' },
};

/** The ingest action for a city's feed whose source clock is `sourceUpdatedAt`, received at `receivedAt`. */
export const feedClockAction = (city: City, sourceUpdatedAt: number | null | undefined, receivedAt: number): FeedClockAction =>
  FEED_CLOCK_POLICY[city][judgeFeedClock(sourceUpdatedAt, receivedAt)];

/** The city whose feed serves a route (or an arrival, or a route scope). */
export const cityOf = (a: Pick<Arrival, 'routeId'>): City => (a.routeId.startsWith('ntpc:') ? 'ntpc' : 'tpe');

/** The one city whose routes serve every visit at these locations, or undefined when both do or none is known. */
export function cityOfLocations(index: Pick<StaticIndex, 'visitsByLocation'>, locationIds: readonly Id[]): City | undefined {
  let city: City | undefined;
  for (const id of locationIds)
    for (const v of index.visitsByLocation[id] ?? []) {
      if (isScheduledId(v.routeId)) continue; // the intercity layer has its own clocks
      const c = cityOf(v);
      if (city && c !== city) return undefined;
      city = c;
    }
  return city;
}

/**
 * The feed clock of each city serving `arrivals` (Taipei first, then New Taipei); with no arrivals, one clock for `city` (the scoped
 * route's, or the one city serving the stop asked for; Taipei's when there is none). `sourceUpdatedAt` is Taipei's clock whenever a
 * Taipei arrival is present, so a side served by both cities needs both; New Taipei's own is `ntpcSourceUpdatedAt`, which a result
 * with no rows must have for its New Taipei clock to be known. A clock that is not a finite number is `null` with the verdict `missing`.
 */
export function feedClocksOf(r: ArrivalsResult, arrivals: readonly Arrival[] = r.arrivals, city?: City): FeedClock[] {
  // Intercity rows carry their own clock and tier (core/intercity-arrivals): the city clocks are the city rows'.
  arrivals = arrivals.filter(isCityRow);
  r = r.arrivals.some(a => !isCityRow(a)) ? { ...r, arrivals: r.arrivals.filter(isCityRow) } : r;
  const clock = (city: City, c: number | null | undefined): FeedClock => {
    const sourceUpdatedAt = c !== null && c !== undefined && Number.isFinite(c) ? c : null;
    return { city, sourceUpdatedAt, receivedAt: r.fetchedAt, verdict: judgeFeedClock(sourceUpdatedAt, r.fetchedAt) };
  };
  const ntpcClock = r.ntpcSourceUpdatedAt !== undefined ? r.ntpcSourceUpdatedAt : r.sourceUpdatedAt;
  // With no rows, New Taipei's clock is only its own: an unscoped result's `sourceUpdatedAt` is Taipei's, and a scoped New Taipei result
  // carries its clock in both fields (no `ntpcSourceUpdatedAt` means the New Taipei feed gave none).
  if (!arrivals.length) {
    if (city === 'ntpc') return [clock('ntpc', r.ntpcSourceUpdatedAt ?? null)];
    // An unscoped result whose rows are all New Taipei's carries New Taipei's clock in `sourceUpdatedAt` (data/taipei-parse): an empty
    // Taipei side then has no Taipei clock to be dated by, and reads as missing rather than as New Taipei's.
    const ntpcOnly = r.arrivals.length > 0 && r.arrivals.every(a => cityOf(a) === 'ntpc');
    return [clock('tpe', ntpcOnly ? null : r.sourceUpdatedAt)];
  }
  const ntpc = arrivals.some(a => cityOf(a) === 'ntpc'),
    tpe = arrivals.some(a => cityOf(a) === 'tpe');
  return [...(tpe ? [clock('tpe', r.sourceUpdatedAt)] : []), ...(ntpc ? [clock('ntpc', ntpcClock)] : [])];
}
