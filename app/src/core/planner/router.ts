// The journey planner's router: from a point to a point, by bus and on foot, on the phone (owner decision 2026-12-11).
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
import { isSecondBuilding } from '../metro';
import type { Direction, Id } from '../types';
import { WALK_DETOUR } from '../walk';
import { SAME_STATION_M, stopsNear, walkSeconds, type Pattern, type TransitNetwork } from './network';
import { headwayWait, type Closing, type WaitEstimate, type WaitProvider, type WaitSource } from './timing';
import { allRail, RAIL_KEEP_S, railPath } from './rail';

type RailExitPoint = { label: string; lat: number; lon: number; station?: string };

export interface LatLon {
  lat: number;
  lon: number;
}

/**
 * A trip end: a point, and the MRT station it is when the rider picked one (`station`: its TDX StationID). A station end starts or ends
 * the trip on the train: no walk and no street-to-platform time at that station.
 */
export interface PlanEnd extends LatLon {
  station?: string;
  /**
   * The station was chosen by name, not by its disc: every station of its complex is it (台北車站: the BL/R and the Airport MRT ones). A
   * start that is the second building's (isSecondBuilding: 新埔民生, A1) was named as that one, and is only it.
   */
  anyPlatform?: boolean;
  /** A place the place data files as a train station, whose StationID it does not know: `stationOf` finds it. */
  transit?: boolean;
  /** A bus stop chosen by name: its poles (core/planner/poles), each of which is the end itself, with no walk to or from it. */
  poles?: readonly (LatLon & { id: Id })[];
  /** A pin dropped on the map or a bus stop: at a station's building, it is that station's exits near it (`stationExits`). */
  onMap?: boolean;
}

/** A station row's name, as the planner's recents kept it before rows carried the StationID (metroFullName; place rows have a POI id). */
const STATION_ROW = /^捷運.+站$| Station$/;

/** What a trip end says about being a station, when it does (any shape: a plan endpoint, a search row). */
export function stationEnd(
  e: { station?: string; anyPlatform?: boolean; transit?: boolean; kind?: string; name?: string; poiId?: string } | null | undefined,
): Omit<PlanEnd, keyof LatLon> {
  if (e?.station) return { station: e.station, ...(e.anyPlatform ? { anyPlatform: true } : {}) };
  if (e?.transit) return { transit: true };
  if (e?.kind === 'place' && !e.poiId && STATION_ROW.test(e.name ?? '')) return { transit: true, anyPlatform: true };
  return e?.kind === 'pin' || e?.kind === 'stop' ? { onMap: true } : {};
}

export interface PlanRequest {
  from: PlanEnd;
  to: PlanEnd;
  /** Epoch ms. */
  departAt: number;
  /** Most changes of bus (default 2: three rides). */
  maxTransfers?: number;
  /** Farthest straight-line walk to the first stop and from the last (default ACCESS_MAX_M). */
  accessM?: number;
}

export interface PlanOptions {
  wait?: WaitProvider;
  /** Walks by the walking graph; without it, straight lines × WALK_DETOUR (core/walk.ts). */
  walks?: PlannerWalks;
  /** Only the way that arrives soonest is wanted (core/planner/first.ts): no search for a bus about to leave or a shorter walk. */
  soonest?: boolean;
  /** Leave out the direct bus of unknown times that stands beside a long wait (GUESS_BESIDE_S): one to be on time with is not guessed. */
  noGuessBeside?: boolean;
  /**
   * Only the way with these rides, by their stops, however much sooner another or the walk would be (a trip under way: the one its rider
   * picked). `elsewhere`: its first route may also be boarded at another of its stops.
   */
  way?: { rides: readonly RideLeg[]; elsewhere?: boolean };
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

/**
 * A leg's end: the request's origin or destination, or a stop (a location id). An MRT station (`metro:<StationID>`) also carries its
 * names (the bus index does not know it) and, at the street end of a walk, the exit to use.
 */
export type LegEnd =
  | { kind: 'origin' | 'destination'; lat: number; lon: number }
  | {
      kind: 'stop';
      locationId: Id;
      lat: number;
      lon: number;
      station?: { zh: string; en: string };
      exit?: string;
      exitAt?: { lat: number; lon: number };
    };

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
  /**
   * A change of MRT line inside one station complex: the published walking minutes (`estimated`: no published figure, the build's
   * estimate), and whether it passes fare gates (to the Airport MRT or a light rail). Its time is the whole change, not a street walk.
   */
  change?: { estimated: boolean; throughGates: boolean };
  /** Seconds of this walk spent between street and platform (an MRT station at either end): already in its times. */
  platformS?: number;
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
  /** Seconds after `readyAt` allowed for the change (TRANSFER_BUFFER_S), before the wait starts; absent on the first ride. */
  bufferS?: number;
  departAt: number;
  arriveAt: number;
  wait: WaitSource;
  /** Upper bound of the wait in seconds, when the source gives one. */
  maxWaitS?: number;
  /** The route's published mean headway in seconds, when the wait came from it. */
  headwayS?: number;
  /** A live bus reached with little time to spare (live.ts CATCH_MARGIN_S): the rider may miss it. */
  tight?: boolean;
  /** The bus is the day's last one there (core/last-bus). Only when that is sure. */
  last?: true;
  /** Nothing says when this bus comes (`WaitEstimate.guess`): the wait only ranks the trip and is never shown, nor any time after it. */
  guess?: true;
  /** The bus is the route's last by its published hours (`WaitEstimate.closing`), with no other route that runs on to take instead. */
  closing?: Closing;
  /** When the day's last bus is due at the boarding stop (epoch ms), near the end of service: the latest of the routes that do the ride. */
  lastBusAt?: number;
  /** The live bus waited for may be that one (`WaitEstimate.maybeLast`). */
  maybeLast?: true;
  /** Other routes from the same boarding stop to the same get-off stop ("也可搭"), by route id; absent when there are none. */
  alsoRoutes?: Id[];
}

/**
 * A ride on the MRT or light rail (core/planner/rail.ts). Its times are always the timetable's (`wait: 'headway'`): there is no live
 * train data, so a rail leg never carries a countdown.
 */
