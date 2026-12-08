// Pure progress → presentation mapping. No renderer types: adapters own layer ids and map channels to them.
export interface CameraTarget {
  zoom: number;
  pitch: number;
  bearing: number;
}
export interface Camera extends CameraTarget {
  center: [number, number];
}
export const STOP_VIEW: CameraTarget = { zoom: 18.5, pitch: 60, bearing: -21 }; // matches prototype/app/ prototype projection (see fit.ts)
export const MAP_VIEW: CameraTarget = { zoom: 15, pitch: 0, bearing: 0 };
export const HANDLE_PX = 34;
/** Least zoom of the top-down map view framed on a stop that was opened while off screen. */
export const OPEN_STOP_MIN_ZOOM = 16;

/**
 * Whether a projected map point is inside the drawn map: within the canvas and below the top bar. On a pitched or rotated map the
 * geographic bounds box also covers ground that is not drawn, so visibility is tested in screen space. A non-finite projection is off screen.
 */
export function onScreen(pt: { x: number; y: number }, vp: { w: number; h: number; top: number }): boolean {
  return Number.isFinite(pt.x) && Number.isFinite(pt.y) && pt.x >= 0 && pt.x <= vp.w && pt.y >= vp.top && pt.y <= vp.h;
}

/**
 * The free-map camera a stop opened from the free map returns to (#139). A stop already on screen keeps the user's own view.
 * One off screen gets a top-down view at the stop, so dragging the sheet down reveals the map there, not where it was left.
 */
export function openStopMapCamera(live: Camera, stop: [number, number], stopOnScreen: boolean): Camera {
  if (stopOnScreen) return { ...live, center: [live.center[0], live.center[1]] };
  return { center: [stop[0], stop[1]], zoom: Math.max(live.zoom, OPEN_STOP_MIN_ZOOM), pitch: 0, bearing: 0 };
}
export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const ease = (p: number) => {
  const q = clamp01(p);
  return q * q * (3 - 2 * q);
};
const shortest = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;

export interface SceneFrame {
  camera: Camera;
  paddingBottom: number;
  paddingTop: number;
  paddingLeft: number;
  paddingRight: number;
  sheetTranslateY: number;
  /** Crossfade channels, quantised so adapters only repaint on change. */
  channels: { stylized: number; markers: number; buildings: number; labels: 0 | 1 };
}
/**
 * p=0 stop view (anchored on `anchor`), p=1 map view. `free` is where the user left the free map when the sheet last
 * left p=1 (captured by the adapter); null → the default MAP_VIEW centred on the anchor. Re-entering the stop view
 * from a panned map therefore interpolates from the user's camera instead of snapping.
 */
export function sceneAt(
  p: number,
  sheetHeightPx: number,
  stop: Camera | [number, number],
  free: Camera | null = null,
  topPx = 0,
  peekPx = HANDLE_PX,
  padRight = 0,
): SceneFrame {
  const q = clamp01(p),
    e = ease(q),
    conv = Math.round(e * 20) / 20;
  const start: Camera = Array.isArray(stop) ? { ...STOP_VIEW, center: stop } : stop; // a bare [lon,lat] means the default stop camera
  const end: Camera = free ?? { ...MAP_VIEW, center: start.center };
  // Centre travels with ground-scale (2^-zoom), not linearly in e: otherwise, with a far-away free camera, the anchor leaves the screen
  // in the first few percent of the drag and whips back at the end. Zoom itself is linear in e.
  const zoom = lerp(start.zoom, end.zoom, e),
    s0 = 2 ** -start.zoom,
    s1 = 2 ** -end.zoom,
    w = Math.abs(end.zoom - start.zoom) < 0.01 ? e : clamp01((2 ** -zoom - s0) / (s1 - s0)); // equal zooms: plain linear, no 0/0
  return {
    camera: {
      zoom,
      pitch: lerp(start.pitch, end.pitch, e),
      bearing: start.bearing + shortest(start.bearing, end.bearing) * e,
      center: [lerp(start.center[0], end.center[0], w), lerp(start.center[1], end.center[1], w)],
    },
    ...stopPadding(p, sheetHeightPx, peekPx, topPx, padRight),
    sheetTranslateY: q * (sheetHeightPx - peekPx),
    channels: { stylized: Math.round((1 - e) * 10) / 10, markers: conv, buildings: conv, labels: conv > 0.5 ? 1 : 0 }, // the expensive map theme changes less often than the camera
  };
}
/**
 * The stop sheet's framing insets at progress `p` (core/framing's `stop` mode; its one formula): under the top bar, above the sheet
 * between its main height and its peek (a full sheet frames as main), or over the handle beside a right-hand sheet.
 */
export function stopPadding(
  p: number,
  sheetHeightPx: number,
  peekPx: number,
  topPx: number,
  padRight: number,
): Pick<SceneFrame, 'paddingTop' | 'paddingRight' | 'paddingBottom' | 'paddingLeft'> {
  return {
    paddingBottom: padRight > 0 ? HANDLE_PX : lerp(sheetHeightPx, peekPx, clamp01(p)),
    paddingTop: topPx,
    paddingLeft: 0,
    paddingRight: padRight,
  };
}
/** Release decision: velocity (progress/s, + = toward map) beats position. */
export function settleTarget(p: number, v: number): 0 | 1 {
  return v > 1.2 ? 1 : v < -1.2 ? 0 : p > 0.5 ? 1 : 0;
}
