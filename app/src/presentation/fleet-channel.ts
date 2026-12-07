// The fleet channel (step 3.1b), moved out of renderers/native-map-host.ts as it was: which drawn buses the native map is sent, how
// each looks (role, colour, muted, passed), where the route view's next-bus line starts, and the wire track for a bus on its path or
// off it. Pure: the host's NativeFleetCoordinator keeps the view, the timers, the track sampling and the path registry, and assembles the
// tracks from these. Field order is kept as before (the bridge compares what it sends).
import { palOf } from '../core/theme';
import { headsForStop } from '../core/stop-buses';
import { sampleTrack, thinTrack } from '../core/bus-track';
import type { RouteShape } from '../core/geometry/route-shape';
import type { Livery } from '../core/buscolor';
import type { DrawnBus, FleetView } from '../core/prediction/contract';
import type { VehicleKey } from '../core/prediction/types';
import type { MotionKnot, PathGeometrySource, PathRef, VehicleTrack } from '../renderer-api';
import { TOKENS } from './tokens';

/**
 * A track stays valid this long after its bus's last report (never less than `TRACK_VALID_MIN_MS` from a push), so it expires on its own
 * only if the page stops pushing: the view's scope already lets a silent bus go after 120 s (SCOPE.staleExitS), with a fade.
 */
export const VALID_TRACK_WINDOW_MS = 150_000;
export const TRACK_VALID_MIN_MS = 30_000;
/** A bus not heard from for this long is drawn grey, on both maps: kept, but not vouched for. */
const STALE_GREY_S = TOKENS.bus.staleAfterS;
const STALE_GREY = TOKENS.bus.staleGreyHex;
/** A bus's track is sampled once a second for the next 30 s. */
export const FLEET_SAMPLE_STEP_MS = 1000;
export const FLEET_SAMPLE_AHEAD_MS = 30_000;

/** What the coordinator knows about the screen when it pushes. */
export interface FleetScreen {
  /** The open stop's selected side (the stop view draws its buses and the ones heading for it). */
  selectedLoc: string | null;
  /** The route view's pattern (`routeId:direction`). */
  direction: string | undefined;
  focusedVehicle: VehicleKey | undefined;
  focusedLabel: string;
  rideVehicle: VehicleKey | null;
  /** The view's approaching sides (the stop view), or null. */
  sides: FleetView['approachingSides'];
  /** Metres along the route before which a bus has passed your stop. */
  passedS: number | undefined;
  labelOf: (routeId: string) => string;
  liveryOf: (routeId: string) => Livery | null;
}

/** A bus off the open stop's side, or off the route view's pattern, is not sent (unless it is the focused or ridden one). */
export function fleetShows(b: DrawnBus, f: FleetScreen): boolean {
  if (f.selectedLoc && b.locationId !== '' && b.locationId !== f.selectedLoc && b.vehicle !== f.focusedVehicle) return false;
  if (f.direction && b.pattern !== f.direction && b.vehicle !== f.focusedVehicle && b.vehicle !== f.rideVehicle) return false;
  return true;
}

export interface BusLook {
  label: string;
  role: VehicleTrack['role'];
  colorHex: string;
  isFocused: boolean;
  muted: boolean;
  passed: boolean;
  feedId: 'tpe' | 'ntpc';
}

/**
 * How a bus looks. The stop view draws every bus on screen: the ones heading for the open stop (its selected side, or any side while
 * none is) stand out, the rest are muted (owner, 2026-12-01). A bus whose reports arrive 60-120 s apart used to cross a 90 s cut every
 * report and fade out and back in: grey it instead, and let the scope drop it after 120 s of silence (contract §7).
 */
