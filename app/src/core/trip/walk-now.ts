// The walk to the next stop from where the rider is now (the active trip's walk stage). The trip sheet names one walking time twice, in
// "now" and in the first step of its timeline, so both read this one leg: along the walking map when it is loaded, as the plan's own
// walks are, else the straight-line estimate, and with a station's street-to-platform time in it either way. Pure.
import { distM } from '../geo';
import { walkSeconds, type TransitNetwork } from '../planner/network';
import { TRANSFER_BUFFER_S } from '../planner/router';
import { headwayWait, type WaitEstimate } from '../planner/timing';
import type { Itinerary, Leg, PlannerWalks, RailLeg, RideLeg, WalkInfo, WalkLeg } from '../planner/router';
import { currentBus, patternOf, street, type TripFix, type TripState } from './trip';

/** Within this of the plan's own start, the plan's walk is still the walk. */
const AT_START_M = 15;
/** A new walk is worked out once the rider has moved this far. */
const MOVED_M = 10;
/** Farther than this in a straight line, the walk is estimated, not searched for on the map. */
const ROUTE_MAX_M = 2000;

/** A rider this close to a station's other building when the trip starts comes from its platforms (RailLeg.notCounted). */
const AT_BUILDING_M = 150;

/** A fix says where the rider is for this long. */
const FIX_FRESH_MS = 60_000;

/** A train this long past its minute has left. */
const LATE_MS = 60_000;

/** A bus: the stop's rows empty as it pulls out, before the rider's speed says they are on it. */
const BUS_LATE_MS = 2 * 60_000;
/** A rider seen this close to where they board, or to where they were before a last service left, did not take it. */
const BEHIND_M = 300;
/** Nor one this far from the way it goes. */
const OFF_WAY_M = 500;

/** On board, the arrival moves when the ride is this much later than shown, or this much sooner: not at every light. */
const LATER_MS = 60_000;
const SOONER_MS = 2 * 60_000;

/**
 * The day's last service of a ride that the rider has not caught: it has left (`gone`), or will have at this pace. `ahead`: not of the
 * next ride but of one changed to later.
 */
export interface Missed {
  ride: RideLeg;
  gone: boolean;
  ahead: boolean;
}

interface Followed {
  itinerary: Itinerary;
  /** How much later than planned the rider reaches the train at `leg`. */
  leg: number;
  lateMs: number;
  /** They came from its station's other building. */
  fromOther?: boolean;
  /** Where they were last seen before the last service of the ride at `leg` left. */
  before?: { ride: RideLeg; lat: number; lon: number };
  /** How much later than planned the train waited for at `leg` leaves, as last seen from its platform: it stays so on board. */
  left?: { leg: number; ms: number };
  /** The time of the latest fix, and the ride whose last service the rider may miss by it. */
  fixAt?: number;
  warned?: RideLeg | undefined;
}

export class WalkNow {
  private last: { ride: RideLeg; walks: PlannerWalks | undefined; lat: number; lon: number; leg: WalkLeg } | null = null;
  private trip: Followed | null = null;
  /** Of the trip last asked for: the first ride whose last service is missed, so that no arrival time holds. */
  missed: Missed | null = null;

  /** The trip with the walk to its next stop starting now from the rider's last fix (as it is outside the walk stage, or with no fix), and
   *  its times moved by what that walk to a train adds to the plan (a bus has its live times: `noBus` says none is left to come). */
  of(s: TripState, walks: PlannerWalks | undefined, net: TransitNetwork, now = s.last?.at ?? 0, noBus = false): TripState {
    const shown = this.follow(s, walks, net, now, noBus);
    if (this.trip && s.last && this.trip.fixAt !== s.last.at) {
      this.trip.fixAt = s.last.at;
      this.trip.warned = this.missed?.ride;
    } else if (this.trip) this.trip.warned ??= this.missed?.ride;
    return shown;
  }

