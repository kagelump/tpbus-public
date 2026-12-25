// The journey planner's view of the bus network: the static index flattened into typed arrays that a round-based
// router can scan quickly. Built once per static index on the device (the owner's decision of 2026-12-11: plan on the phone, over the
// data the app already holds), with no data of its own. Pure: no DOM, no map, no network.
//
// - A *stop* is a physical boarding place (`StopLocation`), never a source stop id: two routes meet at a location, not at a name.
// - A *pattern* is one route direction's stop sequence (`StaticIndex.sequences`), position for position, so a position is the
//   displayed occurrence that the journey controller and the get-off reminder key on (`CandidateKey.boarding` / `alighting`).
// - Ride times between stops are estimated from the straight-line distance (RIDE_* below). They are placeholders until the
//   ETA history or the predictor supplies measured hop times; the router labels every time it shows as an estimate.
import { isPassBy } from '../pass-by';
import { distM } from '../geo';
import type { Direction, Id, RouteService, StaticIndex } from '../types';
import { WALK_DETOUR, WALK_M_PER_MIN } from '../walk';
import type { MetroNetwork, MetroShape } from '../metro';
import type { IntercityTimetable } from '../intercity';
import type { Departures } from './departures';
import {
  railExitLabel,
  railPatternInfo,
  railShortName,
  sharedStretches,
  railStopId,
  stationPlatformS,
  type RailNetworkInfo,
  type RailPatternInfo,
} from './rail';

/** A bus drives about 1.2 times the straight line between two stops. */
export const RIDE_DETOUR = 1.2;
/** Moving speed between stops, before dwell: 20 km/h. */
export const RIDE_M_PER_S = 5.5;
/** Time spent at each intermediate stop (doors, pulling out). */
export const DWELL_S = 20;
/**
 * A hop longer than this (straight line, m) is an express stretch: what is over it runs at EXPRESS_M_PER_S. Fitted to the scheduled
 * coaches' published times, December 2026 (27 km in 36 min, 45 km in 54); the city speed made such hops three times too long.
 */
const EXPRESS_FROM_M = 4000;
/** Straight-line speed of an express stretch (no detour factor on top). */
const EXPRESS_M_PER_S = 18;

/** Estimated seconds of a bus's hop of `m` metres in a straight line, without the dwell. */
export const hopRideS = (m: number): number =>
  (Math.min(m, EXPRESS_FROM_M) * RIDE_DETOUR) / RIDE_M_PER_S + Math.max(0, m - EXPRESS_FROM_M) / EXPRESS_M_PER_S;

/** Two timed stops of one trip further apart than this (minutes) are a mistake in the timetable (a day added on the way). */
const MAX_TIMED_GAP_MIN = 6 * 60;

/**
 * The minutes of one published trip at each index of its direction's sequence, or null when none is published: of the trips that time the
 * most stops (as published rather than interpolated, where there are both), the one of middling length.
 */
function typicalTrip(tt: IntercityTimetable | undefined): (number | null)[] | null {
  const timed = (tt?.trips ?? []).flatMap(t => {
    const known = t.at.filter(x => x !== null);
    if (known.length < 2 || known.some((x, i) => i > 0 && x - known[i - 1]! > MAX_TIMED_GAP_MIN)) return [];
    return [{ at: t.at, n: known.length, est: t.est ? 1 : 0, len: known.at(-1)! - known[0]! }];
  });
  timed.sort((a, b) => b.n - a.n || a.est - b.est || a.len - b.len);
  const same = timed.filter(t => t.n === timed[0]!.n && t.est === timed[0]!.est);
  return same[(same.length - 1) >> 1]?.at ?? null;
}
/** The farthest straight-line walk between two stops that the router treats as a transfer. */
export const TRANSFER_MAX_M = 400;

/** Seconds on foot for a straight-line distance, at the pace and detour of core/walk.ts. */
export const walkSeconds = (straightM: number): number => (straightM * WALK_DETOUR * 60) / WALK_M_PER_MIN;

