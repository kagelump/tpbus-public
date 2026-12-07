import { fitStopCamera, FOV_DEG, projectOffset, rotate } from './fit';
import { RIDE, turn } from './ride';
import type { Camera } from './scene';

type Position = [number, number];
export interface SmartViewport {
  w: number;
  h: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
  /** The map's vertical field of view (degrees; default FOV_DEG). A scene is fitted for the lens the map draws with. */
  fov?: number;
}
export interface SmartRoute {
  length: number;
  stops: readonly number[];
  point(s: number): Position;
}
export interface SmartScene {
  from: number;
  end: number;
  occurrence: number | null;
  camera: Camera;
}

const RAD = Math.PI / 180;
const METRES_PER_DEG = 111195;
const OVERLAP_M = 24;
const MAX_LEG_M = 390;
const SAMPLE_M = 16;
const GROUP_M = 90;
const APPROACH_M = 10;

export function inSmartBand(p: { x: number; y: number }, v: SmartViewport, margin: number): boolean {
  const mx = Math.min(margin, (v.w - v.left - v.right) / 4);
  const my = Math.min(margin, (v.h - v.top - v.bottom) / 4);
  return p.x >= v.left + mx && p.x <= v.w - v.right - mx && p.y >= v.top + my && p.y <= v.h - v.bottom - my;
}

/** Whether every point is inside the band (`inSmartBand`) with this camera, under the viewport's field of view. */
export function smartSceneFits(camera: Camera, points: Position[], v: SmartViewport, margin: number): boolean {
  const fov = v.fov ?? FOV_DEG;
  const [lon, lat] = camera.center;
  const latScale = Math.cos(lat * RAD);
  const scale = 2 ** camera.zoom / (78271.517 * latScale);
  return points.every(([x, y]) => {
    const ground = rotate((x - lon) * METRES_PER_DEG * latScale, (y - lat) * METRES_PER_DEG, camera.bearing);
    if ((0.5 * v.h) / Math.tan((fov * RAD) / 2) + ground[1] * scale * Math.sin(camera.pitch * RAD) <= 0) return false;
    const [dx, dy] = projectOffset(...ground, scale, camera.pitch, v.h, fov);
    return inSmartBand({ x: (v.w + v.left - v.right) / 2 + dx, y: (v.h + v.top - v.bottom) / 2 + dy }, v, margin);
  });
}

function fit(points: Position[], v: SmartViewport, pitch: number, zoomOffset: number, preferred: number): Camera | null {
  const width = v.w - v.left - v.right;
  const band = v.h - v.top - v.bottom;
  const margin = Math.max(0, Math.min(58, width / 4, band / 4));
  const maxZoom = Math.min(RIDE.maxZoom, Math.max(RIDE.minZoom, RIDE.zoom + zoomOffset));
  const minZoom = Math.max(RIDE.minZoom, maxZoom - 1.15);
  for (const delta of [0, 35, -35, 75, -75]) {
    const cam = fitStopCamera(
      points,
      { w: width, h: v.h, top: v.top, bottom: v.bottom },
      {
        bearing: preferred + delta,
        pitch,
        minZoom,
        maxZoom,
        fill: 1,
        arrowM: 0,
        minExtentM: 0,
        marginX: margin,
        marginTop: margin,
        marginBottom: margin,
        fov: v.fov ?? FOV_DEG,
      },
    );
    if (smartSceneFits(cam, points, v, margin - 4)) return cam;
  }
  return null;
}

function bearing(a: Position, b: Position, fallback: number): number {
  const x = (b[0] - a[0]) * Math.cos(a[1] * RAD);
  const y = b[1] - a[1];
  return Math.hypot(x, y) > 1e-8 ? Math.atan2(x, y) / RAD : fallback;
}

export function smartLocalCamera(center: Position, heading: number, pitch: number, zoomOffset: number): Camera {
  return { center, bearing: heading, pitch, zoom: Math.max(RIDE.minZoom, Math.min(RIDE.maxZoom, RIDE.zoom + zoomOffset)) };
}

/**
 * @deprecated JS-projection scene planner used only by GL JS Smart Follow. Its policy is duplicated by `planSmartLeg` (geometry only,
 * the renderer fits); #241 (#241) moves GL JS to `planSmartLeg` + renderer fits and deletes this together with
 * `smartSceneFits`, `smartHalfway`, `smartSceneChange` and `inSmartBand`.
 */
