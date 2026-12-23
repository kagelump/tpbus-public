// The walk to the next stop from where the rider is now (the active trip's walk stage). The trip sheet names one walking time twice, in
// "now" and in the first step of its timeline, so both read this one leg: along the walking map when it is loaded, as the plan's own
// walks are, else the straight-line estimate, and with a station's street-to-platform time in it either way. Pure.
import { distM } from '../geo';
import { walkSeconds, type TransitNetwork } from '../planner/network';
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

export class WalkNow {
  private last: { ride: RideLeg; walks: PlannerWalks | undefined; lat: number; lon: number; leg: WalkLeg } | null = null;
  /** Of the itinerary followed: how much later than planned its next train is reached, and whether the rider came from its station's
   *  other building. */
  private trip: { itinerary: Itinerary; lateMs: number; fromOther?: boolean } | null = null;

  /** The trip with the walk to its next stop starting from the rider's last fix (as it is outside the walk stage, or with no fix), and
   *  its times moved by what that walk to a train adds to the plan (a bus has its live times). */
  of(s: TripState, walks: PlannerWalks | undefined, net: TransitNetwork): TripState {
    // A bus named by the boarding detector is a new object for the same plan; a re-plan has new times, from where the rider is.
    const same = this.trip?.itinerary.departAt === s.itinerary.departAt && this.trip.itinerary.arriveAt === s.itinerary.arriveAt;
    if (!this.trip || !same) this.trip = { itinerary: s.itinerary, lateMs: 0 };
    const trip = this.trip;
    const ride = currentBus(s);
    const here = s.last;
    if (s.stage === 'armed' || !here) return s;
    if (s.stage !== 'walk' || !ride) return later(s, trip.lateMs);
    const before = s.itinerary.legs[s.bus - 1];
    const planned = before?.kind === 'walk' ? before : null;
    if (planned?.from.kind === 'origin' && distM(here.lat, here.lon, planned.from.lat, planned.from.lon) <= AT_START_M) return s;
    const far = ride.kind === 'rail' ? ride.notCounted : undefined;
    trip.fromOther ??= !!far && distM(here.lat, here.lon, far.from.lat, far.from.lon) <= AT_BUILDING_M;
    const was = this.last;
    const kept = was && was.ride === ride && was.walks === walks && distM(here.lat, here.lon, was.lat, was.lon) < MOVED_M;
    const leg = kept ? was.leg : this.leg(here, ride, planned, walks, net, trip.fromOther ? far : undefined);
    if (!kept) this.last = { ride, walks, lat: here.lat, lon: here.lon, leg };
    // A change inside a station keeps the plan's minutes, so it says nothing new about how late the trip is.
    const inside = !!planned?.change && planned.from.kind !== 'origin';
    if (ride.kind === 'rail' && !inside) trip.lateMs = Math.max(0, leg.arriveAt - ride.readyAt);
    const moved = later(s, trip.lateMs);
    const legs = moved.itinerary.legs.slice();
    legs.splice(
      planned ? s.bus - 1 : s.bus,
      planned ? 1 : 0,
      inside ? { ...leg, departAt: leg.departAt + trip.lateMs, arriveAt: leg.arriveAt + trip.lateMs } : leg,
    );
    return { ...s, itinerary: { ...moved.itinerary, legs }, bus: planned ? s.bus : s.bus + 1 };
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
    // A change of line inside a station keeps its published minutes: no street leads to that platform.
    if (planned?.change && planned.from.kind !== 'origin') return { ...planned, straightM };
    // At the trip's start it is the way between a station's two buildings: what is left of those minutes, at least the straight walk and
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

/** The trip under way with the rides from the current one on `ms` later, and no walk left uncounted: the rider is where they are. */
function later(s: TripState, ms: number): TripState {
  const ride = currentBus(s);
  const noted = ride?.kind === 'rail' && ride.notCounted;
  if (!ms && !noted) return s;
  const legs = s.itinerary.legs.map((l, i): Leg => {
    if (i < s.bus) return l;
    const times = { departAt: l.departAt + ms, arriveAt: l.arriveAt + ms };
    if (l.kind === 'walk') return { ...l, ...times };
    if (l.kind === 'bus') return { ...l, ...times, readyAt: l.readyAt + ms };
    const { notCounted: _, ...rail } = l;
    return { ...rail, ...times, readyAt: l.readyAt + ms };
  });
  return { ...s, itinerary: { ...s.itinerary, legs, arriveAt: s.itinerary.arriveAt + ms } };
}
