// Plan to be somewhere by a time. The router only searches forward (router.ts), and its waits depend on the time of day, so this plans the
// same trip from a few departures before the deadline and keeps, for each way of going, the latest one that is still in time. Pure.
import type { TransitNetwork } from './network';
import { allRail, RAIL_KEEP_S } from './rail';
import { plan, unsure, type Itinerary, type Leg, type Plan, type PlannerWalks, type PlanRequest, type RideLeg } from './router';
import { headwayWait, type WaitProvider } from './timing';
import { distM } from '../geo';

const MIN = 60_000;
/** Departures tried to find the latest one in time, and how close to the deadline is close enough. */
const TRIES = 5;
const CLOSE_MS = 3 * MIN;
/** Then this long before it: ways that take longer, and buses that are further apart. */
const EARLIER_MS = [10 * MIN, 20 * MIN, 35 * MIN];
/** Nothing in time yet: further back, for a deadline before the first buses. */
const FAR_BACK_MS = [75 * MIN, 120 * MIN];
/** A first guess at how long a trip takes: this, and this per straight kilometre. */
const TRIP_MS = 25 * MIN;
const PER_KM_MS = 4 * MIN;
/** A trip by frequencies is moved later by no more than this: beyond it another departure is planned, by that hour's frequencies. */
const MOVE_MAX_MS = 10 * MIN;
/** Time in hand at the stop for a bus that leaves at a known time: the first of these with which the planner still counts on that bus. */
const IN_HAND_MS = [5 * MIN, 10 * MIN, 15 * MIN];
/** Walks this much apart are the same (router.ts). */
const WALK_SAME_S = 60;

const isRide = (l: Leg): l is RideLeg => l.kind !== 'walk';
/** A wait by a frequency, which can be longer than planned; any other ride leaves at a time of its own. */
const byFrequency = (l: RideLeg): boolean => l.maxWaitS !== undefined;
/** How much longer a ride's wait could be than the one planned. */
const longerMs = (l: RideLeg): number => (byFrequency(l) ? Math.max(0, l.maxWaitS! * 1000 - (l.departAt - l.readyAt)) : 0);
const wayKey = (it: Itinerary): string =>
  it.legs.map(l => (isRide(l) ? `${l.routeId}:${l.direction}:${l.boarding}-${l.alighting}` : 'w')).join('|');

/** When it arrives with the longest wait for every bus: "by 08:40" has to hold for a rider who just missed one, too. */
export const arrivesByLatest = (it: Itinerary): number => it.arriveAt + it.legs.filter(isRide).reduce((ms, l) => ms + longerMs(l), 0);

const later = (l: Leg, ms: number): Leg => ({
  ...l,
  departAt: l.departAt + ms,
  arriveAt: l.arriveAt + ms,
  ...(isRide(l) ? { readyAt: l.readyAt + ms } : {}),
});

/** The same rides, left for as late as they allow, with `spareMs` to the deadline. */
function leaveLater(it: Itinerary, spareMs: number, net: TransitNetwork, wait: WaitProvider): Itinerary {
  const i = it.legs.findIndex(l => isRide(l) && !byFrequency(l));
  if (i < 0) {
    const most = it.legs.some(isRide) ? Math.min(spareMs, MOVE_MAX_MS) : spareMs;
    const ms = Math.floor(most / MIN) * MIN;
    if (ms <= 0) return it;
    return { ...it, departAt: it.departAt + ms, arriveAt: it.arriveAt + ms, legs: it.legs.map(l => later(l, ms)) };
  }
  // Up to a ride at a time of its own: there in time for it, whatever the waits before it.
  const ride = it.legs[i] as RideLeg;
  const before = it.legs.slice(0, i);
  const free = ride.departAt - ride.readyAt - before.filter(isRide).reduce((ms, l) => ms + longerMs(l), 0);
  const p = net.patterns.find(q => q.routeId === ride.routeId && q.direction === ride.direction);
  for (const inHand of IN_HAND_MS) {
    const ms = Math.floor((free - inHand) / MIN) * MIN;
    if (ms <= 0) return it;
    const readyAt = ride.readyAt + ms;
    const w = p && wait(p, ride.boarding, readyAt, { rides: before.filter(isRide).length });
    if (!w || w.tight || Math.abs(readyAt + w.waitS * 1000 - ride.departAt) >= MIN) continue;
    return {
      ...it,
      departAt: it.departAt + ms,
      waitS: it.waitS - ms / 1000,
      legs: [...before.map(l => later(l, ms)), { ...ride, readyAt }, ...it.legs.slice(i + 1)],
    };
  }
  return it;
}

