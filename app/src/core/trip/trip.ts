// The active trip (Ryan's v2 design of 2026-12-11): after Start on a planned option, the app follows the rider through it, one
// "now" at a time: walk to the stop, wait, ride, get off, (change: walk, wait, ride), final walk, arrived. Pure: no DOM, no map, no
// clock; the caller feeds the rider's fixes, the boarding detector's answers (core/trip/boarding) and the time.
//
// The stage moves on by itself, from what the phone and the bus feed say:
// - walk → wait: the rider is at the stop.
// - wait → ride: boarding detected. Either the live feed names the bus the rider moves with (`boarded`, route known), or the phone
//   leaves the stop at bus speed (`tripFix`, route unknown until the feed names it). Nothing asks the rider (Ryan, 2026-12-11).
// - ride → getOff: one stop before the get-off stop.
// - ride/getOff → the next leg: the rider was at the get-off stop and now moves at walking pace. A bus that carries them on past it stays
//   `getOff`, with `past` (core/trip/past).
// - finalWalk → arrived: the rider is at the place.
// Every bus a waiting stop lists reaches the same get-off stop, so knowing "on a bus" is enough to follow the ride.
//
// A train (MRT design §4) is followed from the plan: there is no train feed and no GPS underground. The walk ends at the station's
// exit. The rider is on the train (its line is known from the start) once a fix places them at a later station of the ride, or two
// fixes in a row are away from the boarding station (one stray fix from a platform, by Wi-Fi or cell, is not enough). The ride ends as
// a bus ride does, near the get-off station's exit (any exit, for a trip to that station, which is then over); at a change of line inside a station (no fix underground) the trip moves on to
// the next train as soon as a fix places the rider along it. Between fixes nothing moves. A train held beside an exit, short of the
// station, has not ended the ride (`offTrainAt`).
//
// Armed (trip detail): Start is always accepted. A plan that cannot be followed yet (it starts somewhere the rider is not, or leaves
// later) is held in `armed` in front of those stages: the same page, no guidance. It becomes active by itself (`armedReady`, then
// `tripActivate`) once the rider is in position (near the first boarding stop or station, or at the chosen start) and, for a later
// departure, the first ride is close (TRIP.armLeadMs). Nothing is assumed about a fix while armed: there may be none.
import { distM } from '../geo';
import type { Itinerary, Leg, RideLeg } from '../planner/router';
import type { TransitNetwork } from '../planner/network';
import type { VehicleKey } from '../prediction/types';
import type { Direction, Id } from '../types';
import { alongRoute, beforeEnd, beyondEnd, comesByFirst, PAST, type Past } from './past';
import { toSegment } from './segment';

export type TripStage = 'armed' | 'walk' | 'wait' | 'ride' | 'getOff' | 'finalWalk' | 'arrived';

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

/**
 * Where the trip goes. `station`: it is an MRT station (its TDX StationID), and `exits` are that station's exits: a trip to a station is
 * over once the rider is off the train there, or at any exit, however far its building's centre is. `exits` without `station`: a pin or
 * a bus stop at a station's building, where a trip that ends by train ends the same way.
 */
export interface TripDestination {
  name: string;
  lat: number;
  lon: number;
  station?: string;
  /** Any station of its complex is it (PlanEnd). */
  anyPlatform?: boolean;
  exits?: readonly { lat: number; lon: number; of?: readonly string[] }[];
  /** A bus stop chosen by name: its poles (PlanEnd). Off the bus at any of them, the trip is over. */
  poles?: readonly { id: Id; lat: number; lon: number }[];
  /** A place, whose point can lie well inside a large building: reached from the pavement around it (TRIP.arrivedPlaceM). */
  place?: boolean;
}

export interface TripState {
  destination: TripDestination;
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
  /** The rider has been near the get-off stop on this ride, and right at it (where the bus stops; for a train see `offTrainAt`). */
  atGetOff: boolean;
  atPole: boolean;
  /**
   * Riding: since when, and from where, the rider has gone at walking pace or slower (null: moving faster now). On a bus, `stride`: where a
   * steady walk began, and `walked`: it has gone on for TRIP.strideMs. A bus in a queue is as slow, but stands and drives by turns.
   * `stood`: where they have stood since.
   */
  slow: { since: number; from: TripFix; stride?: TripFix | null; walked?: boolean; stood?: TripFix } | null;
  /** Riding a bus: the get-off stop is behind (core/trip/past). Kept until the rider is back at it, or off. */
  past?: Past | null;
  /** The bus is the one waited for, no other having been there to board, though nobody has named it. */
  awaited?: boolean;
  /**
   * The first position on the route's stretch after that stop, and how far along it: a second one confirms it. `since`: when the stop first
   * looked passed, which positions that jump back do not start again, and `from`: how far beyond it that was. `end`: no stop is left there to get off at.
   */
  beyond?: { fix: TripFix; m: number; since: number; from: number; end?: true } | null;
  /**
   * A silence was long enough for the bus to have come by the get-off stop and on to where the rider was seen next: on board, or begun on
   * the way to the boarding stop or at it, and ended farther from it (the phone was put away before the ride).
   */
  unseen?: boolean;
  /** On board, near the get-off stop (`now`), and it was the ride's end by the stops left to go (`end`): a route can drive by it before. */
  by?: { now: boolean; end: boolean };
  /** Riding a bus to the trip's end: since when every fix has been right at that stop. A bus driving by is not there for long. */
  stood?: number | null;
  /** Arrived by standing at the stop (`tripStood`): the ride as it was, followed on, for the bus may only have waited there. */
  aboard?: TripState;
  /** The last usable fix, for speed. */
  last: TripFix | null;
  /** Before a bus: the latest fixes, which the speed it leaves the stop at is measured from. */
  leaving?: readonly TripFix[];
  /** The first fix after a silence (TRIP.upGapMs, or none before it): where a rider comes up from below ground. */
  upFrom?: TripFix | null;
  /**
   * On board and not yet placed along the way since boarding or a gap in the fixes (TRIP.gapMs): how many metres it may have come. Before
   * the ride: a silence may hide its start, and this many metres.
   */
  unplaced?: number | null;
  /** Before a train: the fix that first placed the rider away from the boarding station (a second one confirms the ride). */
  railAway?: TripFix | null;
  /** On board: the last fix this much nearer the get-off stop (TRIP.rideMovedM, more than a poor fix jumps) than the one before it here. A
   *  rider who got off unseen goes about their day: moving alone is not the ride. */
  moved?: TripFix;
  /** When the rider arrived. */
  arrivedAt: number | null;
  /** Armed only: where the plan starts (null: unknown) and whether the rider has been placed there or at the first boarding stop. */
  armed?: { origin: { lat: number; lon: number } | null; departAt: number | null; inPlace: boolean };
}

