import { nameFor, type Lang } from './i18n';
import { Frame } from './geometry/frame';
import type { RideRouteSnapshot } from './ride-reminder';
import { aligned, type PageStop, type RideServiceBranch, type RideServiceVerdict } from './ride-service-order';
import type { Id, RideServiceLabel } from './types';

/**
 * Journey resolution beyond the verified shared prefix (issue #234). Every service page is an exact ordered list of eBus stops, so a
 * destination is resolved per service as a contiguous run of displayed stops that ends at the service's own (context-resolved) visit. A run
 * of at least two stops whose final legs are far from every leg the same service drives before entering it is a window the native matcher
 * can track without an earlier pass or a parallel branch arming the alert. Pure: no DOM, map or network.
 */

/** The `early-pass` distance: an earlier leg of the same service closer than this to the window's last two legs blocks the window. */
export const RIDE_ISOLATION_M = 130;

/** Displayed occurrences, inclusive; `last` is the destination. */
export interface RideWindow {
  first: number;
  last: number;
}
export interface RideServiceOption {
  pathId: Id;
  pageId: string;
  label: RideServiceLabel;
  window: RideWindow;
  /** A service without a usable window drives within `RIDE_ISOLATION_M` of this window's last legs: only the rider's choice separates them. */
  nearSkipped: boolean;
}
/** An applicable service that skips the stop or has no usable window for it. */
export interface RideServiceSkip {
  pathId: Id;
  label?: RideServiceLabel;
  /** The service lists the stop but cannot be tracked to it (repeat, short run or an earlier close pass); false when it skips the stop. */
  stops: boolean;
}
export type RideJourneyBlock = 'no-branch-serves' | 'repeat-unresolved' | 'run-too-short' | 'isolation' | 'unlabelled';
export type RideJourney =
  /** Every applicable service lists the window in order: no rider input. */
  | { kind: 'window'; window: RideWindow; pathIds: Id[] }
  /** The rider must pick one of `options`. */
  | { kind: 'select'; options: RideServiceOption[]; skipped: RideServiceSkip[] }
  | { kind: 'blocked'; reason: 'ambiguous-branch' | 'early-pass'; detail: RideJourneyBlock };

const listed = (order: readonly PageStop[], p: number, stop: PageStop | undefined): boolean =>
  !!stop && p >= 0 && p < order.length && order[p]!.id === stop.id && aligned(order[p]!, stop);

/** How many displayed occurrences, ending at `occurrence`, the service lists contiguously and in order, ending at its position `visit`. */
function runLength(parent: readonly PageStop[], occurrence: number, order: readonly PageStop[], visit: number): number {
  let n = 1;
  while (occurrence - n >= 0 && listed(order, visit - n, parent[occurrence - n])) n++;
  return n;
}

/**
 * The service's position for displayed `occurrence`: its only listing of the stop, or, when it lists the stop more than once, the unique
 * listing with the longest preceding run (at least two stops). `absent` when the service does not list the stop.
 */
export function resolveServiceVisit(
  parent: readonly PageStop[],
  occurrence: number,
  order: readonly PageStop[],
): number | 'absent' | 'repeat-unresolved' {
  const stop = parent[occurrence];
  if (!stop) return 'absent';
  const candidates = order.flatMap((_, p) => (listed(order, p, stop) ? [p] : []));
  if (!candidates.length) return 'absent';
  if (candidates.length === 1) return candidates[0]!;
  const lengths = candidates.map(p => runLength(parent, occurrence, order, p));
  const best = Math.max(...lengths);
  return best >= 2 && lengths.filter(length => length === best).length === 1 ? candidates[lengths.indexOf(best)]! : 'repeat-unresolved';
}

/** The longest block of displayed occurrences `[first..occurrence]` that the service lists contiguously, ending at `visit`. */
export function serviceRun(parent: readonly PageStop[], occurrence: number, order: readonly PageStop[], visit: number): RideWindow {
  return { first: occurrence - runLength(parent, occurrence, order, visit) + 1, last: occurrence };
}

type Point = { x: number; y: number };

function pointSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    square = dx * dx + dy * dy;
  const t = square > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / square)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function segmentSegment(a: Point, b: Point, c: Point, d: Point): number {
  const cross = (o: Point, p: Point, q: Point) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  const d1 = cross(c, d, a),
    d2 = cross(c, d, b),
    d3 = cross(a, b, c),
    d4 = cross(a, b, d);
  if (d1 * d2 < 0 && d3 * d4 < 0) return 0;
  return Math.min(pointSegment(a, c, d), pointSegment(b, c, d), pointSegment(c, a, b), pointSegment(d, a, b));
}