export function busLook(b: DrawnBus, f: FleetScreen): BusLook {
  const routeId = b.pattern ? b.pattern.slice(0, b.pattern.lastIndexOf(':')) : '';
  const label = routeId ? f.labelOf(routeId) : '';
  const isFocused = b.vehicle === f.focusedVehicle || b.vehicle === f.rideVehicle;
  const forStop = headsForStop(f.sides, f.selectedLoc, b.vehicle) === true;
  const role = isFocused ? 'focused' : (f.direction && b.pattern === f.direction) || forStop ? 'relevant' : 'context';
  const muted = !!f.sides && !isFocused && !forStop;
  const colorHex = isFocused ? TOKENS.bus.approachHex : busBodyHex(b, routeId, f.liveryOf);
  const passed = f.passedS !== undefined && b.displayS !== null && b.displayS > f.passedS + TOKENS.stop.atStopM;
  const feedId = b.vehicle.startsWith('ntpc:') ? 'ntpc' : 'tpe';
  return { label, role, colorHex, isFocused, muted, passed, feedId };
}

/**
 * A bus's body colour, before any focus highlight: grey once its reports are stale, else its route's livery, else `fallback`. The web map
 * paints a ridden bus's body in it (the native map draws that bus in the focus colour), and passes the bus's own route id, which an
 * unresolved bus has without a pattern.
 */
export function busBodyHex(
  b: Pick<DrawnBus, 'liveAgeS' | 'quality'>,
  routeId: string,
  liveryOf: (routeId: string) => Livery | null,
  fallback: string = palOf(0).c,
): string {
  if (b.liveAgeS > STALE_GREY_S || b.quality === 'stale') return STALE_GREY;
  return (routeId ? liveryOf(routeId)?.[0] : undefined) ?? fallback;
}

/**
 * The route view's next bus, drawn bold from the bus to the selected stop as the web map drew it (bus-layer.ts drawApproach). The map
 * draws the road from the first stop ahead of the bus (a line sent again only when the bus passes a stop); the backend draws the rest,
 * from the bus to there, as the bus moves (`approachToMetres`). Undefined when there is no such bus, or it is riding, or past the stop.
 */
export function nextBusStart(
  b: DrawnBus,
  approach: { shape: { stopS: Iterable<number> }; stopS: number } | undefined,
  f: Pick<FleetScreen, 'rideVehicle' | 'focusedVehicle' | 'direction'>,
): number | undefined {
  const a = approach;
  if (!a || f.rideVehicle || b.vehicle !== f.focusedVehicle || b.pattern !== f.direction || b.displayS === null) return undefined;
  if (b.displayS >= a.stopS) return undefined;
  let from = a.stopS;
  for (const s of a.shape.stopS) if (Number.isFinite(s) && s > b.displayS && s < from) from = s;
  return from;
}

/** When a track stops being valid, on the device clock `realMs`; in dev builds, also when its bus last reported (shown beside it). */
export function trackTimes(liveAgeS: number, realMs: number, dev: boolean): { validUntilEpochMs: number; lastReportEpochMs?: number } {
  const validUntilEpochMs = realMs + Math.max(TRACK_VALID_MIN_MS, VALID_TRACK_WINDOW_MS - liveAgeS * 1000);
  return dev ? { validUntilEpochMs, lastReportEpochMs: Math.round(realMs - liveAgeS * 1000) } : { validUntilEpochMs };
}

/** A sampled, thinned track as knots on the device clock. */
export function motionKnots(
  sampled: { t: readonly number[]; s: readonly number[]; v: readonly number[]; brk?: readonly number[] },
  realMs: number,
): MotionKnot[] {
  const brkSet = new Set(sampled.brk ?? []);
  return sampled.t.map((dt, idx) => ({
    atEpochMs: realMs + dt,
    distanceMetres: sampled.s[idx]!,
    speedMetresPerSecond: sampled.v[idx]!,
    ...(brkSet.has(idx) ? { breakBefore: true } : {}),
  }));
}

