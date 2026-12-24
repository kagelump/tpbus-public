// Live waits for the journey planner (step 2): the city ETA feeds the app already downloads say when the next bus of a route
// reaches a stop, so where a row is fresh the planner waits for that bus instead of guessing from the headway. Where the row is missing,
// stale, unconfirmed or the bus will have gone before the rider gets there, the published headway answers instead, and the leg says so
// (`wait: 'headway' | 'unknown'`): a guessed wait is never shown as a live one. A row saying the route does not run here now
// (末班已過, 今日未營運, 不停靠) takes the stop out of the plan. Pure: the caller passes the arrivals and the time.
import { FRESHNESS } from '../freshness';
import { etaUnconfirmed } from '../status';
import type { Arrival, ArrivalsResult } from '../types';
import { patternKey } from '../intercity';
import { stopsNear, type TransitNetwork } from './network';
import type { Itinerary } from './router';
import { RAIL_PREFIX } from './rail';
import { NIGHT_END_MIN } from './departures';
import { headwayWait, lastBusNear, MAX_LISTED_WAIT_S, publishesHours, taipeiLocal, type WaitProvider } from './timing';

/** The arrival fields a live wait reads. */
export type LiveArrival = Pick<
  Arrival,
  | 'routeId'
  | 'stopId'
  | 'status'
  | 'etaSeconds'
  | 'sourceUpdatedAt'
  | 'predictionExpiresAt'
  | 'tier'
  | 'scheduledAt'
  | 'siteListed'
  | 'fallback'
  | 'last'
  | 'inferred'
>;

/** The departure a live site itself lists for a bus not on its way yet ("22:50"): a timetable's time, though the site is live. */
export const siteDeparture = (a: LiveArrival): number | null => (a.siteListed ? (a.scheduledAt ?? null) : null);

/** Whether a row says something the planner does not already have: a live row, or a departure its site lists (not the app's timetable). */
export const newsRow = (a: LiveArrival): boolean => (a.tier === 'scheduled' ? siteDeparture(a) !== null : a.status !== 'no_data');

/** A result's rows with its result-level clock filled in where a row has none. */
export const liveArrivals = (res: Pick<ArrivalsResult, 'arrivals' | 'sourceUpdatedAt'>): LiveArrival[] =>
  res.arrivals.map(a => (a.sourceUpdatedAt == null && res.sourceUpdatedAt != null ? { ...a, sourceUpdatedAt: res.sourceUpdatedAt } : a));

/** Reaching the stop less than this before a live bus is a close call: walks are straight-line guesses and ETAs drift. */
export const CATCH_MARGIN_S = 90;

const NOT_HERE: ReadonlySet<Arrival['status']> = new Set(['last_bus_gone', 'not_in_service', 'skipped']);

/**
 * A wait provider over live arrivals, falling back to `fallback` (the headway) per stop. `now` is the trusted current time (epoch ms),
 * the clock the rows' ages are judged by.
 */
export function liveWait(arrivals: readonly LiveArrival[], now: number, fallback: WaitProvider = headwayWait): WaitProvider {
  const byKey = new Map<string, LiveArrival>();
  for (const a of arrivals) byKey.set(`${a.routeId}|${a.stopId}`, a);
  return (pattern, pos, readyAt, ctx) => {
    const a = byKey.get(`${pattern.routeId}|${pattern.stopIds[pos]}`);
    const listed = a && siteDeparture(a);
    if (listed) {
      if (listed < readyAt) return a.last ? null : fallback(pattern, pos, readyAt, { ...ctx, goneAt: listed });
      const waitS = (listed - readyAt) / 1000;
      return waitS > MAX_LISTED_WAIT_S
        ? fallback(pattern, pos, readyAt, ctx)
        : { waitS, maxS: waitS, source: 'timetable', ...(a.last ? { last: true } : {}) };
    }
    if (!a || a.tier === 'scheduled') return fallback(pattern, pos, readyAt, ctx);
    const clock = a.sourceUpdatedAt;
    // A row too old (or from a skewed clock) says nothing, not even "not running": last night's 末班已過 must not empty a morning plan.
    if (clock == null || now - clock > FRESHNESS.planEtaMs || clock - now > FRESHNESS.planEtaMs)
      return fallback(pattern, pos, readyAt, ctx);
    if (a.inferred) return fallback(pattern, pos, readyAt, ctx); // the last bus may still come (core/last-bus)
    if (NOT_HERE.has(a.status)) return null;
    if (a.status !== 'eta' || a.etaSeconds == null || etaUnconfirmed(a, now)) {
      const w = fallback(pattern, pos, readyAt, ctx);
      // The feed knows that the last one has still to leave.
      return w?.closing && a.status === 'not_departed' ? { ...w, closing: { ...w.closing, gone: false } } : w;
    }
    const busAt = clock + a.etaSeconds * 1000;
    if (busAt < readyAt) {
      if (a.last) return null; // the bus the rider misses is the last one
      // The rider gets there after the next bus. The feed says nothing about the one after it, but where the route publishes a
      // headway, that bus is about one headway behind: wait for it (as a headway estimate, never as live) rather than half a headway
      // from now, which would assume the bus just missed is still to come.
      // Where the city lists the day's departures, the fallback leaves the missed bus out itself.
      const h = fallback(pattern, pos, readyAt, { ...ctx, goneAt: busAt });
      if (!h || h.listed || h.source !== 'headway' || h.headwayS === undefined) return h;
      const following = busAt + h.headwayS * 1000;
      if (following < readyAt) return h;
      const waitS = (following - readyAt) / 1000;
      if (h.lastInS !== undefined && waitS > h.lastInS) {
        // No bus follows by the published hours but the last one, unless the bus missed is that one: due within half a headway of it.
        const lastAt = readyAt + h.lastInS * 1000;
        return lastAt - busAt <= h.headwayS * 500 ? null : { ...h, waitS: h.lastInS, maxS: h.lastInS };
      }
      return { ...h, waitS, maxS: Math.max(h.maxS ?? 0, waitS) };
    }
    const waitS = (busAt - readyAt) / 1000;
    // Nothing sure says that this one is the last; when that one is due is known all the same.
    const lastAt = a.last ? undefined : lastBusNear(pattern, pos, readyAt);
    return {
      waitS,
      source: 'live',
      ...(waitS < CATCH_MARGIN_S ? { tight: true } : {}),
      ...(a.last ? { last: true } : {}),
      ...(lastAt !== undefined ? { lastAt } : {}),
    };
  };
}