  private follow(s: TripState, walks: PlannerWalks | undefined, net: TransitNetwork, now: number, noBus: boolean): TripState {
    this.missed = null;
    // A bus named by the boarding detector is a new object for the same plan; a re-plan has new times, from where the rider is.
    const same = this.trip?.itinerary.departAt === s.itinerary.departAt && this.trip.itinerary.arriveAt === s.itinerary.arriveAt;
    if (!this.trip || !same) this.trip = { itinerary: s.itinerary, leg: Math.max(0, s.bus), lateMs: 0 };
    const trip = this.trip;
    const ride = currentBus(s);
    const here = s.last;
    if (!here) return s;
    const boarding = s.stage === 'armed' || s.stage === 'walk' || s.stage === 'wait';
    // Only a fix after the last one left, and not on its way, says that the rider is not on it: underground there is none.
    let behind = true;
    let aboard = false;
    if (ride && boarding) {
      const over = (at: number) => (ride.kind === 'rail' || noBus) && lastGone(net, ride, at);
      if (!over(here.at)) trip.before = { ride, lat: here.lat, lon: here.lon };
      else {
        behind = stayedBehind(net, ride, here, trip.before?.ride === ride ? trip.before : null);
        if (behind) this.missed = { ride, gone: true, ahead: false };
      }
      // In silence, only a rider who was in time when last seen may have caught it.
      aboard = !this.missed && over(now) && (!behind || (now - here.at > FIX_FRESH_MS && trip.warned !== ride));
    }
    if (s.stage === 'armed') return s;
    if (s.stage !== 'walk' || !ride) {
      const moved = this.later(s, trip, net, now, behind, aboard);
      const end = ride && !boarding ? rideEnd(net, ride, s, Math.max(here.at, Math.min(now, here.at + FIX_FRESH_MS))) : null;
      if (end === null) return moved;
      const by = end - moved.itinerary.legs[s.bus]!.arriveAt;
      if (by < LATER_MS && by > -SOONER_MS) return moved;
      // Never sooner than planned: what comes after it waits for its own time.
      trip.left = { leg: s.bus, ms: Math.max(0, end - ride!.arriveAt) };
      this.missed = null;
      return this.later(s, trip, net, now, behind, aboard);
    }
    const before = s.itinerary.legs[s.bus - 1];
    const planned = before?.kind === 'walk' ? before : null;
    // A change inside a station keeps the plan's minutes: it says nothing new about how late the trip is, only how far is left.
    if (planned?.change && planned.from.kind !== 'origin') {
      const moved = this.later(s, trip, net, now, behind, aboard);
      const legs = moved.itinerary.legs.slice();
      const to = street(ride.from);
      legs[s.bus - 1] = { ...(legs[s.bus - 1] as WalkLeg), straightM: distM(here.lat, here.lon, to.lat, to.lon) };
      return { ...moved, itinerary: { ...moved.itinerary, legs } };
    }
    const atStart = planned?.from.kind === 'origin' && distM(here.lat, here.lon, planned.from.lat, planned.from.lon) <= AT_START_M;
    const far = ride.kind === 'rail' ? ride.notCounted : undefined;
    trip.fromOther ??= !!far && distM(here.lat, here.lon, far.from.lat, far.from.lon) <= AT_BUILDING_M;
    let walk = planned!;
    if (!atStart) {
      const was = this.last;
      const kept = was && was.ride === ride && was.walks === walks && distM(here.lat, here.lon, was.lat, was.lon) < MOVED_M;
      walk = kept ? was.leg : this.leg(here, ride, planned, walks, net, trip.fromOther ? far : undefined);
      if (!kept) this.last = { ride, walks, lat: here.lat, lon: here.lon, leg: walk };
    }
    // Standing still, the walk is still all ahead: it starts now. Without a new fix nobody knows (a rider going underground has none).
    const at = Math.max(here.at, Math.min(now, here.at + FIX_FRESH_MS));
    const leg = { ...walk, departAt: at, arriveAt: at + walk.arriveAt - walk.departAt };
    if (ride.kind === 'rail') {
      trip.leg = s.bus;
      trip.lateMs = Math.max(0, leg.arriveAt - ride.readyAt);
    }
    const moved = this.later(s, trip, net, now, behind, aboard);
    if (atStart && moved === s) return s;
    const legs = moved.itinerary.legs.slice();
    legs.splice(planned ? s.bus - 1 : s.bus, planned ? 1 : 0, leg);
    return { ...s, itinerary: { ...moved.itinerary, legs }, bus: planned ? s.bus : s.bus + 1 };
  }

