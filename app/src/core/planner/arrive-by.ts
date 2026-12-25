// Plan to be somewhere by a time. The router only searches forward (router.ts), and its waits depend on the time of day, so this plans the
// same trip from departures before the deadline, the latest first, and keeps, for each way of going, the latest that is still in time. Pure.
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
/**
 * The departures planned from are on a fixed grid of the clock, tried from the latest down. A way found from one of them counts when it can
 * leave within WINDOW_MS of it, so once a departure is found, only the grid down to WINDOW_MS before it could still beat it. The same
 * grid for every deadline is what keeps a later one from leaving much sooner: what an earlier one finds is in time for it too. (A few
 * minutes can remain: ways are pushed later than the window, and rides take longer in some hours.) No step is
 * skipped after one that is too late: the planner leaves out a bus that is a long wait away, so a later start can get there sooner.
 */
const GRID_MS = 15 * MIN;
const WINDOW_MS = 30 * MIN;
/** How far back at least: past the night's gap, or a long one between rare buses. */
const BACK_MS = 10 * 60 * MIN;
/** And on to the noon or midnight before that, so that a deadline a few minutes later rarely ends the search just short of the only way. */
const END_MS = 12 * 60 * MIN;
const TAIPEI_MS = 8 * 60 * MIN;
/** With only ways whose waits nobody knows, this long before them for a surer one; one that leaves sooner still is not worth showing. */
const SURER_MS = 90 * MIN;
/** One more plan this long before the latest departure: ways that take longer, but change or walk less. */
const EASIER_MS = 45 * MIN;
/** Each way found leaves as late as its rides allow, up to this much later than where it was found. */
const LATER_MS = 3 * 60 * MIN;
/** No trip is faster than this per straight kilometre. */
const PER_KM_MS = MIN;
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
  /** The same, by the ride times and departures of the hour it leaves in. Undefined: stopped. */
  const latest = async (it: Itinerary, last: number, first: number, net: TransitNetwork): Promise<Itinerary | null | undefined> => {
    const sure = inTime(it, last, first, net);
    if (!sure) return null;
    const own = await on(sure.departAt);
    if (!own) return undefined;
    return own.net === net ? sure : inTime(sure, sure.departAt, first, own.net);
  };
  /** With no waiting at all: nobody can leave later than this. */
  const noWait = (it: Itinerary) => by - it.legs.reduce((ms, l) => ms + l.arriveAt - l.departAt, 0);
  /** Plan from `at`, and keep each way that can leave within WINDOW_MS of it and be in time. False: stopped. */
  const tryFrom = async (at: number): Promise<boolean> => {
    if (tried.has(at)) return true;
    tried.add(at);
    const timed = await on(at);
    if (!timed) return false;
    const { net, walks } = timed;
    // The first pass alone says whether anything gets there in time; the others, for other ways to go, only then.
    const soonest = plan(net, { ...req, departAt: at }, { wait, walks, soonest: true });
    const arrives = Math.min(...soonest.itineraries.map(it => it.arriveAt));
    const p = arrives > by ? soonest : plan(net, { ...req, departAt: at }, { wait, walks, noGuessBeside: true });
    empty = p.empty;
    for (const it of p.itineraries) {
      const key = wayKey(it);
      const first = Math.max(from, at - WINDOW_MS, (found.get(key)?.departAt ?? -Infinity) + MIN);
      const onFoot = !it.legs.some(isRide);
      const sure = await latest(it, onFoot ? noWait(it) : Math.min(noWait(it), at + WINDOW_MS - MIN), first, net);
      if (sure === undefined) return false;
      if (sure) found.set(key, sure);
    }
    return true;
  };
  const settled = (its = [...found.values()]) => Math.max(...its.filter(it => !unsure(it) && !closes(it)).map(it => it.departAt));
  const nowhere = () => empty === 'noStopsNearOrigin' || empty === 'noStopsNearDestination';
  /** Whether a plan from `at` could still find a later departure than those found. */
  const open = (at: number) => settled() < at + WINDOW_MS && Math.max(...[...found.values()].map(it => it.departAt)) < at + SURER_MS;
  const top = Math.floor((by - (distM(req.from.lat, req.from.lon, req.to.lat, req.to.lon) / 1000) * PER_KM_MS) / GRID_MS) * GRID_MS;
  const end = Math.floor((top - BACK_MS + TAIPEI_MS) / END_MS) * END_MS - TAIPEI_MS;
  for (let at = Math.max(top, from); at < by && at >= end && open(at); at = Math.max(at - GRID_MS, from)) {
    if (!(await tryFrom(at))) return null;
    if (nowhere() || at === from) break;
  }
  const last = settled();
  if (last > -Infinity) {
    const easier = Math.floor((last - EASIER_MS) / GRID_MS) * GRID_MS;
    if (easier >= from && !(await tryFrom(easier))) return null;
  }
  // As late as each goes: no waiting at a stop for a bus that a later start would catch.
  for (const [key, it] of [...found]) {
    if (!it.legs.some(isRide)) continue;
    const own = await on(it.departAt);
    if (!own) return null;
    const later = await latest(it, Math.min(noWait(it), it.departAt + LATER_MS), it.departAt + MIN, own.net);
    if (later === undefined) return null;
    if (later) found.set(key, later);
  }
  const itineraries = best([...found.values()]).sort((a, b) => b.departAt - a.departAt || a.transfers - b.transfers || a.walkS - b.walkS);
  return itineraries.length ? { itineraries, arriveBy: by } : { itineraries, arriveBy: by, empty: nowhere() ? empty : 'noRoute' };
}