/** Thresholds: starting values from the design (active-trip-v2.md), to tune on real rides. */
export const TRIP = {
  /** At the stop: within this, or the fix's accuracy when worse (up to `atStopMaxM`). */
  atStopM: 30,
  atStopMaxM: 60,
  /** At the place. */
  arrivedM: 50,
  arrivedPlaceM: 100,
  /** At the get-off stop (a bus stops a little before or after the pole). */
  getOffM: 80,
  /** A stop counts as reached right at it, or once past it having come this close (nearer the next stop than it is). */
  atStopPassM: 30,
  passedM: 120,
  /** A train is placed along its track from this far off it. */
  railOffM: 250,
  /** So long without a fix may hide a stop: then the rider is placed by the way between the stops too. */
  gapMs: 25_000,
  /** No bus goes faster than this from stop to stop (m/s). */
  gapMps: 30,
  /** Faster than this is a vehicle, not a walk (m/s; ~14 km/h). */
  vehicleMps: 4,
  /** Slower than this is a walk (m/s; ~8 km/h). */
  walkMps: 2.2,
  /** Over a few seconds a walker's position can seem to go this fast. */
  offBusMps: 3,
  /** A rider no farther from the boarding stop than this when the phone went silent may have boarded unseen. */
  boardWalkM: 1000,
  /** Away from the stop this far at vehicle speed: on a bus. */
  leftStopM: 150,
  /** Fixes worse than this are ignored. */
  maxAccuracyM: 75,
  /** Speed needs two fixes at most this far apart. */
  speedWindowMs: 30_000,
  /** Leaving the stop, at least this far apart: over a second or two, the jumps of a walker's position alone look like a bus. */
  leaveWindowMs: 10_000,
  /** Right at the get-off stop: where the bus pulls in. */
  poleM: 25,
  /** On foot: every stretch of TRIP.leaveWindowMs at this pace (m/s), for this long. */
  strideMps: [0.6, 2.4],
  strideMs: 30_000,
  /** ...and none from one kept position to the next at this one, a bus moving up. */
  burstMps: 2.8,
  /** Standing: no farther than this from where they stopped. */
  stillM: 20,
  /** Off the bus: at walking pace or slower for this long at the get-off stop (a bus at a light starts again sooner)... */
  offSlowMs: 45_000,
  /** ...and either was right at the stop, or walked this far meanwhile (not a bus crawling in traffic). */
  offWalkedM: 40,
  /** Where a bus ride ends the trip: standing right at its stop this long is being there (the bus stands there too, or has left them). */
  standMs: 20_000,
  /** Off a train: up from below ground, seen again after no fix for this long and this far from the last one... */
  upGapMs: 2 * 60_000,
  upMovedM: 150,
  /** ...and at an exit this near that first fix (which may be a poor one, or from the platform; exits are up to 200 m from it). */
  upExitM: 250,
  /** Off the bus anywhere else (a stop early or late, or poor fixes at the stop): walking this long and this far. */
  strayMs: 90_000,
  strayM: 60,
  /** ...steadily for this long, at this pace (m/s): nothing else tells it from a bus in a long queue. */
  strayStrideMs: 60_000,
  strayMps: 0.8,
  /** Without a known route, the get-off warning comes this close to the stop, once the stop before it is behind. */
  getOffUnknownM: 500,
  rideMovedM: 500,
  /** Another stop of the trip's own route must bring the rider there at least this much sooner. */
  replanGainMs: 5 * 60_000,
  /** A train: within this of a later station of the ride (or of the next train's, after a change), the rider is on it. */
  railStationM: 250,
  /** A train: an away fix confirms the ride only this long after the first and with an accuracy at least this good. */
  railConfirmMs: 15_000,
  railAwayAccuracyM: 50,
  /** Armed: at the plan's chosen start within this. */
  armOriginM: 60,
  /** Armed: a fix older than this does not say where the rider is when guidance starts. */
  armFixMaxAgeMs: 2 * 60_000,
  /** Armed: guidance starts no sooner than this before the first ride leaves (a later departure). */
  armLeadMs: 15 * 60_000,
} as const;

/** A ride, bus or train. */
const isBus = (l: Leg | undefined): l is RideLeg => !!l && l.kind !== 'walk';

/** The next ride (bus or train) at or after `from`, or -1. */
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

/**
 * Arm a trip that cannot be followed yet: its detail shows, nothing is guided. `origin`: the plan's chosen start; `departAt`: the
 * chosen departure (null: now).
 */
export function armTrip(
  destination: TripState['destination'],
  itinerary: Itinerary,
  armed: { origin: { lat: number; lon: number } | null; departAt: number | null },
  fix: TripFix | null,
  now: number,
): TripState {
  const s: TripState = { ...startTrip(destination, itinerary, null), stage: 'armed', armed: { ...armed, inPlace: false } };
  // Only a recent fix says where the rider is (an old one could start guidance from a place they left hours ago).
  return fix && now - fix.at <= TRIP.armFixMaxAgeMs ? tripFix(s, fix, null) : s;
}

/**
 * When an armed trip may start guiding (epoch ms): TRIP.armLeadMs before its first ride leaves, or the plan's own start when that is
 * earlier (a long walk to the first stop).
 */
export function armedFrom(s: TripState): number {
  const ride = currentBus(s);
  return Math.min(s.itinerary.departAt, (ride?.departAt ?? s.itinerary.departAt) - TRIP.armLeadMs);
}

/** An armed trip this long past its planned arrival is over: nobody went. */
export const ARMED_EXPIRE_MS = 60 * 60_000;
/** A started trip nobody has seen arrive (a phone in a pocket, underground) is over this long after the arrival it shows. */
const TRIP_EXPIRE_MS = 60 * 60_000;
/** And at the latest this long after the planned one, or after the ride was last seen to move on: the arrival shown can move on for ever. */
const TRIP_EXPIRE_MAX_MS = 3 * 60 * 60_000;
/** Waiting for a bus with no fix for this long: they may have boarded it unseen. */
const UNSEEN_MS = 10 * 60_000;
/**
 * Whether a started trip, showing its arrival at `shownArriveAt`, is over although nobody saw it end. A rider who may still be on board
 * (a coach in holiday traffic, its phone in a pocket) needs its "get off": only the last limit counts, and not while the ride moves.
 */