  /**
   * The trip under way with the rides from leg `trip.leg` on later, its train reached `trip.lateMs` after the plan's time, and no walk left
   * uncounted: the rider is where they are. A wait takes up what it can: before the first train of the day, a later rider still takes that
   * train. A rider seen on the platform after a train was due is waiting for the next one. `aboard`: they may be on the last one.
   */
  private later(s: TripState, trip: Followed, net: TransitNetwork, now: number, behind: boolean, aboard: boolean): TripState {
    const ride = currentBus(s);
    const noted = ride?.kind === 'rail' && ride.notCounted;
    const waiting = s.stage === 'wait' && ride?.kind === 'rail';
    // Still there: the train due then has not taken them, a minute allowed for one that runs late.
    const seen = waiting && behind && whereBoarded(ride, s.last!) ? s.last!.at - LATE_MS : 0;
    if (!trip.lateMs && !trip.left && !noted && seen <= (ride?.readyAt ?? 0)) return s;
    /** The rides behind the rider, or under way. */
    const taken = s.bus < 0 ? Infinity : (s.stage === 'walk' || s.stage === 'wait') && !aboard ? s.bus - 1 : s.bus;
    let ms = trip.lateMs;
    const legs = s.itinerary.legs.map((l, i): Leg => {
      if (i < trip.leg) return l;
      if (l.kind === 'walk') return { ...l, departAt: l.departAt + ms, arriveAt: l.arriveAt + ms };
      const change = i > trip.leg;
      const here = l === ride && seen > l.readyAt ? seen : 0;
      let readyAt = l.readyAt + ms;
      let wait = ms || here ? waitAt(net, l, readyAt, change) : undefined;
      if (!here && trip.left?.leg === i) ms = trip.left.ms;
      else {
        // On the platform already, sooner than the walk said.
        if (wait === null && here && here < readyAt) wait = waitAt(net, l, (readyAt = here), change);
        const ahead = l !== ride;
        // That a later ride's last one has left without them takes a fix as well. One on its way says that they are on it.
        const gone = wait === null && ahead && i > taken && lastGone(net, l, s.last!.at);
        // But not one where the next ride is boarded or goes: the two can share a street.
        const onNext = () => !!ride && (whereBoarded(ride, s.last!) || !stayedBehind(net, ride, s.last!, null));
        const onItsWay = gone && !stayedBehind(net, l, s.last!, null, OFF_WAY_M);
        const caught = i <= taken || (onItsWay && !onNext());
        // Under way where both go, nobody knows.
        const left = gone && (!onItsWay || whereBoarded(ride!, s.last!));
        if (wait === null && !caught) this.missed ??= { ride: l, gone: left, ahead };
        // Caught all the same: it was the last one, at the latest.
        if (wait === null && caught) ms = l.kind === 'rail' && l.lastTrainAt ? Math.max(0, l.lastTrainAt - l.departAt) : 0;
        const planned = wait && waitAt(net, l, l.readyAt, change);
        if (wait && planned) ms = Math.max(0, readyAt - l.readyAt + (wait.waitS - planned.waitS) * 1000);
        if (here) {
          const next = here > readyAt ? waitAt(net, l, here, change) : wait;
          // The day's first train went without them: from then on, the usual wait.
          const first = wait && wait.headwayS === undefined ? readyAt + wait.waitS * 1000 : Infinity;
          if (next?.headwayS !== undefined && here >= first) ms = Math.max(ms, first + next.waitS * 1000 - l.departAt);
          ms = Math.max(ms, here - l.departAt);
          trip.left = { leg: i, ms };
          readyAt = Math.max(readyAt, here);
          wait = next ?? wait;
        }
      }
      const times = { readyAt, departAt: l.departAt + ms, arriveAt: l.arriveAt + ms };
      if (l.kind === 'bus') return { ...l, ...times };
      const { notCounted: _, ...rail } = l;
      if (!wait) return { ...rail, ...times };
      // What its row says goes with the new time: no "first train" once that has left.
      const { headwayS: _h, lastTrainAt: _l, maxWaitS: _m, ...plain } = rail;
      return {
        ...plain,
        ...times,
        ...(wait.maxS !== undefined ? { maxWaitS: wait.maxS } : {}),
        ...(wait.headwayS !== undefined ? { headwayS: wait.headwayS } : {}),
        ...(wait.lastAt !== undefined ? { lastTrainAt: wait.lastAt } : {}),
      };
    });
    return { ...s, itinerary: { ...s.itinerary, legs, arriveAt: s.itinerary.arriveAt + ms } };
  }

