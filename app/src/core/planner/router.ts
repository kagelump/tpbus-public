// The journey planner's router (#364): from a point to a point, by bus and on foot, on the phone (owner decision 2026-12-11).
//
// It is round-based (RAPTOR, Delling et al. 2012): round k finds the earliest arrival at every stop with k rides, so the rounds give
// the trade-off between arriving sooner and changing buses less, at no extra cost. Taipei's buses run to headways, not timetables,
// so instead of trips the router boards a pattern at "ready time + expected wait" from a `WaitProvider` (timing.ts); a later stop of
// the same pattern may board an earlier bus when its own wait is shorter.
//
// Every number it returns is an estimate: straight-line walks (core/walk.ts), distance-based ride times (network.ts) and expected
// waits whose source each leg names. Showing them honestly (約, ranges, the live/headway mark) is the UI's job; the router never
// rounds an estimate into a promise. Pure: no DOM, no map, no network, no clock (the request carries the departure time).
import type { CandidateKey } from '../journey-controller';
import { distM } from '../geo';
import type { Direction, Id } from '../types';
import { WALK_DETOUR } from '../walk';
import { stopsNear, walkSeconds, type TransitNetwork } from './network';
import { headwayWait, type WaitProvider, type WaitSource } from './timing';

export interface LatLon {
  lat: number;
  lon: number;
}

export interface PlanRequest {
  from: LatLon;
  to: LatLon;
  /** Epoch ms. */
  departAt: number;
  /** Most changes of bus (default 2: three rides). */
  maxTransfers?: number;
  /** Farthest straight-line walk to the first stop and from the last (default ACCESS_MAX_M). */
  accessM?: number;
}

export interface PlanOptions {
  wait?: WaitProvider;
  /** Walks by the walking graph (#362); without it, straight lines × WALK_DETOUR (core/walk.ts). */
  walks?: PlannerWalks;
}

/** One walk's numbers, as core/walking reports them. */
export interface WalkInfo {
  s: number;
  m: number;
  source: 'routed' | 'straight';
  /** How many seconds `s` may be off either way. */
  uncertaintyS: number;
}

/**
 * The walking graph as the planner uses it: core/walking's WalkProvider, with the targets it prepared for this network's stops
 * (`provider.targets(net.lat, net.lon)`, so target k is stop k). Structural, so core/planner does not depend on core/walking.
 */
export interface PlannerWalks {
  targets: unknown;
  provider: {
    reachTimes(
      point: LatLon,
      targets: never,
      maxS: number,
      opts?: { toPoint?: boolean; maxM?: number },
    ): {
      target: ArrayLike<number>;
      s: ArrayLike<number>;
      walkOf(k: number): WalkInfo;
    };
    walk(from: LatLon, to: LatLon, maxS?: number): WalkInfo | null;
  };
}

/** A leg's end: the request's origin or destination, or a stop (a location id). */
export type LegEnd =
  { kind: 'origin' | 'destination'; lat: number; lon: number } | { kind: 'stop'; locationId: Id; lat: number; lon: number };

export interface WalkLeg {
  kind: 'walk';
  from: LegEnd;
  to: LegEnd;
  /** Straight-line metres between the ends, whatever the walk's source. */
  straightM: number;
  departAt: number;
  arriveAt: number;
  /** The walk by the walking graph, when one was used for this leg (absent: straight-line estimate, core/walk.ts). */
  walk?: WalkInfo;
}

