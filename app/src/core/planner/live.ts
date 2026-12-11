// Live waits for the journey planner (#366, step 2): the city ETA feeds the app already downloads say when the next bus of a route
// reaches a stop, so where a row is fresh the planner waits for that bus instead of guessing from the headway. Where the row is missing,
// stale, unconfirmed or the bus will have gone before the rider gets there, the published headway answers instead, and the leg says so
// (`wait: 'headway' | 'unknown'`): a guessed wait is never shown as a live one. A row saying the route does not run here now
// (末班已過, 今日未營運, 不停靠) takes the stop out of the plan. Pure: the caller passes the arrivals and the time.
import { FRESHNESS } from '../freshness';
import { etaUnconfirmed } from '../status';
import type { Arrival, ArrivalsResult } from '../types';
import { stopsNear, type TransitNetwork } from './network';
import { headwayWait, type WaitProvider } from './timing';

/** The arrival fields a live wait reads. */
export type LiveArrival = Pick<
  Arrival,
  'routeId' | 'stopId' | 'status' | 'etaSeconds' | 'sourceUpdatedAt' | 'predictionExpiresAt' | 'tier'
>;

/** A result's rows with its result-level clock filled in where a row has none. */
export const liveArrivals = (res: Pick<ArrivalsResult, 'arrivals' | 'sourceUpdatedAt'>): LiveArrival[] =>
  res.arrivals.map(a => (a.sourceUpdatedAt == null && res.sourceUpdatedAt != null ? { ...a, sourceUpdatedAt: res.sourceUpdatedAt } : a));

const NOT_HERE: ReadonlySet<Arrival['status']> = new Set(['last_bus_gone', 'not_in_service', 'skipped']);

/**
 * A wait provider over live arrivals, falling back to `fallback` (the headway) per stop. `now` is the trusted current time (epoch ms),
 * the clock the rows' ages are judged by.
 */
export function liveWait(arrivals: readonly LiveArrival[], now: number, fallback: WaitProvider = headwayWait): WaitProvider {
  const byKey = new Map<string, LiveArrival>();
  for (const a of arrivals) byKey.set(`${a.routeId}|${a.stopId}`, a);
  return (pattern, pos, readyAt) => {
    const a = byKey.get(`${pattern.routeId}|${pattern.stopIds[pos]}`);
    if (!a || a.tier === 'scheduled') return fallback(pattern, pos, readyAt);
    if (NOT_HERE.has(a.status)) return null;
    const clock = a.sourceUpdatedAt;
    if (
      a.status !== 'eta' ||
      a.etaSeconds == null ||
      clock == null ||
      now - clock > FRESHNESS.planEtaMs ||
      clock - now > FRESHNESS.planEtaMs ||
      etaUnconfirmed(a, now)
    )
      return fallback(pattern, pos, readyAt);
    const busAt = clock + a.etaSeconds * 1000;
    // The rider gets there after the next bus: the feed says nothing about the one after it.
    if (busAt < readyAt) return fallback(pattern, pos, readyAt);
    return { waitS: (busAt - readyAt) / 1000, source: 'live' };
  };
}

/**
 * The boarding sides whose live arrivals a plan from `from` needs first: every stop the router may walk to from the origin
 * (`accessM`, as `plan` uses it). Changes later in the trip are far enough ahead that the headway serves them.
 */
export function accessLocations(net: TransitNetwork, from: { lat: number; lon: number }, accessM: number): string[] {
  return stopsNear(net, from.lat, from.lon, accessM)
    .filter(a => net.patternsAt[a.stop + 1]! > net.patternsAt[a.stop]!)
    .map(a => net.ids[a.stop]!);
}
