import { DEFAULT_LANG, routeNameText, type Lang } from './i18n';
import { Frame } from './geometry/frame';
import { decodePattern, fitsStops, type EncodedPattern } from './geometry/roadshapes';
import { RouteShape } from './geometry/route-shape';
import type { RouteDetail } from './route-detail';
import { rideRouteLabel } from './short-name';
import {
  resolveRideJourney,
  rideServiceLabel,
  windowDestinations,
  type RideJourney,
  type RideServiceOption,
  type RideWindow,
} from './ride-journey';
import {
  isRideServiceFailure,
  type RideServiceFailure,
  type RideServiceFailureReason,
  type RideServiceVerdict,
} from './ride-service-order';
import type { Direction, RideServiceLabel } from './types';

export const RIDE_REMINDER_VERSION = 1;
export type RideCoordinate = readonly [longitude: number, latitude: number];

export interface RideWayStop {
  occurrence: number;
  lon: number;
  lat: number;
  name?: string;
}

export interface RideRouteSnapshot {
  version: typeof RIDE_REMINDER_VERSION;
  /**
   * Omitted for the original road matcher. `stop-sequence`: straight lines between the stops. `road-gaps`: the road, but a straight line
   * between some stops. Each needs its native support.
   */
  mode?: 'stop-sequence' | 'road-gaps' | 'proximity';
  proximityOccurrence?: number;
  /** Location only: how far out, in metres, the alert may go (20 to 400; older apps ignore it and use at most 130). */
  alertWithinM?: number;
  /** Location only: how far out, in metres, the early "Get ready" step may go. Absent where this ride gets none. */
  getReadyWithinM?: number;
  prefixBounded?: true;
  routeId: string;
  direction: Direction;
  routeName: string;
  /** The route as the ride card's bus pill draws it, one or two lines (`rideRouteLabel`). Native falls back to `routeName`. */
  routeLabel?: string[];
  directionName: string;
  variantName?: string;
  /**
   * Web-only: a journey window renumbers its stops from 0, so `stops[k]` is displayed occurrence `k + firstOccurrence`.
   * Native ignores the field and returns it unchanged from `getRouteSnapshot`. Absent (offset 0) on full, prefix and proximity snapshots.
   */
  journey?: {
    firstOccurrence: number;
    pathIds: string[];
    /**
     * Snapshot indexes the rider may change the destination to within the session: stops where the window cut there stays isolated for
     * every service in `pathIds`. Absent means none but the original destination.
     */
    destinations?: number[];
  };
  coordinates: readonly RideCoordinate[];
  /**
   * The displayed stops before and after the get-off stop, by the same numbers as `stops` (it can reach past either end of them), for the
   * second alert of a rider carried past (`ridePastWay`). Without a name: a point the bus only drives past. An older binary ignores it.
   */
  way?: readonly RideWayStop[];
  stops: readonly {
    occurrence: number;
    stopId: string;
    name: string;
    vertex?: number;
    distanceM?: number;
    /**
     * A point the bus only drives past (core/pass-by), kept so occurrences and road shapes match the source sequence. Native neither counts
     * nor names it, and takes the last stop without the mark as the one before the get-off stop. An older binary ignores the field.
     */
    passBy?: true;
  }[];
}

export interface RideSessionConfig {
  sessionId: string;
  route: RideRouteSnapshot;
  destinationOccurrence: number;
  boardingOccurrence?: number;
  expiresAtMs: number;
  language: Lang;
  replaceSessionId?: string;
  /** Debug builds only (review variant): alert with a notification even while the Live Activity runs. */
  alertVia?: 'notification';
  /**
   * Debug builds only, the rider's own opt-in on the Developer options page: native keeps a trace of this ride on the device (every fix,
   * what the matcher made of it, sampling, the alert and the end) for field tests. Nothing is sent anywhere; `shareTraces` hands the files
   * to the system share sheet.
   */
  trace?: true;
}

export type RideState = 'acquiring' | 'tracking' | 'approaching' | 'uncertain' | 'alerted' | 'cancelled' | 'expired' | 'missed' | 'failed';
export type RideReason =
  | 'permission-location'
  | 'permission-precise'
  | 'permission-notification'
  | 'location-disabled'
  | 'start-failed'
  | 'session-conflict'
  | 'session-interrupted'
  | 'invalid-destination'
  | 'destination-passed'
  | 'unsupported-snapshot'
  | 'ambiguous-branch'
  | 'ambiguous-proximity'
  | 'early-pass'
  | 'missing-stops'
  | 'unsupported-geometry'
  | 'stop-alignment'
  | 'location-stale'
  | 'location-inaccurate'
  | 'off-route'
  | 'ambiguous'
  | 'implausible-motion'
  | 'notification-failed'
  | 'submission-unknown'
  /** Web-only preflight outcomes (never sent to or reported by native): official service stop orders could not be used. */
  | RideServiceFailureReason;