export function tripExpired(s: TripState, shownArriveAt: number, now: number): boolean {
  if (s.stage === 'armed' || s.stage === 'arrived') return false;
  const moved = s.moved?.at ?? 0;
  if (now > Math.max(s.itinerary.arriveAt, moved) + TRIP_EXPIRE_MAX_MS) return true;
  const unseen = currentBus(s)?.kind === 'bus' && (s.stage === 'wait' || s.nearBoard) && !!s.last && now - s.last.at > UNSEEN_MS;
  return !(s.stage === 'ride' || s.stage === 'getOff' || unseen) && now > Math.max(shownArriveAt, moved) + TRIP_EXPIRE_MS;
}

/** An armed trip whose rider is in position, at a time it can start (any time, for a plan leaving now): activate it. */
export function armedReady(s: TripState, now: number): boolean {
  const a = s.armed;
  return s.stage === 'armed' && !!a?.inPlace && (a.departAt === null || now >= armedFrom(s));
}

/**
 * Armed → active: walking to the first stop (or waiting at it, or the place for a walk), from the last fix if it is recent (an old one
 * may place the rider where they no longer are).
 */
export function tripActivate(s: TripState, now: number): TripState {
  if (s.stage !== 'armed') return s;
  const fresh = s.last && now - s.last.at <= TRIP.armFixMaxAgeMs ? s.last : null;
  return startTrip(s.destination, s.itinerary, fresh);
}

/** The current or next ride (bus or train). */
export const currentBus = (s: TripState): RideLeg | null => {
  const l = s.itinerary.legs[s.bus];
  return isBus(l) ? l : null;
};

/** Where the rider is heading now: the boarding stop (walk, wait), the get-off stop (riding), the place (final walk). */
export function tripTarget(s: TripState): { lat: number; lon: number } {
  const b = currentBus(s);
  if (!b || s.stage === 'finalWalk' || s.stage === 'arrived') return nearestDoor(s.destination, s.last);
  return s.stage === 'ride' || s.stage === 'getOff' ? street(b.to) : street(b.from);
}

/** Where a ride's end meets the street: a station's exit, else the stop. */
export const street = (e: RideLeg['from']): { lat: number; lon: number } => e.exitAt ?? e;

/** The destination's own points: a station's exits beside its building, a stop's poles, else the place alone. */
const doors = (d: TripDestination): readonly { lat: number; lon: number }[] =>
  d.station && d.exits?.length ? [d, ...d.exits] : [d, ...(d.poles ?? [])];
/** The one nearest the rider (the destination itself with no fix). */
function nearestDoor(d: TripDestination, f: TripFix | null): { lat: number; lon: number } {
  if (!f) return d;
  return doors(d).reduce((a, b) => (distM(f.lat, f.lon, b.lat, b.lon) < distM(f.lat, f.lon, a.lat, a.lon) ? b : a));
}

/** The trip ends on this train: its destination is the station the last ride goes to, with no walk after it. */
const endsOnTrain = (s: TripState): boolean =>
  !!s.destination.exits && s.bus === s.itinerary.legs.length - 1 && currentBus(s)?.kind === 'rail';
/**
 * The trip ends where this bus stops: its destination is that stop, by whichever pole. Only when the rider got off about there: one
 * who rode past it, or got off early, is walked to it. (Known to be off only after a while, they may have walked on since.)
 */
const endsAtPole = (s: TripState, f: TripFix): boolean =>
  s.bus === s.itinerary.legs.length - 1 &&
  !!s.destination.poles?.some(p => p.id === currentBus(s)?.to.locationId) &&
  s.destination.poles.some(p => near(f, p, TRIP.getOffM) || (!!s.slow && near(s.slow.from, p, TRIP.getOffM)));
/** At the current ride's get-off end: its stop or station, or its exit; any exit of the building there, for a station the trip ends at. */
const atRideEnd = (s: TripState, b: RideLeg, f: TripFix, m: number): boolean =>
  near(f, b.to, m) ||
  near(f, street(b.to), m) ||
  (endsOnTrain(s) && s.destination.exits!.some(x => (!x.of || x.of.includes(b.to.locationId)) && near(f, x, m)));

/**
 * Where a rider who then stands still is off the train: at the station itself, or at an exit near where they came up from below ground
 * (`upFrom`). Beside an exit is not enough: exits lie along the track, up to 200 m from the platforms, and a train held short of the
 * station stands there too, its fixes leading up to it. A rider followed all the way to an exit has mostly walked TRIP.offWalkedM; one
 * who has not is off once they do. Known limit: a train first seen again already held beside an exit looks like a rider who came up.
 */
const offTrainAt = (s: TripState, b: RideLeg, f: TripFix): boolean =>
  near(f, b.to, TRIP.atStopMaxM) || (!!s.upFrom && near(f, s.upFrom, TRIP.upExitM) && atRideEnd(s, b, f, TRIP.atStopMaxM));

/** A train known from the plan: its line and stations (no feed to name it). */
const onTrain = (b: RideLeg): OnBus => ({
  routeId: b.routeId,
  direction: b.direction,
  boarding: b.boarding,
  alighting: b.alighting,
  vehicle: null,
});

function speed(a: TripFix | null, b: TripFix): number | null {
  if (!a || b.at <= a.at || b.at - a.at > TRIP.speedWindowMs) return null;
  return distM(a.lat, a.lon, b.lat, b.lon) / ((b.at - a.at) / 1000);
}

/**
 * The rider goes at a bus's speed for sure: over some stretch of TRIP.leaveWindowMs or more, what the two positions may be off by taken off the
 * way between them. Any stretch, not only the latest or longest: a bus in town stops every half minute.
 */
const busSpeed = (from: readonly TripFix[] | undefined, f: TripFix): boolean =>
  !!from?.some(a => {
    const ms = f.at - a.at;
    if (ms < TRIP.leaveWindowMs || ms > TRIP.speedWindowMs) return false;
    return (distM(a.lat, a.lon, f.lat, f.lon) - Math.hypot(a.accuracy ?? 0, f.accuracy ?? 0)) / (ms / 1000) >= TRIP.vehicleMps;
  });
/** The positions of the last TRIP.speedWindowMs, one every LEAVE_STEP_MS at most. */
function leavingFrom(from: readonly TripFix[] = [], f: TripFix): readonly TripFix[] {
  const kept = from.filter(a => f.at - a.at <= TRIP.speedWindowMs);
  return kept.length && f.at - kept.at(-1)!.at < LEAVE_STEP_MS ? kept : [...kept, f];
}
const LEAVE_STEP_MS = 5_000;