export interface BusLeg {
  kind: 'bus';
  routeId: Id;
  direction: Direction;
  /** Displayed occurrences on the route direction, as the journey controller and reminder key them. */
  boarding: number;
  alighting: number;
  from: LegEnd & { kind: 'stop' };
  to: LegEnd & { kind: 'stop' };
  /** When the rider reaches the stop, when the bus is expected to leave it, and when it reaches the get-off stop. Epoch ms. */
  readyAt: number;
  departAt: number;
  arriveAt: number;
  wait: WaitSource;
  /** Upper bound of the wait in seconds, when the source gives one. */
  maxWaitS?: number;
  /** The route's published mean headway in seconds, when the wait came from it. */
  headwayS?: number;
  /** A live bus reached with little time to spare (live.ts CATCH_MARGIN_S): the rider may miss it. */
  tight?: boolean;
  /** Other routes from the same boarding stop to the same get-off stop ("也可搭"), by route id; absent when there are none. */
  alsoRoutes?: Id[];
}

export type Leg = WalkLeg | BusLeg;

export interface Itinerary {
  departAt: number;
  arriveAt: number;
  legs: Leg[];
  /** Changes of bus (rides − 1; 0 for a walk). */
  transfers: number;
  walkS: number;
  waitS: number;
  rideS: number;
}

export interface Plan {
  /** Pareto-optimal on (arrival, transfers, walking), sooner first; a walk-only option when it is short enough. */
  itineraries: Itinerary[];
  /** Why there is nothing, when there is nothing. */
  empty?: 'noStopsNearOrigin' | 'noStopsNearDestination' | 'noRoute';
}

/** Farthest straight-line walk to the first stop and from the last: core/walk.ts's reach. */
export const ACCESS_MAX_M = 1000;
/** Time to allow for crossing to the next bus at a change, on top of the walk. */
export const TRANSFER_BUFFER_S = 60;
/** A walk-only option is offered up to this long. */
export const WALK_ONLY_MAX_S = 25 * 60;

/** The candidate for the journey controller (D9) of a bus leg. */
export const candidateKey = (leg: BusLeg): CandidateKey => ({
  routeId: leg.routeId,
  direction: leg.direction,
  boarding: leg.boarding,
  alighting: leg.alighting,
});

const INF = Number.POSITIVE_INFINITY;

interface RideParent {
  pattern: number;
  boardPos: number;
  alightPos: number;
  ready: number;
  depart: number;
  wait: WaitSource;
  maxWaitS?: number;
  headwayS?: number;
  tight?: boolean;
}
/** How a stop became ready to board in a round: from the origin on foot, or from the round's ride arrival at `stop` (then a walk). */
interface ReadyParent {
  round: number; // -1: walked from the origin
  stop: number; // the stop the ride arrived at (round ≥ 0), or the stop itself for the origin
  walkM: number;
  walk?: () => WalkInfo;
}

/** A stop within walking reach of the origin (or of the destination, walking from it). */
interface EndStop {
  stop: number;
  s: number;
  straightM: number;
  walk?: () => WalkInfo;
}

const served = (net: TransitNetwork, s: number) => net.patternsAt[s + 1]! > net.patternsAt[s]!;

/** Stops a walk of at most `accessM` straight-line metres (or its walking time, by the graph) from `p`, or to it. */
function endStops(net: TransitNetwork, p: LatLon, accessM: number, walks: PlannerWalks | undefined, toPoint: boolean): EndStop[] {
  if (!walks)
    return stopsNear(net, p.lat, p.lon, accessM)
      .filter(a => served(net, a.stop))
      .map(a => ({ stop: a.stop, s: walkSeconds(a.m), straightM: a.m }));
  const r = walks.provider.reachTimes(p, walks.targets as never, walkSeconds(accessM), { toPoint, maxM: accessM * WALK_DETOUR });
  const out: EndStop[] = [];
  for (let k = 0; k < r.target.length; k++) {
    const stop = r.target[k]!;
    if (!served(net, stop)) continue;
    out.push({ stop, s: r.s[k]!, straightM: distM(p.lat, p.lon, net.lat[stop]!, net.lon[stop]!), walk: () => r.walkOf(k) });
  }
  return out;
}

/**
 * The second, shorter-walk search: RAPTOR proper optimises arrival and rides only, so walking is a third criterion by a second pass
 * that may only walk this far to the first stop and from the last. Its options join the first pass's where nothing beats them on all
 * three (arrival, changes, walking); about doubles the planning time (still tens of ms on the full two-city network).
 */
