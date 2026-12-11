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
}

/** A leg's end: the request's origin or destination, or a stop (a location id). */
export type LegEnd =
  { kind: 'origin' | 'destination'; lat: number; lon: number } | { kind: 'stop'; locationId: Id; lat: number; lon: number };

export interface WalkLeg {
  kind: 'walk';
  from: LegEnd;
  to: LegEnd;
  /** Straight-line metres; the time assumes a detour (core/walk.ts). Not a walking route. */
  straightM: number;
  departAt: number;
  arriveAt: number;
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
  /** Pareto-optimal on (arrival, transfers), sooner first; a walk-only option when it is short enough. */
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
}
/** How a stop became ready to board in a round: from the origin on foot, or from the round's ride arrival at `stop` (then a walk). */
interface ReadyParent {
  round: number; // -1: walked from the origin
  stop: number; // the stop the ride arrived at (round ≥ 0), or the stop itself for the origin
  walkM: number;
}

export function plan(net: TransitNetwork, req: PlanRequest, opts: PlanOptions = {}): Plan {
  const wait = opts.wait ?? headwayWait;
  const rounds = Math.max(1, Math.min(5, (req.maxTransfers ?? 2) + 1));
  const accessM = req.accessM ?? ACCESS_MAX_M;
  const n = net.ids.length;
  const t0 = req.departAt / 1000; // seconds; internal times are epoch seconds

  const itineraries: Itinerary[] = [];
  const directM = distM(req.from.lat, req.from.lon, req.to.lat, req.to.lon);
  const walkOnly = walkSeconds(directM);
  const origin: LegEnd = { kind: 'origin', ...pick(req.from) };
  const destination: LegEnd = { kind: 'destination', ...pick(req.to) };
  if (walkOnly <= WALK_ONLY_MAX_S) {
    itineraries.push(
      summarise([
        { kind: 'walk', from: origin, to: destination, straightM: directM, departAt: req.departAt, arriveAt: (t0 + walkOnly) * 1000 },
      ]),
    );
  }

  const access = stopsNear(net, req.from.lat, req.from.lon, accessM).filter(a => net.patternsAt[a.stop + 1]! > net.patternsAt[a.stop]!);
  const egress = stopsNear(net, req.to.lat, req.to.lon, accessM).filter(a => net.patternsAt[a.stop + 1]! > net.patternsAt[a.stop]!);
  if (!access.length) return { itineraries, empty: itineraries.length ? undefined : 'noStopsNearOrigin' };
  if (!egress.length) return { itineraries, empty: itineraries.length ? undefined : 'noStopsNearDestination' };
  const egressS = new Map<number, number>();
  for (const e of egress) egressS.set(e.stop, walkSeconds(e.m));

  // ready[k][s]: earliest time at s, ready to board a (k+1)-th ride. ready[0] is the walk from the origin.
  const ready: Float64Array[] = [new Float64Array(n).fill(INF)];
  const readyFrom: (ReadyParent | undefined)[][] = [[]];
  const marked = new Uint8Array(n);
  for (const a of access) {
    ready[0]![a.stop] = t0 + walkSeconds(a.m);
    readyFrom[0]![a.stop] = { round: -1, stop: a.stop, walkM: a.m };
    marked[a.stop] = 1;
  }
  const bestArrive = new Float64Array(n).fill(INF);
  const rideFrom: (RideParent | undefined)[][] = [];
  const arriveAt: Float64Array[] = [];
  let bestTarget = Math.min(INF, itineraries.length ? t0 + walkOnly : INF);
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
    const legs = rebuild(net, req, res, rideFrom, readyFrom, egressS, origin, destination);
    if (legs) itineraries.push(summarise(legs));
  }
  itineraries.sort((a, b) => a.arriveAt - b.arriveAt || a.transfers - b.transfers);
  return { itineraries, empty: itineraries.length ? undefined : 'noRoute' };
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
  egressS: Map<number, number>,
  origin: LegEnd,
  destination: LegEnd,
): Leg[] | null {
  const legs: Leg[] = [];
  const last = stopEnd(net, res.stop);
  legs.push({
    kind: 'walk',
    from: last,
    to: destination,
    straightM: distM(last.lat, last.lon, destination.lat, destination.lon),
    departAt: (res.at - egressS.get(res.stop)!) * 1000,
    arriveAt: res.at * 1000,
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
    });
    if (how.round < 0) {
      const to = stopEnd(net, boardStop);
      legs.push({ kind: 'walk', from: origin, to, straightM: how.walkM, departAt: req.departAt, arriveAt: ride.ready * 1000 });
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

function summarise(legs: Leg[]): Itinerary {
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
    departAt: legs[0]!.departAt,
    arriveAt: legs[legs.length - 1]!.arriveAt,
    legs,
    transfers: Math.max(0, rides - 1),
    walkS,
    waitS,
    rideS,
  };
}