/**
 * Since when the rider goes at walking pace or slower. From one second to the next, the jumps of a walker's position alone are faster than a
 * walk: judged over the longest stretch there is, TRIP.leaveWindowMs or more, and over the latest such stretch too, less strictly, for a
 * bus that moves off again.
 */
function walking(s: TripState, from: readonly TripFix[] | undefined, f: TripFix): TripState['slow'] {
  const past = from?.filter(a => f.at - a.at >= TRIP.leaveWindowMs && f.at - a.at <= TRIP.speedWindowMs) ?? [];
  const mps = (a: TripFix) => distM(a.lat, a.lon, f.lat, f.lon) / ((f.at - a.at) / 1000);
  const latest = past.at(-1);
  // A silence says nothing of the pace.
  if (!latest) return from?.some(a => f.at - a.at < TRIP.leaveWindowMs) ? s.slow : null;
  if (mps(past[0]!) > TRIP.walkMps || mps(latest) > TRIP.offBusMps) return null;
  const was = s.slow ?? { since: latest.at, from: latest };
  const slow = { ...was, stood: was.stood && near(f, was.stood, TRIP.stillM) ? was.stood : near(f, latest, TRIP.stillM) ? latest : f };
  // Judged at the positions kept only, LEAVE_STEP_MS apart: one of many in a row can always jump.
  if (s.leaving?.at(-1) !== f) return slow;
  const [least, most] = TRIP.strideMps;
  const step = from!.at(-1)!;
  const stride = mps(latest) >= least && mps(latest) <= most && mps(step) <= TRIP.burstMps ? (slow.stride ?? latest) : null;
  return { ...slow, stride, walked: slow.walked || (!!stride && f.at - stride.at >= TRIP.strideMs) };
}

/** Good enough to tell a bus from a walk. */
const good = (f: TripFix) => (f.accuracy ?? 0) <= TRIP.atStopM;

/** A position among buildings is often off by more than it says. */
const rough = (f: TripFix): TripFix => ({ ...f, accuracy: Math.max(20, f.accuracy ?? 0) });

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
    if (s < 0) continue;
    const m = distM(f.lat, f.lon, net.lat[s]!, net.lon[s]!);
    if (m > TRIP.passedM) continue;
    const next = pat.stops.subarray(pos + 1).find(x => x >= 0);
    const past =
      next !== undefined &&
      distM(f.lat, f.lon, net.lat[next]!, net.lon[next]!) < distM(net.lat[s]!, net.lon[s]!, net.lat[next]!, net.lon[next]!) - 10;
    if (m <= TRIP.atStopPassM || past) best = pos;
  }
  return best;
}

/**
 * Where a rider seen again after a gap is on the known route: the last stop before the leg (a straight line between stops) they are
 * nearest to, or null when no leg is within TRIP.passedM. A leg counts only if it is TRIP.atStopPassM nearer than every earlier one, so a
 * road used twice, or a stop where two legs meet, says the earlier. Nor does one the bus could not have come to in `reach` metres: the
 * road may bend away from its own line and come by a much later one.
 */
function legAfterGap(net: TransitNetwork | null, bus: OnBus, reached: number | null, f: TripFix, reach: number): number | null {
  if (!net || bus.routeId === null || bus.direction === null || bus.boarding === null || bus.alighting === null) return null;
  const p = patternOf(net, bus.routeId, bus.direction);
  if (p === null) return null;
  const { stops } = net.patterns[p]!;
  const k = Math.cos((f.lat * Math.PI) / 180);
  let on: number | null = null,
    nearest = TRIP.passedM + TRIP.atStopPassM,
    from = -1,
    way = 0; // from the next stop to the leg's start
  for (let pos = reached ?? bus.boarding; pos <= bus.alighting && pos < stops.length; pos++) {
    const s = stops[pos]!;
    if (s < 0) continue;
    if (from >= 0) {
      const a = stops[from]!;
      if (way > reach) break;
      const x = (net.lon[a]! - f.lon) * k,
        y = net.lat[a]! - f.lat;
      const dx = (net.lon[s]! - net.lon[a]!) * k,
        dy = net.lat[s]! - net.lat[a]!;
      const square = dx * dx + dy * dy;
      const t = square > 0 ? Math.min(1, Math.max(0, -(x * dx + y * dy) / square)) : 0;
      const m = distM(f.lat, f.lon, f.lat + y + t * dy, f.lon + (x + t * dx) / k);
      if (m < nearest - TRIP.atStopPassM) {
        nearest = m;
        on = from;
      }
      if (from > (reached ?? bus.boarding)) way += distM(net.lat[a]!, net.lon[a]!, net.lat[s]!, net.lon[s]!);
    }
    from = pos;
  }
  return on;
}

/** Where each station of a train's ride is on its drawn track: the index of the nearest point, one after the other. */
const stationsOn = new WeakMap<object, number[]>();
/** The last station a train has passed by a fix near its track, or null: off it, or its track or stations are not known. */
function trainAt(net: TransitNetwork | null, b: RideLeg, f: TripFix): number | null {
  const p = net ? patternOf(net, b.routeId, b.direction) : null;
  if (!net || p === null || b.kind !== 'rail' || b.path.length < 2) return null;
  const { path } = b;
  let at = stationsOn.get(path);
  if (!at) {
    at = [];
    for (let pos = b.boarding; pos <= b.alighting; pos++) {
      const s = net.patterns[p]!.stops[pos]!;
      let i = at.at(-1) ?? 0,
        m = Infinity;
      for (let k = i; k < path.length; k++) {
        const d = distM(net.lat[s]!, net.lon[s]!, path[k]![1], path[k]![0]);
        if (d < m) [i, m] = [k, d];
      }
      at.push(i);
    }
    stationsOn.set(path, at);
  }
  let on = 0,
    nearest = Infinity;
  for (let k = 1; k < path.length; k++) {
    const { m, t } = toSegment(f, path[k - 1]!, path[k]!);
    if (m < nearest) [on, nearest] = [k - 1 + t, m];
  }
  return nearest > TRIP.railOffM ? null : b.boarding + Math.max(0, at.filter(k => k <= on).length - 1);
}

/** Counts the positions strictly between two that are no stop: points the bus only drives past (core/pass-by). */
type NoStops = (routeId: Id, direction: Direction, after: number, before: number) => number;
/** `NoStops` from the network, where such a position has no stop (-1). */
export const noStopsIn =
  (net: TransitNetwork | null): NoStops =>
  (routeId, direction, after, before) => {
    const p = net ? patternOf(net, routeId, direction) : null;
    return p === null ? 0 : net!.patterns[p]!.stops.subarray(after + 1, Math.max(after + 1, before)).filter(x => x < 0).length;
  };