export const SHORT_ACCESS_M = 350;
/** Walking within this many seconds counts as equal when comparing options (straight-line walks are rough). */
const WALK_SAME_S = 60;

export function plan(net: TransitNetwork, req: PlanRequest, opts: PlanOptions = {}): Plan {
  const wait = opts.wait ?? headwayWait;
  const accessM = req.accessM ?? ACCESS_MAX_M;
  const t0 = req.departAt / 1000;
  const itineraries: Itinerary[] = [];
  const directM = distM(req.from.lat, req.from.lon, req.to.lat, req.to.lon);
  const routed = opts.walks?.provider.walk(req.from, req.to, WALK_ONLY_MAX_S) ?? null;
  const walkOnly = routed ? routed.s : walkSeconds(directM);
  const origin: LegEnd = { kind: 'origin', ...pick(req.from) };
  const destination: LegEnd = { kind: 'destination', ...pick(req.to) };
  if (walkOnly <= WALK_ONLY_MAX_S) {
    itineraries.push(
      summarise([
        {
          kind: 'walk',
          from: origin,
          to: destination,
          straightM: directM,
          departAt: req.departAt,
          arriveAt: (t0 + walkOnly) * 1000,
          ...(routed ? { walk: routed } : {}),
        },
      ]),
    );
  }
  const first = raptor(net, req, wait, accessM, itineraries.length ? t0 + walkOnly : INF, opts.walks);
  if (first.empty) return { itineraries, empty: itineraries.length ? undefined : first.empty };
  const rides = [...first.itineraries];
  const leastWalk = Math.min(...rides.map(it => it.walkS));
  if (accessM > SHORT_ACCESS_M && leastWalk > walkSeconds(SHORT_ACCESS_M) / 2) {
    const second = raptor(net, req, wait, SHORT_ACCESS_M, itineraries.length ? t0 + walkOnly : INF, opts.walks);
    rides.push(...second.itineraries);
  }
  itineraries.push(...paretoFront(rides));
  itineraries.sort((a, b) => a.arriveAt - b.arriveAt || a.transfers - b.transfers || a.walkS - b.walkS);
  return { itineraries, empty: itineraries.length ? undefined : 'noRoute' };
}

const itineraryKey = (it: Itinerary) =>
  it.legs.map(l => (l.kind === 'bus' ? `${l.routeId}:${l.direction}:${l.boarding}-${l.alighting}` : 'w')).join('|');

