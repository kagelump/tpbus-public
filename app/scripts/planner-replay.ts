// Judges the journey planner against what the buses actually did on a past day. Pure: the CLI (score-planner-replay.ts) loads the
// network, the observed bus passes and the origin–destination set; tests/planner-replay.test.ts checks it on a synthetic network.
//
// Input: observed passes, one row per bus per stop ("bus 123 of route R, direction 0, was at stop S at time t"), derived from the
// cities' live GPS feeds (closest approach of each in-service bus to each stop on its route). Each bus's passes are cut into trips, and
// the positions a trip has no pass for are filled in between its observed ones in proportion to the planner's own estimated ride times.
//
// Three questions, each answered for every case:
// - Promise: if the rider follows the planner's first option (walking as planned, boarding the first bus that really came), when do
//   they arrive, and how far is that from the time the planner showed?
// - Regret: how much later is that than the best the rider could have done that day, with the same walking and change rules and at most
//   as many rides as the planner allows (an earliest-arrival search over the observed trips)?
// - Hops: how far are the planner's ride-time estimates (network.ts RIDE_*) from observed ride times, by time of day?
import { distM } from '../src/core/geo';
import { stopsNear, walkSeconds, type Pattern, type TransitNetwork } from '../src/core/planner/network';
import { ACCESS_MAX_M, TRANSFER_BUFFER_S, WALK_ONLY_MAX_S, type Itinerary, type Plan } from '../src/core/planner/router';
import { liveWait, type LiveArrival } from '../src/core/planner/live';
import { headwayWait, taipeiLocal, type WaitProvider } from '../src/core/planner/timing';
import type { Id } from '../src/core/types';

/** One bus at one stop, as observed. `t` in epoch seconds. */
export interface Pass {
  routeId: Id;
  direction: 0 | 1;
  stopId: Id;
  busId: string;
  t: number;
}

/** One observed run of a bus along a pattern: a time (epoch s) at each position from `first` to `last`, NaN outside. */
export interface Trip {
  pattern: number;
  busId: string;
  first: number;
  /** The first position with a pass of its own (`first` may be earlier: a terminal back-filled by estimate). */
  firstObserved: number;
  last: number;
  at: Float64Array;
  /** Positions with a pass of their own (the rest are filled in). */
  observed: number;
}

/** A new trip starts when the bus goes back along the pattern by more than this many positions, or is not seen for TRIP_GAP_S. */
const BACKTRACK_POSITIONS = 2;
const TRIP_GAP_S = 20 * 60;
/**
 * A pass that would put the bus further along than it can drive in the time since its last pass (over the straight-line distance
 * between the stops in between) is a stray GPS match ahead of the bus, not progress: it is dropped. Without this check one stray pass
 * made a "trip" that covered a dozen stops in seconds, and every stop between was filled in.
 */
export const MAX_PLAUSIBLE_M_PER_S = 25;
/** Nor faster than this share of the planner's estimate over two or more stops (observed rides run about 0.8 of it, p10 about 0.4). */
export const MIN_PLAUSIBLE_RATIO = 0.3;
/** Only where stops average under this spacing: a freeway stretch with stops kilometres apart really runs at a fraction of the
 *  planner's 20 km/h estimate. */
const URBAN_SPACING_M = 1000;
/**
 * Buses waiting at a terminal often leave no closest-approach pass there. A trip first seen this many positions in is extended back to
 * the first stop by the planner's estimated ride times, so a rider boarding at the first stop can be matched.
 */
const BACKFILL_POSITIONS = 2;
/** A trip needs at least this many observed positions to count. */
const MIN_OBSERVED = 3;
/** The rider waits at most this long for a bus before the replay gives up on the option. */
export const REPLAY_MAX_WAIT_S = 90 * 60;