export interface RideStatus {
  mode?: RideRouteSnapshot['mode'];
  sessionId: string;
  destinationRevision: number;
  routeId: string;
  direction: Direction;
  routeName: string;
  destinationOccurrence: number;
  destinationName: string;
  expiresAtMs: number;
  state: RideState;
  reason?: RideReason;
  confidence: 'high' | 'medium' | 'low';
  lastFixAtMs?: number;
  /** When the session ended (wall clock), from binaries that report it. */
  endedAtMs?: number;
  lastPassedOccurrence?: number;
  nextOccurrence?: number;
  remainingStops?: number;
  remainingDistanceM?: number;
  estimatedSeconds?: number;
  notificationSubmission: 'none' | 'pending' | 'submitted' | 'unknown' | 'failed';
  /** A GPS alert's early "Get ready" step has gone off. */
  getReady?: boolean;
  /** With `alerted`: when a second alert said that the bus carried the rider past the stop, and that no stop is left after it. */
  carriedPastAtMs?: number;
  carriedPastLast?: boolean;
  /** With `alerted`: the alert said "get off next", or only that the stop may be near (stop-sequence tracking). */
  alert?: 'next' | 'qualified';
  /** With `alerted`, from binaries that report them: what the fix that raised the alert left to go (stops, metres by route, seconds). */
  alertStops?: number;
  alertDistanceM?: number;
  alertSeconds?: number;
  /**
   * Counts over the ride so far, from binaries that keep them: fixes matched, how many the matcher found stale, inaccurate, off the route,
   * ambiguous or moving implausibly, and the longest gap between two fixes. For field telemetry (measurement/reminder-telemetry).
   */
  rideStats?: RideStats;
}

export interface RideStats {
  fixes: number;
  stale: number;
  inaccurate: number;
  offRoute: number;
  ambiguous: number;
  implausible: number;
  maxGapMs: number;
}

export type RideOperationResult = { status: RideStatus } | { reason: RideReason };
/** The codes the native plugins reject a call with (`call.reject(code)`), as opposed to the reasons they resolve with. */
export type RideBridgeRejection = 'settings-unavailable';

interface RideCapabilities {
  version: number;
  backgroundTracking: boolean;
  stopSequence?: boolean;
  roadGaps?: boolean;
  proximity?: boolean;
  /** Every get-off alert is strong and repeats. Absent: one ordinary notification. */
  repeatedAlert?: boolean;
  /** A GPS alert can have an early "Get ready" step (`RideRouteSnapshot.getReadyWithinM`). Only with `repeatedAlert`. */
  getReady?: boolean;
  /** A rider carried past the stop gets a second alert (`RideRouteSnapshot.way`). */
  carriedPast?: boolean;
}

/** Times in epoch milliseconds. An iPhone gives it at `at`; Android up to 10 minutes before, with `early` for a title, or late. */
export interface LeaveNotice {
  at: number;
  /** From here on it is of no use: too late for the bus. */
  until: number;
  /** The bus has gone: Android takes a shown one away. */
  gone: number;
  /** When to leave by, for the time left beside `early`. */
  by: number;
  title: string;
  early: string;
  body: string;
}

export interface RideReminderBridge {
  getCapabilities(): Promise<RideCapabilities>;
  start(config: RideSessionConfig): Promise<RideOperationResult>;
  getStatus(): Promise<RideStatus | null>;
  getRouteSnapshot(options: { sessionId: string }): Promise<RideRouteSnapshot | null>;
  stop(options: { sessionId: string }): Promise<RideOperationResult>;
  updateDestination(options: { sessionId: string; destinationRevision: number; occurrence: number }): Promise<RideOperationResult>;
  addListener(event: 'statusChanged', callback: (status: RideStatus) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: 'sessionOpened', callback: (opened: { sessionId: string }) => void): Promise<{ remove(): Promise<void> }>;
  /** The rider tapped the "Leave now" notice. */
  addListener(event: 'leaveOpened', callback: () => void): Promise<{ remove(): Promise<void> }>;
  /** Rejects with a `RideBridgeRejection` as the error message when the platform cannot open its settings. */
  openSettings(options: { reason: RideReason }): Promise<void>;
  getOpenedSession(): Promise<{ sessionId: string } | null>;
  /**
   * Opens the system share sheet with the kept ride traces (`RideSessionConfig.trace`), newest first; resolves with how many it offered
   * (0: none kept, and no sheet). Absent from a binary that predates traces.
   */
  shareTraces?(): Promise<{ count: number }>;
  /**
   * A started trip's "Leave now" notice while the app is off the screen, in place of the one before. Resolves with whether it will come:
   * not where the rider has notifications off. Absent from, or rejected by, an older binary.
   */
  setLeaveNotice?(notice: LeaveNotice): Promise<{ set: boolean }>;
  clearLeaveNotice?(): Promise<void>;
  /** Takes an ended session's notification (and the iPhone's final card) away. Absent from, or rejected by, an older binary. */
  clearEnded?(options: { sessionId: string }): Promise<void>;
}