/** Options no other beats on arrival, changes and walking at once; duplicates dropped. */
function paretoFront(its: Itinerary[]): Itinerary[] {
  const seen = new Set<string>();
  const unique = its.filter(it => {
    const k = itineraryKey(it);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const beats = (a: Itinerary, b: Itinerary) =>
    a.arriveAt <= b.arriveAt &&
    a.transfers <= b.transfers &&
    a.walkS <= b.walkS + WALK_SAME_S &&
    (a.arriveAt < b.arriveAt || a.transfers < b.transfers || a.walkS + WALK_SAME_S < b.walkS);
  return unique.filter(b => !unique.some(a => a !== b && beats(a, b)));
}

/** One RAPTOR search: the earliest arrival for each number of rides, walking at most `accessM` at either end. Bus options only. */
function raptor(
  net: TransitNetwork,
  req: PlanRequest,
  wait: WaitProvider,
  accessM: number,
  beat: number,
  walks: PlannerWalks | undefined,
): { itineraries: Itinerary[]; empty?: Plan['empty'] } {
  const rounds = Math.max(1, Math.min(5, (req.maxTransfers ?? 2) + 1));
  const n = net.ids.length;
  const t0 = req.departAt / 1000; // seconds; internal times are epoch seconds
  const itineraries: Itinerary[] = [];
  const origin: LegEnd = { kind: 'origin', ...pick(req.from) };
  const destination: LegEnd = { kind: 'destination', ...pick(req.to) };

  const access = endStops(net, req.from, accessM, walks, false);
  const egress = endStops(net, req.to, accessM, walks, true);
  if (!access.length) return { itineraries, empty: 'noStopsNearOrigin' };
  if (!egress.length) return { itineraries, empty: 'noStopsNearDestination' };
  const egressS = new Map<number, number>();
  const egressBy = new Map<number, EndStop>();
  for (const e of egress) {
    egressS.set(e.stop, e.s);
    egressBy.set(e.stop, e);
  }

  // ready[k][s]: earliest time at s, ready to board a (k+1)-th ride. ready[0] is the walk from the origin.
  const ready: Float64Array[] = [new Float64Array(n).fill(INF)];
  const readyFrom: (ReadyParent | undefined)[][] = [[]];
  const marked = new Uint8Array(n);
  for (const a of access) {
    ready[0]![a.stop] = t0 + a.s;
    readyFrom[0]![a.stop] = { round: -1, stop: a.stop, walkM: a.straightM, ...(a.walk ? { walk: a.walk } : {}) };
    marked[a.stop] = 1;
  }
  const bestArrive = new Float64Array(n).fill(INF);
  const rideFrom: (RideParent | undefined)[][] = [];
  const arriveAt: Float64Array[] = [];
  let bestTarget = beat;
  const results: { round: number; stop: number; at: number }[] = [];

  for (let k = 0; k < rounds; k++) {
    // Patterns through a marked stop, from their earliest marked position.
    const from = new Map<number, number>();
    for (let s = 0; s < n; s++) {
      if (!marked[s]) continue;
      for (let e = net.patternsAt[s]!; e < net.patternsAt[s + 1]!; e++) {
        const p = net.patternOf[e]!,
          pos = net.positionOf[e]!;
        const was = from.get(p);
        if (was === undefined || pos < was) from.set(p, pos);
      }
    }
    marked.fill(0);
    const prevReady = ready[k]!;
    const arr = new Float64Array(n).fill(INF);
    const parents: (RideParent | undefined)[] = [];
    for (const [pi, start] of from) {
      const p = net.patterns[pi]!;
      let board = -1;
      let boardDepart = 0;
      let boardInfo: RideParent | undefined;
      for (let pos = start; pos < p.stops.length; pos++) {
        const s = p.stops[pos]!;
        if (s < 0) continue;
        if (board >= 0) {
          const t = boardDepart + (p.at[pos]! - p.at[board]!);
          if (t < arr[s]! && t < bestArrive[s]! && t < bestTarget) {
            arr[s] = t;
            bestArrive[s] = t;
            parents[s] = { ...boardInfo!, alightPos: pos };
            marked[s] = 1;
          }
        }
        const r = prevReady[s]!;
        if (r === INF || !p.boardable[pos]) continue;
        const w = wait(p, pos, r * 1000);
        if (!w) continue;
        const dep = r + w.waitS;
        if (board < 0 || dep < boardDepart + (p.at[pos]! - p.at[board]!)) {
          board = pos;
          boardDepart = dep;
          boardInfo = {
            pattern: pi,
            boardPos: pos,
            alightPos: pos,
            ready: r,
            depart: dep,
            wait: w.source,
            maxWaitS: w.maxS,
            headwayS: w.headwayS,
            tight: w.tight,
          };
        }
      }
    }
    rideFrom.push(parents);
    arriveAt.push(arr);

    // Can the destination be reached sooner after this many rides?
    let roundBest: { stop: number; at: number } | null = null;
    for (const [s, ws] of egressS) {
      const t = arr[s]! + ws;
      if (t < bestTarget && (!roundBest || t < roundBest.at)) roundBest = { stop: s, at: t };
    }
    if (roundBest) {
      bestTarget = roundBest.at;
      results.push({ round: k, ...roundBest });
    }
    if (k === rounds - 1) break;

    // Ready for the next ride: where this round's rides arrived (after a buffer), and the stops a short walk from there.
    const next = Float64Array.from(prevReady);
    const nextFrom = readyFrom[k]!.slice();
    const improve = (t: number, at: number, parent: ReadyParent) => {
      if (at < next[t]! && at < bestTarget) {
        next[t] = at;
        nextFrom[t] = parent;
        marked[t] = 1;
      }
    };
    marked.fill(0);
    for (let s = 0; s < n; s++) {
      const a = arr[s]!;
      if (a === INF) continue;
      improve(s, a + TRANSFER_BUFFER_S, { round: k, stop: s, walkM: 0 });
      for (let e = net.transfersAt[s]!; e < net.transfersAt[s + 1]!; e++) {
        const t = net.transferTo[e]!;
        const secs = net.transferS[e]!;
        improve(t, a + secs + TRANSFER_BUFFER_S, { round: k, stop: s, walkM: 0 });
      }
    }
    ready.push(next);
    readyFrom.push(nextFrom);
    if (!marked.some(m => m === 1)) break;
  }

  for (const res of results) {
    const legs = rebuild(net, req, res, rideFrom, readyFrom, egressBy, origin, destination);
    if (legs) itineraries.push(summarise(legs, req.departAt));
  }
  return { itineraries, empty: itineraries.length ? undefined : 'noRoute' };
}

/** A routed transfer's share of its time that may be off either way (core/walking's pace spread); a straight one's. */
const ROUTED_TRANSFER_SPREAD = 0.15;
const STRAIGHT_TRANSFER_SPREAD = 0.4;

/** The walking graph's numbers for the transfer from stop `a` to stop `b`, when the network has them (withWalkTransfers). */
function transferWalkInfo(net: TransitNetwork, a: number, b: number): { walk?: WalkInfo } {
  if (!net.transferWalk) return {};
  for (let e = net.transfersAt[a]!; e < net.transfersAt[a + 1]!; e++) {
    if (net.transferTo[e] !== b) continue;
    const s = net.transferS[e]!;
    const routed = net.transferWalk.routed[e] === 1;
    return {
      walk: {
        s,
        m: net.transferWalk.m[e]!,
        source: routed ? 'routed' : 'straight',
        uncertaintyS: s * (routed ? ROUTED_TRANSFER_SPREAD : STRAIGHT_TRANSFER_SPREAD),
      },
    };
  }
  return {};
}

/** Other routes that board at `board` and later reach `alight` (one per route; the ridden pattern excluded). */
function alsoRoutes(net: TransitNetwork, ridden: number, board: number, alight: number): { alsoRoutes?: Id[] } {
  const own = net.patterns[ridden]!.routeId;
  const out: Id[] = [];
  for (let e = net.patternsAt[board]!; e < net.patternsAt[board + 1]!; e++) {
    const pi = net.patternOf[e]!;
    if (pi === ridden) continue;
    const p = net.patterns[pi]!;
    const pos = net.positionOf[e]!;
    if (p.routeId === own || out.includes(p.routeId) || !p.boardable[pos]) continue;
    for (let q = pos + 1; q < p.stops.length; q++)
      if (p.stops[q] === alight) {
        out.push(p.routeId);
        break;
      }
  }
  return out.length ? { alsoRoutes: out } : {};
}

const pick = (p: LatLon) => ({ lat: p.lat, lon: p.lon });

function stopEnd(net: TransitNetwork, s: number): LegEnd & { kind: 'stop' } {
  return { kind: 'stop', locationId: net.ids[s]!, lat: net.lat[s]!, lon: net.lon[s]! };
}

function rebuild(
  net: TransitNetwork,
  req: PlanRequest,
  res: { round: number; stop: number; at: number },
  rideFrom: (RideParent | undefined)[][],
  readyFrom: (ReadyParent | undefined)[][],
  egressBy: Map<number, EndStop>,
  origin: LegEnd,
  destination: LegEnd,
): Leg[] | null {
  const legs: Leg[] = [];
  const last = stopEnd(net, res.stop);
  const out = egressBy.get(res.stop)!;
  legs.push({
    kind: 'walk',
    from: last,
    to: destination,
    straightM: distM(last.lat, last.lon, destination.lat, destination.lon),
    departAt: (res.at - out.s) * 1000,
    arriveAt: res.at * 1000,
    ...(out.walk ? { walk: out.walk() } : {}),
  });
  let round = res.round;
  let stop = res.stop;
  for (let guard = 0; guard < 8; guard++) {
    const ride = rideFrom[round]?.[stop];
    if (!ride) return null;
    const p = net.patterns[ride.pattern]!;
    const boardStop = p.stops[ride.boardPos]!;
    const how = readyFrom[round]?.[boardStop];
    if (!how) return null;
    // At a change, the buffer is time at the stop: it shows as waiting, not walking.
    const reached = how.round < 0 ? ride.ready : ride.ready - TRANSFER_BUFFER_S;
    legs.push({
      kind: 'bus',
      routeId: p.routeId,
      direction: p.direction,
      boarding: ride.boardPos,
      alighting: ride.alightPos,
      from: stopEnd(net, boardStop),
      to: stopEnd(net, stop),
      readyAt: reached * 1000,
      departAt: ride.depart * 1000,
      arriveAt: (ride.depart + (p.at[ride.alightPos]! - p.at[ride.boardPos]!)) * 1000,
      wait: ride.wait,
      ...(ride.maxWaitS !== undefined ? { maxWaitS: ride.maxWaitS } : {}),
      ...(ride.headwayS !== undefined ? { headwayS: ride.headwayS } : {}),
      ...(ride.tight ? { tight: true } : {}),
      ...alsoRoutes(net, ride.pattern, boardStop, stop),
    });
    if (how.round < 0) {
      const to = stopEnd(net, boardStop);
      legs.push({
        kind: 'walk',
        from: origin,
        to,
        straightM: how.walkM,
        departAt: req.departAt,
        arriveAt: ride.ready * 1000,
        ...(how.walk ? { walk: how.walk() } : {}),
      });
      break;
    }
    if (how.stop !== boardStop) {
      const from = stopEnd(net, how.stop);
      const arrived = rideArrival(net, rideFrom[how.round]![how.stop]!);
      const to = stopEnd(net, boardStop);
      legs.push({
        kind: 'walk',
        from,
        to,
        straightM: distM(from.lat, from.lon, to.lat, to.lon),
        departAt: arrived * 1000,
        arriveAt: reached * 1000,
        ...transferWalkInfo(net, how.stop, boardStop),
      });
    }
    round = how.round;
    stop = how.stop;
  }
  legs.reverse();
  // Drop zero-length walks (a stop right at the origin or destination).
  return legs.filter(l => l.kind === 'bus' || l.arriveAt > l.departAt || l.straightM > 1);
}

function rideArrival(net: TransitNetwork, ride: RideParent): number {
  const p = net.patterns[ride.pattern]!;
  return ride.depart + (p.at[ride.alightPos]! - p.at[ride.boardPos]!);
}

function summarise(legs: Leg[], departAt = legs[0]!.departAt): Itinerary {
  let walkS = 0,
    waitS = 0,
    rideS = 0,
    rides = 0;
  for (const l of legs) {
    if (l.kind === 'walk') walkS += (l.arriveAt - l.departAt) / 1000;
    else {
      rides++;
      waitS += (l.departAt - l.readyAt) / 1000;
      rideS += (l.arriveAt - l.departAt) / 1000;
    }
  }
  return {
    departAt,
    arriveAt: legs[legs.length - 1]!.arriveAt,
    legs,
    transfers: Math.max(0, rides - 1),
    walkS,
    waitS,
    rideS,
  };
}