export interface Pattern {
  routeId: Id;
  direction: Direction;
  /** Stop index of each position (occurrence). */
  stops: Int32Array;
  /** The source stop id of each position: the ETA feeds' join key. */
  stopIds: Id[];
  /** Estimated seconds from the first position to each position. */
  at: Float64Array;
  /** 0 where riders may only get off (an intercity set-down stop). */
  boardable: Uint8Array;
  service: RouteService | null;
  /** The route-level headway (`Route.headway`) when the direction has no service row and the route has one variant. */
  legacyHeadway: string | null;
  /** A rail service (core/planner/rail.ts): its stops are MRT stations, its times the timetable's. Absent for a bus route. */
  rail?: RailPatternInfo;
  /** The live feed says that it does not run on this service day (core/planner/off-today.ts). */
  offDay?: number;
  /** Observed minutes between buses at this time of day (core/planner/ride-times.ts), for routes that publish no headway. */
  measuredHeadwayMin?: number;
  /** The day's published departures of a city route (core/planner/departures.ts): its waits, where it publishes no headway. */
  departures?: Departures;
  /**
   * A scheduled direction's published timetable (`index.intercity.timetable`, as the route page reads it) and each position's index
   * into it (its visit's `seq`): its waits are read from the next departure (timing.ts), not guessed. Absent where none is published.
   */
  timetable?: { tt: IntercityTimetable; seq: Int32Array };
  /** 1 where the ride to this position from the one before is timed by the published timetable, not estimated. Absent: nowhere. */
  published?: Uint8Array;
}

export interface TransitNetwork {
  /** Location id of each stop index. */
  ids: Id[];
  indexOf: Map<Id, number>;
  lat: Float64Array;
  lon: Float64Array;
  patterns: Pattern[];
  /** Patterns through each stop, CSR: entries of stop s are [patternsAt[s], patternsAt[s + 1]); each is (pattern, position). */
  patternsAt: Int32Array;
  patternOf: Int32Array;
  positionOf: Int32Array;
  /** Walking transfers from each stop to other stops within TRANSFER_MAX_M, CSR, with their seconds on foot. */
  transfersAt: Int32Array;
  transferTo: Int32Array;
  transferS: Float32Array;
  /** With the walking graph's transfers (withWalkTransfers): each transfer's metres on foot, and 1 where it was routed along the map. */
  transferWalk?: { m: Float32Array; routed: Uint8Array };
  /**
   * With rail (parallel to transferTo): each transfer's straight-line metres between the points it walks between, and at an MRT
   * station end the exit used (an index into its `exits`; −1: a bus stop, or a station listing no exits).
   */
  transferEnds?: { straightM: Float32Array; exitFrom: Int16Array; exitTo: Int16Array };
  grid: StopGrid;
  /** The MRT and light rail, when the network was built with them (core/planner/rail.ts). */
  rail?: RailNetworkInfo;
}

/** A coarse lat/lon bucket grid over the stops, for "stops within r metres of a point". */
export interface StopGrid {
  cellDeg: number;
  cells: Map<number, number[]>;
}
const GRID_DEG = 0.005; // about 500 m north-south
const cellKey = (iy: number, ix: number): number => iy * 100_000 + ix;

function buildGrid(lat: Float64Array, lon: Float64Array): StopGrid {
  const cells = new Map<number, number[]>();
  for (let s = 0; s < lat.length; s++) {
    const k = cellKey(Math.floor(lat[s]! / GRID_DEG), Math.floor(lon[s]! / GRID_DEG));
    let c = cells.get(k);
    if (!c) cells.set(k, (c = []));
    c.push(s);
  }
  return { cellDeg: GRID_DEG, cells };
}