export interface RailLeg {
  kind: 'rail';
  /** `metro:<pattern id>` (`metro:R-1:0`). */
  routeId: Id;
  direction: Direction;
  /** Positions on the pattern. */
  boarding: number;
  alighting: number;
  from: LegEnd & { kind: 'stop' };
  to: LegEnd & { kind: 'stop' };
  readyAt: number;
  /** Seconds after `readyAt` allowed for the change (TRANSFER_BUFFER_S), before the wait starts; absent on the first ride. */
  bufferS?: number;
  departAt: number;
  arriveAt: number;
  wait: WaitSource;
  maxWaitS?: number;
  /** The expected gap between trains the rider can take here, in seconds (services sharing the track combined). */
  headwayS?: number;
  /** TDX LineID (`R`, `BL`, `A`) and its official colour. */
  line: string;
  colour: string;
  /** The Airport MRT's express (直達車). */
  express: boolean;
  /** When the last train the rider can take leaves the boarding station tonight (epoch ms), when known. */
  lastTrainAt?: number;
  /** Where the trains the rider can take run to: the farthest end among them (往 淡水). */
  toward: { zh: string; en: string };
  /** Stations ridden. */
  stops: number;
  /** The ride on the map, [lon, lat], along the track. */
  path: [number, number][];
  /**
   * The first ride of a trip from a station chosen by name, when it leaves from its second building: the walk there from the lines of
   * the other one (`R`, `BL`; `from`: where that is), which the trip does not count, as the name does not say where the rider is.
   */
  notCounted?: { s: number; lines: string[]; from: LatLon; change: NonNullable<WalkLeg['change']> };
}

export type Leg = WalkLeg | BusLeg | RailLeg;
/** A ride: a bus or a train. */
export type RideLeg = BusLeg | RailLeg;

export interface Itinerary {
  departAt: number;
  arriveAt: number;
  legs: Leg[];
  /** Changes of bus or train (rides − 1; 0 for a walk). */
  transfers: number;
  walkS: number;
  waitS: number;
  rideS: number;
}

export interface Plan {
  /** Pareto-optimal on (arrival, transfers, walking), sooner first; a walk-only option when it is short enough. */
  itineraries: Itinerary[];
  /**
   * Beside those, a rare bus leaving about now, which the rider may just miss (its first ride is `tight`) and which would get them there
   * far sooner (LEAVING_GAIN_S, LEAVING_WALK_GAIN_S). Never one to count on: it is shown below them.
   */
  leaving?: Itinerary;
  /** Made to be there by this time (core/planner/arrive-by.ts): its options leave at different times, the latest first. */
  arriveBy?: number;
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
  last?: true;
  guess?: true;
  closing?: Closing;
  maybeLast?: true;
  lastAt?: number;
  /** The published trip ridden (`WaitEstimate.tripAt`). */
  tripAt?: readonly (number | null)[];
}
/** How a stop became ready to board in a round: from the origin on foot, or from the round's ride arrival at `stop` (then a walk). */
interface ReadyParent {
  round: number; // -1: walked from the origin
  stop: number; // the stop the ride arrived at (round ≥ 0), or the stop itself for the origin
  walkM: number;
  walk?: () => WalkInfo;
  /** Seconds of standing time at the change included in the ready time (TRANSFER_BUFFER_S; 0 for an MRT line change). */
  bufferS?: number;
  /** An MRT line change (rail.change*): its edge. */
  change?: { estimated: boolean; throughGates: boolean };
  /** The street end of the walk from the origin is a station's exit. */
  exit?: RailExitPoint;
  platformS?: number;
  /** A street walk between two stops: its transfer edge (net.transferTo index), for the exits it walks between. */
  edge?: number;
}

/** A stop within walking reach of the origin (or of the destination, walking from it). */
interface EndStop {
  stop: number;
  s: number;
  straightM: number;
  walk?: () => WalkInfo;
  /** An MRT station: the exit walked to and the street-to-platform seconds included in `s`. */
  exit?: RailExitPoint;
  platformS?: number;
  /** Not a street walk but the published change from the station end to its complex's other building (WalkLeg.change). */
  change?: WalkLeg['change'];
}

const served = (net: TransitNetwork, s: number) => net.patternsAt[s + 1]! > net.patternsAt[s]!;

/** A point this close to a station's building or one of its own exits is at the station: a trip to it ends there, no walk (atStation). */
export const AT_STATION_M = 50;
/** A train station of the place data this close to an MRT station's building or exit is that station (its point is off by up to 90 m). */
const PLACE_STATION_M = 100;
/** The exits a pin or a bus stop at a station's building ends a trip at: those this close to it. By a farther one it is walked to. */
const PIN_EXIT_M = 100;

/**
 * The one place that says which MRT station a trip end is, however the rider chose it: by its StationID (a disc, a card, a search row);
 * a train station of the place data (`transit`) by its nearest building or exit, within PLACE_STATION_M. {}: not a station,
 * such as a shop or a bike dock beside one.
 */
export function stationOf(net: TransitNetwork, p: PlanEnd): Omit<PlanEnd, keyof LatLon> {
  if (p.station) return stationEnd(p);
  if (!p.transit) return {};
  const at = nearestStation(net, p, PLACE_STATION_M, true);
  if (!at.station || !p.anyPlatform) return at;
  // An old row is a name too. Its pin was at the first building listed (三重: the Airport MRT's); the name means the metro line's.
  const any = { ...at, anyPlatform: true };
  const main = stationStops(net, any).map(s => net.rail!.stations[net.rail!.stationOf[s]!]!.id);
  return { ...any, station: main.find(id => !isSecondBuilding(id)) ?? at.station };
}

/** The station whose building (with `exits`, or one of its own exits) is nearest to `p`, at most `maxM` away. */
function nearestStation(net: TransitNetwork, p: LatLon, maxM: number, exits: boolean): { station?: string } {
  let best = maxM;
  let id: string | undefined;
  for (const st of net.rail?.stations ?? [])
    for (const x of exits ? [st, ...st.exits] : [st]) {
      const m = distM(p.lat, p.lon, x.lat, x.lon);
      if (m < best || (m === best && id === undefined)) {
        best = m;
        id = st.id;
      }
    }
  return id === undefined ? {} : { station: id };
}

/** The stop indices of the station `id` names and its complex's stations in the same building (in any, for `anyPlatform`). */
function stationStops(net: TransitNetwork, { station: id, anyPlatform }: Omit<PlanEnd, keyof LatLon>): number[] {
  const rail = net.rail;
  const i = id && rail ? (rail.stationIx.get(id) ?? -1) : -1;
  if (i < 0) return [];
  const own = rail!.stations[i]!;
  const out: number[] = [];
  for (let s = 0; s < rail!.stationOf.length; s++) {
    const j = rail!.stationOf[s]!;
    if (j < 0) continue;
    const st = rail!.stations[j]!;
    if (st.complex === own.complex && (anyPlatform || distM(st.lat, st.lon, own.lat, own.lon) <= SAME_STATION_M)) out.push(s);
  }
  return out;
}

/** A station end's street exit, and the stops (location ids) of the building it belongs to: a train to another one is not there yet. */
export interface StationExit extends LatLon {
  of: readonly string[];
}

/**
 * The street exits of a trip end that is a station: those filed under it or its complex's stations that are it too. A pin or a bus stop
 * at a station's building (AT_STATION_M) has that station's near it: a train there ends its trip too.
 */