export async function supportsBackgroundRideReminder(bridge: Pick<RideReminderBridge, 'getCapabilities'> | undefined): Promise<boolean> {
  return (await getRideCapabilities(bridge)) !== undefined;
}

export async function getRideCapabilities(
  bridge: Pick<RideReminderBridge, 'getCapabilities'> | undefined,
): Promise<RideCapabilities | undefined> {
  if (!bridge) return;
  try {
    const capabilities = await bridge.getCapabilities();
    if (capabilities.version === RIDE_REMINDER_VERSION && capabilities.backgroundTracking === true) return capabilities;
  } catch {
    return;
  }
}

export function validRideCoordinate(longitude: number, latitude: number): boolean {
  return Number.isFinite(longitude) && Math.abs(longitude) <= 180 && Number.isFinite(latitude) && Math.abs(latitude) <= 90;
}

export type RideSnapshotResult =
  | { snapshot: RideRouteSnapshot }
  | {
      reason: 'ambiguous-branch' | 'missing-stops' | 'unsupported-geometry' | 'stop-alignment' | 'ambiguous-proximity' | 'early-pass';
    };

/** What a snapshot says of a stop beside its place in the order. */
const rideStop = ({ stopId, name, passBy }: { stopId: string; name: string; passBy?: boolean }) => ({
  stopId,
  name,
  ...(passBy ? { passBy: true as const } : {}),
});

/** Keep occurrence numbers identical to the selected direction in route mode. */
export function buildRideRouteSnapshot(
  detail: RouteDetail,
  direction: Direction,
  patterns?: Readonly<Record<string, EncodedPattern>>,
  language: Lang = DEFAULT_LANG,
): RideSnapshotResult {
  const { stops, duplicateSeq } = detail.directions[direction];
  if (detail.variants.length > 1 || duplicateSeq || stops.some(stop => stop.duplicateSequence)) return { reason: 'ambiguous-branch' };
  return buildRideRoadSnapshot(detail, direction, patterns, language);
}

/**
 * Validate the road bundle against the displayed stop order independently of service-variant eligibility. `gaps`: also take a shape that
 * is a straight line between some stops (up to half of them), as a `road-gaps` snapshot.
 */
export function buildRideRoadSnapshot(
  detail: RouteDetail,
  direction: Direction,
  patterns?: Readonly<Record<string, EncodedPattern>>,
  language: Lang = DEFAULT_LANG,
  gaps = false,
): RideSnapshotResult {
  const { stops, available, destination, origin } = detail.directions[direction];
  if (
    !available ||
    stops.length < 2 ||
    stops.some((stop, i) => !stop.location || stop.location.synthetic || stop.location.id !== stop.locationId || stop.occurrence !== i)
  ) {
    return { reason: 'missing-stops' };
  }
  const pattern = patterns?.[`${detail.routeId}:${direction}`];
  const pairs = stops.length - 1;
  const routed = pattern?.q?.[0] ?? 0;
  if (
    !pattern ||
    !fitsStops(pattern, stops) ||
    pattern.q?.[1] !== pairs ||
    !(routed === pairs || (gaps && routed < pairs && routed >= pairs / 2)) ||
    pattern.p.length < 4 ||
    pattern.p.length % 2 !== 0 ||
    !pattern.p.every(Number.isSafeInteger) ||
    !pattern.s.every(Number.isSafeInteger)
  ) {
    return { reason: 'unsupported-geometry' };
  }

  const { pts, stopIdx } = decodePattern(pattern);
  if (
    !pts.every(({ lon, lat }) => validRideCoordinate(lon, lat)) ||
    !stopIdx.every((vertex, i) => vertex > (stopIdx[i - 1] ?? -1) && vertex < pts.length)
  ) {
    return { reason: 'unsupported-geometry' };
  }
  const path = new RouteShape(detail.routeId, pts, stopIdx, 'road');
  // Route-shape vertices are snapped to roads. A large offset indicates a bad snap or changed stop coordinates.
  if (
    stops.some(({ location }, i) => {
      const point = pts[stopIdx[i]!]!;
      const frame = new Frame(point.lat, point.lon);
      return (
        !validRideCoordinate(location!.lon, location!.lat) ||
        Math.hypot(frame.x(location!.lon), frame.y(location!.lat)) > 65 ||
        path.stopS[i]! - (path.stopS[i - 1] ?? -1) <= 0
      );
    })
  ) {
    return { reason: 'stop-alignment' };
  }
  return {
    snapshot: {
      version: RIDE_REMINDER_VERSION,
      ...(routed < pairs ? { mode: 'road-gaps' as const } : {}),
      routeId: detail.routeId,
      direction,
      routeName: detail.name,
      routeLabel: rideRouteLabel(detail.name),
      directionName: destination ?? origin ?? detail.name,
      ...(detail.variants.length === 1 ? { variantName: routeNameText(language, detail.variants[0]!, detail.variantsEn[0]) } : {}),
      coordinates: pts.map(({ lon, lat }) => [lon, lat]),
      stops: stops.map((stop, i) => ({
        occurrence: i,
        ...rideStop(stop),
        vertex: stopIdx[i]!,
        distanceM: path.stopS[i]!,
      })),
    },
  };
}

