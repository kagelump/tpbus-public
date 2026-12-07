// The low-power follow mode (docs/low-power-ride-design.md): every knob the ride turns down, in one pure profile, so the rules are tested
// without a map and the normal ride keeps its own values (core/ride.ts, ui/bus-layer.ts).
import { RIDE_MIN_STEP, turn } from './ride';

export interface RideProfile {
  lowPower: boolean;
  /** Maximum overlay updates per second between camera transitions. */
  maxOverlayHz: number;

  /** The scene's pitch (degrees). */
  pitch: number;
  /** Ride step interval (ms) on a coarse pointer (phones) and a fine one (desktop). */
  stepMs: { coarse: number; fine: number };
  /** A camera step smaller than this is not applied (see `rideCameraMoved`). */
  minStep: { px: number; turnDeg: number };
  /** Buildings as the style's 3D extrusions, or flat footprints. */
  buildings: '3d' | 'flat';
  /** This direction's buses as 3D models, or as flat footprints on the road. */
  buses: 'solid' | 'flat';
  /** MapLibre tile level of detail towards the horizon: [maxZoomLevelsOnScreen, tileCountMaxMinRatio]; null: MapLibre's default. */
  tileLod: [number, number] | null;
  /** Cap on the map's pixel ratio (null: the device's). */
  maxPixelRatio: number | null;
  /** Buses farther than this (metres) from the followed bus are dots; Infinity: none. */
  farBusM: number;
  /** A flat bus smaller than this on screen (CSS px, its length) is drawn as a dot. */
  minBusPx: number;
  /** Base map point-of-interest labels (shops, restaurants); street names and transit stay. */
  poiLabels: boolean;
  /** Sleep between steps while nothing on screen moves (instead of an animation frame every display frame). */
  idleSleep: { afterMs: number; pollMs: number } | null;
  /** Wait for the next step on a timer rather than an animation frame every display frame. */
  timerSteps: boolean;
  /** Pixel ratio of the bus canvas over the map (the normal one draws at up to 1.5). */
  overlayDpr: number;
  /** The road ahead is redrawn after the bus moves this far (metres); each redraw re-tiles the whole remaining route. */
  aheadStepM: number;
  /** Flat buildings drawn without their antialiased outline pass. */
  flatBuildingAntialias: boolean;
}

/** How long `MapAdapter.renderNow` holds MapLibre's own follow-up frame by default, the normal ride's hold: longer than a ride step at
 *  30 fps, short enough not to show. */
export const RENDER_HOLD_MS = 40;

/** MapLibre's own tile LOD (`defaultCalculateTileZoom`), restored when a low-power ride ends. */
export const MAPLIBRE_TILE_LOD: [number, number] = [9.314, 3];

/** The base map's symbol layers (style-liberty.json) a low-power ride hides: points of interest, one-way arrows and footpath names. Street
 *  names, transit and place labels stay. */
export const RIDE_HIDDEN_SYMBOLS = [
  'poi_r20',
  'poi_r7',
  'poi_r1',
  'road_one_way_arrow',
  'road_one_way_arrow_opposite',
  'highway-name-path',
];

const SMART: RideProfile = {
  lowPower: false,
  maxOverlayHz: 12,
  pitch: 55,
  stepMs: { coarse: 1000 / 30, fine: 1000 / 60 },
  minStep: RIDE_MIN_STEP,
  buildings: '3d',
  buses: 'solid',
  tileLod: null,
  maxPixelRatio: null,
  farBusM: Infinity,
  minBusPx: 0,
  poiLabels: true,
  idleSleep: null,
  timerSteps: true,
  overlayDpr: 1.5,
  aheadStepM: 50,
  flatBuildingAntialias: true,
};
const LOW: RideProfile = {
  lowPower: true,
  maxOverlayHz: 8,
  pitch: 0,
  stepMs: { coarse: 1000 / 15, fine: 1000 / 15 },
  minStep: { px: 1, turnDeg: 0.2 },
  buildings: 'flat',
  buses: 'flat',
  tileLod: null, // MapLibre's tile LOD acts only on a pitched view: top down there is no horizon to thin out
  maxPixelRatio: 2,
  farBusM: 400,
  minBusPx: 6,
  poiLabels: false,
  idleSleep: { afterMs: 1000, pollMs: 250 },
  timerSteps: true,
  overlayDpr: 1.5, // as the normal canvas: the countdown digits are drawn on it in low power, and 1x made them soft on a 3x phone
  aheadStepM: 50,
  flatBuildingAntialias: false,
};

