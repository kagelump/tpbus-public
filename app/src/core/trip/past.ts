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
  backM: 15,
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

/**
 * Where a position is on the route after the stop at `alighting`, or null: not there, or as near to a part of the route before that stop
 * (from `boarding` on), where the bus may still be on its way. `bend` (PAST.bend): how far the road there may leave those lines, for a rider
 * nobody saw come by the stop.
 */
export function beyondEnd(net: TransitNetwork, pattern: number, boarding: number, alighting: number, f: TripFix, bend = 0): Beyond | null {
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
  return after <= PAST.offM && before - after >= PAST.clearM ? found : null;
}