export function stationExits(net: TransitNetwork, p: PlanEnd): StationExit[] {
  const end = stationOf(net, p);
  const at = end.station ? end : p.onMap ? nearestStation(net, p, AT_STATION_M, false) : {};
  const exits = stationStops(net, at).flatMap(s => {
    const st = net.rail!.stations[net.rail!.stationOf[s]!]!;
    const of = stationStops(net, { station: st.id }).map(i => net.ids[i]!);
    return st.exits.filter(x => x.station === undefined || x.station === st.id).map(x => ({ ...pick(x), of }));
  });
  return p.onMap ? exits.filter(x => distM(p.lat, p.lon, x.lat, x.lon) <= PIN_EXIT_M) : exits;
}

/** A trip end at the station or stop itself: nothing to walk, no time to the platform. */
const atStop = (stop: number): EndStop => ({ stop, s: 0, straightM: 0 });

/** Stops a walk of at most `accessM` straight-line metres (or its walking time, by the graph) from `p`, or to it. */
function endStops(net: TransitNetwork, end: PlanEnd, accessM: number, walks: PlannerWalks | undefined, toPoint: boolean): EndStop[] {
  const out: EndStop[] = [];
  const seen = new Set<number>();
  const { station, anyPlatform } = stationOf(net, end);
  const p: PlanEnd = { ...pick(end), ...(station ? { station } : {}) };
  // A station end: its own stations are where the trip starts or ends.
  const own = stationStops(net, { station, anyPlatform: anyPlatform && (toPoint || !isSecondBuilding(station!)) });
  for (const stop of own) {
    if (!served(net, stop)) continue;
    seen.add(stop);
    out.push(atStop(stop));
  }
  // A stop chosen by name: any of its poles is it.
  for (const { id } of end.poles ?? []) {
    const stop = net.indexOf.get(id);
    if (stop === undefined || seen.has(stop) || !served(net, stop)) continue;
    seen.add(stop);
    out.push(atStop(stop));
  }
  // Its complex's other buildings (台北車站's Airport MRT, 400 m off): the published change, not a street walk. It is the same both ways.
  const rail = net.rail;
  if (rail) {
    const other = new Map<number, EndStop>();
    for (const a of own)
      for (let e = rail.changeAt[a]!; e < rail.changeAt[a + 1]!; e++) {
        const stop = rail.changeTo[e]!;
        const s = rail.changeS[e]!;
        if (seen.has(stop) || !served(net, stop) || s >= (other.get(stop)?.s ?? Infinity)) continue;
        const change = { estimated: rail.changeEst[e] === 1, throughGates: rail.changeGates[e] === 1 };
        other.set(stop, { stop, s, straightM: distM(p.lat, p.lon, net.lat[stop]!, net.lon[stop]!), change });
      }
    for (const [stop, e] of other) {
      seen.add(stop);
      out.push(e);
    }
  }
  if (walks) {
    const r = walks.provider.reachTimes(p, walks.targets as never, walkSeconds(accessM), { toPoint, maxM: accessM * WALK_DETOUR });
    for (let k = 0; k < r.target.length; k++) {
      const stop = r.target[k]!;
      if (seen.has(stop) || !served(net, stop)) continue;
      const e = atStation(net, p, accessM, toPoint, {
        stop,
        s: r.s[k]!,
        straightM: distM(p.lat, p.lon, net.lat[stop]!, net.lon[stop]!),
        walk: () => r.walkOf(k),
      });
      if (!e) continue;
      seen.add(stop);
      out.push(e);
    }
  }
  // By the straight line: every stop without the walking map; with it, the MRT stations it did not reach by their buildings (a
  // station counts by its nearest exit, which can be in reach when the building is not).
  const extraM = rail ? rail.maxExitOffsetM : 0;
  for (const a of stopsNear(net, p.lat, p.lon, accessM + extraM)) {
    if (seen.has(a.stop) || !served(net, a.stop)) continue;
    const isStation = !!rail && rail.stationOf[a.stop]! >= 0;
    if (walks && !isStation) continue;
    if (!isStation && a.m > accessM) continue;
    const e = atStation(net, p, accessM, toPoint, { stop: a.stop, s: walkSeconds(a.m), straightM: a.m });
    if (e) out.push(e);
  }
  return out;
}

/**
 * An MRT station's end of the walk: to its nearest exit, not its building (the building can be 100 m and more from where one goes in),
 * plus the street-to-platform allowance. The walk's time, metres and straight line move by the difference of the two straight lines.
 * A plain point (no `station`) within AT_STATION_M of the building or one of its own exits (filed under it, or within SAME_STATION_M
 * of it: 紅樹林's light rail lists the MRT's, 180 m off) is at the station. As the destination (`toPoint`) the
 * trip ends there, by that exit; as the start the rider still goes down to the platform, so the allowance stays. Null: its nearest
 * exit is farther than `accessM`. A bus stop as is.
 */
function atStation(net: TransitNetwork, p: PlanEnd, accessM: number, toPoint: boolean, e: EndStop): EndStop | null {
  const rail = net.rail;
  const i = rail ? rail.stationOf[e.stop]! : -1;
  if (!rail || i < 0) return e;
  const st = rail.stations[i]!;
  let best = Infinity;
  let exit: RailExitPoint | undefined;
  // The nearest of the station's own points: its building (no exit), or an exit in the same building.
  let nearM = distM(p.lat, p.lon, st.lat, st.lon);
  let nearExit: RailExitPoint | undefined;
  for (const x of st.exits) {
    const m = distM(p.lat, p.lon, x.lat, x.lon);
    if (m < best) {
      best = m;
      exit = x;
    }
    if (m < nearM && (x.station === st.id || distM(st.lat, st.lon, x.lat, x.lon) <= SAME_STATION_M)) {
      nearM = m;
      nearExit = x;
    }
  }
  if (nearM <= AT_STATION_M && !p.station) {
    if (toPoint) return { ...atStop(e.stop), ...(nearExit ? { exit: nearExit } : {}) };
    return {
      stop: e.stop,
      s: walkSeconds(nearM) + st.platformS,
      straightM: nearM,
      platformS: st.platformS,
      ...(nearExit ? { exit: nearExit } : {}),
    };
  }
  if (!st.exits.length) return e.straightM > accessM ? null : { ...e, s: e.s + st.platformS, platformS: st.platformS };
  if (best > accessM) return null;
  const s = Math.max(walkSeconds(best), e.s + walkSeconds(best) - walkSeconds(e.straightM));
  const delta = s - e.s;
  const walk = e.walk;
  return {
    ...e,
    s: s + st.platformS,
    straightM: best,
    platformS: st.platformS,
    exit: exit!,
    ...(walk
      ? {
          walk: () => {
            const w = walk();
            return { ...w, s: w.s + delta, m: Math.max(best, w.m + (best - e.straightM) * WALK_DETOUR) };
          },
        }
      : {}),
  };
}