/** Stops left to the get-off stop on a known route, or null. */
export function stopsLeft(s: TripState, noStops: NoStops = () => 0): number | null {
  const b = s.onBus;
  if (!b || b.alighting === null || b.boarding === null) return null;
  const from = s.reached ?? b.boarding;
  const skipped = b.routeId !== null && b.direction !== null ? noStops(b.routeId, b.direction, from, b.alighting) : 0;
  return Math.max(0, b.alighting - from - skipped);
}

/** On to the next leg after getting off: walk to the next stop, or to the place. */
function alight(s: TripState, f: TripFix): TripState {
  // Off the train at the station, or the bus at the stop, that the trip was to: there, wherever in it the rider is.
  if (s.atGetOff && (endsOnTrain(s) || endsAtPole(s, f)))
    return { ...s, bus: -1, onBus: null, reached: null, slow: null, stage: 'arrived', arrivedAt: f.at };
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
    past: null,
    beyond: null,
    unseen: false,
    unplaced: null,
    by: { now: false, end: false },
    stood: null,
    stage: bus < 0 ? 'finalWalk' : 'walk',
  };
  return arriveChecks(next, f);
}

const arrivedM = (s: TripState, f: TripFix) =>
  Math.max(s.destination.place ? TRIP.arrivedPlaceM : TRIP.arrivedM, Math.min(TRIP.atStopMaxM, f.accuracy ?? 0));

/** At the place, as the walk to it ends. */
const atPlace = (s: TripState, f: TripFix): boolean => near(f, nearestDoor(s.destination, f), arrivedM(s, f));

/**
 * A bus ride with nothing after it but the place, if that: whether this fix is right at its stop, and the place is there. Not where the ride
 * comes by the stop before its end: the bus may be waiting there with far to go.
 */
function standsAtEnd(s: TripState, b: RideLeg, f: TripFix, net: TransitNetwork | null): boolean {
  if (b.kind !== 'bus' || nextBus(s.itinerary, s.bus + 1) >= 0 || !near(f, b.to, TRIP.poleM) || !good(f)) return false;
  if (!endsAtPole(s, f) && !atPlace(s, f)) return false;
  const p = net ? patternOf(net, b.routeId, b.direction) : null;
  return p === null || !comesByFirst(net!, p, b.boarding, b.alighting, TRIP.getOffM);
}

/**
 * On board, standing right at the stop where the trip ends (`stood`) for long enough by `now`: there. A phone that lies still sends no new
 * position, so the clock says it too. (So would one that lost its signal as the bus drove on: rare, and only for a missed stop.)
 */
export function tripStood(s: TripState, now: number): TripState {
  if (s.stage !== 'getOff' || s.stood == null || !s.last || now - s.stood < TRIP.standMs) return s;
  // Followed on without this rule until it leaves the stop: it has said its word.
  return { ...alight({ ...s, atGetOff: true }, { ...s.last, at: now }), aboard: { ...s, stood: Infinity } };
}

/**
 * After `tripStood`: once the bus has carried the rider past the stop for sure, the ride goes on (another bus along the same road looks the
 * same); once they are off it, or stood there `offSlowMs`, it is over.
 */
function stillAboard(s: TripState, ride: TripState, f: TripFix, net: TransitNetwork | null): TripState {
  const next = tripFix(ride, f, net);
  if (next.past?.sure) return next;
  // A poor position starts the standing again: arrived once more, with a ride of its own to follow on.
  return { ...s, aboard: next.stage === 'getOff' ? next : next.aboard };
}

/** Walking stages that the fix alone settles: at the stop, at the place. */
function arriveChecks(s: TripState, f: TripFix): TripState {
  if (s.stage === 'walk') {
    const b = currentBus(s);
    if (b && near(f, street(b.from), atStopRadius(f))) return { ...s, stage: 'wait' };
  }
  if (s.stage === 'finalWalk' && atPlace(s, f)) return { ...s, stage: 'arrived', arrivedAt: f.at };
  return s;
}