  private leg(
    here: { lat: number; lon: number; at: number },
    ride: RideLeg,
    planned: WalkLeg | null,
    walks: PlannerWalks | undefined,
    net: TransitNetwork,
    far?: RailLeg['notCounted'],
  ): WalkLeg {
    const to = street(ride.from);
    const straightM = distM(here.lat, here.lon, to.lat, to.lon);
    // Down to the platform of the station ahead. The plan's own figure also holds the way up out of a station already left.
    const platformS = ride.kind === 'rail' ? (net.rail?.platformS[net.indexOf.get(ride.from.locationId) ?? -1] ?? 0) : 0;
    // A change of line at the trip's start is the way between a station's two buildings: what is left of those minutes, at least the straight walk and
    // the way down to the platform.
    const between = planned?.change
      ? { s: (planned.arriveAt - planned.departAt) / 1000, m: planned.straightM, change: planned.change }
      : far && { s: far.s, m: distM(far.from.lat, far.from.lon, to.lat, to.lon), change: far.change };
    if (between && straightM <= between.m * 1.5) {
      const left = between.s * Math.min(1, straightM / between.m);
      return {
        kind: 'walk',
        from: { kind: 'origin', lat: here.lat, lon: here.lon },
        to: ride.from,
        straightM,
        departAt: here.at,
        arriveAt: here.at + Math.max(left, walkSeconds(straightM) + platformS) * 1000,
        change: between.change,
      };
    }
    let walk: WalkInfo | null = null;
    if (walks && straightM <= ROUTE_MAX_M) walk = walks.provider.walk({ lat: here.lat, lon: here.lon }, { lat: to.lat, lon: to.lon });
    return {
      kind: 'walk',
      from: { kind: 'origin', lat: here.lat, lon: here.lon },
      to: ride.from,
      straightM,
      departAt: here.at,
      arriveAt: here.at + ((walk?.s ?? walkSeconds(straightM)) + platformS) * 1000,
      ...(walk ? { walk } : {}),
      ...(platformS ? { platformS } : {}),
    };
  }
}

/** A ride's pattern and where on it the rider boards and gets off. */
function patternFor(net: TransitNetwork, ride: RideLeg) {
  const on = net.indexOf.get(ride.from.locationId) ?? -1,
    off = net.indexOf.get(ride.to.locationId) ?? -1;
  const p = net.patterns?.find(q => q.routeId === ride.routeId && q.direction === ride.direction && q.stops.includes(on));
  if (!p) return null;
  const pos = p.stops.indexOf(on);
  return { p, pos, end: p.stops.indexOf(off, pos + 1) };
}

/** The wait for a ride whose stop is reached at `at`, however long, or null: no service left before the night's end. */
function askLater(net: TransitNetwork, ride: RideLeg, at: number, change: boolean): WaitEstimate | null | undefined {
  const f = patternFor(net, ride);
  if (!f) return undefined;
  const bufferMs = change && ride.kind === 'bus' ? TRANSFER_BUFFER_S * 1000 : 0;
  const ask = (t: number) => headwayWait(f.p, f.pos, t + bufferMs, { rides: change ? 1 : 0, anyLeft: true });
  const now = ask(at);
  if (now) return now;
  // The planner's wait is null as well where the next one is only far off (an hourly coach): look on, to 03:30.
  const minute = Math.floor(at / 60_000 + 8 * 60) % 1440;
  const until = at + ((NIGHT_ENDS_MIN - minute + 1440) % 1440) * 60_000;
  for (let t = at + LOOK_ON_MS; t < until; t += LOOK_ON_MS) {
    const w = ask(t);
    if (w) return { ...w, waitS: w.waitS + (t - at) / 1000 };
  }
  return null;
}
const LOOK_ON_MS = 30 * 60_000;
const NIGHT_ENDS_MIN = 3.5 * 60;

/** As `askLater`, but unknown (undefined) where the timetable had none at the plan's own time either: a live bus outside it. */
function waitAt(net: TransitNetwork, ride: RideLeg, at: number, change: boolean): WaitEstimate | null | undefined {
  const w = askLater(net, ride, at, change);
  return w !== null ? w : at > ride.readyAt && askLater(net, ride, ride.readyAt, change) ? null : undefined;
}

/** Whether a ride's last service had left by `at`, some time allowed for one that runs late. Not before the plan's own time: a trip can be
 *  set for tomorrow. */