/** Options no other beats on leaving late, changes and walking at once. An all-rail one is beaten by a bus only as in router.ts. */
function best(its: readonly Itinerary[]): Itinerary[] {
  const beats = (a: Itinerary, b: Itinerary) => {
    if (unsure(a) && !unsure(b)) return false;
    const leaves = a.departAt - (allRail(b) && !allRail(a) && a.transfers >= b.transfers ? RAIL_KEEP_S * 1000 : 0);
    return (
      leaves >= b.departAt &&
      a.transfers <= b.transfers &&
      a.walkS <= b.walkS + WALK_SAME_S &&
      (leaves > b.departAt || a.transfers < b.transfers || a.walkS + WALK_SAME_S < b.walkS)
    );
  };
  return its.filter(b => !its.some(a => a !== b && beats(a, b)));
}

/**
 * The ways to be at `req.to` by `by`, the latest to leave first, none leaving before `now`. `on` gives the network timed for a departure
 * (and lets the page breathe): each plan is a slice of its own. By timetables and frequencies alone: live times say nothing about then.
 */
export async function planArriveBy(
  req: Omit<PlanRequest, 'departAt'>,
  by: number,
  now: number,
  on: (at: number) => Promise<{ net: TransitNetwork; walks?: PlannerWalks }>,
  wait: WaitProvider = headwayWait,
): Promise<Plan> {
  const found = new Map<string, Itinerary>();
  const tried = new Set<number>();
  let empty: Plan['empty'];
  /** Plan from `at`; the most time any way has left at the deadline (negative: none is in time), null without a way. */
  const tryFrom = async (at: number): Promise<number | null> => {
    tried.add(at);
    const { net, walks } = await on(at);
    const p = plan(net, { ...req, departAt: at }, { wait, walks });
    empty = p.empty;
    // A bus they may just miss is no way to be on time.
    const its = p.itineraries.filter(it => !it.legs.some(l => l.kind === 'bus' && l.tight));
    for (const it of its) {
      const spare = by - arrivesByLatest(it);
      if (spare < 0) continue;
      const moved = leaveLater(it, spare, net, wait);
      const had = found.get(wayKey(it));
      if (!had || moved.departAt > had.departAt) found.set(wayKey(it), moved);
    }
    const known = its.filter(it => !unsure(it));
    const spares = (known.length ? known : its).map(it => by - arrivesByLatest(it));
    return spares.length ? Math.max(...spares) : null;
  };
  const from = (at: number) => Math.max(Math.ceil(now / MIN) * MIN, Math.floor(at / MIN) * MIN);
  let at = from(by - TRIP_MS - (distM(req.from.lat, req.from.lon, req.to.lat, req.to.lon) / 1000) * PER_KM_MS);
  for (let i = 0; i < TRIES && !tried.has(at) && at < by; i++) {
    const spare = await tryFrom(at);
    if (empty === 'noStopsNearOrigin' || empty === 'noStopsNearDestination') break;
    if (spare !== null && spare >= 0 && spare < CLOSE_MS) break;
    at = from(at + (spare ?? -30 * MIN));
  }
  const latest = found.size ? Math.max(...[...found.values()].map(it => it.departAt)) : at;
  if (empty !== 'noStopsNearOrigin' && empty !== 'noStopsNearDestination')
    for (const back of [...EARLIER_MS, ...FAR_BACK_MS]) {
      if (back > EARLIER_MS.at(-1)! && found.size) break;
      const early = from(latest - back);
      if (!tried.has(early)) await tryFrom(early);
    }
  const itineraries = best([...found.values()]).sort((a, b) => b.departAt - a.departAt || a.transfers - b.transfers || a.walkS - b.walkS);
  return itineraries.length ? { itineraries, arriveBy: by } : { itineraries, arriveBy: by, empty: empty ?? 'noRoute' };
}