/** Cut each bus's passes into trips along the network's patterns. Passes on routes or stops the network does not know are counted. */
export function buildTrips(net: TransitNetwork, passes: Pass[]): { trips: Trip[]; unmatched: number; implausible: number } {
  const patternOf = new Map<string, number>();
  net.patterns.forEach((p, i) => patternOf.set(`${p.routeId}:${p.direction}`, i));
  const byBus = new Map<string, Pass[]>();
  let unmatched = 0,
    implausible = 0;
  for (const p of passes) {
    const k = `${p.routeId}:${p.direction}`;
    if (!patternOf.has(k)) {
      unmatched++;
      continue;
    }
    const key = `${k}|${p.busId}`;
    let l = byBus.get(key);
    if (!l) byBus.set(key, (l = []));
    l.push(p);
  }
  const trips: Trip[] = [];
  for (const [key, list] of byBus) {
    const pi = patternOf.get(key.slice(0, key.indexOf('|')))!;
    const pat = net.patterns[pi]!;
    // Straight-line metres from the first position to each position, for the speed check.
    const along = new Float64Array(pat.stops.length);
    for (let i = 1, prev = pat.stops[0]!; i < pat.stops.length; i++) {
      const s = pat.stops[i]!;
      along[i] = along[i - 1]! + (prev >= 0 && s >= 0 ? distM(net.lat[prev]!, net.lon[prev]!, net.lat[s]!, net.lon[s]!) : 0);
      if (s >= 0) prev = s;
    }
    // Too fast: over MAX_PLAUSIBLE_M_PER_S, or (between closely spaced stops) skipping a stop or more in under MIN_PLAUSIBLE_RATIO of
    // the planner's own estimate.
    const tooFast = (a: number, ta: number, b: number, tb: number) => {
      const dt = Math.max(1, tb - ta);
      return (
        along[b]! - along[a]! > MAX_PLAUSIBLE_M_PER_S * dt ||
        (b - a >= 2 && along[b]! - along[a]! < URBAN_SPACING_M * (b - a) && dt < MIN_PLAUSIBLE_RATIO * (pat.at[b]! - pat.at[a]!))
      );
    };
    const positions = new Map<Id, number[]>();
    pat.stopIds.forEach((id, i) => {
      let l = positions.get(id);
      if (!l) positions.set(id, (l = []));
      l.push(i);
    });
    list.sort((a, b) => a.t - b.t);
    let cur: { pos: number; t: number }[] = [];
    const flush = () => {
      if (cur.length >= MIN_OBSERVED) trips.push(fillTrip(net, pi, list[0]!.busId, cur));
      cur = [];
    };
    // A stop a pattern visits twice (a loop): take the first occurrence after the trip's last position.
    const posAfter = (cands: number[], last: { pos: number } | undefined) =>
      last ? (cands.find(c => c > last.pos) ?? cands[0]!) : cands[0]!;
    for (let i = 0; i < list.length; i++) {
      const p = list[i]!;
      const cands = positions.get(p.stopId);
      if (!cands) {
        unmatched++;
        continue;
      }
      const last = cur[cur.length - 1];
      const pos = posAfter(cands, last);
      if (last && pos > last.pos && p.t - last.t <= TRIP_GAP_S && tooFast(last.pos, last.t, pos, p.t)) {
        implausible++;
        continue;
      }
      if (last && pos < last.pos - BACKTRACK_POSITIONS && p.t - last.t <= TRIP_GAP_S) {
        // Behind the bus: a new trip, unless the bus's next pass carries on from where it was (then this one was a stray).
        const next = list.slice(i + 1).find(q => positions.has(q.stopId));
        const nextPos = next ? posAfter(positions.get(next.stopId)!, last) : -1;
        if (next && nextPos > last.pos && next.t - last.t <= TRIP_GAP_S && !tooFast(last.pos, last.t, nextPos, next.t)) {
          implausible++;
          continue;
        }
      }
      if (last && (pos < last.pos - BACKTRACK_POSITIONS || p.t - last.t > TRIP_GAP_S)) flush();
      const prev = cur[cur.length - 1];
      if (prev && pos <= prev.pos) continue; // a repeated or slightly out-of-order pass: keep the first
      cur.push({ pos, t: p.t });
    }
    flush();
  }
  return { trips, unmatched, implausible };
}

function fillTrip(net: TransitNetwork, pi: number, busId: string, obs: { pos: number; t: number }[]): Trip {
  const pat = net.patterns[pi]!;
  const at = new Float64Array(pat.stops.length).fill(NaN);
  for (let k = 0; k < obs.length; k++) {
    const a = obs[k]!;
    at[a.pos] = a.t;
    const b = obs[k + 1];
    if (!b) break;
    const span = pat.at[b.pos]! - pat.at[a.pos]!;
    for (let i = a.pos + 1; i < b.pos; i++)
      at[i] = a.t + (span > 0 ? ((pat.at[i]! - pat.at[a.pos]!) / span) * (b.t - a.t) : ((i - a.pos) / (b.pos - a.pos)) * (b.t - a.t));
  }
  let first = obs[0]!.pos;
  const firstObserved = first;
  if (first <= BACKFILL_POSITIONS) {
    for (let i = first - 1; i >= 0; i--) at[i] = at[first]! - (pat.at[first]! - pat.at[i]!);
    first = 0;
  }
  return { pattern: pi, busId, first, firstObserved, last: obs[obs.length - 1]!.pos, at, observed: obs.length };
}