export function rideProfile(lowPower: boolean): RideProfile {
  return lowPower ? LOW : SMART;
}

/** The ride step interval for this pointer. */
export function rideStepMs(p: RideProfile, coarse: boolean): number {
  return coarse ? p.stepMs.coarse : p.stepMs.fine;
}
/** The app camera's settle time while riding (`AppCamera.settleMs`): twice a step, so the camera never settles between two steps. */
export function rideSettleMs(p: RideProfile, coarse: boolean, normal: number): number {
  return p.lowPower ? Math.max(normal, 2 * rideStepMs(p, coarse)) : normal; // the normal ride keeps the stock settle time
}

/**
 * Whether the ride loop may sleep (a timer instead of the next animation frame): only in a profile that allows it, and only once nothing
 * has visibly changed for `afterMs`. `quietSince` is when the last visible change was drawn (performance.now ms).
 */
export function rideMaySleep(p: RideProfile, quietSince: number, now: number): boolean {
  return !!p.idleSleep && now - quietSince >= p.idleSleep.afterMs;
}

/**
 * Whether anything drawn changed visibly between two frames: per key a vector of screen quantities (x, y and anything else scaled so that
 * `minStep` is a visible change), compared component by component. A key that appears or disappears counts as a change.
 */
export function screenMoved(
  prev: ReadonlyMap<string, readonly number[]>,
  next: ReadonlyMap<string, readonly number[]>,
  minStep = 0.5,
): boolean {
  if (prev.size !== next.size) return true;
  for (const [k, v] of next) {
    const p = prev.get(k);
    if (!p || p.length !== v.length) return true;
    for (let i = 0; i < v.length; i++) if (Math.abs(p[i]! - v[i]!) >= minStep) return true;
  }
  return false;
}

/** A bus as the low-power ride's canvas draws it: where (screen px), which way (compass heading), how opaque, and its grey and passed looks. */
export interface OverlayBus {
  key: string;
  x: number;
  y: number;
  heading: number;
  alpha: number;
  grey: boolean;
  passed: boolean;
}
/**
 * What the low-power ride's canvas would draw, scaled for `screenMoved` (0.5 = a visible change): each bus's place, its angle on screen
 * (heading less the map's bearing; 2 degrees), its opacity (0.05), its grey and passed looks; each countdown badge's place; and the
 * camera's zoom (0.025 of a level, about a pixel on a bus footprint) and pitch, since a footprint changes size and shape with them even
 * when its centre stays put (a pinch around a standing bus).
 */
export function rideOverlaySig(
  cam: { zoom: number; pitch: number; bearing: number },
  buses: readonly OverlayBus[],
  badges: readonly { x: number; y: number }[],
): Map<string, number[]> {
  const sig = new Map<string, number[]>([['cam', [cam.zoom * 20, cam.pitch * 2]]]);
  for (const b of buses) sig.set(b.key, [b.x, b.y, (b.heading - cam.bearing) / 4, b.alpha * 10, b.grey ? 9 : 0, b.passed ? 9 : 0]);
  badges.forEach((d, i) => sig.set(`cd${i}`, [d.x, d.y]));
  return sig;
}

/** Estimate time until a visible bus moves about 1.5 CSS px, including motion of its corners as it turns. */
export function smartOverlayInterval(
  previous: ReadonlyMap<string, readonly number[]>,
  current: ReadonlyMap<string, readonly number[]>,
  elapsed: number,
  maxHz: number,
): number {
  let displacement = 0;
  for (const [key, point] of current) {
    if (key === 'cam') continue;
    const last = previous.get(key);
    if (!last) continue;
    const angle = (Math.abs(turn(last[2]! * 4, point[2]! * 4)) * Math.PI) / 180;
    displacement = Math.max(displacement, Math.hypot(point[0]! - last[0]!, point[1]! - last[1]!) + angle * 12);
  }
  return Math.max(1000 / maxHz, Math.min(500, displacement > 0 ? (1.5 * elapsed) / displacement : 500));
}
