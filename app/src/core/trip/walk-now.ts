// The walk to the next stop from where the rider is now (the active trip's walk stage). The trip sheet names one walking time twice, in
// "now" and in the first step of its timeline, so both read this one leg: along the walking map when it is loaded, as the plan's own
// walks are, else the straight-line estimate, and with a station's street-to-platform time in it either way. Pure.
import { distM } from '../geo';
import { walkSeconds, type TransitNetwork } from '../planner/network';
import type { PlannerWalks, RideLeg, WalkInfo, WalkLeg } from '../planner/router';
import { currentBus, street, type TripState } from './trip';

/** Within this of the plan's own start, the plan's walk is still the walk. */
const AT_START_M = 15;
/** A new walk is worked out once the rider has moved this far. */
const MOVED_M = 10;
/** Farther than this in a straight line, the walk is estimated, not searched for on the map. */
const ROUTE_MAX_M = 2000;

export class WalkNow {
  private last: { ride: RideLeg; walks: PlannerWalks | undefined; lat: number; lon: number; leg: WalkLeg } | null = null;

  /** The trip with the walk to its next stop starting from the rider's last fix (as it is outside the walk stage, or with no fix). */
  of(s: TripState, walks: PlannerWalks | undefined, net: TransitNetwork): TripState {
    const ride = currentBus(s);
    const here = s.last;
    if (s.stage !== 'walk' || !ride || !here) return s;
    const before = s.itinerary.legs[s.bus - 1];
    const planned = before?.kind === 'walk' ? before : null;
    if (planned?.from.kind === 'origin' && distM(here.lat, here.lon, planned.from.lat, planned.from.lon) <= AT_START_M) return s;
    const was = this.last;
    const kept = was && was.ride === ride && was.walks === walks && distM(here.lat, here.lon, was.lat, was.lon) < MOVED_M;
    const leg = kept ? was.leg : this.leg(here, ride, planned, walks, net);
    if (!kept) this.last = { ride, walks, lat: here.lat, lon: here.lon, leg };
    const legs = s.itinerary.legs.slice();
    legs.splice(planned ? s.bus - 1 : s.bus, planned ? 1 : 0, leg);
    return { ...s, itinerary: { ...s.itinerary, legs }, bus: planned ? s.bus : s.bus + 1 };
  }

  private leg(
    here: { lat: number; lon: number; at: number },
    ride: RideLeg,
    planned: WalkLeg | null,
    walks: PlannerWalks | undefined,
    net: TransitNetwork,
  ): WalkLeg {
    const to = street(ride.from);
    const straightM = distM(here.lat, here.lon, to.lat, to.lon);
    // Down to the platform of the station ahead. The plan's own figure also holds the way up out of a station already left.
    const platformS = ride.kind === 'rail' ? (net.rail?.platformS[net.indexOf.get(ride.from.locationId) ?? -1] ?? 0) : 0;
    if (planned?.change) {
      // A change of line inside a station keeps its published minutes: no street leads to that platform.
      if (planned.from.kind !== 'origin') return { ...planned, straightM };
      // At the trip's start it is the way between a station's two buildings: what is left of those minutes, at least the straight walk and
      // the way down to the platform.
      if (straightM <= planned.straightM * 1.5) {
        const left = ((planned.arriveAt - planned.departAt) / 1000) * Math.min(1, straightM / planned.straightM);
        const from = { kind: 'origin' as const, lat: here.lat, lon: here.lon };
        return {
          ...planned,
          from,
          straightM,
          departAt: here.at,
          arriveAt: here.at + Math.max(left, walkSeconds(straightM) + platformS) * 1000,
        };
      }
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