/** Stops within `radiusM` straight-line metres of a point, with their distances. */
export function stopsNear(net: TransitNetwork, lat: number, lon: number, radiusM: number): { stop: number; m: number }[] {
  const { cellDeg, cells } = net.grid;
  const dy = Math.ceil(radiusM / 111_000 / cellDeg);
  const dx = Math.ceil(radiusM / (111_000 * Math.max(0.1, Math.cos((lat * Math.PI) / 180))) / cellDeg);
  const iy = Math.floor(lat / cellDeg),
    ix = Math.floor(lon / cellDeg);
  const out: { stop: number; m: number }[] = [];
  for (let y = iy - dy; y <= iy + dy; y++)
    for (let x = ix - dx; x <= ix + dx; x++)
      for (const s of cells.get(cellKey(y, x)) ?? []) {
        const m = distM(lat, lon, net.lat[s]!, net.lon[s]!);
        if (m <= radiusM) out.push({ stop: s, m });
      }
  return out.sort((a, b) => a.m - b.m || a.stop - b.stop);
}

/**
 * Routes the planner never offers: sightseeing buses (臺北觀光巴士: a hop-on day ticket, not a ride on a card fare), which would
 * otherwise beat the ordinary bus on the same road (the planner test set: Shilin MRT to the Palace Museum offered 觀光巴士藍線, not 小18).
 * Commuter shuttles (通勤專車) stay: their service window already limits them to the hours they run.
 */
export function plannerSkipsRoute(name: string | undefined): boolean {
  return !!name && /^臺北觀光巴士/.test(name);
}

/**
 * Flatten a static index into the planner's network. With `metro` (the bundled MRT and light-rail network), its stations join as stops
 * (`metro:<StationID>`) and its services as patterns (`metro:<pattern id>`), so one router plans bus, rail and both.
 */