/** A bus on its path: knots along a path reference. */
export function pathTrack(
  b: DrawnBus,
  look: BusLook,
  f: Pick<FleetScreen, 'focusedLabel'>,
  t: { validUntilEpochMs: number; lastReportEpochMs?: number },
  path: { pathRef: PathRef; knots: MotionKnot[]; approachTo: number | undefined },
): VehicleTrack {
  return {
    id: b.vehicle,
    label: look.label,
    role: look.role,
    colorHex: look.colorHex,
    ...(look.isFocused && f.focusedLabel ? { chipText: f.focusedLabel } : {}),
    passed: look.passed,
    ...(look.muted ? { muted: look.muted } : {}),
    ...(path.approachTo !== undefined ? { approachToMetres: Math.round(path.approachTo * 10) / 10 } : {}),
    ...(t.lastReportEpochMs !== undefined ? { lastReportEpochMs: t.lastReportEpochMs } : {}),
    feedId: look.feedId,
    validUntilEpochMs: t.validUntilEpochMs,
    correction: 'continuous',
    pathRef: path.pathRef,
    knots: path.knots,
    ...(b.offset.x || b.offset.y ? { offsetMetres: [b.offset.x, b.offset.y] as const } : {}),
  };
}

/** Off-route or unmatched: drawn at its position, never silently dropped. */
export function pointTrack(
  b: DrawnBus,
  look: BusLook,
  f: Pick<FleetScreen, 'focusedLabel'>,
  t: { validUntilEpochMs: number; lastReportEpochMs?: number },
): VehicleTrack {
  return {
    id: b.vehicle,
    label: look.label,
    role: look.role,
    colorHex: look.colorHex,
    ...(look.isFocused && f.focusedLabel ? { chipText: f.focusedLabel } : {}),
    passed: look.passed,
    ...(look.muted ? { muted: look.muted } : {}),
    ...(t.lastReportEpochMs !== undefined ? { lastReportEpochMs: t.lastReportEpochMs } : {}),
    feedId: look.feedId,
    validUntilEpochMs: t.validUntilEpochMs,
    correction: 'snap',
    pointPosition: { coordinate: [b.displayLon, b.displayLat], headingDeg: b.displayHeading },
  };
}

type Sampled = { t: number[]; s: number[]; v: number[]; brk?: number[] };

/**
 * A bus's track for the next 30 s, one knot a second, thinned to the ones the curve needs (a cruise or a dwell is two): same motion, a
 * fraction of the bytes. `along` is the view's position at a source-clock time; a sample off the bus's pattern ends the track. Null when
 * there is no first sample. `raw` is kept for the pass delay.
 */
export function sampleBus(
  b: Pick<DrawnBus, 'pattern' | 't'>,
  along: (tSrcMs: number) => { s: number; v: number; pattern: string } | null,
  nowMs: number,
): { raw: Sampled; sampled: Sampled } | null {
  const raw = sampleTrack(
    tDev => {
      const a = along(b.t + (tDev - nowMs));
      return a && a.pattern === b.pattern ? { s: a.s, v: a.v } : null;
    },
    { msgAt: nowMs, fromMs: nowMs, toMs: nowMs + FLEET_SAMPLE_AHEAD_MS, stepMs: FLEET_SAMPLE_STEP_MS },
  );
  return raw && { raw, sampled: thinTrack(raw) };
}

/** When the route view's next bus reaches the line's start (a stop, so the line is sent again), 250 ms late; null if not within the track. */
export function passDelayMs(raw: Pick<Sampled, 't' | 's'>, approachTo: number): number | null {
  const i = raw.s.findIndex(m => m >= approachTo);
  return i >= 0 ? raw.t[i]! + 250 : null;
}

/** A route shape as a path's geometry: degrees to 1e-6, metres to 0.01, and its bundle road shape (a renderer with it builds the path itself, contract §18). */
export function pathGeometry(shape: Pick<RouteShape, 'n' | 'vertex' | 'frame' | 'cum' | 'roadShape'>): PathGeometrySource {
  const pts: [number, number][] = [];
  const cum: number[] = [];
  for (let i = 0; i < shape.n; i++) {
    const v = shape.vertex(i);
    pts.push([Math.round(shape.frame.lon(v.x) * 1e6) / 1e6, Math.round(shape.frame.lat(v.y) * 1e6) / 1e6]);
    cum.push(Math.round(shape.cum[i]! * 100) / 100);
  }
  return { points: pts, cumulativeMetres: cum, ...(shape.roadShape ? { shape: shape.roadShape } : {}) };
}