/** Shared definition of a displayed destination that could support a reminder. */
export function validRideStopLocation(detail: RouteDetail, direction: Direction, occurrence: number): boolean {
  if (!Number.isInteger(occurrence) || occurrence < 1) return false;
  return usableStop(detail.directions[direction].stops[occurrence], occurrence);
}

function usableStop(stop: RouteDetail['directions'][number]['stops'][number] | undefined, occurrence: number): boolean {
  return !!(
    stop?.stopId &&
    stop.occurrence === occurrence &&
    stop.location &&
    stop.location.id === stop.locationId &&
    validRideCoordinate(stop.location.lon, stop.location.lat) &&
    Math.abs(stop.location.lat) < 90 &&
    (stop.location.lon !== 0 || stop.location.lat !== 0)
  );
}

export function needsRideServiceOrder(detail: RouteDetail): boolean {
  return detail.variants.length > 1 || (detail.servicePathCount ?? 0) > 1 || Object.keys(detail.servicePaths?.paths ?? {}).length > 1;
}

/** Service-order evidence for a direction: a verdict, a known failure, or undefined when none was sought. */
export type RideServiceResult = RideServiceVerdict | RideServiceFailure;
const sharedThroughOf = (verdict: RideServiceResult | undefined): number | undefined =>
  verdict && !isRideServiceFailure(verdict) ? verdict.sharedThrough : undefined;

/** Prefer validated roads. Use ordered coordinates only for a known sequence or verified shared prefix. */
export function buildAdaptiveRideSnapshot(
  detail: RouteDetail,
  direction: Direction,
  patterns?: Readonly<Record<string, EncodedPattern>>,
  language: Lang = DEFAULT_LANG,
  options: { verdict?: RideServiceResult; stopSequence?: boolean; roadGaps?: boolean } = {},
): RideSnapshotResult {
  const { stops: directionStops, duplicateSeq, destination, origin } = detail.directions[direction];
  const needsProof = needsRideServiceOrder(detail);
  const end = needsProof ? sharedThroughOf(options.verdict) : directionStops.length - 1;
  if (duplicateSeq || (needsProof && !(Number.isInteger(end) && end! >= 1 && end! < directionStops.length))) {
    return { reason: 'ambiguous-branch' };
  }
  const road = buildRideRoadSnapshot(detail, direction, patterns, language, options.roadGaps);
  if ('snapshot' in road) {
    if (end === directionStops.length - 1) return road;
    const { snapshot } = road;
    const stops = snapshot.stops.slice(0, end! + 1);
    return { snapshot: { ...snapshot, prefixBounded: true, stops, coordinates: snapshot.coordinates.slice(0, stops.at(-1)!.vertex! + 1) } };
  }
  if (options.stopSequence === false) return road;
  const verifiedStops = directionStops.slice(0, Math.min(end! + 1, 1_000));
  const firstGap = verifiedStops.findIndex((stop, i) => !usableStop(stop, i));
  const stops = firstGap < 0 ? verifiedStops : verifiedStops.slice(0, firstGap);
  if (stops.length < 2) return road;
  const points = stops.map(({ location }) => ({ lon: location!.lon, lat: location!.lat }));
  const indices = points.map((_, i) => i);
  const shape = new RouteShape(detail.routeId, points, indices, 'stops');
  if (shape.length > 1_000_000 || shape.stopS.some((s, i) => i > 0 && s - shape.stopS[i - 1]! < 1)) return road;
  return {
    snapshot: {
      version: RIDE_REMINDER_VERSION,
      mode: 'stop-sequence',
      ...(stops.length < directionStops.length ? { prefixBounded: true } : {}),
      routeId: detail.routeId,
      direction,
      routeName: detail.name,
      routeLabel: rideRouteLabel(detail.name),
      directionName: destination ?? origin ?? detail.name,
      ...(detail.variants.length === 1 ? { variantName: routeNameText(language, detail.variants[0]!, detail.variantsEn[0]) } : {}),
      coordinates: points.map(({ lon, lat }) => [lon, lat]),
      stops: stops.map((stop, i) => ({ occurrence: i, ...rideStop(stop), vertex: i, distanceM: shape.stopS[i]! })),
    },
  };
}

