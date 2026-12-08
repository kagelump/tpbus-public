// Smart Follow's camera policy from route geometry alone (no projection, no field of view): the leg a ride frames next (`planSmartLeg`),
// when it needs a new one (`smartLegChange`), and the stretch of route kept beside a bus off its route (`offRouteStretch`). The map host's
// renderer fits each leg (features/follow; step 3.6d deleted GL JS's JS-projection planner, so Smart Follow has one camera policy).
import { turn } from './ride';

type Position = [number, number];
export interface SmartRoute {
  length: number;
  stops: readonly number[];
  point(s: number): Position;
}
const RAD = Math.PI / 180;
const METRES_PER_DEG = 111195;
const OVERLAP_M = 24;
const MAX_LEG_M = 390;
const SAMPLE_M = 16;
const GROUP_M = 90;
const APPROACH_M = 10;

function bearing(a: Position, b: Position, fallback: number): number {
  const x = (b[0] - a[0]) * Math.cos(a[1] * RAD);
  const y = b[1] - a[1];
  return Math.hypot(x, y) > 1e-8 ? Math.atan2(x, y) / RAD : fallback;
}

/** Farthest a bus off its route may be for the ride to keep the nearest stretch of route in view with it. */
const OFF_ROUTE_REACH_M = 500;
/** How much route the off-route frame keeps on each side of the point nearest the bus. */
const OFF_ROUTE_STRETCH_M = 40;

/**
 * Off its route the bus has no progress along it, so no scene or leg: the stretch of route nearest the bus, which the ride frames with the
 * bus so the muted route (where the bus is meant to go) stays on screen. A bus centred alone at ride zoom leaves a route 70 m or
 * more to its side off a phone's screen. Null when the route is farther than OFF_ROUTE_REACH_M (a detour): the camera then follows the bus
 * alone. The ride passes it to the renderer's fit as a preferred target it may shed.
 */
export function offRouteStretch(route: SmartRoute, bus: Position): Position[] | null {
  if (!(route.length > 0)) return null;
  const cos = Math.cos(bus[1] * RAD);
  const dist = ([x, y]: Position) => Math.hypot((x - bus[0]) * cos, y - bus[1]) * METRES_PER_DEG;
  const samples: [number, number][] = [];
  for (let s = 0; ; s = Math.min(route.length, s + SAMPLE_M)) {
    samples.push([s, dist(route.point(s))]);
    if (s === route.length) break;
  }
  // Refine within the sample on each side of the closest few samples, so a long sample step never leaves the stretch beside the bus,
  // and a route passing the bus twice (a loop, both sides of a road) is judged by its nearest point on each pass, not by its samples.
  let near = 0,
    best = Infinity;
  for (const [s0, d0] of samples.sort((a, b) => a[1] - b[1]).slice(0, 3)) {
    let at = s0,
      d = d0;
    for (let step = SAMPLE_M / 2; step >= 0.5; step /= 2) {
      for (const s of [at - step, at + step]) {
        if (s < 0 || s > route.length) continue;
        const ds = dist(route.point(s));
        if (ds < d) [at, d] = [s, ds];
      }
    }
    if (d < best) [near, best] = [at, d];
  }
  if (best > OFF_ROUTE_REACH_M) return null;
  const from = Math.max(0, near - OFF_ROUTE_STRETCH_M),
    to = Math.min(route.length, near + OFF_ROUTE_STRETCH_M);
  const points: Position[] = [];
  for (let s = from; s < to; s += SAMPLE_M) points.push(route.point(s));
  points.push(route.point(near), route.point(to));
  return points;
}

/** How far the bus may move before `stretchCache` looks for the nearest stretch again. */
const STRETCH_KEEP_M = 25;
/**
 * `offRouteStretch` for a camera that asks every frame (the ride refits each step while it has no leg): the last stretch is kept
 * while the route is the same and the bus is within STRETCH_KEEP_M of where it was found.
 */