function lastGone(net: TransitNetwork, ride: RideLeg, at: number): boolean {
  if (ride.kind === 'rail') return waitAt(net, ride, at - LATE_MS, false) === null;
  const t = at - BUS_LATE_MS;
  // Nor before a live bus is due: one can run after the timetable's last, and its times stop coming when the signal does.
  const due = ride.wait === 'live' || ride.wait === 'timetable' ? Math.max(ride.readyAt, ride.departAt) : ride.readyAt;
  return t >= due && askLater(net, ride, t, false) === null;
}

/** Whether a fix is about where the rider boards. */
const whereBoarded = (ride: RideLeg, f: TripFix, withinM = BEHIND_M): boolean =>
  [ride.from, street(ride.from)].some(p => distM(f.lat, f.lon, p.lat, p.lon) <= withinM);

/** Whether a fix after the last service left shows a rider it left behind: about where they board or were `before`, or off its way. */
function stayedBehind(
  net: TransitNetwork,
  ride: RideLeg,
  here: TripFix,
  before: { lat: number; lon: number } | null,
  withinM = BEHIND_M,
): boolean {
  const m = (p: { lat: number; lon: number }) => distM(here.lat, here.lon, p.lat, p.lon);
  if (whereBoarded(ride, here, withinM) || (before && m(before) <= BEHIND_M)) return true;
  const f = ride.kind === 'bus' ? patternFor(net, ride) : null;
  const way: (readonly [number, number])[] =
    ride.kind === 'rail'
      ? ride.path
      : f
        ? [...f.p.stops.subarray(f.pos, f.end + 1)].filter(x => x >= 0).map(x => [net.lon[x]!, net.lat[x]!] as const)
        : [];
  return way.length > 1 && offWayM(here, way) > OFF_WAY_M + (here.accuracy ?? 0);
}

/** When a rider on board, where their last fix is, reaches the get-off stop, by the plan's own times between the stops; null: unknown. */
function rideEnd(net: TransitNetwork, ride: RideLeg, s: TripState, at: number): number | null {
  const p = net.patterns?.[patternOf(net, ride.routeId, ride.direction) ?? -1];
  const whole = p ? p.at[ride.alighting]! - p.at[ride.boarding]! : 0;
  if (!p || !(whole > 0)) return null;
  const from = s.onBus?.routeId === ride.routeId ? (s.reached ?? ride.boarding) : ride.boarding;
  // The nearest stretch between two stops; the first of those about as near (a route can come back along the same street).
  let best: { m: number; left: number } | null = null;
  let last = -1;
  for (let pos = from; pos <= ride.alighting; pos++) {
    const b = p.stops[pos]!;
    if (b < 0) continue;
    if (last >= 0) {
      const a = p.stops[last]!;
      const { m, t } = toSegment(s.last!, [net.lon[a]!, net.lat[a]!], [net.lon[b]!, net.lat[b]!]);
      // Between two stops far apart, the road can lie well off the straight line.
      const off = Math.max(OFF_WAY_M, distM(net.lat[a]!, net.lon[a]!, net.lat[b]!, net.lon[b]!) * 0.3) + (s.last!.accuracy ?? 0);
      const left = p.at[ride.alighting]! - (p.at[last]! + t * (p.at[pos]! - p.at[last]!));
      if (m <= off && (!best || m < best.m - SAME_WAY_M)) best = { m, left };
    }
    last = pos;
  }
  // At the get-off stop already.
  if (last === from) return at;
  return best && at + (best.left / whole) * (ride.arriveAt - ride.departAt);
}
const SAME_WAY_M = 100;

/** Metres from a point to a segment of [lon, lat] points, and how far along it the nearest point is (0 to 1). */
function toSegment(p: { lat: number; lon: number }, a: readonly [number, number], b: readonly [number, number]): { m: number; t: number } {
  const kx = 111_195 * Math.cos((p.lat * Math.PI) / 180);
  const [ax, ay, bx, by] = [(a[0] - p.lon) * kx, (a[1] - p.lat) * 111_195, (b[0] - p.lon) * kx, (b[1] - p.lat) * 111_195];
  const dx = bx - ax,
    dy = by - ay;
  const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
  return { m: Math.hypot(ax + t * dx, ay + t * dy), t };
}

/** Metres from a point to a line of [lon, lat] points. */
function offWayM(p: { lat: number; lon: number }, way: readonly (readonly [number, number])[]): number {
  let best = Infinity;
  for (let i = 1; i < way.length; i++) best = Math.min(best, toSegment(p, way[i - 1]!, way[i]!).m);
  return best;
}