/** One rider fix. `net` gives stop positions for ride progress (null: progress by distance only). */
export function tripFix(s: TripState, f: TripFix, net: TransitNetwork | null): TripState {
  if (s.stage === 'arrived') return s.aboard ? stillAboard(s, s.aboard, f, net) : s;
  if (!Number.isFinite(f.lat) || !Number.isFinite(f.lon) || (f.accuracy != null && f.accuracy > TRIP.maxAccuracyM)) return s;
  if (s.last && f.at <= s.last.at) return s;
  const v = speed(s.last, f);
  const up = !s.last || (f.at - s.last.at >= TRIP.upGapMs && !near(f, s.last, TRIP.upMovedM));
  let n: TripState = { ...s, last: f, ...(up ? { upFrom: f } : {}) };
  const b = currentBus(n);
  n.leaving = leavingFrom(s.leaving, f);
  // Left the stop at a bus's speed: on one (which, the feed will say).
  const left = () => b?.kind === 'bus' && !near(f, b.from, TRIP.leftStopM) && busSpeed(s.leaving, f);
  if (n.stage === 'armed') {
    const a = n.armed;
    // Once in position, kept while the rider is on the way: no farther from the stop than the start is (a rider who set off from the
    // start toward the stop), not one who has since gone elsewhere.
    const stop = b ? street(b.from) : null;
    const onWay =
      !!a?.inPlace &&
      !!a.origin &&
      !!stop &&
      distM(f.lat, f.lon, stop.lat, stop.lon) <= distM(a.origin.lat, a.origin.lon, stop.lat, stop.lon) + TRIP.armOriginM;
    const inPlace =
      onWay ||
      (b ? near(f, b.from, TRIP.passedM) || near(f, street(b.from), TRIP.passedM) : false) ||
      (!!a?.origin && near(f, a.origin, TRIP.armOriginM));
    return a ? { ...n, armed: { ...a, inPlace } } : n;
  }
  // A train: on board once a fix is at a later station of the ride (the get-off one included), or, having been at the boarding station,
  // two good fixes in a row away from it.
  if (b?.kind === 'rail' && (n.stage === 'walk' || n.stage === 'wait')) {
    if (atRideEnd(n, b, f, TRIP.getOffM)) return { ...ride(n, onTrain(b)), atGetOff: true, atPole: offTrainAt(n, b, f) };
    const away = !near(f, b.from, TRIP.leftStopM) && !near(f, street(b.from), TRIP.leftStopM);
    if (away && nearRide(net, b, f, TRIP.railStationM)) return trainProgress(ride(n, onTrain(b)), b, f, net);
    if ((n.stage === 'wait' || n.nearBoard) && away && (f.accuracy ?? 0) <= TRIP.railAwayAccuracyM) {
      const first = n.railAway;
      if (first && f.at - first.at >= TRIP.railConfirmMs) return trainProgress(ride(n, onTrain(b)), b, f, net);
      if (!first) n = { ...n, railAway: f };
    } else n = { ...n, railAway: null };
  }
  if (b?.kind === 'bus' && (n.stage === 'walk' || n.stage === 'wait')) n = hiddenRide(n, b, f, s.last);
  /** On the bus, whichever it is; seen for the first time where the ride may be over already. */
  const boarded = () => {
    const on = ride(n, { routeId: null, direction: null, boarding: null, alighting: null, vehicle: null });
    return on.unseen ? pastStop(on, b!, f, n, net) : on;
  };
  switch (n.stage) {
    case 'walk': {
      if (b && (near(f, b.from, TRIP.passedM) || near(f, street(b.from), TRIP.passedM))) n = { ...n, nearBoard: true };
      // Never placed at the stop (its point off the pole, poor fixes), but left its area at bus speed: on a bus.
      if (n.nearBoard && left()) return boarded();
      // Nor seen near it: the phone was put away on the walk there, and now goes at bus speed along the route. Not a rider who cycles or is
      // driven back to the stop from about there.
      const to = (p: TripFix) => distM(p.lat, p.lon, b!.from.lat, b!.from.lon);
      if (n.unplaced != null && left() && (to(f) > TRIP.boardWalkM || to(f) > to(s.leaving![0]!))) {
        const p = net ? patternOf(net, b!.routeId, b!.direction) : null;
        if (p !== null && alongRoute(net!, p, b!.boarding, b!.alighting, f)) return boarded();
      }
      return arriveChecks(n, f);
    }
    case 'finalWalk':
      return arriveChecks(n, f);
    case 'wait': {
      return left() ? boarded() : n;
    }
    case 'ride':
    case 'getOff': {
      if (!b) return n;
      const toEnd = (p: TripFix) => distM(p.lat, p.lon, b.to.lat, b.to.lon);
      if (!n.moved || toEnd(f) < toEnd(n.moved) - TRIP.rideMovedM) n = { ...n, moved: f };
      // A change of train with no fix underground: a fix along the next train's ride, nearer it than this ride's get-off station.
      const nextTrain = b.kind === 'rail' ? followingTrain(n) : -1;
      if (nextTrain >= 0) {
        const next = n.itinerary.legs[nextTrain] as RideLeg;
        const dNext = rideDistance(net, next, f);
        const dHere = Math.min(distM(f.lat, f.lon, b.to.lat, b.to.lon), distM(f.lat, f.lon, street(b.to).lat, street(b.to).lon));
        if (dNext <= TRIP.railStationM && dNext < dHere) {
          const moved = ride({ ...n, bus: nextTrain, unplaced: null }, onTrain(next));
          return tripFix({ ...moved, last: s.last }, f, net);
        }
      }
      const quiet = s.last ? f.at - s.last.at : 0;
      if (s.last && (n.unplaced != null || quiet >= TRIP.gapMs)) {
        const came = quiet >= TRIP.gapMs ? (TRIP.gapMps * quiet) / 1000 : distM(s.last.lat, s.last.lon, f.lat, f.lon);
        n = { ...n, unplaced: (n.unplaced ?? 0) + came };
      }
      // A train is placed by every fix: its track is known, and does not double back.
      const seen = !n.onBus
        ? null
        : b.kind === 'rail'
          ? trainAt(net, b, f)
          : n.unplaced != null
            ? legAfterGap(net, n.onBus, n.reached, f, n.unplaced)
            : null;
      if (seen !== null) n = { ...n, reached: Math.max(n.reached ?? 0, seen), unplaced: null };
      const reached = n.onBus ? progress(net, n.onBus, n.reached, f) : n.reached;
      n = { ...n, reached };
      if (atRideEnd(n, b, f, TRIP.getOffM)) n = { ...n, atGetOff: true };
      if (near(f, b.to, TRIP.poleM) || (b.kind === 'rail' && offTrainAt(n, b, f))) n = { ...n, atPole: true };
      if (b.kind === 'bus') {
        if (s.last && quiet >= TRIP.gapMs && toEnd(s.last) + toEnd(f) <= (TRIP.gapMps * quiet) / 1000) n = { ...n, unseen: true };
        n = pastStop(n, b, f, s, net);
      }
      n = { ...n, stood: standsAtEnd(n, b, f, net) ? (n.stood ?? f.at) : null };
      const arrived = tripStood(n, f.at);
      if (arrived !== n) return arrived;
      // Walking pace or slower since when (going faster, or none to tell, starts it again).
      const slow =
        b.kind === 'bus'
          ? walking(n, s.leaving, f)
          : v !== null && v <= TRIP.walkMps
            ? (n.slow ?? { since: s.last!.at, from: s.last! })
            : null;
      n = { ...n, slow };
      if (slow) {
        const span = f.at - slow.since;
        const m = distM(slow.from.lat, slow.from.lon, f.lat, f.lon);
        const onFoot = b.kind === 'rail' || !!slow.walked;
        const stood = b.kind === 'rail' ? span : f.at - slow.stood!.at;
        const there = whereTheyGo(n, f);
        // Farther from the pole, a rider who stands may still be on the bus, at a light: for longer. Far off, it may have come by the stop
        // before the ride's end.
        const standing = b.kind === 'rail' || there || near(f, b.to, TRIP.offWalkedM) ? TRIP.offSlowMs : TRIP.strayMs;
        const byStop = b.kind === 'rail' || (!n.past && near(f, b.to, PAST.beyondM));
        const strode = slow.stride && f.at - slow.stride.at;
        const steady =
          b.kind === 'rail' ||
          (!!strode &&
            strode >= TRIP.strayStrideMs &&
            distM(slow.stride!.lat, slow.stride!.lon, f.lat, f.lon) >= (TRIP.strayMps * strode) / 1000);
        // Off the bus at the stop: slow for a while, having been where the bus stops or having walked on (a bus held at a light
        // short of the stop is neither, nor one past it). Or off somewhere else: walking for longer, well away from where it slowed.
        const off =
          (n.atPole && stood >= standing && (byStop || there)) ||
          (!!n.past && there && stood >= TRIP.strayMs) ||
          (m >= TRIP.offWalkedM && onFoot);
        if ((n.atGetOff || n.past) && span >= TRIP.offSlowMs && off) return alight(n, f);
        if (span >= TRIP.strayMs && m >= TRIP.strayM && steady) return alight(n, f);
      }
      if (n.past) return { ...n, stage: 'getOff' };
      const toGo = stopsLeft(n, noStopsIn(net));
      const soon = toGo !== null ? toGo <= 1 : near(f, b.to, TRIP.getOffUnknownM) && !stopBetween(net, b, f, s.last);
      if (soon && n.stage === 'ride') n = { ...n, stage: 'getOff' };
      return n;
    }
  }
  return n;
}

