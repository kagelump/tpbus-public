// The active trip (Ryan's v2 design of 2026-12-11): after Start on a planned option, the app follows the rider through it, one
// "now" at a time: walk to the stop, wait, ride, get off, (change: walk, wait, ride), final walk, arrived. Pure: no DOM, no map, no
// clock; the caller feeds the rider's fixes, the boarding detector's answers (core/trip/boarding) and the time.
//
// The stage moves on by itself, from what the phone and the bus feed say:
// - walk → wait: the rider is at the stop.
// - wait → ride: boarding detected. Either the live feed names the bus the rider moves with (`boarded`, route known), or the phone
//   leaves the stop at bus speed (`tripFix`, route unknown until the feed names it). Nothing asks the rider (Ryan, 2026-12-11).
// - ride → getOff: one stop before the get-off stop.
// - ride/getOff → the next leg: the rider was at the get-off stop and now moves at walking pace.
// - finalWalk → arrived: the rider is at the place.
// Every bus a waiting stop lists reaches the same get-off stop, so knowing "on a bus" is enough to follow the ride.
import { distM } from '../geo';
import type { BusLeg, Itinerary, Leg } from '../planner/router';
import type { TransitNetwork } from '../planner/network';
import type { VehicleKey } from '../prediction/types';
import type { Direction, Id } from '../types';

export type TripStage = 'walk' | 'wait' | 'ride' | 'getOff' | 'finalWalk' | 'arrived';

export interface TripFix {
  lat: number;
  lon: number;
  /** Device clock, epoch ms. */
  at: number;
  accuracy?: number | null;
}

/** The bus the rider is on. `routeId` null: on a bus, which one not known yet. */
export interface OnBus {
  routeId: Id | null;
  direction: Direction | null;
  /** Displayed occurrences of the boarding and get-off stops on the route, when it is known. */
  boarding: number | null;
  alighting: number | null;
  vehicle: VehicleKey | null;
}

export interface TripState {
  destination: { name: string; lat: number; lon: number };
  itinerary: Itinerary;
  /** Index in `itinerary.legs` of the bus leg now or next; -1 once no bus is left (final walk, arrived). */
  bus: number;
  stage: TripStage;
  /** Riding (ride, getOff): the bus. */
  onBus: OnBus | null;
  /** Riding on a known route: the furthest displayed occurrence the rider has reached. */
  reached: number | null;
  /** Walking: the rider has come close to the boarding stop (so leaving it at bus speed means boarding). */
  nearBoard: boolean;
  /** The rider has been near the get-off stop on this ride, and right at it (where the bus stops). */
  atGetOff: boolean;
  atPole: boolean;
  /** Riding: since when, and from where, every fix has been at walking pace or slower (null: moving faster now). */
  slow: { since: number; from: TripFix } | null;
  /** The last usable fix, for speed. */
  last: TripFix | null;
  /** When the rider arrived. */
  arrivedAt: number | null;
}

/** Thresholds: starting values from the design (active-trip-v2.md), to tune on real rides. */
export const TRIP = {
  /** At the stop: within this, or the fix's accuracy when worse (up to `atStopMaxM`). */
  atStopM: 30,
  atStopMaxM: 60,
  /** At the place. */
  arrivedM: 50,
  /** At the get-off stop (a bus stops a little before or after the pole). */
  getOffM: 80,
  /** A stop counts as reached right at it, or once past it having come this close (nearer the next stop than it is). */
  atStopPassM: 30,
  passedM: 120,
  /** Faster than this is a vehicle, not a walk (m/s; ~14 km/h). */
  vehicleMps: 4,
  /** Slower than this is a walk (m/s; ~8 km/h). */
  walkMps: 2.2,
  /** Away from the stop this far at vehicle speed: on a bus. */
  leftStopM: 150,
  /** Fixes worse than this are ignored. */
  maxAccuracyM: 75,
  /** Speed needs two fixes at most this far apart. */
  speedWindowMs: 30_000,
  /** Right at the get-off stop: where the bus pulls in. */
  poleM: 25,
  /** Off the bus: at walking pace or slower for this long at the get-off stop (a bus at a light starts again sooner)... */
  offSlowMs: 45_000,
  /** ...and either was right at the stop, or walked this far meanwhile (not a bus crawling in traffic). */
  offWalkedM: 40,
  /** Off the bus anywhere else (a stop early or late, or poor fixes at the stop): walking this long and this far. */
  strayMs: 90_000,
  strayM: 60,
  /** Without a known route, the get-off warning comes this close to the stop. */
  getOffUnknownM: 500,
  /** Silent re-plan bar: another way must arrive at least this much sooner. */
  replanGainMs: 5 * 60_000,
} as const;

const isBus = (l: Leg | undefined): l is BusLeg => l?.kind === 'bus';

/** The next bus leg at or after `from`, or -1. */
export function nextBus(it: Itinerary, from: number): number {
  for (let i = Math.max(0, from); i < it.legs.length; i++) if (isBus(it.legs[i])) return i;
  return -1;
}