export function buildTransitNetwork(index: StaticIndex, metro: MetroNetwork | null = null): TransitNetwork {
  const ids: Id[] = [];
  const indexOf = new Map<Id, number>();
  const latList: number[] = [],
    lonList: number[] = [];
  for (const loc of Object.values(index.locations)) {
    if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lon) || indexOf.has(loc.id) || isPassBy(loc)) continue;
    indexOf.set(loc.id, ids.length);
    ids.push(loc.id);
    latList.push(loc.lat);
    lonList.push(loc.lon);
  }
  const busStops = ids.length;
  for (const st of metro?.stations ?? []) {
    const id = railStopId(st.id);
    if (indexOf.has(id)) continue;
    indexOf.set(id, ids.length);
    ids.push(id);
    latList.push(st.lat);
    lonList.push(st.lon);
  }
  const lat = Float64Array.from(latList),
    lon = Float64Array.from(lonList);

  const patterns: Pattern[] = [];
  for (const [key, rows] of Object.entries(index.sequences)) {
    if (!Array.isArray(rows)) continue;
    const visits = rows.filter(v => !!v);
    // Positions must stay the displayed occurrences (core/route-detail.ts keeps every non-null row), so a visit whose location is
    // unknown is kept as an unusable position rather than dropped.
    const sep = key.lastIndexOf(':');
    const routeId = key.slice(0, sep);
    const direction = Number(key.slice(sep + 1)) === 1 ? 1 : 0;
    if (plannerSkipsRoute(index.routes[routeId]?.name)) continue;
    const route = index.routes[routeId];
    if (!route || visits.length < 2) continue;
    const stops = new Int32Array(visits.length);
    const at = new Float64Array(visits.length);
    const boardable = new Uint8Array(visits.length);
    const tt = index.intercity?.timetable[key];
    const trip = typicalTrip(tt);
    const published = trip ? new Uint8Array(visits.length) : undefined;
    let prev = -1,
      timed = -1; // the last position the published trip times
    for (let i = 0; i < visits.length; i++) {
      const v = visits[i]!;
      const s = isPassBy(v) ? -1 : (indexOf.get(v.locationId) ?? -1);
      stops[i] = s;
      boardable[i] = s >= 0 && !v.alightOnly ? 1 : 0;
      const min = trip?.[v.seq] ?? null;
      if (i > 0) {
        const was = timed >= 0 ? trip![visits[timed]!.seq]! : null;
        if (min !== null && was !== null) {
          at[i] = Math.max(at[i - 1]!, at[timed]! + (min - was) * 60);
          published!.fill(1, timed + 1, i + 1);
        } else if (isPassBy(v)) {
          at[i] = at[i - 1]!; // driven past without a stop: the next stop's hop covers the whole way
        } else {
          at[i] = at[i - 1]! + (prev >= 0 && s >= 0 ? hopRideS(distM(lat[prev]!, lon[prev]!, lat[s]!, lon[s]!)) : 60) + DWELL_S;
        }
      }
      if (min !== null) timed = i;
      if (s >= 0) prev = s;
    }
    const service = route.service?.[direction] ?? null;
    const legacyHeadway = !service && (route.variants?.length ?? 0) <= 1 ? (route.headway ?? null) : null;
    patterns.push({
      routeId,
      direction,
      stops,
      stopIds: visits.map(v => v.stopId),
      at,
      boardable,
      service,
      legacyHeadway,
      ...(published ? { published } : {}),
      ...(tt ? { timetable: { tt, seq: Int32Array.from(visits, v => v.seq) } } : {}),
    });
  }
  // Each service, and the trunks two branches share before they part (rail.ts sharedStretches: boarded at both branches' frequency).
  const railPatterns = metro
    ? [
        ...metro.patterns.map(mp => ({ mp, info: railPatternInfo(metro, mp) })),
        ...sharedStretches(metro).map(s => ({ mp: s.pattern, info: railPatternInfo(metro, s.pattern, s) })),
      ]
    : [];
  for (const { mp, info } of railPatterns) {
    const stops = Int32Array.from(mp.stations, st => indexOf.get(railStopId(st)) ?? -1);
    if (stops.length < 2 || stops.some(x => x < 0)) continue;
    // Seconds from the train reaching the first station: the runs and the dwells (at[b] − at[a] is the ride from a to b, the dwell at a
    // included: the train stands there while the rider boards; the same as core/metro rideSeconds). A service's first station has none.
    const at = new Float64Array(stops.length);
    for (let i = 1; i < stops.length; i++) at[i] = at[i - 1]! + (mp.dwellSeconds[i - 1] ?? 0) + mp.runSeconds[i - 1]!;
    const boardable = new Uint8Array(stops.length).fill(1);
    boardable[stops.length - 1] = 0;
    patterns.push({
      routeId: railStopId(mp.id),
      direction: mp.direction === 1 ? 1 : 0,
      stops,
      stopIds: [...mp.stations],
      at,
      boardable,
      service: null,
      legacyHeadway: null,
      rail: info,
    });
  }
  // Deterministic order whatever the index's key order: route id, then direction.
  patterns.sort((a, b) => (a.routeId < b.routeId ? -1 : a.routeId > b.routeId ? 1 : a.direction - b.direction));

  const n = ids.length;
  const count = new Int32Array(n + 1);
  for (const p of patterns) for (const s of p.stops) if (s >= 0) count[s + 1]!++;
  for (let s = 0; s < n; s++) count[s + 1]! += count[s]!;
  const patternsAt = Int32Array.from(count);
  const fill = Int32Array.from(count);
  const patternOf = new Int32Array(count[n]!),
    positionOf = new Int32Array(count[n]!);
  patterns.forEach((p, pi) =>
    p.stops.forEach((s, pos) => {
      if (s < 0) return;
      const at = fill[s]!++;
      patternOf[at] = pi;
      positionOf[at] = pos;
    }),
  );

  const grid = buildGrid(lat, lon);
  const net: TransitNetwork = {
    ids,
    indexOf,
    lat,
    lon,
    patterns,
    patternsAt,
    patternOf,
    positionOf,
    transfersAt: new Int32Array(n + 1),
    transferTo: new Int32Array(0),
    transferS: new Float32Array(0),
    grid,
  };
  const rail = metro ? buildRail(metro, ids, indexOf, busStops) : undefined;
  if (rail) net.rail = rail;
  // Only stops some pattern serves can be transfer ends. Two stations of one complex change by its line-change walk (rail.change*),
  // not by a street walk.
  const sameComplex = (a: number, b: number) => {
    if (!rail) return false;
    const x = rail.stationOf[a]!,
      y = rail.stationOf[b]!;
    return x >= 0 && y >= 0 && rail.stations[x]!.complex === rail.stations[y]!.complex;
  };
  const served = (s: number) => patternsAt[s + 1]! > patternsAt[s]!;
  // Street transfers. Between bus stops: the straight line. To or from an MRT station: from or to its nearest exit (a big station's
  // exits are hundreds of metres apart, and its building is not where one goes in), so its candidates are found from each exit.
  const edges: { a: number; b: number; m: number; xa: number; xb: number }[] = [];
  for (let s = 0; s < n; s++) {
    if (!served(s)) continue;
    const r = rail ? rail.stationOf[s]! : -1;
    if (r < 0) {
      for (const { stop, m } of stopsNear(net, lat[s]!, lon[s]!, TRANSFER_MAX_M)) {
        if (stop === s || !served(stop) || (rail && rail.stationOf[stop]! >= 0)) continue; // rail ends: from the station's side
        edges.push({ a: s, b: stop, m, xa: -1, xb: -1 });
      }
      continue;
    }
    const best = new Map<number, { m: number; xa: number; xb: number }>();
    // From each exit (or the building): bus stops within reach of it, and stations whose own exits may be (searched farther).
    for (const [xa, pa] of railPoints(rail!, r))
      for (const { stop, m: md } of stopsNear(net, pa.lat, pa.lon, TRANSFER_MAX_M + rail!.maxExitOffsetM)) {
        if (stop === s || !served(stop) || sameComplex(s, stop)) continue;
        const r2 = rail!.stationOf[stop]!;
        if (r2 < 0 && md > TRANSFER_MAX_M) continue;
        const targets: [number, { lat: number; lon: number }][] =
          r2 >= 0 ? railPoints(rail!, r2) : [[-1, { lat: lat[stop]!, lon: lon[stop]! }]];
        for (const [xb, pb] of targets) {
          const m = distM(pa.lat, pa.lon, pb.lat, pb.lon);
          const was = best.get(stop);
          if (m <= TRANSFER_MAX_M && (!was || m < was.m)) best.set(stop, { m, xa, xb });
        }
      }
    for (const [stop, e] of best) {
      edges.push({ a: s, b: stop, ...e });
      // A bus stop's way to the station is the same walk the other way (two stations each find the other themselves).
      if (rail!.stationOf[stop]! < 0) edges.push({ a: stop, b: s, m: e.m, xa: e.xb, xb: e.xa });
    }
  }
  edges.sort((x, y) => x.a - y.a || x.m - y.m || x.b - y.b);
  let e = 0;
  for (let s = 0; s < n; s++) {
    net.transfersAt[s] = e;
    while (e < edges.length && edges[e]!.a === s) e++;
  }
  net.transfersAt[n] = edges.length;
  net.transferTo = Int32Array.from(edges, x => x.b);
  net.transferS = Float32Array.from(edges, x => walkSeconds(x.m));
  if (rail)
    net.transferEnds = {
      straightM: Float32Array.from(edges, x => x.m),
      exitFrom: Int16Array.from(edges, x => x.xa),
      exitTo: Int16Array.from(edges, x => x.xb),
    };
  return net;
}