/** Whether the ride still has a stop to make before its last: the rider is not at that one yet, and no nearer the end than it is. */
function stopBetween(net: TransitNetwork | null, b: RideLeg, f: TripFix, last: TripFix | null): boolean {
  const p = net ? patternOf(net, b.routeId, b.direction) : null;
  if (p === null || near(f, b.to, TRIP.getOffM)) return false;
  // Points a bus only drives past are no stops (-1).
  const before = net!.patterns[p]!.stops.subarray(b.boarding + 1, b.alighting)
    .filter(s => s >= 0)
    .at(-1);
  if (before === undefined) return false;
  const stop = { lat: net!.lat[before]!, lon: net!.lon[before]! };
  // Few or poor positions: it can be behind by the next one.
  const at = Math.max(atStopRadius(f), last ? Math.min(TRIP.leftStopM, distM(last.lat, last.lon, f.lat, f.lon)) : 0);
  return !near(f, stop, at) && distM(f.lat, f.lon, b.to.lat, b.to.lon) >= distM(stop.lat, stop.lon, b.to.lat, b.to.lon);
}

/** Before the ride (`n`, at `f`): whether the silence since `last` may hide its start, or all of it (`unseen`). */
function hiddenRide(n: TripState, b: RideLeg, f: TripFix, last: TripFix | null): TripState {
  const toBoard = (p: TripFix) => distM(p.lat, p.lon, b.from.lat, b.from.lon);
  if (toBoard(f) <= TRIP.leftStopM) return n.unseen || n.unplaced != null ? { ...n, unseen: false, unplaced: null } : n;
  const quiet = last ? f.at - last.at : 0;
  // Where they were when it went silent, give or take: no ride, nor one before.
  const stayed = !!last && near(f, last, TRIP.upMovedM);
  if (stayed && quiet >= TRIP.upGapMs) return { ...n, unseen: false, unplaced: null };
  const least = n.stage === 'wait' || n.nearBoard ? TRIP.gapMs : TRIP.upGapMs;
  if (!last || stayed || quiet < least || toBoard(last) > TRIP.boardWalkM || toBoard(f) <= toBoard(last)) return n;
  const far = (TRIP.gapMps * quiet) / 1000;
  if (toBoard(last) + toBoard(f) > far) return n;
  const by = toBoard(last) + distM(b.from.lat, b.from.lon, b.to.lat, b.to.lon) + distM(f.lat, f.lon, b.to.lat, b.to.lon) <= far;
  return { ...n, unplaced: far, ...(by ? { unseen: true } : {}) };
}

/** Standing where the trip goes after this ride: at the next boarding stop, or the place. */
function whereTheyGo(s: TripState, f: TripFix): boolean {
  const next = s.itinerary.legs[nextBus(s.itinerary, s.bus + 1)];
  return (
    !s.past?.sure && (isBus(next) ? near(f, street(next.from), TRIP.atStopMaxM) : near(f, nearestDoor(s.destination, f), arrivedM(s, f)))
  );
}

/** On a bus (`s`, `was` before this fix): whether the get-off stop is behind the rider, and whether they are still on board. */
function pastStop(s: TripState, b: RideLeg, f: TripFix, was: TripState, net: TransitNetwork | null): TripState {
  // Not named yet: every bus that would do stops here too, and most go on along the planned one's way.
  const named = s.onBus?.routeId != null && s.onBus.direction !== null && s.onBus.boarding !== null && s.onBus.alighting !== null;
  const on = named ? (s.onBus as RideLeg | OnBus) : b;
  const p = net ? patternOf(net, on.routeId!, on.direction!) : null;
  const ride = [net!, p!, on.boarding!, on.alighting!] as const;
  const here = near(f, b.to, TRIP.getOffM);
  // Come by the stop as the ride's end: by the stops left, or, not counted, where the ride comes by it once only.
  const isEnd = () => {
    const toCome = stopsLeft(was, noStopsIn(net));
    return s.unseen || (toCome !== null ? toCome <= 1 : p !== null && !comesByFirst(...ride, TRIP.getOffM));
  };
  const n: TripState = { ...s, by: { now: here, end: !!s.by?.end || (here && !s.by?.now && isEnd()) } };
  if (near(f, b.to, TRIP.poleM)) return { ...n, past: null, beyond: null };
  if (p === null) return n;
  if (!good(f)) return n.beyond && !beyondEnd(...ride, f) ? { ...n, beyond: null } : n;
  // Seen on the way to the stop: whatever said it was behind was wrong, or a silence hid nothing.
  if (!near(f, b.to, PAST.beyondM) && beforeEnd(...ride, f))
    return { ...n, by: { now: here, end: false }, past: null, beyond: null, unseen: false };
  // Followed all the way, a rider who passed the stop was seen near it: only a silence hides that (`unseen`).
  const seen = !!n.by?.end;
  const at = seen || n.unseen ? beyondEnd(...ride, f, seen ? 0 : PAST.bend) : null;
  // The road may leave the straight line between two stops for one the route takes later: then a second position tells.
  const known = named || !!n.awaited;
  const doubt = n.beyond && n.beyond.m >= PAST.beyondM ? n.beyond : null;
  // Coming nearer to the stop all the while: it is not behind, but on the way of a bus that comes from there.
  if (at && !n.past && doubt && at.m < doubt.from - PAST.nearerM && f.at - doubt.since >= PAST.nearerMs)
    return { ...n, beyond: null, unseen: false };
  const first =
    at &&
    (n.beyond && at.m >= n.beyond.m - PAST.backM
      ? n.beyond
      : {
          fix: f,
          m: at.m,
          since: doubt?.since ?? f.at,
          from: doubt?.from ?? at.m,
          ...(known && at.next === null ? { end: true as const } : {}),
        });
  const there = !!at && at.m >= PAST.beyondM && (seen || f.at - first!.fix.at >= PAST.confirmMs);
  const m = { ...n, beyond: first };
  if (!there && !n.past) return m;
  const driven = () => busSpeed(was.leaving?.filter(good).map(rough), rough(f));
  const sure = !!n.past?.sure || (there && (seen || known) && at.m >= PAST.sureM && driven());
  const next = known ? (at ? at.next : n.past?.next) : undefined;
  // Every stop of the ride is behind: none is left to count.
  return { ...m, past: { sure, ...(next !== undefined ? { next } : {}) }, ...(named ? { reached: on.alighting } : {}) };
}

