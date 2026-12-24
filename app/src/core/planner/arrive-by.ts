// Plan to be somewhere by a time. The router only searches forward (router.ts), and its waits depend on the time of day, so this plans the
// same trip from a few departures before the deadline and keeps, for each way of going, the latest one that is still in time. Pure.
import type { TransitNetwork } from './network';
import { allRail, RAIL_KEEP_S } from './rail';
import {
  closes,
  othersFor,
  plan,
  rideS,
  unsure,
  type Itinerary,
  type Leg,
  type Plan,
  type PlannerWalks,
  type PlanRequest,
  type RideLeg,
} from './router';
import { headwayWait, type WaitEstimate, type WaitProvider } from './timing';
import { distM } from '../geo';

const MIN = 60_000;
/** Each way a plan finds is tried leaving up to this much sooner and later than that plan does, to the minute. */
const SHIFT_MIN = 30;
/** Plans that follow the latest departure found so far, to find the ways that only it, or a later one, has. */
const FORWARD_TRIES = 4;
/** Then plans this long before it: ways that take longer. */
const EARLIER_MS = [20 * MIN, 50 * MIN];
/** Nothing in time: this far apart, back past the night's gap, or a long one between rare buses. */
const BACK_STEP_MS = 55 * MIN;
const BACK_TRIES = 7;
/** A first guess at how long a trip takes: this, and this per straight kilometre. */
const TRIP_MS = 25 * MIN;
const PER_KM_MS = 4 * MIN;
/** Time in hand at the stop for a ride that leaves at a known time: missing it is missing the deadline. */
const IN_HAND_S = 5 * 60;
/** Walks this much apart are the same (router.ts). */
const WALK_SAME_S = 60;

const isRide = (l: Leg): l is RideLeg => l.kind !== 'walk';
const wayKey = (it: Itinerary): string =>
  it.legs.map(l => (isRide(l) ? `${l.routeId}:${l.direction}:${l.boarding}-${l.alighting}` : 'w')).join('|');

/**
 * The same walks and rides on this network, left for at `departAt`: each wait is asked for again where the rider then stands (a last bus, a change of
 * frequency, a listed departure). `longest`: every wait as long as it can be, as for a rider who just misses each bus, or who got there
 * sooner, before buses came more often. Null: a ride that no longer comes, or may just be missed.
 */
export function leaveAt(it: Itinerary, departAt: number, net: TransitNetwork, wait: WaitProvider, longest = false): Itinerary | null {
  let at = departAt;
  /** The soonest they could stand here, had every bus come at once. */
  let soonest = departAt;
  let rides = 0;
  let waitS = 0;
  const legs: Leg[] = [];
  for (const l of it.legs) {
    if (!isRide(l)) {
      const takes = l.arriveAt - l.departAt;
      legs.push({ ...l, departAt: at, arriveAt: at + takes });
      at += takes;
      soonest += takes;
      continue;
    }
    const p = patternOf(net, l);
    const readyAt = at;
    // The time to cross at a change, as the router allows it.
    const bufferS = l.bufferS ?? 0;
    at += bufferS * 1000;
    soonest += bufferS * 1000;
    const w = p && wait(p, l.boarding, at, { rides });
    if (!w || w.tight) return null;
    const often = (e: WaitEstimate) => e.headwayS !== undefined || !!e.guess;
    let s = w.waitS;
    if (longest) {
      if (!often(w) && w.waitS < IN_HAND_S) return null;
      s = Math.max(w.waitS, w.maxS ?? 0);
      for (let t = soonest; t < at; t += MIN) {
        const e = wait(p, l.boarding, t, { rides });
        if (e && often(e)) s = Math.max(s, (t - at) / 1000 + (e.maxS ?? e.waitS));
      }
    }
    const takes = rideS(p, l.boarding, l.alighting, w.tripAt) * 1000;
    soonest += takes;
    const leaves = at + s * 1000;
    const { maxWaitS: _m, headwayS: _h, ...ride } = l;
    const times = {
      readyAt,
      departAt: leaves,
      arriveAt: leaves + takes,
      wait: w.source,
      ...(w.maxS !== undefined ? { maxWaitS: w.maxS } : {}),
      ...(w.headwayS !== undefined ? { headwayS: w.headwayS } : {}),
    };
    if (ride.kind === 'bus') {
      const { guess: _g, tight: _t, last: _z, closing: _c, lastBusAt: _b, maybeLast: _n, alsoRoutes: _a, ...bus } = ride;
      legs.push({
        ...bus,
        ...times,
        ...(w.last ? { last: true as const } : {}),
        ...(w.guess ? { guess: true as const } : {}),
        ...othersFor(net, ride, wait, at, rides, w),
      });
    } else {
      const { lastTrainAt: _l, ...train } = ride;
      legs.push({ ...train, ...times, ...(w.lastAt !== undefined ? { lastTrainAt: w.lastAt } : {}) });
    }
    at = leaves + takes;
    waitS += bufferS + s;
    rides++;
  }
  return { ...it, departAt, arriveAt: at, waitS, legs };
}