/** `road`: may have gaps, as straight lines. */
export function buildProximityRideSnapshot(
  detail: RouteDetail,
  direction: Direction,
  occurrence: number,
  road?: RideRouteSnapshot,
): RideSnapshotResult | { reason: 'invalid-destination' } {
  if (!validRideStopLocation(detail, direction, occurrence)) return { reason: 'invalid-destination' };
  const { stops, destination, origin } = detail.directions[direction];
  const target = stops[occurrence]!;
  const point = target.location!;
  const frame = new Frame(point.lat, point.lon);
  const distance = (p: { lat: number; lon: number }) => Math.hypot(frame.x(p.lon), frame.y(p.lat));
  /** How near the straight lines through these points come. */
  const passing = (path: readonly RideCoordinate[] = []) => {
    let nearest = Infinity;
    path.forEach(([lon, lat], i) => {
      const [lastLon, lastLat] = path[i && i - 1]!;
      const x = frame.x(lastLon),
        y = frame.y(lastLat);
      const dx = frame.x(lon) - x,
        dy = frame.y(lat) - y;
      const square = dx * dx + dy * dy;
      const t = square > 0 ? Math.min(1, Math.max(0, -(x * dx + y * dy) / square)) : 0;
      nearest = Math.min(nearest, Math.hypot(x + t * dx, y + t * dy));
    });
    return nearest;
  };
  /**
   * How far out these lines, which end at the stop, lead to it by a fairly straight way: farther out they may turn away and come back
   * (by 40 m or more), or go around it, and then the distance does not say how soon the bus is there.
   */
  const onlyApproach = (path: readonly RideCoordinate[] = []) => {
    let clear = Infinity;
    let farthest = 0;
    let way = 0;
    for (let i = path.length - 1; i >= 0; i--) {
      const [lon, lat] = path[i]!;
      const [nextLon, nextLat] = path[i + 1] ?? path[i]!;
      const away = distance({ lon, lat });
      const nearest = passing(path.slice(i, i + 2));
      way += Math.hypot(frame.x(lon) - frame.x(nextLon), frame.y(lat) - frame.y(nextLat));
      if (nearest < farthest - 40 && farthest > 300) clear = Math.min(clear, nearest);
      if (way > 1.5 * away + 150) clear = Math.min(clear, away);
      farthest = Math.max(farthest, away);
    }
    return clear;
  };
  /**
   * How far off the last gap in the road ends. The builder leaves one mostly where the way between two stops is a long detour, so on it
   * the distance does not say how soon the bus is there. A gap is a straight line to the stop's own place; a road runs past it.
   */
  const sinceGap = () => {
    if (road?.mode !== 'road-gaps') return Infinity;
    for (let i = occurrence; i > 0; i--) {
      const { vertex } = road.stops[i]!;
      const { location } = stops[i]!;
      const [lon, lat] = road.coordinates[vertex!]!;
      if (
        vertex! - road.stops[i - 1]!.vertex! === 1 &&
        location &&
        Math.hypot(frame.x(lon) - frame.x(location.lon), frame.y(lat) - frame.y(location.lat)) < 2
      )
        return distance(location);
    }
    return Infinity;
  };
  /** The road as far as an earlier stop; none when the road does not have it. */
  const roadTo = (stop: number) => road?.coordinates.slice(0, (road.stops[stop]?.vertex ?? -1) + 1);
  // GPS alone cannot distinguish a second occurrence or a different platform at the same place.
  if (stops.some((stop, i) => i !== occurrence && stop.location && distance(stop.location) < 25)) return { reason: 'ambiguous-proximity' };
  if (stops.slice(0, occurrence - 1).some(stop => stop.location && distance(stop.location) < 130)) return { reason: 'early-pass' };
  if (passing(roadTo(occurrence - 2)) < 130) return { reason: 'early-pass' };
  const previous = stops[occurrence - 1]?.location;
  const approach =
    !needsRideServiceOrder(detail) &&
    !detail.directions[direction].duplicateSeq &&
    previous &&
    distance(previous) >= 35 &&
    distance(previous) < 1_500
      ? previous
      : undefined;
  // How near the bus comes before it leaves the stop before: an alert farther out than that could be for the wrong stop.
  // The native matcher allows 130 m again once it has seen the bus leave that stop, which it can only where the stop is sent along.
  const before = stops.slice(0, occurrence).flatMap(({ location: l }) => (l ? [[l.lon, l.lat] as const] : []));
  // A stop before without a known place could be anywhere on the way: 130 m at most.
  const nearest = Math.min(previous ? Infinity : 160, passing(before), passing(roadTo(occurrence - 1)));
  // "Get ready" may come before the bus is at the stop before, so it needs a way that comes this near only once, at its end.
  // Where that order is not sure the road helps: drawn through the stops as listed, it does not prove the order, but a wrong one
  // nearly always shows as a detour, which cuts the distance. Without it, all stops must be known, in an order that is sure.
  const lastRoad = roadTo(occurrence);
  const wayKnown =
    !detail.directions[direction].duplicateSeq && (!!lastRoad?.length || (before.length === occurrence && !needsRideServiceOrder(detail)));
  const ready =
    previous && wayKnown
      ? Math.min(600, onlyApproach([...before, [point.lon, point.lat]]) - 30, onlyApproach(lastRoad) - 30, sinceGap() - 30)
      : 0;
  return {
    snapshot: {
      version: RIDE_REMINDER_VERSION,
      mode: 'proximity',
      alertWithinM: Math.round(Math.min(400, Math.max(approach ? 20 : 60, nearest - 30))),
      ...(ready >= 300 && { getReadyWithinM: Math.round(ready) }),
      proximityOccurrence: occurrence,
      routeId: detail.routeId,
      direction,
      routeName: detail.name,
      routeLabel: rideRouteLabel(detail.name),
      directionName: destination ?? origin ?? detail.name,
      coordinates: approach
        ? [
            [point.lon, point.lat],
            [approach.lon, approach.lat],
          ]
        : [[point.lon, point.lat]],
      stops: stops.map(stop => ({ occurrence: stop.occurrence, ...rideStop(stop) })),
    },
  };
}