/**
 * The second, shorter-walk search: RAPTOR proper optimises arrival and rides only, so walking is a third criterion by a second pass
 * that may only walk this far to the first stop and from the last. Its options join the first pass's where nothing beats them on all
 * three (arrival, changes, walking), as do those of a third that counts the walking itself (`countWalk`). Each adds about half the first
 * pass's time or less (all of it still tens of ms on the full two-city network).
 */
export const SHORT_ACCESS_M = 350;
/**
 * No change is made at a stop that takes the trip far out of its way: to there and on to the destination, in straight lines, is more than
 * DETOUR_TIMES the straight line between the ends and DETOUR_M. Kaohsiung to Tainan (41 km) through Hsinchu at night is 540 km; a way
 * round the mountains, or by a hub behind the start, stays well under it.
 */
const DETOUR_TIMES = 4;
const DETOUR_M = 30_000;
/** Walking within this many seconds counts as equal when comparing options (straight-line walks are rough). */
const WALK_SAME_S = 60;

/**
 * Two stops of a route whose times for the bus differ by no more than this (seconds) are met by the same bus: the rider boards where they
 * walk less. Without it, a rounding error in listed times sends them on to the next stop to board there.
 */
const SAME_BUS_S = 30;
/**
 * The same for two live times: each is given in whole minutes, and the ride between is an estimate. So this, and the ride again (in
 * traffic) for a bus due later at the second stop, or up to this again for one due sooner: on a longer way round it is another bus.
 */
const SAME_LIVE_BUS_S = 90;
/** A live bus further off than this many times the ride from the stop before has not passed that one yet (rides are slower in traffic). */
const STILL_TO_COME = 1.5;

/** A bus the rider may just miss is worth showing beside the options they can count on when it arrives this much sooner than every ride. */
const LEAVING_GAIN_S = 60 * 60;
/** And this much sooner than the walk, where the whole trip can be walked. */
const LEAVING_WALK_GAIN_S = 10 * 60;

export function plan(net: TransitNetwork, req: PlanRequest, opts: PlanOptions = {}): Plan {
  const wait = opts.wait ?? headwayWait;
  const accessM = req.accessM ?? ACCESS_MAX_M;
  if (opts.way) return raptor(net, req, wait, accessM, INF, opts.walks, { way: opts.way });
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
  if (first.empty && first.empty !== 'noRoute') return { itineraries, empty: itineraries.length ? undefined : first.empty };
  const rides = [...first.itineraries];
  if (opts.soonest) return { itineraries: [...itineraries, ...rides] };
  const leavingNow = (beat: number) =>
    raptor(net, req, (p, pos, readyAt, ctx) => wait(p, pos, readyAt, { ...ctx, lastChance: true }), accessM, beat, opts.walks).itineraries;
  // No way the rider can count on, not even on foot: a bus leaving about now is still worth running for (marked `tight`).
  if (!rides.length && !itineraries.length) rides.push(...leavingNow(INF));
  if (!rides.length && !itineraries.length) return { itineraries, empty: 'noRoute' };
  // Beside surer options it stands apart (`leaving`): it may be gone already, and among them it would come first.
  const beat = Math.min(
    ...rides.map(it => it.arriveAt / 1000 - LEAVING_GAIN_S),
    ...itineraries.map(it => it.arriveAt / 1000 - LEAVING_WALK_GAIN_S),
  );
  // The fewest changes first; a trip too short to save that much is not searched again.
  const leaving = beat > t0 ? leavingNow(beat).find(it => it.legs.some(l => l.kind === 'bus' && l.tight)) : undefined;
  const beside = leaving ? { leaving } : {};
  if (!rides.length) return { itineraries, ...beside };
  // Walking on the street only: a station's street-to-platform time is not a walk a shorter-walk search could save.
  const leastWalk = Math.min(...rides.map(it => it.walkS - platformSeconds(it)));
  if (accessM > SHORT_ACCESS_M && leastWalk > walkSeconds(SHORT_ACCESS_M) / 2) {
    const second = raptor(net, req, wait, SHORT_ACCESS_M, itineraries.length ? t0 + walkOnly : INF, opts.walks);
    rides.push(...second.itineraries);
  }
  // Each search keeps only the soonest for its number of rides, so a train a minute sooner by a long walk hides the bus from door to door,
  // also when both walks are short ones. One more counts a second on foot as a second later.
  if (rides.some(it => it.walkS - platformSeconds(it) > walkSeconds(SHORT_ACCESS_M) / 2))
    rides.push(
      ...raptor(net, req, wait, accessM, itineraries.length ? t0 + 2 * walkOnly : INF, opts.walks, { countWalk: true }).itineraries.filter(
        it => !itineraries.length || it.arriveAt < (t0 + walkOnly) * 1000,
      ),
    );
  // RAPTOR keeps one option per number of rides, so a bus a few minutes faster on paper (a coach's ride time is a straight-line
  // guess) drops the train trip with as many changes. The trains alone are searched too, so that trip can stand beside it (paretoFront).
  if (net.rail && rides.some(it => !allRail(it))) {
    const trains = raptor(net, req, wait, accessM, itineraries.length ? t0 + walkOnly : INF, opts.walks, { only: p => !!p.rail });
    rides.push(...trains.itineraries);
  }
  // In the same way a guessed wait may only look sooner than a bus whose time is known: the known ones are searched alone too.
  if (rides.some(unsure)) {
    const known: WaitProvider = (p, pos, readyAt, ctx) => {
      const w = wait(p, pos, readyAt, ctx);
      return w?.guess ? null : w;
    };
    rides.push(...raptor(net, req, known, accessM, itineraries.length ? t0 + walkOnly : INF, opts.walks).itineraries);
  }
  // Nor may a last bus that may have passed hide a way without one.
  if (rides.some(closes)) {
    const open: WaitProvider = (p, pos, readyAt, ctx) => {
      const w = wait(p, pos, readyAt, ctx);
      return w?.closing?.gone ? null : w;
    };
    rides.push(...raptor(net, req, open, accessM, itineraries.length ? t0 + walkOnly : INF, opts.walks).itineraries);
  }
  const front = paretoFront(rides);
  // A bus nobody can say the time of counts as a long wait, so a coach in 43 minutes hides one that may come any minute. They are searched
  // alone when it would save much if it came at once.
  const surely = Math.min(...[...itineraries, ...front].map(it => (unsure(it) ? Infinity : it.arriveAt)));
  if (!opts.noGuessBeside && front.length && !front.some(unsure) && surely - req.departAt > GUESS_BESIDE_S * 1000) {
    const guessed: WaitProvider = (p, pos, readyAt, ctx) => {
      const w = wait(p, pos, readyAt, ctx);
      return w?.guess ? w : null;
    };
    const direct = raptor(net, req, guessed, accessM, INF, opts.walks).itineraries.find(it => it.transfers === 0);
    if (direct && !closes(direct) && surely - atOnce(direct) >= GUESS_BESIDE_S * 1000) front.push(direct);
  }
  itineraries.push(...front);
  itineraries.sort((a, b) => a.arriveAt - b.arriveAt || a.transfers - b.transfers || a.walkS - b.walkS);
  return { itineraries, ...beside };
}