/** Leg geometry in a local metre frame around the destination. Road slices where the displayed road is valid, else chords. */
class Legs {
  private readonly frame: Frame;
  private readonly road?: RideRouteSnapshot;
  constructor(
    private readonly parent: readonly PageStop[],
    destination: PageStop,
    road?: RideRouteSnapshot,
  ) {
    this.frame = new Frame(destination.lat, destination.lon);
    // Only a full, unbounded road snapshot of the displayed direction maps occurrences to vertices.
    if (road && road.mode === undefined && !road.prefixBounded && !road.journey && road.stops.length === parent.length) this.road = road;
  }

  private point(p: { lat: number; lon: number }): Point {
    return { x: this.frame.x(p.lon), y: this.frame.y(p.lat) };
  }

  /** Displayed occurrences `from..to` (inclusive) as a polyline. */
  displayed(from: number, to: number): Point[] {
    const road = this.road;
    if (road) {
      const start = road.stops[from]!.vertex!,
        end = road.stops[to]!.vertex!;
      return road.coordinates.slice(start, end + 1).map(([lon, lat]) => this.point({ lon, lat }));
    }
    return this.parent.slice(from, to + 1).map(stop => this.point(stop));
  }

  /** One service leg `a → b`: the displayed road between them when they are consecutive displayed stops, else the chord. */
  leg(a: PageStop, b: PageStop): Point[] {
    if (this.road)
      for (let j = 0; j + 1 < this.parent.length; j++)
        if (listed(this.parent, j, a) && listed(this.parent, j + 1, b)) return this.displayed(j, j + 1);
    return [this.point(a), this.point(b)];
  }
}

/** Whether any segment of `leg` comes within `limit` metres of the polyline `target`. */
function near(target: readonly Point[], leg: readonly Point[], limit: number): boolean {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const { x, y } of target) {
    minX = Math.min(minX, x - limit);
    maxX = Math.max(maxX, x + limit);
    minY = Math.min(minY, y - limit);
    maxY = Math.max(maxY, y + limit);
  }
  for (let k = 0; k + 1 < leg.length; k++) {
    const c = leg[k]!,
      d = leg[k + 1]!;
    if (Math.max(c.x, d.x) < minX || Math.min(c.x, d.x) > maxX || Math.max(c.y, d.y) < minY || Math.min(c.y, d.y) > maxY) continue;
    if (target.length === 1 && pointSegment(target[0]!, c, d) < limit) return true;
    for (let m = 0; m + 1 < target.length; m++) if (segmentSegment(target[m]!, target[m + 1]!, c, d) < limit) return true;
  }
  return false;
}

/** The window's last two legs: where the matcher's next-stop and qualified alerts can fire. */
const sensitive = (legs: Legs, window: RideWindow) => legs.displayed(Math.max(window.first, window.last - 2), window.last);

/**
 * True when no leg the service drives before entering the window comes within `RIDE_ISOLATION_M` of the window's last two legs. The two
 * legs feeding into the window start lead into it and would always be close to a short window, so they are held only to the destination
 * stop itself: an earlier pass through the destination (a loop closing on the window) is never left to the matcher. Legs after the
 * destination are irrelevant for a bus that has not reached it.
 */
export function windowIsolated(
  parent: readonly PageStop[],
  window: RideWindow,
  order: readonly PageStop[],
  visit: number,
  road?: RideRouteSnapshot,
): boolean {
  const legs = new Legs(parent, parent[window.last]!, road);
  return isolatedWith(legs, window, order, visit);
}

function isolatedWith(legs: Legs, window: RideWindow, order: readonly PageStop[], visit: number): boolean {
  const target = sensitive(legs, window);
  const destination = [target.at(-1)!];
  const start = visit - (window.last - window.first);
  for (let k = 0; k < start; k++) {
    const leg = legs.leg(order[k]!, order[k + 1]!);
    if (near(k + 1 < start - 1 ? target : destination, leg, RIDE_ISOLATION_M)) return false;
  }
  return true;
}

/**
 * Displayed occurrences in `(window.first, window.last]` that could be the destination of a session on this window: for every service in
 * `pathIds`, the window cut at that stop is still isolated from the service's earlier legs. A window is resolved for its last stop only, so
 * an earlier stop can sit close to a leg the bus drives before the window (geometry the snapshot does not carry, so the matcher cannot tell
 * them apart); such a stop must never become the destination by a change inside the session. `window.last` is always included.
 */
export function windowDestinations(
  verdict: RideServiceVerdict,
  window: RideWindow,
  pathIds: readonly Id[],
  road?: RideRouteSnapshot,
): number[] {
  const { parent } = verdict;
  const services = verdict.branches.filter(branch => pathIds.includes(branch.pathId) && branch.applicable && branch.order);
  const visits = services.map(branch => resolveServiceVisit(parent, window.last, branch.order!));
  const result: number[] = [];
  for (let destination = window.first + 1; destination <= window.last; destination++) {
    const legs = new Legs(parent, parent[destination]!, road);
    const cut = { first: window.first, last: destination };
    const ok =
      destination === window.last ||
      (services.length === pathIds.length &&
        services.every((branch, i) => {
          const visit = visits[i];
          return typeof visit === 'number' && isolatedWith(legs, cut, branch.order!, visit - (window.last - destination));
        }));
    if (ok) result.push(destination);
  }
  return result;
}