/**
 * The stops a bus of this ride comes by for sure, for telling that it has passed the get-off stop: all of the direction's, or where its
 * services part ways, those they all share. None when a stop lies after the get-off stop only where that is not sure, or the route ends there.
 */
export function ridePastWay(
  detail: RouteDetail,
  direction: Direction,
  destination: number,
  verdict: RideServiceResult | undefined,
  first = 0,
): RideWayStop[] | undefined {
  const { stops, duplicateSeq } = detail.directions[direction];
  if (duplicateSeq) return;
  const end = needsRideServiceOrder(detail) ? (sharedThroughOf(verdict) ?? -1) : stops.length - 1;
  const known = (i: number) => i >= 0 && usableStop(stops[i], i);
  if (end <= destination || !known(destination)) return;
  let [from, to] = [destination, destination];
  while (known(from - 1)) from--;
  while (to < end && known(to + 1)) to++;
  if (from === destination || to === destination) return;
  return stops.slice(from, to + 1).map(({ occurrence, location, name, passBy }) => ({
    occurrence: occurrence - first,
    lon: location!.lon,
    lat: location!.lat,
    ...(passBy ? {} : { name }),
  }));
}

export function validRideDestination(route: RideRouteSnapshot, destination: number, boarding?: number): boolean {
  if (route.mode === 'proximity') return boarding === undefined && route.proximityOccurrence === destination;
  const first = boarding ?? 0;
  return (
    Number.isInteger(first) &&
    first >= 0 &&
    Number.isInteger(destination) &&
    destination > first &&
    route.stops[first]?.occurrence === first &&
    route.stops[destination]?.occurrence === destination
  );
}

/** Native-facing stop index (snapshot `occurrence`) for a displayed occurrence. Every number sent to native goes through this. */
export const rideSnapshotIndex = (route: RideRouteSnapshot, occurrence: number): number =>
  occurrence - (route.journey?.firstOccurrence ?? 0);
/** Displayed occurrence for a snapshot index from native (status, boarding, destination). Every number shown in the DOM goes through this. */
export const rideDisplayedOccurrence = (route: RideRouteSnapshot, index: number): number => index + (route.journey?.firstOccurrence ?? 0);
/**
 * Whether the destination of a session on this snapshot may change to snapshot index `index`. A journey window allows only the stops it
 * recorded at Start (`journey.destinations`, plus its own destination); other snapshots allow any valid stop.
 */
export function rideDestinationChangeAllowed(route: RideRouteSnapshot, index: number): boolean {
  if (!validRideDestination(route, index)) return false;
  const { journey } = route;
  return !journey || index === route.stops.length - 1 || !!journey.destinations?.includes(index);
}

/** `validRideDestination` for a displayed occurrence. */
export const validRideDisplayedDestination = (route: RideRouteSnapshot, occurrence: number): boolean =>
  validRideDestination(route, rideSnapshotIndex(route, occurrence));