/** A station's points a street walk can start or end at: its exits (index, place), or its building (−1) when it lists none. */
function railPoints(rail: RailNetworkInfo, r: number): [number, { lat: number; lon: number }][] {
  const st = rail.stations[r]!;
  return st.exits.length ? st.exits.map((x, i) => [i, x] as [number, { lat: number; lon: number }]) : [[-1, st]];
}

/**
 * The network with its walking transfers replaced by the walking graph's (core/walking buildTransfers, computed once in the data
 * worker after the walking pack loads, over this network's stops in order). With `m` and `straight`, a transfer leg also says how far
 * it walks and whether along the map (`transferWalk`). Ends no pattern serves are dropped, as the straight-line build drops them. A
 * walk to or from an MRT station keeps the straight-line build's, which goes to the station's nearest exit (the graph's targets are
 * station buildings).
 */
export function withWalkTransfers(
  net: TransitNetwork,
  t: { at: ArrayLike<number>; to: ArrayLike<number>; s: ArrayLike<number>; m?: ArrayLike<number>; straight?: ArrayLike<number> },
): TransitNetwork {
  const n = net.ids.length;
  const served = (s: number) => net.patternsAt[s + 1]! > net.patternsAt[s]!;
  const rail = net.rail;
  const isRail = (s: number) => !!rail && rail.stationOf[s]! >= 0;
  const transfersAt = new Int32Array(n + 1);
  const to: number[] = [],
    secs: number[] = [],
    metres: number[] = [],
    routed: number[] = [],
    straightM: number[] = [],
    exitFrom: number[] = [],
    exitTo: number[] = [];
  for (let s = 0; s < n; s++) {
    transfersAt[s] = to.length;
    if (!served(s)) continue;
    // `t` may cover fewer stops (prepared before the MRT stations joined after the bus stops): those have only the build's walks.
    const graphEnd = s + 1 < t.at.length ? t.at[s + 1]! : 0;
    for (let e = s + 1 < t.at.length ? t.at[s]! : 0; e < graphEnd; e++) {
      const j = t.to[e]!;
      // The graph walks to a station's building; a walk to or from a station keeps the build's, to its nearest exit (below).
      if (j === s || !served(j) || isRail(s) || isRail(j)) continue;
      to.push(j);
      secs.push(t.s[e]!);
      if (t.m) {
        metres.push(t.m[e]!);
        routed.push(t.straight?.[e] ? 0 : 1);
      }
      straightM.push(distM(net.lat[s]!, net.lon[s]!, net.lat[j]!, net.lon[j]!));
      exitFrom.push(-1);
      exitTo.push(-1);
    }
    if (!net.transferEnds) continue;
    for (let e = net.transfersAt[s]!; e < net.transfersAt[s + 1]!; e++) {
      const j = net.transferTo[e]!;
      if (!isRail(s) && !isRail(j)) continue;
      to.push(j);
      secs.push(net.transferS[e]!);
      if (t.m) {
        metres.push(net.transferEnds.straightM[e]! * WALK_DETOUR);
        routed.push(0);
      }
      straightM.push(net.transferEnds.straightM[e]!);
      exitFrom.push(net.transferEnds.exitFrom[e]!);
      exitTo.push(net.transferEnds.exitTo[e]!);
    }
  }
  transfersAt[n] = to.length;
  const out: TransitNetwork = { ...net, transfersAt, transferTo: Int32Array.from(to), transferS: Float32Array.from(secs) };
  if (t.m) out.transferWalk = { m: Float32Array.from(metres), routed: Uint8Array.from(routed) };
  else delete out.transferWalk;
  if (net.transferEnds)
    out.transferEnds = {
      straightM: Float32Array.from(straightM),
      exitFrom: Int16Array.from(exitFrom),
      exitTo: Int16Array.from(exitTo),
    };
  return out;
}