/** Trips of each pattern, sorted by their time at each position on demand. */
export class TripIndex {
  readonly byPattern = new Map<number, Trip[]>();
  constructor(readonly trips: Trip[]) {
    for (const t of trips) {
      let l = this.byPattern.get(t.pattern);
      if (!l) this.byPattern.set(t.pattern, (l = []));
      l.push(t);
    }
  }
  /** The first trip of `pattern` that leaves position `pos` at or after `t`, and still reaches `to` (> pos). */
  next(pattern: number, pos: number, t: number, to = pos + 1): Trip | undefined {
    let best: Trip | undefined;
    for (const trip of this.byPattern.get(pattern) ?? []) {
      if (trip.first > pos || trip.last < to) continue;
      const d = trip.at[pos]!;
      if (d >= t && (!best || d < best.at[pos]!)) best = trip;
    }
    return best;
  }
  has(pattern: number): boolean {
    return this.byPattern.has(pattern);
  }
}

/**
 * The day's trains, from the timetable: rail has no GPS here, so a train runs to its timetable, one every headway from the first (the
 * planner's own rail model: core/planner/rail.ts). Lets a plan with a metro leg replay, and the oracle ride the metro too. `from` and
 * `to` in epoch seconds. Synthetic trips have no observed positions (`observed` 0) and are not ride-time evidence.
 * Each service runs at its own frequency (not the combined one the rider sees where services share track, which would double count),
 * and a shared stretch (`a+b` patterns, rail.ts sharedStretches) carries the trains of the services that run along it.
 */
export function railTrips(net: TransitNetwork, from: number, to: number): Trip[] {
  const out: Trip[] = [];
  const byPattern = new Map<number, Trip[]>();
  const trunk = (p: Pattern) => p.rail!.patternId.includes('+');
  net.patterns.forEach((p, pi) => {
    if (!p.rail || trunk(p)) return;
    const own = { ...p, rail: { ...p.rail, sharers: p.rail.sharers.map(() => []) } };
    const mine: Trip[] = [];
    let t = from;
    while (t < to) {
      const w = headwayWait(own, 0, t * 1000);
      if (!w) {
        t += 300;
        continue;
      }
      // Running (a headway): a train now. Not yet: the first train.
      const dep = w.headwayS === undefined ? t + w.waitS : t;
      if (dep >= to) break;
      const at = Float64Array.from(p.at, x => dep + x - p.at[0]!);
      mine.push({ pattern: pi, busId: `rail:${pi}:${mine.length}`, first: 0, firstObserved: 0, last: p.stops.length - 1, at, observed: 0 });
      t = dep + Math.max(60, w.headwayS ?? headwayWait(own, 0, (dep + 1) * 1000)?.headwayS ?? 600);
    }
    byPattern.set(pi, mine);
    out.push(...mine);
  });
  // A shared stretch: every train of a service whose stations include it in order, at that service's times there.
  net.patterns.forEach((p, pi) => {
    if (!p.rail || !trunk(p)) return;
    const st = p.rail.stations;
    for (const [bi, trains] of byPattern) {
      const bs = net.patterns[bi]!.rail!.stations;
      const k = bs.indexOf(st[0]!);
      if (k < 0 || !st.every((s, i) => bs[k + i] === s)) continue;
      for (const tr of trains)
        out.push({ ...tr, pattern: pi, busId: `${tr.busId}@${pi}`, last: st.length - 1, at: tr.at.slice(k, k + st.length) });
    }
  });
  return out;
}

/** Waits as a perfect live board would give them: the next observed bus. An upper bound on what live ETAs can do for the planner. */
export function observedWait(net: TransitNetwork, trips: TripIndex): WaitProvider {
  const pi = new Map(net.patterns.map((p, i) => [p, i] as const));
  return (pattern, pos, readyAt) => {
    const i = pi.get(pattern);
    if (i === undefined) return null;
    // The next bus seen leaving this stop and for a few stops after it (the planner does not say where the rider gets off, so the
    // replay may still need a later bus when this one's observation ends before the get-off stop).
    const trip = trips.next(i, pos, readyAt / 1000, Math.min(pos + 3, pattern.stops.length - 1));
    if (!trip) return null;
    const w = trip.at[pos]! - readyAt / 1000;
    return w > REPLAY_MAX_WAIT_S ? null : { waitS: w, source: 'live' };
  };
}