export function planSmartScene(
  route: SmartRoute,
  progress: number,
  v: SmartViewport,
  pitch: number,
  zoomOffset: number,
  heading: number,
  start: 'previous-stop' | 'overlap' | 'bus' = 'previous-stop',
): SmartScene {
  const s = Math.max(0, Math.min(route.length, progress));
  const past = route.stops.findIndex(d => d > s);
  const previous = (past === -1 ? route.stops.at(-1) : route.stops[past - 1]) ?? -Infinity;
  const overlap = Math.max(0, s - OVERLAP_M);
  const from = start === 'bus' ? s : start === 'previous-stop' && s - previous <= 60 ? Math.min(previous, overlap) : overlap;
  const first = route.stops.findIndex(d => d > s + APPROACH_M);
  const limit = Math.min(route.length, s + MAX_LEG_M);
  const fitLeg = (end: number, occurrence: number | null): SmartScene | null => {
    const through = Math.min(route.length, end + OVERLAP_M);
    const points = [route.point(from), route.point(s), route.point(end), route.point(through)];
    for (let d = from + SAMPLE_M; d < through; d += SAMPLE_M) points.push(route.point(d));
    const camera = fit(points, v, pitch, zoomOffset, bearing(route.point(s), route.point(end), heading));
    return camera && { from, end, occurrence, camera };
  };

  if (first >= 0 && route.stops[first]! <= limit) {
    let endIndex = first;
    let scene = fitLeg(route.stops[first]!, first);
    if (scene) {
      while (endIndex + 1 < route.stops.length && route.stops[endIndex + 1]! - s <= GROUP_M) {
        endIndex++;
        const grouped = fitLeg(route.stops[endIndex]!, endIndex);
        if (!grouped) break;
        scene = grouped;
      }
      return scene;
    }
  }

  // Prefer splitting at a bend; shorten progressively when the next stop or the whole curve will not fit.
  const end = Math.min(limit, first < 0 ? route.length : route.stops[first]!);
  let bend = end;
  for (let d = s + 48; d < end - 32; d += SAMPLE_M) {
    const point = route.point(d);
    if (Math.abs(turn(bearing(route.point(d - 32), point, heading), bearing(point, route.point(d + 32), heading))) >= 55) {
      bend = d;
      break;
    }
  }
  for (let cut = bend; cut >= Math.min(end, s + 24); cut -= SAMPLE_M) {
    const candidate = fitLeg(cut, null);
    if (candidate) return candidate;
  }
  return { from: s, end: Math.min(end, s + 24), occurrence: null, camera: smartLocalCamera(route.point(s), heading, pitch, zoomOffset) };
}

/** Farthest a bus off its route may be for the ride to keep the nearest stretch of route in view with it (#186). */
const OFF_ROUTE_REACH_M = 500;
/** How much route the off-route frame keeps on each side of the point nearest the bus. */
const OFF_ROUTE_STRETCH_M = 40;

/**
 * Off its route the bus has no progress along it, so no scene or leg: the stretch of route nearest the bus, which the ride frames with the
 * bus so the muted route (where the bus is meant to go) stays on screen (#186). A bus centred alone at ride zoom leaves a route 70 m or
 * more to its side off a phone's screen. Null when the route is farther than OFF_ROUTE_REACH_M (a detour): the camera then follows the bus
 * alone. Shared by both cameras: GL JS fits it with `smartOffRouteCamera`, the native map as a preferred target it may shed.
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
 * `offRouteStretch` for a camera that asks every frame (the native ride refits each step while it has no leg): the last stretch is kept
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
 * @deprecated GL JS Smart Follow only (JS projection), like `planSmartScene`; native passes `offRouteStretch` to its own fit. A camera
 * fitting a bus off its route together with the nearest stretch of route (`offRouteStretch`), looking near the bus's heading; null when
 * the route is too far to keep in view at the ride's zooms (the caller then centres the bus alone).
 */
export function smartOffRouteCamera(
  route: SmartRoute,
  bus: Position,
  v: SmartViewport,
  pitch: number,
  zoomOffset: number,
  heading: number,
): Camera | null {
  const stretch = offRouteStretch(route, bus);
  return stretch && fit([bus, ...stretch], v, pitch, zoomOffset, heading);
}

/** Halfway through the contiguous part of the route visible around the bus, measured in route metres. */
export function smartHalfway(route: SmartRoute, progress: number, camera: Camera, viewport: SmartViewport): number {
  const s = Math.max(0, Math.min(route.length, progress));
  const visible = (at: number) => smartSceneFits(camera, [route.point(at)], viewport, 0);
  if (!visible(s)) return Infinity;
  const edge = (direction: -1 | 1): number => {
    const limit = direction < 0 ? 0 : route.length;
    let inside = s;
    while (inside !== limit) {
      let outside = direction < 0 ? Math.max(limit, inside - SAMPLE_M) : Math.min(limit, inside + SAMPLE_M);
      if (visible(outside)) {
        inside = outside;
        continue;
      }
      while (Math.abs(outside - inside) > 0.5) {
        const middle = (inside + outside) / 2;
        if (visible(middle)) inside = middle;
        else outside = middle;
      }
      return inside;
    }
    return limit;
  };
  const end = edge(1);
  const middle = (edge(-1) + end) / 2;
  if (middle > s) return middle;
  // A zoom or reframe can already leave the bus past halfway. Require new progress before another cut.
  return end === route.length ? Infinity : s + SAMPLE_M;
}

export function smartSceneChange(
  current: SmartScene,
  s: number,
  length: number,
  point: { x: number; y: number },
  viewport: SmartViewport,
  halfway = Infinity,
): 'advance' | 'halfway' | 'recover' | null {
  if (!inSmartBand(point, viewport, 28) || s < current.from - 55) return 'recover';
  if (current.end < length - 1 && s >= current.end - APPROACH_M) return 'advance';
  if (s >= halfway && length - s > APPROACH_M) return 'halfway';
  return null;
}

/**
 * A Smart Follow leg chosen from route geometry alone, for a backend that fits the camera itself (native): no projection, no field of view.
 * The same scene policy as `planSmartScene`: from the previous stop (or a short overlap behind the bus) through the next stop, grouping
 * stops within GROUP_M of the bus, capped at MAX_LEG_M and cut at the first sharp bend when no stop comes first. `points` are the leg
 * sampled every SAMPLE_M (the backend fits them all inside the band); `bearingDeg` looks from the bus along the leg.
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
 * When a native-fitted leg needs a new cut: 'advance' once the bus reaches the leg's end, 'halfway' once, on a leg cut at a bend or the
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
