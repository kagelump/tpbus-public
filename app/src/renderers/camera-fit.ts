// The GL JS backend's camera fit (Contract §4, "Bounded automatic zoom precedence"): a pure, cameraForBounds-style fit of a
// `CameraCommand`'s `fit` target, under the map's own projection (Web Mercator, 512-pt tiles, MapLibre's pinhole camera at the
// command's bearing and tilt). The same rules as the iOS renderer's `resolveTarget` (NativeRendererController.swift), so both
// backends frame a target the same way:
//   1. fit every target (required and preferred) in the framing band, less `marginPt` (clamped to a quarter of the band, as
//      framing watches clamp it); the zoom is the fitted one, capped at `preferredZoom`;
//   2. if that zoom is below the floor (`preferredZoom - maxAutoZoomOut`, never under `zoomRange.min`; `zoomRange.min` when the
//      command sets no `maxAutoZoomOut`), drop the preferred targets and fit the required ones alone;
//   3. clamp to [floor, zoomRange.max]; an axis the command does not claim (`mutableAxes`) keeps the current camera's value.
// A single point is centred at `preferredZoom`. No point at all keeps the current centre and zoom.
import { FOV_DEG, projectOffset, rotate, unrotate } from '../core/fit';
import type { CameraAxes, FitConstraints, FitTarget, Insets, LonLat, TiltLevel } from '../renderer-api';

/** The map's pitch for the `'tilted'` level: the same as the iOS renderer's (`tiltedPitchDeg`). */
export const TILTED_PITCH_DEG = 52;
const TILE_PT = 512;
const RAD = Math.PI / 180;
/** Zoom levels the fit searches (MapLibre's own range). */
const MIN_FIT_ZOOM = 0,
  MAX_FIT_ZOOM = 24;

export interface FitViewport {
  widthPt: number;
  heightPt: number;
  insets: Insets;
}
export interface FitOptions {
  /** The map's vertical field of view (degrees): FOV_DEG on the app's GL JS map. */
  fovDeg?: number;
  /** Low Power Mode: the camera stays flat whatever the command asks (Contract §4). */
  forceFlat?: boolean;
}

/** World position at zoom 0 (512-pt Web Mercator, y down). */
function world([lon, lat]: LonLat): [number, number] {
  const s = Math.sin(Math.max(-85.0511, Math.min(85.0511, lat)) * RAD);
  return [((lon + 180) / 360) * TILE_PT, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE_PT];
}
function lonLat(x: number, y: number): LonLat {
  const lon = (x / TILE_PT) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / TILE_PT;
  return [lon, (Math.atan(Math.sinh(n)) * 180) / Math.PI];
}

/** The screen extent (pt, about the band's centre) of ground points (rotated, zoom-0 pt, y away from the camera) seen from `c`. */
function extent(pts: readonly [number, number][], c: [number, number], scale: number, pitch: number, H: number, fov: number) {
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity;
  const D = (0.5 * H) / Math.tan((fov * RAD) / 2);
  for (const [x, y] of pts) {
    // Behind the camera (or at its horizon) a point cannot be framed: an infinite extent fails the fit.
    if (D + (y - c[1]) * scale * Math.sin(pitch * RAD) <= 1) return null;
    const [sx, sy] = projectOffset(x - c[0], y - c[1], scale, pitch, H, fov);
    x0 = Math.min(x0, sx);
    x1 = Math.max(x1, sx);
    y0 = Math.min(y0, sy);
    y1 = Math.max(y1, sy);
  }
  return { x0, x1, y0, y1 };
}

/** A root of an increasing function on [lo, hi] by bisection (the function is monotonic here: moving the centre moves every point). */
function solve(f: (v: number) => number, lo: number, hi: number): number {
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) < 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * The centre and the largest zoom that put every point inside a band of `bandW` × `bandH` pt, centred on it, at this bearing and
 * pitch. Under a tilted camera the near points spread more than the far ones, so the centre is where the projected box is centred,
 * not the ground box's middle.
 */
