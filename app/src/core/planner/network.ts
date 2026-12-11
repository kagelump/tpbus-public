// The journey planner's view of the bus network (#359, #364): the static index flattened into typed arrays that a round-based
// router can scan quickly. Built once per static index on the device (the owner's decision of 2026-12-11: plan on the phone, over the
// data the app already holds), with no data of its own. Pure: no DOM, no map, no network.
//
// - A *stop* is a physical boarding place (`StopLocation`), never a source stop id: two routes meet at a location, not at a name.
// - A *pattern* is one route direction's stop sequence (`StaticIndex.sequences`), position for position, so a position is the
//   displayed occurrence that the journey controller and the get-off reminder key on (`CandidateKey.boarding` / `alighting`).
// - Ride times between stops are estimated from the straight-line distance (RIDE_* below). They are placeholders until the
//   ETA history or the predictor supplies measured hop times; the router labels every time it shows as an estimate.
import { distM } from '../geo';
import type { Direction, Id, RouteService, StaticIndex } from '../types';
import { WALK_DETOUR, WALK_M_PER_MIN } from '../walk';

/** A bus drives about 1.2 times the straight line between two stops. */
export const RIDE_DETOUR = 1.2;
/** Moving speed between stops, before dwell: 20 km/h. */
export const RIDE_M_PER_S = 5.5;
/** Time spent at each intermediate stop (doors, pulling out). */
export const DWELL_S = 20;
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
  grid: StopGrid;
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
 * otherwise beat the ordinary bus on the same road (the #373 test set: Shilin MRT to the Palace Museum offered 觀光巴士藍線, not 小18).
 * Commuter shuttles (通勤專車) stay: their service window already limits them to the hours they run.
 */
export function plannerSkipsRoute(name: string | undefined): boolean {
  return !!name && /^臺北觀光巴士/.test(name);
}

/** Flatten a static index into the planner's network. */
export function buildTransitNetwork(index: StaticIndex): TransitNetwork {
  const ids: Id[] = [];
  const indexOf = new Map<Id, number>();
  const latList: number[] = [],
    lonList: number[] = [];
  for (const loc of Object.values(index.locations)) {
    if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lon) || indexOf.has(loc.id)) continue;
    indexOf.set(loc.id, ids.length);
    ids.push(loc.id);
    latList.push(loc.lat);
    lonList.push(loc.lon);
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
    let prev = -1;
    for (let i = 0; i < visits.length; i++) {
      const v = visits[i]!;
      const s = indexOf.get(v.locationId) ?? -1;
      stops[i] = s;
      boardable[i] = s >= 0 && !v.alightOnly ? 1 : 0;
      if (i === 0) continue;
      const hop = prev >= 0 && s >= 0 ? (distM(lat[prev]!, lon[prev]!, lat[s]!, lon[s]!) * RIDE_DETOUR) / RIDE_M_PER_S : 60;
      at[i] = at[i - 1]! + hop + DWELL_S;
      if (s >= 0) prev = s;
    }
    const service = route.service?.[direction] ?? null;
    const legacyHeadway = !service && (route.variants?.length ?? 0) <= 1 ? (route.headway ?? null) : null;
    patterns.push({ routeId, direction, stops, stopIds: visits.map(v => v.stopId), at, boardable, service, legacyHeadway });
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
  // Only stops some pattern serves can be transfer ends.
  const to: number[] = [],
    secs: number[] = [];
  for (let s = 0; s < n; s++) {
    net.transfersAt[s] = to.length;
    if (patternsAt[s + 1] === patternsAt[s]) continue;
    for (const { stop, m } of stopsNear(net, lat[s]!, lon[s]!, TRANSFER_MAX_M)) {
      if (stop === s || patternsAt[stop + 1] === patternsAt[stop]) continue;
      to.push(stop);
      secs.push(walkSeconds(m));
    }
  }
  net.transfersAt[n] = to.length;
  net.transferTo = Int32Array.from(to);
  net.transferS = Float32Array.from(secs);
  return net;
}

/**
 * The network with its walking transfers replaced by the walking graph's (core/walking buildTransfers, computed once in the data
 * worker after the walking pack loads, over this network's stops in order). With `m` and `straight`, a transfer leg also says how far
 * it walks and whether along the map (`transferWalk`). Ends no pattern serves are dropped, as the straight-line build drops them.
 */
export function withWalkTransfers(
  net: TransitNetwork,
  t: { at: ArrayLike<number>; to: ArrayLike<number>; s: ArrayLike<number>; m?: ArrayLike<number>; straight?: ArrayLike<number> },
): TransitNetwork {
  const n = net.ids.length;
  const served = (s: number) => net.patternsAt[s + 1]! > net.patternsAt[s]!;
  const transfersAt = new Int32Array(n + 1);
  const to: number[] = [],
    secs: number[] = [],
    metres: number[] = [],
    routed: number[] = [];
  for (let s = 0; s < n; s++) {
    transfersAt[s] = to.length;
    if (!served(s)) continue;
    for (let e = t.at[s]!; e < t.at[s + 1]!; e++) {
      const j = t.to[e]!;
      if (j === s || !served(j)) continue;
      to.push(j);
      secs.push(t.s[e]!);
      if (t.m) {
        metres.push(t.m[e]!);
        routed.push(t.straight?.[e] ? 0 : 1);
      }
    }
  }
  transfersAt[n] = to.length;
  const out: TransitNetwork = { ...net, transfersAt, transferTo: Int32Array.from(to), transferS: Float32Array.from(secs) };
  if (t.m) out.transferWalk = { m: Float32Array.from(metres), routed: Uint8Array.from(routed) };
  else delete out.transferWalk;
  return out;
}
