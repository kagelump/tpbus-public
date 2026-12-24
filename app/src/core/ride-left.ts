// After the get-off alert the native session is over, so nothing tracks the ride. While the bar still says "Get off next", this reads the
// page's own fixes to tell when the rider is clearly past or away from the get-off stop. It never moves or repeats the alert. A doubtful
// position only leaves the card up; it goes by itself FINAL_CARD_MS after the ride ended (core/journey-controller).
import { distM } from './geo';
import { isPassBy } from './pass-by';
import type { RideRouteSnapshot, RideStatus } from './ride-reminder';

/** A fix less exact than this, or older, says nothing. */
const MAX_ACCURACY_M = 50;
const MAX_AGE_MS = 15_000;
/** The rider was at the stop once this near it, and has left it once this far. */
const AT_STOP_M = 60;
const LEFT_M = 200;
/** The same without a road shape, where a U-turn on the way to the stop cannot be seen. */
const LEFT_UNSHAPED_M = 600;
/** Farther from the stop than the whole way that was left at the alert, by this much: not on the way there. */
const BEYOND_M = 500;
/** Off the last leg's road by this much, once the bus should long have arrived. */
const OFF_LEG_M = 100;
const OFF_LEG_FROM_STOP_M = 800;
const LATE_MS = 5 * 60_000;
/** It takes this many fixes in a row, over this long, so one GPS jump never ends the ride. */
const FIXES = 3;
const SPAN_MS = 10_000;
/** Faster than any walk: still on a bus. */
const RIDING_MPS = 5;

export class RideLeftWatch {
  private readonly stop: { lat: number; lon: number } | null;
  /** The road of the last leg, `[lon, lat]`, or null when it is not known (stop order, a place). */
  private readonly leg: readonly (readonly [number, number])[] | null = null;
  /** No point still on the way to the stop is farther from it than this. */
  private readonly reachM: number;
  /** The leg comes by the stop well before it ends there, so having been near it proves nothing. */
  private readonly loops: boolean = false;
  private readonly leftM: number = LEFT_M;
  private readonly lateAt: number;
  /** Once left: whether at a bus's speed, so perhaps carried past the stop. */
  riding = false;
  private atStop = false;
  private away = 0;
  private awaySince = 0;
  private awayFrom = { lat: 0, lon: 0 };
  private last = -Infinity;

  constructor(status: RideStatus, route: RideRouteSnapshot, endedAt: number) {
    const { coordinates, stops } = route;
    const to = status.destinationOccurrence;
    const point = coordinates[route.mode === 'proximity' ? 0 : (stops[to]?.vertex ?? -1)];
    this.stop = point ? { lon: point[0], lat: point[1] } : null;
    this.lateAt = endedAt + Math.max(LATE_MS, 2000 * (status.alertSeconds ?? 0));
    this.reachM = status.alertDistanceM ?? 0;
    if (route.mode) this.leftM = LEFT_UNSHAPED_M;
    if (route.mode === 'proximity') this.reachM = Math.max(130, route.alertWithinM ?? 0);
    if (route.mode === 'proximity' || !this.stop) return;
    let from = to - 1;
    while (from > 0 && isPassBy(stops[from]!)) from--;
    const start = stops[from];
    if (!start) return;
    const leg = coordinates.slice(start.vertex, stops[to]!.vertex! + 1);
    // The way left at each point of the leg, from the stop back.
    let left = 0;
    for (let i = leg.length - 2; i >= 0; i--) {
      const length = distM(leg[i]![1], leg[i]![0], leg[i + 1]![1], leg[i + 1]![0]);
      const near = this.toSegment(this.stop, leg[i]!, leg[i + 1]!);
      if (left + length * (1 - near.along) > 2 * LEFT_M && near.m < 2 * AT_STOP_M) this.loops = true;
      left += length;
    }
    if (route.mode) {
      this.reachM = Math.max(this.reachM, 1.5 * left); // straight lines, here or in a gap of the road: the road is longer
    } else {
      this.leg = leg;
      if (status.alertDistanceM === undefined) this.reachM = left;
    }
  }

  /** Takes one of the rider's fixes; true once they have clearly left. */
  fix(fix: { lat: number; lon: number; at: number; accuracy?: number | null }, now: number): boolean {
    if (!this.stop || fix.accuracy == null || fix.accuracy > MAX_ACCURACY_M || now - fix.at > MAX_AGE_MS || fix.at <= this.last)
      return false;
    this.last = fix.at;
    const d = distM(fix.lat, fix.lon, this.stop.lat, this.stop.lon);
    if (d <= AT_STOP_M) this.atStop = true;
    const left =
      d > LEFT_M &&
      ((this.atStop && !this.loops && d > this.leftM) ||
        d > this.reachM + BEYOND_M ||
        (!!this.leg &&
          d > OFF_LEG_FROM_STOP_M &&
          fix.at > this.lateAt &&
          this.leg.every((p, i, all) => !i || this.toSegment(fix, all[i - 1]!, p).m > OFF_LEG_M)));
    if (!left) {
      this.away = 0;
      return false;
    }
    if (!this.away++) {
      this.awaySince = fix.at;
      this.awayFrom = fix;
    }
    const ms = fix.at - this.awaySince;
    if (this.away < FIXES || ms < SPAN_MS) return false;
    this.riding = distM(fix.lat, fix.lon, this.awayFrom.lat, this.awayFrom.lon) / (ms / 1000) > RIDING_MPS;
    return true;
  }

  /** Metres from a point to the straight line between two, and how far along the line that is, 0 to 1. */
  private toSegment(p: { lat: number; lon: number }, a: readonly [number, number], b: readonly [number, number]) {
    const k = Math.cos((p.lat * Math.PI) / 180);
    const ax = (a[0] - p.lon) * k,
      ay = a[1] - p.lat,
      dx = (b[0] - a[0]) * k,
      dy = b[1] - a[1];
    const square = dx * dx + dy * dy;
    const u = square > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / square)) : 0;
    return { m: distM(p.lat, p.lon, a[1] + (b[1] - a[1]) * u, a[0] + (b[0] - a[0]) * u), along: u };
  }
}
