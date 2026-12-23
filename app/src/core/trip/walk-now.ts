// The walk to the next stop from where the rider is now (the active trip's walk stage). The trip sheet names one walking time twice, in
// "now" and in the first step of its timeline, so both read this one leg: along the walking map when it is loaded, as the plan's own
// walks are, else the straight-line estimate, and with a station's street-to-platform time in it either way. Pure.
import { distM } from '../geo';
import { walkSeconds, type TransitNetwork } from '../planner/network';
import { TRANSFER_BUFFER_S } from '../planner/router';
import { headwayWait, type WaitEstimate } from '../planner/timing';
import type { Itinerary, Leg, PlannerWalks, RailLeg, RideLeg, WalkInfo, WalkLeg } from '../planner/router';
import { currentBus, street, type TripState } from './trip';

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

/** The day's last service of a ride that the rider has not caught: `gone`, or not to be caught at this pace. */
export interface Missed {
  ride: RideLeg;
  gone: boolean;
}

export class WalkNow {
  private last: { ride: RideLeg; walks: PlannerWalks | undefined; lat: number; lon: number; leg: WalkLeg } | null = null;
  /** Of the itinerary followed: how much later than planned the rider reaches the train at `leg`, and whether they came from its
   *  station's other building. */
  private trip: { itinerary: Itinerary; leg: number; lateMs: number; fromOther?: boolean } | null = null;
  /** Of the trip last asked for: the first ride whose last service is missed, so that no arrival time holds. */
  missed: Missed | null = null;

  /** The trip with the walk to its next stop starting now from the rider's last fix (as it is outside the walk stage, or with no fix), and
   *  its times moved by what that walk to a train adds to the plan (a bus has its live times: `noBus` says none is left to come). */
  of(s: TripState, walks: PlannerWalks | undefined, net: TransitNetwork, now = s.last?.at ?? 0, noBus = false): TripState {
    this.missed = null;
    // A bus named by the boarding detector is a new object for the same plan; a re-plan has new times, from where the rider is.
    const same = this.trip?.itinerary.departAt === s.itinerary.departAt && this.trip.itinerary.arriveAt === s.itinerary.arriveAt;
    if (!this.trip || !same) this.trip = { itinerary: s.itinerary, leg: Math.max(0, s.bus), lateMs: 0 };
    const trip = this.trip;
    const ride = currentBus(s);
    const here = s.last;
    const boarding = s.stage === 'armed' || s.stage === 'walk' || s.stage === 'wait';
    if (ride && boarding && noBus && now >= ride.departAt) this.missed = { ride, gone: true };
    // Not in position yet: the last train leaves without them.
    if (s.stage === 'armed') {
      if (ride && lastGone(net, ride, now)) this.missed = { ride, gone: true };
      return s;
    }
    if (!here) return s;
    if (s.stage !== 'walk' || !ride) return this.later(s, trip, net);
    const before = s.itinerary.legs[s.bus - 1];
    const planned = before?.kind === 'walk' ? before : null;
    // A change inside a station keeps the plan's minutes: it says nothing new about how late the trip is, only how far is left.
    if (planned?.change && planned.from.kind !== 'origin') {
      const moved = this.later(s, trip, net);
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
    if (lastGone(net, ride, at)) this.missed = { ride, gone: true };
    if (ride.kind === 'rail') {
      trip.leg = s.bus;
      trip.lateMs = Math.max(0, leg.arriveAt - ride.readyAt);
    }
    const moved = this.later(s, trip, net);
    if (atStart && moved === s) return s;
    const legs = moved.itinerary.legs.slice();
    legs.splice(planned ? s.bus - 1 : s.bus, planned ? 1 : 0, leg);
    return { ...s, itinerary: { ...moved.itinerary, legs }, bus: planned ? s.bus : s.bus + 1 };
  }

  /**
   * The trip under way with the rides from leg `leg` on later, its train reached `lateMs` after the plan's time, and no walk left
   * uncounted: the rider is where they are. A wait takes up what it can: before the first train of the day, a later rider still takes that
   * train. A rider seen on the platform after a train was due is waiting for the next one.
   */
  private later(s: TripState, { leg: from, lateMs }: { leg: number; lateMs: number }, net: TransitNetwork): TripState {
    const ride = currentBus(s);
    const noted = ride?.kind === 'rail' && ride.notCounted;
    // Still there: the train due then has not taken them, a minute allowed for one that runs late.
    const seen = s.stage === 'wait' && ride?.kind === 'rail' ? s.last!.at - LATE_MS : 0;
    if (!lateMs && !noted && seen <= (ride?.readyAt ?? 0)) return s;
    if (ride && seen && lastGone(net, ride, s.last!.at)) this.missed = { ride, gone: true };
    /** The rides behind the rider, or under way. */
    const taken = s.bus < 0 ? Infinity : s.stage === 'walk' || s.stage === 'wait' ? s.bus - 1 : s.bus;
    let ms = lateMs;
    const legs = s.itinerary.legs.map((l, i): Leg => {
      if (i < from) return l;
      if (l.kind === 'walk') return { ...l, departAt: l.departAt + ms, arriveAt: l.arriveAt + ms };
      const change = i > from;
      const here = l === ride ? seen : 0;
      let readyAt = l.readyAt + ms;
      let wait = ms ? waitAt(net, l, readyAt, change) : undefined;
      // On the platform already, sooner than the walk said.
      if (wait === null && here && here < readyAt) wait = waitAt(net, l, (readyAt = Math.max(here, l.readyAt)), change);
      if (wait === null && i > taken) this.missed ??= { ride: l, gone: false };
      // Caught all the same: it was the last one, at the latest.
      if (wait === null && i <= taken) ms = l.kind === 'rail' && l.lastTrainAt ? Math.max(0, l.lastTrainAt - l.departAt) : 0;
      const planned = wait && waitAt(net, l, l.readyAt, change);
      if (wait && planned) ms = Math.max(0, readyAt - l.readyAt + (wait.waitS - planned.waitS) * 1000);
      ms = Math.max(ms, here - l.departAt);
      if (here > readyAt) wait = waitAt(net, l, (readyAt = here), change) ?? wait;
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

/** What a ride's timetable says when its stop is reached at `at`: the wait, or null (its last one has gone). Undefined: unknown. */
function waitAt(net: TransitNetwork, ride: RideLeg, at: number, change: boolean): WaitEstimate | null | undefined {
  const on = net.indexOf.get(ride.from.locationId);
  const p = net.patterns?.find(q => q.routeId === ride.routeId && q.direction === ride.direction && q.stops.includes(on ?? -1));
  if (!p) return undefined;
  const ready = (t: number) => t + (change && ride.kind === 'bus' ? TRANSFER_BUFFER_S * 1000 : 0);
  const ask = (t: number) => headwayWait(p, p.stops.indexOf(on!), ready(t), { rides: change ? 1 : 0 });
  // Null at the plan's own time too: a live bus outside its timetable, which says nothing.
  return ask(at) ?? (at > ride.readyAt && ask(ride.readyAt) ? null : undefined);
}

/** Whether a ride's last train had left by `at`, a minute allowed for one that runs late. */
const lastGone = (net: TransitNetwork, ride: RideLeg, at: number): boolean =>
  ride.kind === 'rail' && waitAt(net, ride, at - LATE_MS, false) === null;