/** The rail stations by stop index, their platform allowance, exits and complexes, and the line changes between them. */
/** The farthest a station's exit can be from its point (台北車站's are up to about 650 m); farther is an error in the feed. */
export const EXIT_MAX_OFFSET_M = 800;

/** Stations of one complex whose buildings are this close are one place to a rider (台北車站 BL12 and R10; not A1, 400 m off). */
export const SAME_STATION_M = 100;

function buildRail(metro: MetroNetwork, ids: readonly Id[], indexOf: ReadonlyMap<Id, number>, busStops: number): RailNetworkInfo {
  const n = ids.length;
  const stationOf = new Int32Array(n).fill(-1);
  const platformS = new Float32Array(n);
  const complexIx = new Map<string, number>();
  const exitsOf = new Map<string, { label: string; lat: number; lon: number; station: string }[]>();
  for (const e of metro.exits) {
    let list = exitsOf.get(e.station);
    if (!list) exitsOf.set(e.station, (list = []));
    list.push({ label: railExitLabel(e.exit), lat: e.lat, lon: e.lon, station: e.station });
  }
  const stations: RailNetworkInfo['stations'] = [];
  for (let s = busStops; s < n; s++) {
    const st = metro.stationById.get(ids[s]!.slice('metro:'.length));
    if (!st) continue;
    if (!complexIx.has(st.complex)) complexIx.set(st.complex, complexIx.size);
    stationOf[s] = stations.length;
    platformS[s] = stationPlatformS(st);
    stations.push({
      id: st.id,
      // Display names without the 站 the Airport MRT's carry (三重站 → 三重; 台北車站 keeps its 車站).
      zh: railShortName(st.nameZh),
      en: railShortName(st.nameEn),
      complex: complexIx.get(st.complex)!,
      platformS: platformS[s]!,
      // An interchange's exits are all its lines' (TDX lists 西門's under BL11 only, none under G12), but another building's only for a
      // station that has none itself (紅樹林's light rail): 台北車站's M4 is the red and blue lines', a 10-minute walk from the Airport MRT.
      // An exit far from the station is a misplaced point in the feed (象山 exit 2 sits 3 km away): left out.
      exits: (metro.complexes.get(st.complex) ?? [st])
        .filter(x => !exitsOf.has(st.id) || distM(st.lat, st.lon, x.lat, x.lon) <= SAME_STATION_M)
        .flatMap(x => exitsOf.get(x.id) ?? [])
        .filter(x => distM(st.lat, st.lon, x.lat, x.lon) <= EXIT_MAX_OFFSET_M),
      lat: st.lat,
      lon: st.lon,
    });
  }
  const edges: { a: number; b: number; s: number; est: number; gates: number }[] = [];
  for (const t of metro.transfers) {
    const a = indexOf.get(railStopId(t.from)),
      b = indexOf.get(railStopId(t.to));
    if (a === undefined || b === undefined || a === b) continue;
    edges.push({ a, b, s: t.minutes * 60, est: t.estimated ? 1 : 0, gates: t.throughGates ? 1 : 0 });
  }
  edges.sort((x, y) => x.a - y.a || x.b - y.b);
  const changeAt = new Int32Array(n + 1);
  for (const e of edges) changeAt[e.a + 1]!++;
  for (let s = 0; s < n; s++) changeAt[s + 1]! += changeAt[s]!;
  return {
    stationOf,
    stations,
    changeAt,
    changeTo: Int32Array.from(edges, e => e.b),
    changeS: Float32Array.from(edges, e => e.s),
    changeEst: Uint8Array.from(edges, e => e.est),
    changeGates: Uint8Array.from(edges, e => e.gates),
    platformS,
    stationIx: new Map(stations.map((st, i) => [st.id, i])),
    shapes: shapesByLine(metro),
    maxExitOffsetM: Math.max(0, ...stations.flatMap(st => st.exits.map(x => distM(st.lat, st.lon, x.lat, x.lon)))),
  };
}

function shapesByLine(metro: MetroNetwork): Map<string, MetroShape[]> {
  const m = new Map<string, MetroShape[]>();
  for (const sh of metro.shapes) {
    let list = m.get(sh.line);
    if (!list) m.set(sh.line, (list = []));
    list.push(sh);
  }
  return m;
}