/** Start a trip on `itinerary`: walking to its first stop (or the place, for a walk). */
export function startTrip(destination: TripState['destination'], itinerary: Itinerary, fix: TripFix | null): TripState {
  const bus = nextBus(itinerary, 0);
  const s: TripState = {
    destination,
    itinerary,
    bus,
    stage: bus < 0 ? 'finalWalk' : 'walk',
    onBus: null,
    reached: null,
    nearBoard: false,
    atGetOff: false,
    atPole: false,
    slow: null,
    last: null,
    arrivedAt: null,
  };
  return fix ? tripFix(s, fix, null) : s;
}

/** The current or next bus leg. */
export const currentBus = (s: TripState): BusLeg | null => {
  const l = s.itinerary.legs[s.bus];
  return isBus(l) ? l : null;
};

/** Where the rider is heading now: the boarding stop (walk, wait), the get-off stop (riding), the place (final walk). */
export function tripTarget(s: TripState): { lat: number; lon: number } {
  const b = currentBus(s);
  if (!b || s.stage === 'finalWalk' || s.stage === 'arrived') return s.destination;
  return s.stage === 'ride' || s.stage === 'getOff' ? b.to : b.from;
}

function speed(a: TripFix | null, b: TripFix): number | null {
  if (!a || b.at <= a.at || b.at - a.at > TRIP.speedWindowMs) return null;
  return distM(a.lat, a.lon, b.lat, b.lon) / ((b.at - a.at) / 1000);
}

const near = (f: TripFix, p: { lat: number; lon: number }, m: number) => distM(f.lat, f.lon, p.lat, p.lon) <= m;
const atStopRadius = (f: TripFix) => Math.min(TRIP.atStopMaxM, Math.max(TRIP.atStopM, f.accuracy ?? 0));

/** The stops of a route direction, position by position (the network's pattern), or null. */
export function patternOf(net: TransitNetwork, routeId: Id, direction: Direction): number | null {
  const i = net.patterns.findIndex(p => p.routeId === routeId && p.direction === direction);
  return i < 0 ? null : i;
}

/**
 * The rider's progress on the known route: the furthest position in (reached, alighting] the rider is at (TRIP.atStopPassM) or has
 * passed (within TRIP.passedM and nearer the following stop than that stop is). Approaching a stop is not reaching it.
 */
function progress(net: TransitNetwork | null, bus: OnBus, reached: number | null, f: TripFix): number | null {
  if (!net || bus.routeId === null || bus.direction === null || bus.boarding === null || bus.alighting === null) return reached;
  const p = patternOf(net, bus.routeId, bus.direction);
  if (p === null) return reached;
  const pat = net.patterns[p]!;
  let best = reached ?? bus.boarding;
  for (let pos = (reached ?? bus.boarding) + 1; pos <= bus.alighting && pos < pat.stops.length; pos++) {
    const s = pat.stops[pos]!;
    const m = distM(f.lat, f.lon, net.lat[s]!, net.lon[s]!);
    if (m > TRIP.passedM) continue;
    const next = pat.stops[pos + 1];
    const past =
      next !== undefined &&
      distM(f.lat, f.lon, net.lat[next]!, net.lon[next]!) < distM(net.lat[s]!, net.lon[s]!, net.lat[next]!, net.lon[next]!) - 10;
    if (m <= TRIP.atStopPassM || past) best = pos;
  }
  return best;
}

/** Stops left to the get-off stop on a known route, or null. */
export function stopsLeft(s: TripState): number | null {
  const b = s.onBus;
  if (!b || b.alighting === null || b.boarding === null) return null;
  return Math.max(0, b.alighting - (s.reached ?? b.boarding));
}

/** On to the next leg after getting off: walk to the next stop, or to the place. */
function alight(s: TripState, f: TripFix): TripState {
  const bus = nextBus(s.itinerary, s.bus + 1);
  const next: TripState = {
    ...s,
    bus,
    onBus: null,
    reached: null,
    nearBoard: false,
    atGetOff: false,
    atPole: false,
    slow: null,
    stage: bus < 0 ? 'finalWalk' : 'walk',
  };
  return arriveChecks(next, f);
}

/** Walking stages that the fix alone settles: at the stop, at the place. */
function arriveChecks(s: TripState, f: TripFix): TripState {
  if (s.stage === 'walk') {
    const b = currentBus(s);
    if (b && near(f, b.from, atStopRadius(f))) return { ...s, stage: 'wait' };
  }
  if (s.stage === 'finalWalk' && near(f, s.destination, Math.max(TRIP.arrivedM, Math.min(TRIP.atStopMaxM, f.accuracy ?? 0))))
    return { ...s, stage: 'arrived', arrivedAt: f.at };
  return s;
}