const patterns = new WeakMap<TransitNetwork, Map<string, TransitNetwork['patterns'][number]>>();
function patternOf(net: TransitNetwork, l: RideLeg) {
  let by = patterns.get(net);
  if (!by) patterns.set(net, (by = new Map(net.patterns.map(p => [`${p.routeId}:${p.direction}`, p]))));
  return by.get(`${l.routeId}:${l.direction}`);
}

/** Options no other beats on leaving late, changes and walking at once. An all-rail one is beaten by a bus only as in router.ts. */
function best(its: readonly Itinerary[]): Itinerary[] {
  const beats = (a: Itinerary, b: Itinerary) => {
    if ((unsure(a) && !unsure(b)) || (closes(a) && !closes(b))) return false;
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
 * The ways to be at `req.to` by `by`, the latest to leave first, none leaving before `now`. Each is in time with the longest wait for
 * every bus and train, too. `on` gives the network timed for a departure (and lets the page breathe): each plan is a slice of its own;
 * null from it stops the search, and the answer is null. By timetables and frequencies alone: live times say nothing about then.
 */
export async function planArriveBy(
  req: Omit<PlanRequest, 'departAt'>,
  by: number,
  now: number,
  on: (at: number) => Promise<{ net: TransitNetwork; walks?: PlannerWalks } | null>,
  wait: WaitProvider = headwayWait,
): Promise<Plan | null> {
  const found = new Map<string, Itinerary>();
  const tried = new Set<number>();
  const from = Math.ceil(now / MIN) * MIN;
  let empty: Plan['empty'];
  /** This way, left for at the latest minute from `first` to `last` that is in time whatever the waits. */
  const inTime = (it: Itinerary, last: number, first: number, net: TransitNetwork): Itinerary | null => {
    for (let leave = Math.floor(last / MIN) * MIN; leave >= first; leave -= MIN) {
      const slow = leaveAt(it, leave, net, wait, true);
      const usual = slow && slow.arriveAt <= by && leaveAt(it, leave, net, wait);
      if (usual && usual.arriveAt <= by) return usual;
    }
    return null;
  };
  /** Plan from `at`, and keep the latest departure in time of each way it finds. False: stopped. */
  const tryFrom = async (at: number): Promise<boolean> => {
    tried.add(at);
    const timed = await on(at);
    if (!timed) return false;
    const { net, walks } = timed;
    const p = plan(net, { ...req, departAt: at }, { wait, walks });
    empty = p.empty;
    for (const it of p.itineraries) {
      const key = wayKey(it);
      const had = found.get(key)?.departAt ?? -Infinity;
      // A walk takes as long whenever it is: straight to the last minute.
      const onFoot = !it.legs.some(isRide);
      const last = onFoot ? by - (it.arriveAt - it.departAt) : at + SHIFT_MIN * MIN;
      const first = Math.max(from, onFoot ? last - MIN : at - SHIFT_MIN * MIN, had + MIN);
      const sure = inTime(it, last, first, net);
      if (sure) found.set(key, sure);
    }
    return true;
  };
  const clamp = (at: number) => Math.max(from, Math.floor(at / MIN) * MIN);
  const latest = () => Math.max(...[...found.values()].map(it => it.departAt));
  const nowhere = () => empty === 'noStopsNearOrigin' || empty === 'noStopsNearDestination';
  const start = clamp(by - TRIP_MS - (distM(req.from.lat, req.from.lon, req.to.lat, req.to.lon) / 1000) * PER_KM_MS);
  if (start < by && !(await tryFrom(start))) return null;
  // No way in time: further back, step by step.
  for (let i = 1; i <= BACK_TRIES && !found.size && !nowhere(); i++) {
    const at = clamp(start - i * BACK_STEP_MS);
    if (tried.has(at)) break;
    if (!(await tryFrom(at))) return null;
  }
  for (let i = 0; i < FORWARD_TRIES && found.size && !tried.has(latest()); i++) if (!(await tryFrom(latest()))) return null;
  const last = found.size ? latest() : 0;
  for (const ms of last ? EARLIER_MS : []) {
    const at = clamp(last - ms);
    if (!tried.has(at) && !(await tryFrom(at))) return null;
  }
  // Rides take longer at some hours: each way once more on the network of its own departure.
  for (const [key, it] of [...found]) {
    const timed = await on(it.departAt);
    if (!timed) return null;
    const sure = inTime(it, it.departAt, Math.max(from, it.departAt - SHIFT_MIN * MIN), timed.net);
    if (sure) found.set(key, sure);
    else found.delete(key);
  }
  const itineraries = best([...found.values()]).sort((a, b) => b.departAt - a.departAt || a.transfers - b.transfers || a.walkS - b.walkS);
  return itineraries.length ? { itineraries, arriveBy: by } : { itineraries, arriveBy: by, empty: nowhere() ? empty : 'noRoute' };
}