/**
 * Waits as the phone's live board would give them when planning at `at` (epoch ms): the city ETA feed's row for a stop names the next
 * bus to reach it (here the next observed one), and core/planner/live.ts liveWait turns that row into a wait, with its own rules (a bus
 * the rider reaches the stop after: the headway). `stops` limits the rows to those boarding stops (network stop indices), as the phone
 * fetches them; without it every stop has its row. Trains have no rows.
 */
export function snapshotWait(net: TransitNetwork, trips: TripIndex, at: number, stops?: ReadonlySet<number>): WaitProvider {
  // By route direction: the planner may plan on a copy of the network (measured ride times) with the same patterns in the same order.
  const pi = new Map(net.patterns.map((p, i) => [`${p.routeId}:${p.direction}`, i] as const));
  return (pattern, pos, readyAt, ctx) => {
    const i = pi.get(`${pattern.routeId}:${pattern.direction}`);
    const stop = pattern.stops[pos]!;
    if (i === undefined || pattern.rail || (stops && !stops.has(stop))) return headwayWait(pattern, pos, readyAt, ctx);
    const trip = trips.next(i, pos, at / 1000, Math.min(pos + 1, pattern.stops.length - 1));
    // No bus coming within the feed's reach: the row would say so (not departed / no service) and the headway answers.
    if (!trip || trip.at[pos]! - at / 1000 > REPLAY_MAX_WAIT_S) return headwayWait(pattern, pos, readyAt, ctx);
    const row: LiveArrival = {
      routeId: pattern.routeId,
      stopId: pattern.stopIds[pos]!,
      status: 'eta',
      etaSeconds: Math.round(trip.at[pos]! - at / 1000),
      sourceUpdatedAt: at,
    };
    return liveWait([row], at)(pattern, pos, readyAt, ctx);
  };
}

export interface Realized {
  /** Epoch ms, or undefined when a bus of the option never came (within REPLAY_MAX_WAIT_S) or its route has no observed trips. */
  arriveAt?: number;
  /** Why there is no arrival. */
  failed?: 'unobserved' | 'noBus';
  /** Observed minus planned seconds, summed over the option's waits and rides. */
  waitErrS: number;
  rideErrS: number;
}

/** Follow an option as planned on foot, boarding the first bus that really came at each stop. */
export function realize(net: TransitNetwork, trips: TripIndex, it: Itinerary): Realized {
  const patternOf = new Map(net.patterns.map((p, i) => [`${p.routeId}:${p.direction}`, i] as const));
  let t = it.departAt / 1000;
  let plannedEnd = it.departAt / 1000;
  let waitErrS = 0,
    rideErrS = 0,
    rides = 0;
  for (const l of it.legs) {
    if (l.kind === 'walk') {
      t += (l.arriveAt - l.departAt) / 1000;
      plannedEnd = l.arriveAt / 1000;
      continue;
    }
    const pi = patternOf.get(`${l.routeId}:${l.direction}`);
    if (pi === undefined || !trips.has(pi)) return { failed: 'unobserved', waitErrS, rideErrS };
    // Keep the planner's own slack between the previous leg and this bus. At a change the router's readyAt is the arrival at the stop,
    // before its TRANSFER_BUFFER_S, which the rider needs here too (the oracle applies it as well).
    const arrived = t + Math.max(0, l.readyAt / 1000 - plannedEnd);
    const ready = arrived + (rides > 0 ? TRANSFER_BUFFER_S : 0);
    const trip = trips.next(pi, l.boarding, ready, l.alighting);
    if (!trip || trip.at[l.boarding]! - ready > REPLAY_MAX_WAIT_S) return { failed: 'noBus', waitErrS, rideErrS };
    waitErrS += trip.at[l.boarding]! - arrived - (l.departAt - l.readyAt) / 1000;
    rides++;
    rideErrS += trip.at[l.alighting]! - trip.at[l.boarding]! - (l.arriveAt - l.departAt) / 1000;
    t = trip.at[l.alighting]!;
    plannedEnd = l.arriveAt / 1000;
  }
  return { arriveAt: t * 1000, waitErrS, rideErrS };
}

