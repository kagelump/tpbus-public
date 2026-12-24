// Carried past the get-off stop (the active trip): where a rider still on board is on the stretch of the route after their stop, and
// whether that is sure. A wrong "you've passed it" gets a rider off early, so positions must follow each other along a part of the route
// that nothing before the stop comes near; a route that ends at the stop, or goes back the way it came, says nothing here. Pure.
import { distM } from '../geo';
import type { TransitNetwork } from '../planner/network';
import { toSegment } from './segment';
import type { TripFix } from './trip';

export const PAST = {
  /** Beyond the stop this far along the route, at a bus's speed: passed for sure. */
  sureM: 150,
  /** Beyond it this far: past it, on a bus or on foot. */
  beyondM: 120,
  /** On the route's later stretch: this near it... */
  offM: 80,
  /** ...and nearer to it than to any part before the stop, by this. */
  clearM: 60,
  /** A road can leave the straight line between two stops by this share of its length. */
  bend: 0.2,
  /** Seen there twice, this long apart, and not going back by more than the positions jump. */
  confirmMs: 4_000,
  /** One position alone counts for something this long. */
  waitMs: 20_000,
  backM: 15,
  /**
   * Come this much nearer to a stop that only may be behind, it is not: more than positions jump, and after this time at least, for the
   * first position after a silence can be the wrong one.
   */
  nearerM: 100,
  nearerMs: 10_000,
} as const;

/** The rider's get-off stop is behind them. */
export interface Past {
  /** Still on the bus, for sure. */
  sure: boolean;
  /**
   * The next stop the bus comes to (a position of the route), and metres along the route from it back to the rider's stop. Null: none left.
   * Undefined: not known, nor is which of the buses that would do the rider is on.
   */
  next?: { pos: number; backM: number } | null;
}

export interface Beyond {
  /** Metres along the route from the get-off stop, by the straight lines between its stops. */
  m: number;
  next: { pos: number; backM: number } | null;
}

/** How far a position is from the ride up to the stop at `alighting` (`before`) and from the route after it, and where on that it is. */
function sides(net: TransitNetwork, pattern: number, boarding: number, alighting: number, f: TripFix, bend: number) {
  const { stops } = net.patterns[pattern]!;
  const point = (s: number): [number, number] => [net.lon[s]!, net.lat[s]!];
  let last = -1,
    before = Infinity,
    after = Infinity,
    along = 0;
  let found: Beyond | null = null;
  for (let pos = boarding; pos < stops.length; pos++) {
    const s = stops[pos]!;
    if (s < 0) continue; // a point the bus only passes
    if (last >= 0) {
      const { m, t } = toSegment(f, point(last), point(s));
      const len = distM(net.lat[last]!, net.lon[last]!, net.lat[s]!, net.lon[s]!);
      if (pos <= alighting) before = Math.min(before, m - bend * len);
      else {
        if (m < after) {
          after = m;
          found = { m: along + t * len, next: { pos, backM: along + len } };
        }
        along += len;
      }
    }
    last = s;
  }
  // At the route's last stop there is none to go on to.
  if (found && found.m >= along - PAST.offM) found = { ...found, next: null };
  return { before, after, found };
}

/**
 * Where a position is on the route after the stop at `alighting`, or null: not there, or as near to a part of the route before that stop
 * (from `boarding` on), where the bus may still be on its way. `bend` (PAST.bend): how far the road there may leave those lines, for a rider
 * nobody saw come by the stop.
 */
export function beyondEnd(net: TransitNetwork, pattern: number, boarding: number, alighting: number, f: TripFix, bend = 0): Beyond | null {
  const { before, after, found } = sides(net, pattern, boarding, alighting, f, bend);
  return after <= PAST.offM && before - after >= PAST.clearM ? found : null;
}

/** Whether a position is on the route from `boarding` on, before the stop at `alighting` or after it. */
export function alongRoute(net: TransitNetwork, pattern: number, boarding: number, alighting: number, f: TripFix): boolean {
  const { before, after } = sides(net, pattern, boarding, alighting, f, 0);
  return Math.min(before, after) <= PAST.offM;
}

/** Whether a position is on the ride before that stop, where the rest of the route does not come. */
export function beforeEnd(net: TransitNetwork, pattern: number, boarding: number, alighting: number, f: TripFix): boolean {
  const { before, after } = sides(net, pattern, boarding, alighting, f, 0);
  return before <= PAST.offM && after - before >= PAST.clearM;
}

/** Whether the ride comes by its get-off stop, within `m`, before the stretch that leads to it: seen there, the rider may have far to go. */
export function comesByFirst(net: TransitNetwork, pattern: number, boarding: number, alighting: number, m: number): boolean {
  const stops = net.patterns[pattern]!.stops.subarray(boarding, alighting + 1).filter(s => s >= 0);
  const end = stops.at(-1)!;
  const f = { lat: net.lat[end]!, lon: net.lon[end]!, at: 0 };
  for (let i = 1; i < stops.length - 1; i++) {
    const [a, b] = [stops[i - 1]!, stops[i]!];
    // The stop before it can lie that near: the ride is then all but over.
    if (i === stops.length - 2 && distM(f.lat, f.lon, net.lat[b]!, net.lon[b]!) <= m) continue;
    if (toSegment(f, [net.lon[a]!, net.lat[a]!], [net.lon[b]!, net.lat[b]!]).m <= m) return true;
  }
  return false;
}