/** Live rows from this hour (22:00) on speak of the night that ends at NIGHT_END_MIN. */
const EVENING_MIN = 22 * 60;

/**
 * The waits for a later start tonight, by live rows read at `now` in the night: a route whose last bus has gone from a stop, or that the
 * feed says does not run, has none there before morning. Its times say nothing about a bus that late, so `fallback` gives the rest.
 */
export function tonightWait(arrivals: readonly LiveArrival[], now: number, fallback: WaitProvider = headwayWait): WaitProvider {
  const { minute } = taipeiLocal(now);
  // After the night, a 末班已過 still showing may be last night's.
  const leftMin = minute >= EVENING_MIN ? NIGHT_END_MIN + 24 * 60 - minute : NIGHT_END_MIN - minute;
  const gone = new Set<string>();
  for (const a of arrivals)
    if (
      NOT_HERE.has(a.status) &&
      !a.inferred &&
      a.tier !== 'scheduled' &&
      a.sourceUpdatedAt != null &&
      Math.abs(now - a.sourceUpdatedAt) <= FRESHNESS.planEtaMs
    )
      gone.add(`${a.routeId}|${a.stopId}`);
  return (pattern, pos, readyAt, ctx) =>
    readyAt < now + leftMin * 60_000 && gone.has(`${pattern.routeId}|${pattern.stopIds[pos]}`)
      ? null
      : fallback(pattern, pos, readyAt, ctx);
}

/**
 * The boarding sides whose live arrivals a plan from `from` needs first: every stop the router may walk to from the origin
 * (`accessM`, as `plan` uses it). Changes later in the trip are far enough ahead that the headway serves them.
 */
export function accessLocations(net: TransitNetwork, from: { lat: number; lon: number }, accessM: number): string[] {
  return stopsNear(net, from.lat, from.lon, accessM)
    .filter(a => net.patternsAt[a.stop + 1]! > net.patternsAt[a.stop]!)
    .map(a => net.ids[a.stop]!)
    .filter(id => !id.startsWith(RAIL_PREFIX)); // no live train data: a station has no arrivals to ask for
}

/**
 * `wait` as it could turn out once the live sites are asked: an unknown wait is none, and so is a bus of a pattern still to ask about
 * (`asks`) that `wait` rules out though nothing published says when it runs (at night: its site may show it running). Only for choosing which buses to
 * ask about (`ridesToAsk`), never for a plan shown.
 */
export const hopeful =
  (wait: WaitProvider, asks: (key: string) => boolean): WaitProvider =>
  (pattern, pos, readyAt, ctx) => {
    // A last bus too close to plan on may be a late one: its site would show it.
    const w = wait(pattern, pos, readyAt, { ...ctx, anyLeft: true });
    if (w) return w.guess ? { ...w, waitS: 0 } : w;
    return !publishesHours(pattern) && asks(patternKey(pattern.routeId, pattern.direction))
      ? { waitS: 0, guess: true, source: 'unknown' }
      : null;
  };

/** A bus to ask the live sites about: its pattern (core/intercity patternKey) and the stop it is boarded at. */
export interface RideToAsk {
  key: string;
  locationId: string;
}

/**
 * The buses of these options whose times are not live yet, first options and first rides first, with the other routes that do the same
 * ride. Outside Taipei and New Taipei each direction is a download of its own and a start has 50 to 160 of them around it, so the
 * planner asks about the ones a trip could use, not about every bus nearby.
 */
export function ridesToAsk(net: TransitNetwork, options: readonly Itinerary[], asks: (key: string) => boolean): RideToAsk[] {
  const out = new Map<string, RideToAsk>();
  for (const it of options)
    for (const l of it.legs) {
      if (l.kind !== 'bus' || l.wait === 'live') continue;
      const add = (key: string) => {
        if (!asks(key)) return;
        const ride = { key, locationId: l.from.locationId };
        out.set(`${key}|${ride.locationId}`, ride);
      };
      add(patternKey(l.routeId, l.direction));
      const s = net.indexOf.get(l.from.locationId);
      const to = net.indexOf.get(l.to.locationId);
      if (!l.alsoRoutes || s === undefined || to === undefined) continue;
      for (let e = net.patternsAt[s]!; e < net.patternsAt[s + 1]!; e++) {
        const p = net.patterns[net.patternOf[e]!]!;
        if (l.alsoRoutes.includes(p.routeId) && p.stops.indexOf(to, net.positionOf[e]! + 1) >= 0) add(patternKey(p.routeId, p.direction));
      }
    }
  return [...out.values()];
}