/**
 * The earliest arrival the rider could have made that day: a connection scan over the observed trips with at most `maxRides` rides,
 * straight-line walks at both ends (up to ACCESS_MAX_M) and the network's walking changes, each change with TRANSFER_BUFFER_S, as the
 * planner allows. Undefined when no observed trip gets there.
 */
export interface Oracle {
  arriveAt?: number;
  rides: number;
  routes: Id[];
}

export class OracleSearch {
  private readonly c: { trip: number; from: number; to: number; dep: number; arr: number; boardable: boolean }[] = [];
  constructor(
    private readonly net: TransitNetwork,
    private readonly trips: Trip[],
  ) {
    trips.forEach((trip, ti) => {
      const pat = net.patterns[trip.pattern]!;
      for (let i = trip.first; i < trip.last; i++) {
        const u = pat.stops[i]!,
          v = pat.stops[i + 1]!;
        if (u < 0 || v < 0) continue;
        this.c.push({ trip: ti, from: u, to: v, dep: trip.at[i]!, arr: trip.at[i + 1]!, boardable: pat.boardable[i] !== 0 });
      }
    });
    this.c.sort((a, b) => a.dep - b.dep);
  }

  get connections(): number {
    return this.c.length;
  }

  search(from: { lat: number; lon: number }, to: { lat: number; lon: number }, departAt: number, maxRides = 3): Oracle {
    const net = this.net;
    const n = net.ids.length;
    const t0 = departAt / 1000;
    const walkOnly = walkSeconds(distM(from.lat, from.lon, to.lat, to.lon));
    let best = walkOnly <= WALK_ONLY_MAX_S ? t0 + walkOnly : Infinity;
    let bestTrace: { rides: number; routes: Id[] } | undefined;
    // ready[k][s]: earliest time at s, ready to board ride k+1.
    const ready = Array.from({ length: maxRides }, () => new Float64Array(n).fill(Infinity));
    for (const a of stopsNear(net, from.lat, from.lon, ACCESS_MAX_M)) ready[0]![a.stop] = t0 + walkSeconds(a.m);
    const egress = new Map<number, number>();
    for (const e of stopsNear(net, to.lat, to.lon, ACCESS_MAX_M)) egress.set(e.stop, walkSeconds(e.m));
    // Round on each trip (rides so far, counting it), and how it was boarded, for the route list.
    const tripRound = new Int8Array(this.trips.length).fill(-1);
    const tripFrom = new Int32Array(this.trips.length).fill(-1); // previous trip, -1 from the origin
    const arrivedBy = Array.from({ length: maxRides }, () => new Int32Array(n).fill(-1)); // trip that reached ready[k+1][s]
    const pruneAt = t0 + 4 * 3600;
    // Binary search the first connection at or after t0.
    let lo = 0,
      hi = this.c.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (this.c[m]!.dep < t0) lo = m + 1;
      else hi = m;
    }
    for (let ci = lo; ci < this.c.length; ci++) {
      const c = this.c[ci]!;
      if (c.dep >= best || c.dep > pruneAt) break;
      let r = tripRound[c.trip]!;
      if (c.boardable && (r < 0 || r > 0)) {
        // Board here if this stop is ready at a lower round than the trip already has.
        for (let k = 0; k < (r < 0 ? maxRides : r); k++)
          if (ready[k]![c.from]! <= c.dep) {
            r = k;
            tripRound[c.trip] = k;
            tripFrom[c.trip] = k === 0 ? -1 : arrivedBy[k - 1]![c.from]!;
            break;
          }
      }
      if (r < 0) continue;
      const e = egress.get(c.to);
      if (e !== undefined && c.arr + e < best) {
        best = c.arr + e;
        // The chain of trips as it stands now (a later connection may re-board one of them at a lower round).
        const routes: Id[] = [];
        for (let tr = c.trip, guard = 0; tr >= 0 && guard < maxRides; tr = tripFrom[tr]!, guard++)
          routes.unshift(net.patterns[this.trips[tr]!.pattern]!.routeId);
        bestTrace = { rides: r + 1, routes };
      }
      if (r + 1 >= maxRides) continue;
      const nextReady = ready[r + 1]!;
      const atStop = c.arr + TRANSFER_BUFFER_S;
      if (atStop < nextReady[c.to]!) {
        nextReady[c.to] = atStop;
        arrivedBy[r]![c.to] = c.trip;
      }
      for (let x = net.transfersAt[c.to]!; x < net.transfersAt[c.to + 1]!; x++) {
        const w = net.transferTo[x]!;
        const tw = c.arr + net.transferS[x]! + TRANSFER_BUFFER_S;
        if (tw < nextReady[w]!) {
          nextReady[w] = tw;
          arrivedBy[r]![w] = c.trip;
        }
      }
    }
    if (best === Infinity) return { rides: 0, routes: [] };
    if (!bestTrace) return { arriveAt: best * 1000, rides: 0, routes: [] };
    return { arriveAt: best * 1000, rides: bestTrace.rides, routes: bestTrace.routes };
  }
}