const itineraryKey = (it: Itinerary) =>
  it.legs.map(l => (l.kind !== 'walk' ? `${l.routeId}:${l.direction}:${l.boarding}-${l.alighting}` : 'w')).join('|');

export { RAIL_KEEP_S };

/** An itinerary with a bus nobody can say the time of (BusLeg.guess): how long it takes is not known. */
export const unsure = (it: Pick<Itinerary, 'legs'>): boolean => it.legs.some(l => l.kind === 'bus' && !!l.guess);

/** An itinerary with a last bus that may have passed already (BusLeg.closing). */
export const closes = (it: Pick<Itinerary, 'legs'>): boolean => it.legs.some(l => l.kind === 'bus' && !!l.closing?.gone);
/** Such a one is shown below a way without one that arrives up to this much later, and never hides it. */
export const CLOSING_GAIN_S = 30 * 60;

/** When an itinerary arrives if each guessed wait is as long as it is taken to get (`maxWaitS`). */
export const latest = (it: Itinerary): number =>
  it.arriveAt + it.legs.reduce((ms, l) => ms + (l.kind === 'bus' && l.guess ? (l.maxWaitS ?? 0) * 1000 - (l.departAt - l.readyAt) : 0), 0);

/** When it arrives if every bus of unknown times came at once. */
const atOnce = (it: Itinerary): number =>
  it.arriveAt - it.legs.reduce((ms, l) => ms + (l.kind === 'bus' && l.guess ? l.departAt - l.readyAt : 0), 0);
/** A direct bus of unknown times is listed beside the ways whose times are known when it would arrive this much sooner if it came at once. */
export const GUESS_BESIDE_S = 20 * 60;

/** With this much in hand even at its longest wait, a trip with a guessed one leads the plan sheet (features/plan/model presentPlan). */
export const GUESS_GAIN_S = 5 * 60;

/**
 * Options no other beats on arrival, changes and walking at once; duplicates dropped. Against an all-rail option, an option using a
 * bus with no fewer changes beats it only by arriving RAIL_KEEP_S sooner. One with a guessed wait beats one
 * whose times are known only if it arrives GUESS_GAIN_S sooner with its longest wait too: no 4-hour way round is shown for being sure of
 * its times, and none is lost to one that the plan sheet lists below the known ones. One with a last bus that may have passed beats one
 * without only by CLOSING_GAIN_S.
 */