export function stretchCache(): (route: SmartRoute, bus: Position) => Position[] | null {
  let last: { route: SmartRoute; bus: Position; stretch: Position[] | null } | null = null;
  return (route, bus) => {
    if (last && last.route === route) {
      const cos = Math.cos(bus[1] * RAD);
      if (Math.hypot((last.bus[0] - bus[0]) * cos, last.bus[1] - bus[1]) * METRES_PER_DEG < STRETCH_KEEP_M) return last.stretch;
    }
    last = { route, bus: [bus[0], bus[1]], stretch: offRouteStretch(route, bus) };
    return last.stretch;
  };
}

/**
 * A Smart Follow leg chosen from route geometry alone, for the renderer to fit (no projection, no field of view): from the previous stop
 * (or a short overlap behind the bus) through the next stop, grouping stops within GROUP_M of the bus, capped at MAX_LEG_M and cut at the
 * first sharp bend when no stop comes first. `points` are the leg sampled every SAMPLE_M (the backend fits them all inside the band);
 * `bearingDeg` looks from the bus along the leg.
 */
export interface SmartLeg {
  from: number;
  /** Where the bus was when the leg was cut (route metres). */
  at: number;
  end: number;
  occurrence: number | null;
  points: Position[];
  bearingDeg: number;
}

export function planSmartLeg(
  route: SmartRoute,
  progress: number,
  heading: number,
  start: 'previous-stop' | 'overlap' | 'bus' = 'previous-stop',
): SmartLeg {
  const s = Math.max(0, Math.min(route.length, progress));
  const past = route.stops.findIndex(d => d > s);
  const previous = (past === -1 ? route.stops.at(-1) : route.stops[past - 1]) ?? -Infinity;
  const overlap = Math.max(0, s - OVERLAP_M);
  const from = start === 'bus' ? s : start === 'previous-stop' && s - previous <= 60 ? Math.min(previous, overlap) : overlap;
  const first = route.stops.findIndex(d => d > s + APPROACH_M);
  const limit = Math.min(route.length, s + MAX_LEG_M);
  let end: number;
  let occurrence: number | null = null;
  if (first >= 0 && route.stops[first]! <= limit) {
    occurrence = first;
    while (occurrence + 1 < route.stops.length && route.stops[occurrence + 1]! - s <= GROUP_M && route.stops[occurrence + 1]! <= limit)
      occurrence++;
    end = route.stops[occurrence]!;
  } else {
    end = Math.min(limit, first < 0 ? route.length : route.stops[first]!);
    for (let d = s + 48; d < end - 32; d += SAMPLE_M) {
      const point = route.point(d);
      if (Math.abs(turn(bearing(route.point(d - 32), point, heading), bearing(point, route.point(d + 32), heading))) >= 55) {
        end = d;
        break;
      }
    }
    end = Math.max(end, Math.min(route.length, s + 24));
  }
  const through = Math.min(route.length, end + OVERLAP_M);
  const points: Position[] = [route.point(from), route.point(s)];
  for (let d = from + SAMPLE_M; d < through; d += SAMPLE_M) points.push(route.point(d));
  points.push(route.point(end), route.point(through));
  return { from, at: s, end, occurrence, points, bearingDeg: bearing(route.point(s), route.point(end), heading) };
}

/**
 * When a fitted leg needs a new cut: 'advance' once the bus reaches the leg's end, 'halfway' once, on a leg cut at a bend or the
 * length cap (no stop ends it), it has covered half of what was ahead of it when the leg was cut (so it never runs off the top of the band), 'recover' when it left the band (`inBand`, from the
 * backend's framing watch) or fell behind the leg. Null keeps the leg.
 */
export function smartLegChange(
  leg: SmartLeg,
  s: number,
  length: number,
  inBand: boolean | undefined,
): 'advance' | 'halfway' | 'recover' | null {
  if (inBand === false || s < leg.from - 55) return 'recover';
  if (leg.end < length - 1 && s >= leg.end - APPROACH_M) return 'advance';
  if (length - s > APPROACH_M && leg.end > leg.at && s >= (leg.at + leg.end) / 2 && leg.occurrence === null) return 'halfway';
  return null;
}