/** One rider fix. `net` gives stop positions for ride progress (null: progress by distance only). */
export function tripFix(s: TripState, f: TripFix, net: TransitNetwork | null): TripState {
  if (s.stage === 'arrived') return s;
  if (!Number.isFinite(f.lat) || !Number.isFinite(f.lon) || (f.accuracy != null && f.accuracy > TRIP.maxAccuracyM)) return s;
  if (s.last && f.at <= s.last.at) return s;
  const v = speed(s.last, f);
  let n: TripState = { ...s, last: f };
  const b = currentBus(n);
  switch (n.stage) {
    case 'walk': {
      if (b && near(f, b.from, TRIP.passedM)) n = { ...n, nearBoard: true };
      // Never placed at the stop (its point off the pole, poor fixes), but left its area at bus speed: on a bus.
      if (b && n.nearBoard && v !== null && v >= TRIP.vehicleMps && !near(f, b.from, TRIP.leftStopM))
        return ride(n, { routeId: null, direction: null, boarding: null, alighting: null, vehicle: null });
      return arriveChecks(n, f);
    }
    case 'finalWalk':
      return arriveChecks(n, f);
    case 'wait': {
      // Left the stop at vehicle speed: on a bus (which one, the feed will say).
      if (b && v !== null && v >= TRIP.vehicleMps && !near(f, b.from, TRIP.leftStopM))
        return ride(n, { routeId: null, direction: null, boarding: null, alighting: null, vehicle: null });
      return n;
    }
    case 'ride':
    case 'getOff': {
      if (!b) return n;
      const reached = n.onBus ? progress(net, n.onBus, n.reached, f) : n.reached;
      n = { ...n, reached };
      if (near(f, b.to, TRIP.getOffM)) n = { ...n, atGetOff: true };
      if (near(f, b.to, TRIP.poleM)) n = { ...n, atPole: true };
      // Walking pace or slower since when (a faster fix, or none to tell, starts it again).
      const slow = v !== null && v <= TRIP.walkMps ? (n.slow ?? { since: s.last!.at, from: s.last! }) : null;
      n = { ...n, slow };
      if (slow) {
        const span = f.at - slow.since;
        const walked = distM(slow.from.lat, slow.from.lon, f.lat, f.lon);
        // Off the bus at the stop: slow for a while, having been where the bus stops or having walked on (a bus held at a light
        // short of the stop is neither). Or off somewhere else: walking for longer, well away from where it slowed.
        if (n.atGetOff && span >= TRIP.offSlowMs && (n.atPole || walked >= TRIP.offWalkedM)) return alight(n, f);
        if (span >= TRIP.strayMs && walked >= TRIP.strayM) return alight(n, f);
      }
      const left = stopsLeft(n);
      const soon = left !== null ? left <= 1 : near(f, b.to, TRIP.getOffUnknownM);
      if (soon && n.stage === 'ride') n = { ...n, stage: 'getOff' };
      return n;
    }
  }
  return n;
}

function ride(s: TripState, bus: OnBus): TripState {
  return { ...s, stage: 'ride', onBus: bus, reached: bus.boarding, atGetOff: false, atPole: false, slow: null };
}

/**
 * The boarding detector named the bus: a route (one of the stop's candidates, so the same get-off stop) and maybe its plate. The trip's
 * leg becomes that route if it was another of the candidates. Ignored unless waiting or riding on an unknown or the same route.
 */
export function tripBoarded(
  s: TripState,
  bus: { routeId: Id; direction: Direction; boarding: number; alighting: number; vehicle: VehicleKey | null },
): TripState {
  const leg = currentBus(s);
  if (!leg) return s;
  const riding = s.stage === 'ride' || s.stage === 'getOff';
  if (!(s.stage === 'wait' || s.stage === 'walk' || (riding && (s.onBus?.routeId == null || s.onBus.routeId === bus.routeId)))) return s;
  const legs = s.itinerary.legs.slice();
  legs[s.bus] = { ...leg, routeId: bus.routeId, direction: bus.direction, boarding: bus.boarding, alighting: bus.alighting };
  const itinerary = { ...s.itinerary, legs };
  const n = { ...s, itinerary };
  if (riding) return { ...n, onBus: { ...bus }, reached: Math.max(s.reached ?? bus.boarding, bus.boarding) };
  return ride(n, { ...bus });
}

/** Replace the plan (a silent re-plan while walking or waiting): same place, the new way, from its start. */
export function tripReplan(s: TripState, itinerary: Itinerary): TripState {
  if (s.stage !== 'walk' && s.stage !== 'wait') return s;
  const fresh = startTrip(s.destination, itinerary, null);
  // Still waiting at the same stop: GPS drift must not send the rider back to "walk".
  const was = currentBus(s),
    now = currentBus(fresh);
  if (s.stage === 'wait' && was && now && was.from.locationId === now.from.locationId) return { ...fresh, stage: 'wait', last: s.last };
  return s.last ? arriveChecks({ ...fresh, last: s.last }, s.last) : fresh;
}

/** The rest of the trip from now: the legs that still matter (the walk to the current stop onward; the ride onward while riding). */
export function remainingLegs(s: TripState): Leg[] {
  const legs = s.itinerary.legs;
  if (s.stage === 'arrived') return [];
  if (s.bus < 0) {
    const last = legs.at(-1);
    return last?.kind === 'walk' ? [last] : [];
  }
  if (s.stage === 'ride' || s.stage === 'getOff') return legs.slice(s.bus);
  const walk = legs[s.bus - 1];
  return legs.slice(walk?.kind === 'walk' ? s.bus - 1 : s.bus);
}