export function fitPoints(
  points: readonly LonLat[],
  band: { w: number; h: number },
  view: { heightPt: number; bearingDeg: number; pitchDeg: number; fovDeg: number },
): { center: LonLat; zoom: number } {
  const w = points.map(world);
  const ox = w.reduce((s, p) => s + p[0], 0) / w.length,
    oy = w.reduce((s, p) => s + p[1], 0) / w.length;
  // Ground frame: east and north (y up) about the mean, rotated so x is right and y away from the camera.
  const pts = w.map(([x, y]) => rotate(x - ox, oy - y, view.bearingDeg));
  const ys = pts.map(p => p[1]),
    xs = pts.map(p => p[0]);
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1e-9);
  const { heightPt: H, pitchDeg: pitch, fovDeg: fov } = view;
  const centre = (scale: number): [number, number] | null => {
    // y first (the depth sets the perspective), then x at that depth, then y again for the x shift.
    let c: [number, number] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    for (let k = 0; k < 2; k++) {
      const lo = Math.min(...ys) - span,
        hi = Math.max(...ys) + span;
      const cy = solve(
        v => {
          const e = extent(pts, [c[0], v], scale, pitch, H, fov);
          return e ? (e.y0 + e.y1) / 2 : 1; // too near: treat as below the centre
        },
        lo,
        hi,
      );
      c = [c[0], cy];
      const cx = solve(
        v => {
          const e = extent(pts, [v, c[1]], scale, pitch, H, fov);
          return e ? -(e.x0 + e.x1) / 2 : 1;
        },
        Math.min(...xs) - span,
        Math.max(...xs) + span,
      );
      c = [cx, c[1]];
    }
    return extent(pts, c, scale, pitch, H, fov) ? c : null;
  };
  const fits = (zoom: number): [number, number] | null => {
    const scale = 2 ** zoom,
      c = centre(scale);
    if (!c) return null;
    const e = extent(pts, c, scale, pitch, H, fov)!;
    return e.x1 - e.x0 <= band.w + 1e-6 && e.y1 - e.y0 <= band.h + 1e-6 ? c : null;
  };
  let lo = MIN_FIT_ZOOM,
    hi = MAX_FIT_ZOOM,
    best = fits(lo) ?? centre(2 ** lo) ?? [0, 0];
  if (fits(hi)) {
    lo = hi;
    best = fits(hi)!;
  } else
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2,
        c = fits(mid);
      if (c) {
        lo = mid;
        best = c;
      } else hi = mid;
    }
  const [e, n] = unrotate(best[0], best[1], view.bearingDeg);
  return { center: lonLat(ox + e, oy - n), zoom: lo };
}

/** The camera a `fit` command asks for, from the current camera (Contract §4; see the top of this file). */
export function fitCamera(
  targets: readonly FitTarget[],
  c: FitConstraints,
  cur: CameraAxes,
  viewport: FitViewport,
  opts: FitOptions = {},
): CameraAxes {
  const mutable = new Set(c.mutableAxes);
  const bearingDeg = mutable.has('bearing') ? (c.bearingDeg ?? cur.bearingDeg) : cur.bearingDeg;
  const tilt: TiltLevel = opts.forceFlat ? 'flat' : mutable.has('tilt') ? (c.tilt ?? cur.tilt) : cur.tilt;
  const required = targets.filter(t => t.priority === 'required').flatMap(t => t.points);
  const all = [...required, ...targets.filter(t => t.priority !== 'required').flatMap(t => t.points)];
  if (!all.length) return { center: [cur.center[0], cur.center[1]], zoom: cur.zoom, bearingDeg, tilt };

  const preferred = c.preferredZoom ?? cur.zoom;
  const floor = c.maxAutoZoomOut !== undefined ? Math.max(c.zoomRange.min, preferred - c.maxAutoZoomOut) : c.zoomRange.min;
  const ceiling = c.zoomRange.max;
  const ins = viewport.insets;
  const bandW = viewport.widthPt - ins.left - ins.right,
    bandH = viewport.heightPt - ins.top - ins.bottom;
  const mx = Math.max(0, Math.min(c.marginPt ?? 0, bandW / 4)),
    my = Math.max(0, Math.min(c.marginPt ?? 0, bandH / 4));
  const band = { w: Math.max(0, bandW - 2 * mx), h: Math.max(0, bandH - 2 * my) };
  const view = {
    heightPt: viewport.heightPt,
    bearingDeg,
    pitchDeg: tilt === 'tilted' ? TILTED_PITCH_DEG : 0,
    fovDeg: opts.fovDeg ?? FOV_DEG,
  };
  const fit = (pts: readonly LonLat[]) =>
    pts.length === 1
      ? { center: [pts[0]![0], pts[0]![1]] as LonLat, zoom: Math.min(ceiling, Math.max(floor, preferred)) }
      : fitPoints(pts, band, view);

  let chosen = fit(all);
  if (chosen.zoom < floor && required.length) chosen = fit(required);
  const center: LonLat = mutable.has('center') ? chosen.center : [cur.center[0], cur.center[1]];
  const zoom = mutable.has('zoom') ? Math.min(ceiling, Math.max(floor, Math.min(preferred, chosen.zoom))) : cur.zoom;
  return { center, zoom, bearingDeg, tilt };
}