function paretoFront(its: Itinerary[]): Itinerary[] {
  const seen = new Set<string>();
  const unique = its.filter(it => {
    const k = itineraryKey(it);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const rail = unique.map(allRail);
  const guessed = unique.map(unsure);
  const beats = (i: number, j: number) => {
    const a = unique[i]!,
      b = unique[j]!;
    const arriveAt = guessed[i] && !guessed[j] ? latest(a) : a.arriveAt;
    const guess = Math.max(guessed[i] && !guessed[j] ? GUESS_GAIN_S : 0, closes(a) && !closes(b) ? CLOSING_GAIN_S : 0) * 1000;
    const margin = rail[j] && !rail[i] && a.transfers >= b.transfers ? Math.max(guess, RAIL_KEEP_S * 1000) : guess;
    return (
      arriveAt + margin <= b.arriveAt &&
      a.transfers <= b.transfers &&
      a.walkS <= b.walkS + WALK_SAME_S &&
      (arriveAt + margin < b.arriveAt || a.transfers < b.transfers || a.walkS + WALK_SAME_S < b.walkS)
    );
  };
  return unique.filter((_, j) => !unique.some((_, i) => i !== j && beats(i, j)));
}

/**
 * One RAPTOR search: the earliest arrival for each number of rides, walking at most `accessM` at either end, if before `beat`. With `only`,
 * it rides only the patterns that pass it. With `way`, only its rides, in order. With `countWalk`, "earliest" (and `beat`) is the time
 * plus all the walking up to there: the cost of the comments below; without it, just the time.
 */
function raptor(
  net: TransitNetwork,
  req: PlanRequest,
  wait: WaitProvider,
  accessM: number,
  beat: number,
  walks: PlannerWalks | undefined,
  { only, way, countWalk = false }: { only?: (p: Pattern) => boolean; way?: PlanOptions['way']; countWalk?: boolean } = {},
): { itineraries: Itinerary[]; empty?: Plan['empty'] } {
  const rounds = way?.rides.length ?? Math.max(1, Math.min(5, (req.maxTransfers ?? 2) + 1));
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
  // walked[k][s]: the seconds on foot of that way to s, when they count (else 0).
  const walked: Float64Array[] = [new Float64Array(n)];
  const foot = (s: number) => (countWalk ? s : 0);
  const marked = new Uint8Array(n);
  for (const a of access) {
    ready[0]![a.stop] = t0 + a.s;
    walked[0]![a.stop] = foot(a.s);
    readyFrom[0]![a.stop] = {
      round: -1,
      stop: a.stop,
      walkM: a.straightM,
      ...(a.walk ? { walk: a.walk } : {}),
      ...(a.exit ? { exit: a.exit } : {}),
      ...(a.change ? { change: a.change } : {}),
      ...(a.platformS ? { platformS: a.platformS } : {}),
    };
    marked[a.stop] = 1;
  }
  // The stops at the start of the trip. No later ride goes past one: the rider would have gone away only to come back on a bus (or train)
  // they could have waited for there. Not by `way`, whose rider is on it already.
  const atStart = new Uint8Array(n);
  if (!way) for (const a of access) if (a.s <= walkSeconds(SHORT_ACCESS_M)) atStart[a.stop] = 1;
  const mostM = DETOUR_TIMES * distM(req.from.lat, req.from.lon, req.to.lat, req.to.lon) + DETOUR_M;
  const farOut = (s: number) =>
    !way && distM(req.from.lat, req.from.lon, net.lat[s]!, net.lon[s]!) + distM(net.lat[s]!, net.lon[s]!, req.to.lat, req.to.lon) > mostM;
  const bestCost = new Float64Array(n).fill(INF);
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
        if (only && !only(net.patterns[p]!)) continue;
        const was = from.get(p);
        if (was === undefined || pos < was) from.set(p, pos);
      }
    }
    marked.fill(0);
    const prevReady = ready[k]!;
    const prevWalked = walked[k]!;
    const arr = new Float64Array(n).fill(INF);
    const arrWalked = new Float64Array(n);
    const parents: (RideParent | undefined)[] = [];
    const as = way?.rides[k];
    for (const [pi, start] of from) {
      const p = net.patterns[pi]!;
      let board = -1;
      let boardDepart = 0;
      let boardWalkS = 0;
      let boardWalked = 0;
      let boardInfo: RideParent | undefined;
      for (let pos = start; pos < p.stops.length; pos++) {
        const s = p.stops[pos]!;
        if (s < 0) continue;
        if (k && atStart[s] && p.boardable[pos]) board = -1;
        if (board >= 0 && (!as || net.ids[s] === as.to.locationId)) {
          const t = boardDepart + rideS(p, board, pos, boardInfo!.tripAt);
          const cost = t + boardWalked;
          if (cost < bestCost[s]! && cost < bestTarget) {
            arr[s] = t;
            arrWalked[s] = boardWalked;
            bestCost[s] = cost;
            parents[s] = { ...boardInfo!, alightPos: pos };
            marked[s] = 1;
          }
        }
        const r = prevReady[s]!;
        if (r === INF || !p.boardable[pos] || (k && farOut(s))) continue;
        // Still on foot from the origin: the first round boarded here, or a stop before for the same bus. A later one would only undo that.
        if (k && readyFrom[k]![s]!.round < 0) continue;
        if (as && net.ids[s] !== as.from.locationId && !(way.elsewhere && !k && p.routeId === as.routeId)) continue;
        const w = wait(p, pos, r * 1000, { rides: k });
        if (!w) continue;
        const dep = r + w.waitS;
        // The bus boarded so far, here; and how much sooner this stop's own is.
        const between = board < 0 ? 0 : rideS(p, board, pos, boardInfo!.tripAt);
        const sooner = board < 0 ? INF : boardDepart + between - dep;
        const live = board >= 0 && w.source === 'live' && boardInfo!.wait === 'live';
        // Due here after the stop before, and later than a bus that had passed that one would take: it is still to come there.
        const toCome = live && dep >= boardDepart && dep - t0 >= between * STILL_TO_COME;
        const same = toCome ? INF : live ? SAME_LIVE_BUS_S + Math.min(between, SAME_LIVE_BUS_S) : SAME_BUS_S;
        const sameLater = live ? SAME_LIVE_BUS_S + between : SAME_BUS_S;
        // The walk to this stop, from the origin or the last ride.
        const by = readyFrom[k]![s]!;
        const walkS = r - (by.round < 0 ? t0 : arriveAt[by.round]![by.stop]!);
        if (sooner + boardWalked - prevWalked[s]! > same || (sooner >= -sameLater && walkS < boardWalkS)) {
          board = pos;
          boardWalkS = walkS;
          boardWalked = prevWalked[s]!;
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
            last: w.last,
            guess: w.guess,
            closing: w.closing,
            lastAt: w.lastAt,
            maybeLast: w.maybeLast,
            tripAt: w.tripAt,
          };
        }
      }
    }
    rideFrom.push(parents);
    arriveAt.push(arr);

    // Can the destination be reached sooner after this many rides?
    let roundBest: { stop: number; at: number; cost: number } | null = null;
    for (const [s, ws] of way && k < rounds - 1 ? [] : egressS) {
      const t = arr[s]! + ws;
      const cost = t + arrWalked[s]! + foot(ws);
      if (cost < bestTarget && (!roundBest || cost < roundBest.cost)) roundBest = { stop: s, at: t, cost };
    }
    if (roundBest) {
      bestTarget = roundBest.cost;
      results.push({ round: k, stop: roundBest.stop, at: roundBest.at });
    }
    if (k === rounds - 1) break;

    // Ready for the next ride: where this round's rides arrived (after a buffer), and the stops a short walk from there.
    // By `way` only from this ride's end: not on foot past it to the next.
    const next = way ? new Float64Array(n).fill(INF) : Float64Array.from(prevReady);
    const nextWalked = Float64Array.from(prevWalked);
    const nextFrom = readyFrom[k]!.slice();
    /** Ready at `t`, `walkS` of the way there from this round's ride on foot. */
    const improve = (t: number, at: number, walkS: number, parent: ReadyParent) => {
      const onFoot = arrWalked[parent.stop]! + foot(walkS);
      const cost = at + onFoot;
      if (cost < next[t]! + nextWalked[t]! && cost < bestTarget) {
        next[t] = at;
        nextWalked[t] = onFoot;
        nextFrom[t] = parent;
        marked[t] = 1;
      }
    };
    marked.fill(0);
    const rail = net.rail;
    for (let s = 0; s < n; s++) {
      const a = arr[s]!;
      if (a === INF) continue;
      improve(s, a + TRANSFER_BUFFER_S, 0, { round: k, stop: s, walkM: 0, bufferS: TRANSFER_BUFFER_S });
      // A street walk out of a station and into another pays each station's street-to-platform allowance.
      const outS = rail ? rail.platformS[s]! : 0;
      for (let e = net.transfersAt[s]!; e < net.transfersAt[s + 1]!; e++) {
        const t = net.transferTo[e]!;
        const plat = outS + (rail ? rail.platformS[t]! : 0);
        const secs = net.transferS[e]! + plat;
        improve(t, a + secs + TRANSFER_BUFFER_S, secs, {
          round: k,
          stop: s,
          walkM: 0,
          bufferS: TRANSFER_BUFFER_S,
          edge: e,
          ...(plat ? { platformS: plat } : {}),
        });
      }
      // A change of MRT line inside a station: the published walk, platform to platform; the wait for the train is the next ride's.
      if (rail)
        for (let e = rail.changeAt[s]!; e < rail.changeAt[s + 1]!; e++)
          improve(rail.changeTo[e]!, a + rail.changeS[e]!, rail.changeS[e]!, {
            round: k,
            stop: s,
            walkM: 0,
            bufferS: 0,
            change: { estimated: rail.changeEst[e] === 1, throughGates: rail.changeGates[e] === 1 },
          });
    }
    ready.push(next);
    walked.push(nextWalked);
    readyFrom.push(nextFrom);
    if (!marked.some(m => m === 1)) break;
  }

  for (const res of results) {
    const legs = rebuild(net, req, wait, res, rideFrom, readyFrom, egressBy, origin, destination);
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

/**
 * Other routes that board at `board` and later reach `alight` (one per route; the ridden pattern excluded), of those with a bus to wait
 * for at `readyAt`: not one that does not run that day, or whose last has gone.
 */
function alsoRoutes(
  net: TransitNetwork,
  ridden: number,
  board: number,
  alight: number,
  wait: WaitProvider,
  readyAt: number,
  rides: number,
  { closing, lastAt, maybeLast }: Pick<WaitEstimate, 'closing' | 'lastAt' | 'maybeLast'>,
): Pick<BusLeg, 'alsoRoutes' | 'closing' | 'lastBusAt' | 'maybeLast'> {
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
        const w = wait(p, pos, readyAt, { rides });
        if (w) out.push(p.routeId);
        if (w && !w.closing) closing = undefined;
        // One that runs on, or may, leaves no last bus to name.
        if (w && lastAt !== undefined) {
          const end = w.last ? readyAt + w.waitS * 1000 : w.lastAt;
          if (end === undefined || end > lastAt) maybeLast = undefined;
          lastAt = end && Math.max(lastAt, end);
        }
        break;
      }
  }
  return {
    ...(out.length ? { alsoRoutes: out } : {}),
    ...(closing ? { closing } : {}),
    ...(lastAt !== undefined ? { lastBusAt: lastAt, ...(maybeLast ? { maybeLast } : {}) } : {}),
  };
}