/**
 * Whether Start in the route list can start the reminder for displayed `occurrence` without the dialog. It can when the
 * preflight gives a route-tracked snapshot for that stop. Anything that needs the rider's decision or a caveat keeps the dialog: a service
 * choice, a preflight failure, a GPS-only location alert ("check that your bus stops here"), stop orders that did not come live (the
 * dialog dates them) or could not be loaded, and replacing an active reminder.
 */
export function rideStartsDirectly(
  result: RideDestinationResult,
  occurrence: number,
  replacing: boolean,
  verdict?: RideServiceResult,
): result is { snapshot: RideRouteSnapshot } {
  return (
    !replacing &&
    (!verdict || (!isRideServiceFailure(verdict) && verdict.evidence.tier === 'live')) &&
    'snapshot' in result &&
    result.snapshot.mode !== 'proximity' &&
    validRideDisplayedDestination(result.snapshot, occurrence)
  );
}

const fullRoad = (road: RideRouteSnapshot | undefined, stops: number): road is RideRouteSnapshot =>
  !!road && (road.mode === undefined || road.mode === 'road-gaps') && !road.prefixBounded && !road.journey && road.stops.length === stops;

/**
 * A snapshot covering only displayed occurrences `window.first..window.last` (the destination), renumbered from 0 as native requires, with
 * `journey.firstOccurrence` to map back. Road mode slices the validated displayed road; otherwise ordered stop coordinates over the window
 * only (an incomplete leg elsewhere in the direction does not matter), which requires native stop-sequence support.
 */
export function buildRideWindowSnapshot(
  detail: RouteDetail,
  direction: Direction,
  window: RideWindow,
  road: RideRouteSnapshot | undefined,
  options: { stopSequence?: boolean; pathIds: readonly string[]; variantName?: string },
): RideSnapshotResult {
  const { stops: directionStops, destination, origin } = detail.directions[direction];
  const { first, last } = window;
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 || last <= first || last >= directionStops.length)
    return { reason: 'ambiguous-branch' };
  const base: Omit<RideRouteSnapshot, 'coordinates' | 'stops'> = {
    version: RIDE_REMINDER_VERSION,
    routeId: detail.routeId,
    direction,
    routeName: detail.name,
    routeLabel: rideRouteLabel(detail.name),
    directionName: destination ?? origin ?? detail.name,
    ...(options.variantName ? { variantName: options.variantName } : {}),
    journey: { firstOccurrence: first, pathIds: [...options.pathIds] },
  };
  if (fullRoad(road, directionStops.length)) {
    const stops = road.stops.slice(first, last + 1);
    const offset = stops[0]!.vertex!;
    const coordinates = road.coordinates.slice(offset, stops.at(-1)!.vertex! + 1);
    // Recompute distances along the slice so native's cumulative-length check holds exactly.
    const shape = new RouteShape(
      detail.routeId,
      coordinates.map(([lon, lat]) => ({ lon, lat })),
      stops.map(stop => stop.vertex! - offset),
      'road',
    );
    return {
      snapshot: {
        ...base,
        ...(road.mode ? { mode: road.mode } : {}),
        coordinates,
        stops: stops.map((stop, k) => ({
          occurrence: k,
          ...rideStop(stop),
          vertex: stop.vertex! - offset,
          distanceM: shape.stopS[k]!,
        })),
      },
    };
  }
  if (!options.stopSequence) return { reason: 'unsupported-geometry' };
  const stops = directionStops.slice(first, last + 1);
  if (stops.some((stop, k) => !usableStop(stop, first + k))) return { reason: 'missing-stops' };
  const points = stops.map(({ location }) => ({ lon: location!.lon, lat: location!.lat }));
  const shape = new RouteShape(
    detail.routeId,
    points,
    points.map((_, k) => k),
    'stops',
  );
  if (shape.length > 1_000_000 || shape.stopS.some((distance, k) => k > 0 && distance - shape.stopS[k - 1]! < 1))
    return { reason: 'unsupported-geometry' };
  return {
    snapshot: {
      ...base,
      mode: 'stop-sequence',
      coordinates: points.map(({ lon, lat }) => [lon, lat]),
      stops: stops.map((stop, k) => ({ occurrence: k, ...rideStop(stop), vertex: k, distanceM: shape.stopS[k]! })),
    },
  };
}

/** One service the rider can choose, with its ready window snapshot. */
export interface RideServiceChoice {
  option: RideServiceOption;
  /** Display name in the language of the preflight. */
  name: string;
  snapshot: RideRouteSnapshot;
}
/** The rider must choose a service before Start. */
export interface RideServiceSelection {
  select: RideServiceChoice[];
  /** Display names of applicable services that skip the stop. */
  skipped: string[];
  /** Display names of applicable services that stop here but cannot be tracked to it. */
  untracked: string[];
  journey: Extract<RideJourney, { kind: 'select' }>;
}
export type RideDestinationResult =
  RideSnapshotResult | { reason: 'invalid-destination' } | { reason: RideServiceFailureReason } | RideServiceSelection;