/** Any leg of these services within `RIDE_ISOLATION_M` of the window's last two legs. */
function nearAnyLeg(legs: Legs, window: RideWindow, orders: readonly (readonly PageStop[])[]): boolean {
  const target = sensitive(legs, window);
  return orders.some(order =>
    order.some((stop, k) => k + 1 < order.length && near(target, legs.leg(stop, order[k + 1]!), RIDE_ISOLATION_M)),
  );
}

/** Labels usable for selection: every applicable service has an official Chinese name and no two are equal. */
export function distinctServiceLabels(labels: readonly (RideServiceLabel | undefined)[]): labels is readonly RideServiceLabel[] {
  return labels.every(label => !!label?.zh) && new Set(labels.map(label => label!.zh)).size === labels.length;
}

/** A service's display name: source English only when every service has a distinct English name, else the Chinese name. */
export function rideServiceLabel(lang: Lang, label: RideServiceLabel, all: readonly RideServiceLabel[]): string {
  const english = all.map(other => other.en.trim());
  const distinct = english.every(Boolean) && new Set(english).size === english.length;
  return distinct ? nameFor(lang, label.zh, label.en) : label.zh;
}

type Resolution = {
  branch: RideServiceBranch & { order: readonly PageStop[] };
  visit?: number;
  run?: RideWindow;
  fail?: 'absent' | 'repeat-unresolved' | 'run-too-short' | 'isolation';
};

/**
 * Resolve a destination beyond the verified prefix. `road` is the displayed direction's full road snapshot when it validated; leg
 * geometry falls back to chords between stops otherwise.
 */
export function resolveRideJourney(verdict: RideServiceVerdict, occurrence: number, road?: RideRouteSnapshot): RideJourney {
  const { parent } = verdict;
  const destination = parent[occurrence];
  const services = verdict.branches.filter((branch): branch is Resolution['branch'] => branch.applicable && !!branch.order);
  if (!destination || !services.length) return { kind: 'blocked', reason: 'ambiguous-branch', detail: 'no-branch-serves' };
  const legs = new Legs(parent, destination, road);
  const resolved = services.map((branch): Resolution => {
    const visit = resolveServiceVisit(parent, occurrence, branch.order);
    if (typeof visit !== 'number') return { branch, fail: visit };
    const run = serviceRun(parent, occurrence, branch.order, visit);
    if (run.last - run.first < 1) return { branch, visit, run, fail: 'run-too-short' };
    if (!isolatedWith(legs, run, branch.order, visit)) return { branch, visit, run, fail: 'isolation' };
    return { branch, visit, run };
  });

  // Every service lists the same contiguous run: track the common part without asking.
  if (resolved.every(service => service.run && service.run.last > service.run.first)) {
    const window = { first: Math.max(...resolved.map(service => service.run!.first)), last: occurrence };
    if (window.last > window.first && resolved.every(service => isolatedWith(legs, window, service.branch.order, service.visit!)))
      return { kind: 'window', window, pathIds: resolved.map(service => service.branch.pathId) };
  }

  const valid = resolved.filter(service => !service.fail);
  if (!valid.length) {
    const fails = resolved.map(service => service.fail!).filter(fail => fail !== 'absent');
    if (!fails.length) return { kind: 'blocked', reason: 'ambiguous-branch', detail: 'no-branch-serves' };
    if (fails.every(fail => fail === 'isolation')) return { kind: 'blocked', reason: 'early-pass', detail: 'isolation' };
    const detail = (['repeat-unresolved', 'run-too-short', 'isolation'] as const).find(fail => fails.includes(fail))!;
    return { kind: 'blocked', reason: 'ambiguous-branch', detail };
  }
  const labels = services.map(branch => branch.label);
  if (!distinctServiceLabels(labels)) return { kind: 'blocked', reason: 'ambiguous-branch', detail: 'unlabelled' };
  const skipped = resolved.filter(service => service.fail);
  return {
    kind: 'select',
    options: valid.map(service => ({
      pathId: service.branch.pathId,
      pageId: service.branch.pageId,
      label: service.branch.label!,
      window: service.run!,
      nearSkipped: nearAnyLeg(
        legs,
        service.run!,
        skipped.map(other => other.branch.order),
      ),
    })),
    skipped: skipped.map(service => ({ pathId: service.branch.pathId, label: service.branch.label, stops: service.fail !== 'absent' })),
  };
}