/** `alsoRoutes` for a ride already chosen, from `readyAt` (core/planner/arrive-by). */
export function othersFor(
  net: TransitNetwork,
  l: Pick<BusLeg, 'from' | 'to' | 'routeId' | 'direction'>,
  wait: WaitProvider,
  readyAt: number,
  rides: number,
  own: Pick<WaitEstimate, 'closing' | 'lastAt' | 'maybeLast'>,
): Pick<BusLeg, 'alsoRoutes' | 'closing' | 'lastBusAt' | 'maybeLast'> {
  const [board, alight] = [net.indexOf.get(l.from.locationId), net.indexOf.get(l.to.locationId)];
  const ridden = net.patterns.findIndex(p => p.routeId === l.routeId && p.direction === l.direction);
  return board === undefined || alight === undefined || ridden < 0 ? {} : alsoRoutes(net, ridden, board, alight, wait, readyAt, rides, own);
}

const pick = (p: LatLon) => ({ lat: p.lat, lon: p.lon });

function stopEnd(net: TransitNetwork, s: number, exit?: RailExitPoint): LegEnd & { kind: 'stop' } {
  const end: LegEnd & { kind: 'stop' } = { kind: 'stop', locationId: net.ids[s]!, lat: net.lat[s]!, lon: net.lon[s]! };
  const i = net.rail ? net.rail.stationOf[s]! : -1;
  if (i >= 0) {
    const st = net.rail!.stations[i]!;
    end.station = { zh: st.zh, en: st.en };
    if (exit) {
      if (exit.label) end.exit = exit.label;
      end.exitAt = { lat: exit.lat, lon: exit.lon };
    }
  }
  return end;
}

/**
 * Where the trains a rider can take from `board` to `alight` run to. Services of the ridden one's line and kind (express or not) that
 * call at both count: their ends, farthest first, joined by "/" where they differ (往 迴龍/蘆洲 on the trunk two branches share; within
 * a stretch a shorter service also runs, the longer one's end alone: a 北投 train and a 淡水 one both reach 北投 from 大安, 往 淡水).
 */
function towardOf(net: TransitNetwork, ridden: number, board: number, alight: number): { zh: string; en: string } {
  const own = net.patterns[ridden]!;
  const ends = new Map<number, number>(); // end stop → stops from the boarding station
  for (let e = net.patternsAt[board]!; e < net.patternsAt[board + 1]!; e++) {
    const p = net.patterns[net.patternOf[e]!]!;
    if (!p.rail || p.rail.line !== own.rail!.line || p.rail.express !== own.rail!.express) continue;
    if (p.rail.patternId.includes('+')) continue; // a shared trunk ends where its branches part, not where trains run to
    const a = net.positionOf[e]!;
    if (p.stops.indexOf(alight, a + 1) < 0) continue;
    const end = p.stops[p.stops.length - 1]!;
    ends.set(end, Math.max(ends.get(end) ?? 0, p.stops.length - a));
  }
  if (!ends.size) ends.set(own.stops[own.stops.length - 1]!, 0);
  // A service that runs on over all of another's remaining stops (R-1 past R-2's 北投) covers it: keep only ends nothing runs past.
  const list = [...ends.entries()].sort((x, y) => y[1] - x[1]).map(([end]) => end);
  const kept = list.filter(end => !list.some(other => other !== end && runsPast(net, own.rail!.line, end, other)));
  const names = kept.map(end => net.rail!.stations[net.rail!.stationOf[end]!]!);
  return { zh: names.map(n => n.zh).join('/'), en: names.map(n => n.en).join('/') };
}

/** Whether some service of `line` calls at `end` and runs on to `other` (so 往 `other` already says it). */
function runsPast(net: TransitNetwork, line: string, end: number, other: number): boolean {
  for (let e = net.patternsAt[end]!; e < net.patternsAt[end + 1]!; e++) {
    const p = net.patterns[net.patternOf[e]!]!;
    if (!p.rail || p.rail.line !== line || p.rail.patternId.includes('+')) continue;
    if (p.stops[p.stops.length - 1] === other && net.positionOf[e]! < p.stops.length - 1) return true;
  }
  return false;
}

/** RailLeg.notCounted, for a trip that starts with a train at `stop`, no walk before it. */
function notCounted(net: TransitNetwork, from: PlanEnd, stop: number): Pick<RailLeg, 'notCounted'> {
  const rail = net.rail!;
  const st = rail.stations[rail.stationOf[stop]!]!;
  const named = stationOf(net, from);
  // A second building named itself (新埔民生, A1) says where the rider is.
  if (!named.anyPlatform || isSecondBuilding(named.station!) || !isSecondBuilding(st.id)) return {};
  let far: RailLeg['notCounted'];
  for (let e = rail.changeAt[stop]!; e < rail.changeAt[stop + 1]!; e++) {
    const other = rail.stations[rail.stationOf[rail.changeTo[e]!]!]!;
    if (distM(st.lat, st.lon, other.lat, other.lon) <= SAME_STATION_M) continue;
    const change = { estimated: rail.changeEst[e] === 1, throughGates: rail.changeGates[e] === 1 };
    far = {
      s: Math.max(far?.s ?? 0, rail.changeS[e]!),
      lines: [other.id.replace(/\d.*/, ''), ...(far?.lines ?? [])],
      from: pick(other),
      change,
    };
  }
  return far ? { notCounted: far } : {};
}