/**
 * Choose the reminder for one destination. Stop-aware tracking when the snapshot covers it. Beyond the verified prefix, a journey window
 * every service agrees on, or an explicit service choice between windows (`select`). A stop some service may skip and that has no window
 * stays blocked; a stop every service serves without a window (or service evidence unknown) gets a location alert when the device supports
 * one. Without a location alert, a service-evidence failure is reported as itself so the rider sees why ordered tracking is unavailable.
 * `displayedRoad` is the full road snapshot of the displayed direction when it validated.
 */
export function rideSnapshotForDestination(
  detail: RouteDetail,
  direction: Direction,
  occurrence: number,
  tracking: RideSnapshotResult,
  options: {
    verdict?: RideServiceResult;
    proximity?: boolean;
    displayedRoad?: RideRouteSnapshot;
    /** The same with gaps, when it has some: a window is followed along it, but it proves nothing about where services part. */
    gappedRoad?: RideRouteSnapshot;
    stopSequence?: boolean;
    language?: Lang;
    /** False reproduces the earlier rules (no journey windows or service choice) for the audit baseline. */
    journeys?: boolean;
    /** Diagnostics: receives the journey resolution when one was attempted. */
    onJourney?: (journey: RideJourney) => void;
  } = {},
): RideDestinationResult {
  if (!validRideStopLocation(detail, direction, occurrence)) return { reason: 'invalid-destination' };
  if ('snapshot' in tracking && validRideDestination(tracking.snapshot, occurrence)) return tracking;
  const { verdict } = options;
  if (verdict && !isRideServiceFailure(verdict) && occurrence > verdict.sharedThrough && options.journeys !== false) {
    const servedByAll = verdict.occurrences[occurrence] === 'served-by-all';
    const journey = resolveRideJourney(verdict, occurrence, options.displayedRoad);
    options.onJourney?.(journey);
    const window = (window: RideWindow, pathIds: readonly string[], variantName?: string): RideSnapshotResult => {
      const result = buildRideWindowSnapshot(detail, direction, window, options.displayedRoad ?? options.gappedRoad, {
        stopSequence: options.stopSequence,
        pathIds,
        variantName,
      });
      if (!('snapshot' in result) || !result.snapshot.journey) return result;
      // Only stops where the cut window stays isolated may become the destination later in the session.
      const destinations = windowDestinations(verdict, window, pathIds, options.displayedRoad).map(stop => stop - window.first);
      return { snapshot: { ...result.snapshot, journey: { ...result.snapshot.journey, destinations } } };
    };
    if (journey.kind === 'window') {
      const result = window(journey.window, journey.pathIds);
      if ('snapshot' in result) return result;
    } else if (journey.kind === 'select') {
      const language = options.language ?? DEFAULT_LANG;
      const labels = journey.options.map(option => option.label).concat(journey.skipped.map(skip => skip.label!));
      const select = journey.options.flatMap(option => {
        const name = rideServiceLabel(language, option.label, labels);
        const result = window(option.window, [option.pathId], name);
        return 'snapshot' in result ? [{ option, name, snapshot: result.snapshot }] : [];
      });
      // An option whose window cannot be built is not offered; the rider still sees which services stop here.
      if (select.length) {
        const offered = new Set(select.map(choice => choice.option.pathId));
        const name = (label: RideServiceLabel) => rideServiceLabel(language, label, labels);
        return {
          select,
          skipped: journey.skipped.filter(skip => !skip.stops).map(skip => name(skip.label!)),
          untracked: [
            ...journey.options.filter(option => !offered.has(option.pathId)).map(option => name(option.label)),
            ...journey.skipped.filter(skip => skip.stops).map(skip => name(skip.label!)),
          ],
          journey,
        };
      }
    } else if (!servedByAll || journey.reason === 'early-pass') return { reason: journey.reason };
    // A stop some service may skip is never left to a location alert.
    if (!servedByAll) return { reason: 'ambiguous-branch' };
  } else if (verdict && !isRideServiceFailure(verdict) && verdict.occurrences[occurrence] === 'not-all-branches')
    return { reason: 'ambiguous-branch' };
  if (options.proximity) return buildProximityRideSnapshot(detail, direction, occurrence, options.displayedRoad ?? options.gappedRoad);
  if (isRideServiceFailure(verdict)) return { reason: verdict.reason };
  return 'reason' in tracking ? tracking : { reason: 'missing-stops' };
}
