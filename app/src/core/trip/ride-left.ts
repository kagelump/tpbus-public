// What is left of a ride: stops and minutes to the get-off stop. From the rider's last position while there is a fresh one; else (underground,
// or a phone just unlocked) from the clock since then, by the plan's own times between the stops, which is marked as a guess. Pure.
import { distM } from '../geo';
import type { TransitNetwork } from '../planner/network';
import type { RideLeg } from '../planner/router';
import { toSegment } from './segment';
import { noStopsIn, patternOf, stopsLeft, type TripState } from './trip';

/** A fix says where the rider is for this long. */
export const FIX_FRESH_MS = 60_000;
/** Farther than this off the straight line between two stops (or this share of its length), the rider is not placed there. */
const OFF_WAY_M = 500;
const OFF_WAY_SHARE = 0.3;
const SAME_WAY_M = 100;

export interface RideLeft {
  /** Stops to the get-off stop; `stopsAbout`: by the clock, or on a bus that nobody has named yet. */
  stops: number;
  stopsAbout: boolean;
  minutes: number;
  minutesAbout: boolean;
}

/** The ride's pattern and its planned seconds from end to end, when known. */
function wayOf(net: TransitNetwork, ride: RideLeg) {
  const p = net.patterns?.[patternOf(net, ride.routeId, ride.direction) ?? -1];
  const wholeS = p ? p.at[ride.alighting]! - p.at[ride.boarding]! : 0;
  return p && wholeS > 0 ? { p, wholeS } : null;
}

/** Where a rider on board is by their last fix, in the plan's own seconds left to the get-off stop (`wholeS`: the whole ride's); null: unknown. */
export function onRide(net: TransitNetwork, ride: RideLeg, s: TripState): { leftS: number; wholeS: number } | null {
  const way = wayOf(net, ride);
  if (!way || !s.last) return null;
  const { p, wholeS } = way;
  const from = s.onBus?.routeId === ride.routeId ? (s.reached ?? ride.boarding) : ride.boarding;
  // The nearest stretch between two stops; the first of those about as near (a route can come back along the same street).
  let best: { m: number; leftS: number } | null = null;
  let last = -1;
  for (let pos = from; pos <= ride.alighting; pos++) {
    const b = p.stops[pos]!;
    if (b < 0) continue;
    if (last >= 0) {
      const a = p.stops[last]!;
      const { m, t } = toSegment(s.last, [net.lon[a]!, net.lat[a]!], [net.lon[b]!, net.lat[b]!]);
      // Between two stops far apart, the road can lie well off the straight line.
      const off = Math.max(OFF_WAY_M, distM(net.lat[a]!, net.lon[a]!, net.lat[b]!, net.lon[b]!) * OFF_WAY_SHARE) + (s.last.accuracy ?? 0);
      const leftS = p.at[ride.alighting]! - (p.at[last]! + t * (p.at[pos]! - p.at[last]!));
      if (m <= off && (!best || m < best.m - SAME_WAY_M)) best = { m, leftS };
    }
    last = pos;
  }
  // At the get-off stop already.
  if (last === from) return { leftS: 0, wholeS };
  return best && { leftS: best.leftS, wholeS };
}

/** What is left of the ride `s` is on, `ride` its leg with the arrival shown; null: its stops' times are not known. */
export function rideLeft(net: TransitNetwork, ride: RideLeg, s: TripState, now: number): RideLeft | null {
  const way = wayOf(net, ride);
  if (!way) return null;
  const { p, wholeS } = way;
  /** Real milliseconds for one of the plan's seconds. */
  const scale = Math.max(1, ride.arriveAt - ride.departAt) / wholeS;
  const age = s.last ? Math.max(0, now - s.last.at) : Infinity;
  const fresh = age <= FIX_FRESH_MS;
  const on = onRide(net, ride, s);
  // Not placed along the way: by the arrival shown.
  const leftS = on ? on.leftS - (fresh ? 0 : age / scale) : Math.min(wholeS, (ride.arriveAt - now) / scale);
  let stops = 0;
  for (let pos = ride.boarding + 1; pos <= ride.alighting; pos++)
    if (p.stops[pos]! >= 0 && p.at[ride.alighting]! - p.at[pos]! < leftS) stops++;
  const counted = s.onBus?.routeId === ride.routeId ? stopsLeft(s, noStopsIn(net)) : null;
  const exact = fresh && counted !== null;
  return {
    // The clock alone never says that the rider is there, nor more stops than were counted.
    stops: exact ? counted : Math.max(1, Math.min(stops, counted ?? Infinity)),
    stopsAbout: !exact,
    minutes: Math.max(1, Math.round((leftS * scale) / 60_000)),
    minutesAbout: !on || !exact,
  };
}