/** One position says the stop may be behind: the next, due soon, will tell (`checking`); or none has told since (`maybe`). */
export const maybePast = (s: TripState, now: number): 'checking' | 'maybe' | null =>
  s.past || !s.beyond || s.beyond.m < PAST.beyondM ? null : now - s.beyond.since <= PAST.waitMs ? 'checking' : 'maybe';

function ride(s: TripState, bus: OnBus): TripState {
  return {
    ...s,
    ...(s.last ? { moved: s.last } : {}),
    stage: 'ride',
    onBus: bus,
    reached: bus.boarding,
    // Put away before the ride, the phone may have come any part of it.
    unplaced: s.unplaced ?? 0,
    atGetOff: false,
    atPole: false,
    slow: null,
    past: null,
    beyond: null,
    unseen: !!s.unseen,
    by: { now: false, end: false },
    stood: null,
    railAway: null,
  };
}

/** The rider is on the bus they waited for (core/trip/hold). The feed may still name it. */
export function tripAboard(s: TripState): TripState {
  if (currentBus(s)?.kind !== 'bus' || !(s.stage === 'walk' || s.stage === 'wait')) return s;
  return ride(s, { routeId: null, direction: null, boarding: null, alighting: null, vehicle: null });
}

/** The train after this one when the trip changes trains next (only walks between): its leg index, or −1. */
function followingTrain(s: TripState): number {
  const j = nextBus(s.itinerary, s.bus + 1);
  return j >= 0 && s.itinerary.legs[j]!.kind === 'rail' ? j : -1;
}

/** A train ride's later stations (after boarding, to the get-off one): from the network, else the track drawn for it. */
function ridePoints(net: TransitNetwork | null, leg: RideLeg): { lat: number; lon: number }[] {
  const p = net ? patternOf(net, leg.routeId, leg.direction) : null;
  if (net && p !== null) {
    const pat = net.patterns[p]!;
    const out: { lat: number; lon: number }[] = [];
    for (let pos = leg.boarding + 1; pos <= leg.alighting && pos < pat.stops.length; pos++) {
      const st = pat.stops[pos]!;
      if (st >= 0) out.push({ lat: net.lat[st]!, lon: net.lon[st]! });
    }
    if (out.length) return out;
  }
  const path = leg.kind === 'rail' ? leg.path : [];
  return [...path.slice(1).map(([lon, lat]) => ({ lat, lon })), street(leg.to)];
}

/** How far the fix is from the nearest later station of a train ride. */
function rideDistance(net: TransitNetwork | null, leg: RideLeg, f: TripFix): number {
  let best = Infinity;
  for (const q of ridePoints(net, leg)) best = Math.min(best, distM(f.lat, f.lon, q.lat, q.lon));
  return best;
}

const nearRide = (net: TransitNetwork | null, leg: RideLeg, f: TripFix, m: number) => rideDistance(net, leg, f) <= m;

/** Just on a train: where along it the fix is (stations passed, near the get-off station). */
function trainProgress(s: TripState, b: RideLeg, f: TripFix, net: TransitNetwork | null): TripState {
  const reached = s.onBus ? progress(net, s.onBus, trainAt(net, b, f) ?? s.reached, f) : s.reached;
  const atGetOff = atRideEnd(s, b, f, TRIP.getOffM);
  const n = { ...s, reached, atGetOff };
  const left = stopsLeft(n, noStopsIn(net));
  return left !== null && left <= 1 ? { ...n, stage: 'getOff' } : n;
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
  if (!leg || leg.kind !== 'bus') return s;
  const riding = s.stage === 'ride' || s.stage === 'getOff';
  const on = s.onBus;
  // The get-off alert takes the rider to be on the bus it was set for (no vehicle): the feed, which names one, knows better.
  const other = riding && on?.routeId != null && on.routeId !== bus.routeId;
  if (!(s.stage === 'wait' || s.stage === 'walk' || (riding && (!other || (on!.vehicle === null && bus.vehicle !== null))))) return s;
  const legs = s.itinerary.legs.slice();
  legs[s.bus] = { ...leg, routeId: bus.routeId, direction: bus.direction, boarding: bus.boarding, alighting: bus.alighting };
  const itinerary = { ...s.itinerary, legs };
  // Which stop is behind was judged on the way of the bus it was taken to be.
  const same =
    leg.routeId === bus.routeId && leg.direction === bus.direction && leg.boarding === bus.boarding && leg.alighting === bus.alighting;
  const n: TripState = { ...s, itinerary, ...(same ? {} : { past: null, beyond: null, by: { now: false, end: false } }) };
  // The other route counts its own stops: placed on it by the next fix, wherever that is.
  if (other) return { ...n, onBus: { ...bus }, reached: bus.boarding, unplaced: Infinity };
  if (riding) return { ...n, onBus: { ...bus }, reached: Math.max(s.reached ?? bus.boarding, bus.boarding) };
  return ride(n, { ...bus });
}

/** Replace the plan (a silent re-plan while walking or waiting): same place, the new way, from its start. */
export function tripReplan(s: TripState, itinerary: Itinerary): TripState {
  if (s.stage !== 'walk' && s.stage !== 'wait') return s;
  const fresh = {
    ...startTrip(s.destination, itinerary, null),
    ...(s.leaving ? { leaving: s.leaving } : {}),
    ...(s.unplaced != null ? { unplaced: s.unplaced, unseen: !!s.unseen } : {}),
  };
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
  if (s.stage === 'armed') return legs.slice();
  if (s.bus < 0) {
    const last = legs.at(-1);
    return last?.kind === 'walk' ? [last] : [];
  }
  if (s.stage === 'ride' || s.stage === 'getOff') return legs.slice(s.bus);
  const walk = legs[s.bus - 1];
  return legs.slice(walk?.kind === 'walk' ? s.bus - 1 : s.bus);
}