/** The planner's ride-time estimates against observed ride times, between consecutive observed positions of each trip. */
export interface HopStats {
  /** By local hour (0–23): number of observed rides, and percentiles of observed / estimated seconds. */
  byHour: { hour: number; n: number; p10: number; p50: number; p90: number }[];
  all: { n: number; p10: number; p50: number; p90: number };
}

export function hopStats(net: TransitNetwork, trips: Trip[], minEstimateS = 120): HopStats {
  const ratios: number[][] = Array.from({ length: 24 }, () => []);
  for (const trip of trips) {
    const pat = net.patterns[trip.pattern]!;
    // Rides of at least minEstimateS (several stops): single hops are dominated by GPS timing noise.
    let a = trip.firstObserved;
    for (let b = a + 1; b <= trip.last; b++) {
      const est = pat.at[b]! - pat.at[a]!;
      if (est < minEstimateS) continue;
      const obs = trip.at[b]! - trip.at[a]!;
      if (obs > 0 && Number.isFinite(obs)) ratios[(taipeiLocal(trip.at[a]! * 1000).minute / 60) | 0]!.push(obs / est);
      a = b;
    }
  }
  const q = (xs: number[], p: number) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(p * xs.length))]! : NaN);
  const sum = (xs: number[]) => {
    xs.sort((x, y) => x - y);
    return { n: xs.length, p10: round2(q(xs, 0.1)), p50: round2(q(xs, 0.5)), p90: round2(q(xs, 0.9)) };
  };
  return {
    byHour: ratios.map((xs, hour) => ({ hour, ...sum(xs) })).filter(h => h.n > 0),
    all: sum(ratios.flat()),
  };
}
const round2 = (x: number) => Math.round(x * 100) / 100;

export interface ReplayCase {
  id: string;
  departAt: number;
  plan: Plan;
}
export interface ReplayResult {
  id: string;
  options: number;
  empty?: Plan['empty'];
  /** The planner's first option. */
  planned?: { arriveAt: number; transfers: number; routes: Id[]; busLegs: number };
  realized?: Realized;
  /** The best of all offered options, as realized (the rider who picks well). */
  bestOfferedAt?: number;
  oracle: Oracle;
}

export function replayCase(
  net: TransitNetwork,
  trips: TripIndex,
  oracle: OracleSearch,
  c: ReplayCase,
  ends: { from: { lat: number; lon: number }; to: { lat: number; lon: number } },
  maxRides = 3,
): ReplayResult {
  const o = oracle.search(ends.from, ends.to, c.departAt, maxRides);
  const first = c.plan.itineraries[0];
  const out: ReplayResult = { id: c.id, options: c.plan.itineraries.length, empty: c.plan.empty, oracle: o };
  if (!first) return out;
  // Rides in order, trains included (metro:… ids).
  const routes = first.legs.flatMap(l => (l.kind === 'walk' ? [] : [l.routeId]));
  out.planned = { arriveAt: first.arriveAt, transfers: first.transfers, routes, busLegs: first.legs.filter(l => l.kind === 'bus').length };
  out.realized = realize(net, trips, first);
  const all = c.plan.itineraries.map(it => realize(net, trips, it).arriveAt).filter((x): x is number => x !== undefined);
  if (all.length) out.bestOfferedAt = Math.min(...all);
  return out;
}