function rebuild(
  net: TransitNetwork,
  req: PlanRequest,
  wait: WaitProvider,
  res: { round: number; stop: number; at: number },
  rideFrom: (RideParent | undefined)[][],
  readyFrom: (ReadyParent | undefined)[][],
  egressBy: Map<number, EndStop>,
  origin: LegEnd,
  destination: LegEnd,
): Leg[] | null {
  const legs: Leg[] = [];
  const out = egressBy.get(res.stop)!;
  const last = stopEnd(net, res.stop, out.exit);
  legs.push({
    kind: 'walk',
    from: last,
    to: destination,
    // At the station itself (AT_STATION_M, a station end): no walk, so the ride is the last leg.
    straightM: out.straightM && distM(street(last).lat, street(last).lon, destination.lat, destination.lon),
    departAt: (res.at - out.s) * 1000,
    arriveAt: res.at * 1000,
    ...(out.walk ? { walk: out.walk() } : {}),
    ...(out.change ? { change: out.change } : {}),
    ...(out.platformS ? { platformS: out.platformS } : {}),
  });
  /** The ride arriving at `stop` ends there: its get-off end (the exit, for the last ride, from the egress walk). */
  let alightEnd: LegEnd & { kind: 'stop' } = last;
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
    const reached = how.round < 0 ? ride.ready : ride.ready - (how.bufferS ?? TRANSFER_BUFFER_S);
    const boardEnd = stopEnd(
      net,
      boardStop,
      how.round < 0 ? how.exit : how.edge !== undefined ? transferExit(net, boardStop, net.transferEnds?.exitTo[how.edge]) : undefined,
    );
    const times = {
      boarding: ride.boardPos,
      alighting: ride.alightPos,
      from: boardEnd,
      to: alightEnd,
      readyAt: reached * 1000,
      ...(ride.ready > reached ? { bufferS: ride.ready - reached } : {}),
      departAt: ride.depart * 1000,
      arriveAt: rideArrival(net, ride) * 1000,
      wait: ride.wait,
      ...(ride.maxWaitS !== undefined ? { maxWaitS: ride.maxWaitS } : {}),
      ...(ride.headwayS !== undefined ? { headwayS: ride.headwayS } : {}),
    };
    if (p.rail)
      legs.push({
        kind: 'rail',
        routeId: p.routeId,
        direction: p.direction,
        ...times,
        line: p.rail.line,
        colour: p.rail.colour,
        express: p.rail.express,
        ...(ride.lastAt !== undefined ? { lastTrainAt: ride.lastAt } : {}),
        toward: towardOf(net, ride.pattern, boardStop, stop),
        stops: ride.alightPos - ride.boardPos,
        path: railPath(net.rail!, p.rail.line, p.rail.stations, ride.boardPos, ride.alightPos),
        ...(how.round < 0 && !how.walkM ? notCounted(net, req.from, boardStop) : {}),
      });
    else
      legs.push({
        kind: 'bus',
        routeId: p.routeId,
        direction: p.direction,
        ...times,
        ...(ride.tight ? { tight: true } : {}),
        ...(ride.last ? { last: true as const } : {}),
        ...(ride.guess ? { guess: true as const } : {}),
        ...alsoRoutes(net, ride.pattern, boardStop, stop, wait, ride.ready * 1000, round, ride),
      });
    if (how.round < 0) {
      legs.push({
        kind: 'walk',
        from: origin,
        to: boardEnd,
        straightM: how.walkM,
        departAt: req.departAt,
        arriveAt: ride.ready * 1000,
        ...(how.walk ? { walk: how.walk() } : {}),
        ...(how.change ? { change: how.change } : {}),
        ...(how.platformS ? { platformS: how.platformS } : {}),
      });
      break;
    }
    alightEnd = stopEnd(
      net,
      how.stop,
      how.edge !== undefined ? transferExit(net, how.stop, net.transferEnds?.exitFrom[how.edge]) : undefined,
    );
    if (how.stop !== boardStop) {
      const from = alightEnd;
      const arrived = rideArrival(net, rideFrom[how.round]![how.stop]!);
      const to = boardEnd;
      legs.push({
        kind: 'walk',
        from,
        to,
        straightM:
          how.edge !== undefined && net.transferEnds
            ? net.transferEnds.straightM[how.edge]!
            : distM(street(from).lat, street(from).lon, street(to).lat, street(to).lon),
        departAt: arrived * 1000,
        arriveAt: reached * 1000,
        ...(how.change ? { change: how.change } : transferWalkInfo(net, how.stop, boardStop)),
        ...(how.platformS ? { platformS: how.platformS } : {}),
      });
    }
    round = how.round;
    stop = how.stop;
  }
  legs.reverse();
  // Drop zero-length walks (a stop right at the origin or destination).
  return legs.filter(l => l.kind !== 'walk' || l.arriveAt > l.departAt || l.straightM > 1);
}

/** Where a leg end meets the street: a station's exit when the walk uses one, else the stop itself. */
const street = (end: LegEnd): LatLon => (end.kind === 'stop' && end.exitAt ? end.exitAt : end);

/** A station's exit by its index in `exits` (a transfer's end); none for a bus stop or −1. */
function transferExit(net: TransitNetwork, stop: number, ix: number | undefined): RailExitPoint | undefined {
  const r = net.rail ? net.rail.stationOf[stop]! : -1;
  if (r < 0 || ix === undefined || ix < 0) return undefined;
  return net.rail!.stations[r]!.exits[ix];
}

/** Seconds of an itinerary's walks spent between street and platform. */
const platformSeconds = (it: Itinerary): number => it.legs.reduce((t, l) => t + (l.kind === 'walk' ? (l.platformS ?? 0) : 0), 0);

function rideArrival(net: TransitNetwork, ride: RideParent): number {
  return ride.depart + rideS(net.patterns[ride.pattern]!, ride.boardPos, ride.alightPos, ride.tripAt);
}

/** A published ride longer than this (minutes) is a mistake in the timetable (a day added on the way), not a ride. */
const MAX_TRIP_RIDE_MIN = 12 * 60;

/**
 * Seconds on board from position `from` to `to`: by the trip ridden as far as it times the stops, then by the pattern's own times (a stop
 * it leaves untimed comes after the ones before it, however slow the trip).
 */
export function rideS(p: Pattern, from: number, to: number, tripAt?: readonly (number | null)[]): number {
  const seq = tripAt && p.timetable?.seq;
  const a = seq ? tripAt[seq[from]!] : null;
  if (seq && typeof a === 'number')
    for (let q = to; q > from; q--) {
      const b = tripAt[seq[q]!];
      if (typeof b !== 'number') continue;
      if (b < a || b - a > MAX_TRIP_RIDE_MIN) break;
      return (b - a) * 60 + p.at[to]! - p.at[q]!;
    }
  return p.at[to]! - p.at[from]!;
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