export interface ReplaySummary {
  cases: number;
  planned: number;
  /** Cases whose first option could be followed on observed buses. */
  realized: number;
  unobserved: number;
  noBus: number;
  /** Realized minus shown arrival, minutes. */
  promiseMin: { p10: number; p50: number; p90: number };
  /** Share of realized cases arriving more than 5 / 10 minutes after the time shown. */
  lateOver5: number;
  lateOver10: number;
  /** Realized first option minus the best possible arrival, minutes (cases with both). */
  regretMin: { p50: number; p75: number; p90: number };
  /** Share of those within 5 / 10 minutes of the best possible. */
  regretWithin5: number;
  regretWithin10: number;
  /** Same, for the best of the offered options. */
  bestOfferedRegretMin: { p50: number; p90: number };
  /** Cases whose followed option beat the best possible by over a minute: should be 0 (the replay and the oracle share their rules). */
  beatBest: number;
  /** Cases the buses could serve (the best possible used a bus) but the planner offered no bus option. */
  missed: number;
  waitErrMin: { p50: number; p90: number };
  rideErrMin: { p50: number; p90: number };
}

export function summarize(results: ReplayResult[]): ReplaySummary {
  const pct = (xs: number[], p: number) => {
    if (!xs.length) return NaN;
    const s = [...xs].sort((a, b) => a - b);
    return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]! * 10) / 10;
  };
  const share = (xs: number[], f: (x: number) => boolean) =>
    xs.length ? Math.round((xs.filter(f).length / xs.length) * 1000) / 1000 : NaN;
  const done = results.filter(r => r.realized?.arriveAt !== undefined);
  const promise = done.map(r => (r.realized!.arriveAt! - r.planned!.arriveAt) / 60_000);
  const withOracle = done.filter(r => r.oracle.arriveAt !== undefined);
  // Not clamped at 0: an option that beats the best possible would mean the replay and the oracle disagree on the rules.
  const regret = withOracle.map(r => (r.realized!.arriveAt! - r.oracle.arriveAt!) / 60_000);
  const bestOffered = results
    .filter(r => r.bestOfferedAt !== undefined && r.oracle.arriveAt !== undefined)
    .map(r => (r.bestOfferedAt! - r.oracle.arriveAt!) / 60_000);
  const waits = done.filter(r => r.planned!.routes.length > 0).map(r => r.realized!.waitErrS / 60);
  const rides = done.filter(r => r.planned!.routes.length > 0).map(r => r.realized!.rideErrS / 60);
  return {
    cases: results.length,
    planned: results.filter(r => r.planned).length,
    realized: done.length,
    unobserved: results.filter(r => r.realized?.failed === 'unobserved').length,
    noBus: results.filter(r => r.realized?.failed === 'noBus').length,
    promiseMin: { p10: pct(promise, 0.1), p50: pct(promise, 0.5), p90: pct(promise, 0.9) },
    lateOver5: share(promise, x => x > 5),
    lateOver10: share(promise, x => x > 10),
    regretMin: { p50: pct(regret, 0.5), p75: pct(regret, 0.75), p90: pct(regret, 0.9) },
    regretWithin5: share(regret, x => x <= 5),
    regretWithin10: share(regret, x => x <= 10),
    bestOfferedRegretMin: { p50: pct(bestOffered, 0.5), p90: pct(bestOffered, 0.9) },
    beatBest: regret.filter(x => x < -1).length,
    missed: results.filter(r => r.oracle.rides > 0 && !(r.planned && r.planned.routes.length > 0)).length,
    waitErrMin: { p50: pct(waits, 0.5), p90: pct(waits, 0.9) },
    rideErrMin: { p50: pct(rides, 0.5), p90: pct(rides, 0.9) },
  };
}

/** Parse the passes file: CSV with a header `route,dir,stop,bus,t` (ids as the app spells them, t in epoch seconds). */
export function parsePasses(csv: string): Pass[] {
  const lines = csv.replace(/^\uFEFF/, '').split('\n');
  const head = lines[0]!.trim().split(',');
  const ix = (k: string) => {
    const i = head.indexOf(k);
    if (i < 0) throw new Error(`passes file: no ${k} column (want route,dir,stop,bus,t)`);
    return i;
  };
  const [r, d, s, b, t] = ['route', 'dir', 'stop', 'bus', 't'].map(ix) as [number, number, number, number, number];
  const out: Pass[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line) continue;
    const f = line.split(',');
    if (!Number.isFinite(Number.parseFloat(f[t] ?? ''))) continue;
    out.push({ routeId: f[r]!, direction: f[d] === '1' ? 1 : 0, stopId: f[s]!, busId: f[b]!, t: Number(f[t]) });
  }
  return out;
}
