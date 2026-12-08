// The GL JS backend's camera fit (Contract §4, "Bounded automatic zoom precedence"): a pure, cameraForBounds-style fit of a
// `CameraCommand`'s `fit` target, under the map's own projection (Web Mercator, 512-pt tiles, MapLibre's pinhole camera at the
// command's bearing and tilt). It follows the iOS renderer's `resolveTarget` (NativeRendererController.swift), so both backends
// frame a target the same way:
//   1. fit every target (required and preferred) in the framing band, less `marginPt` (clamped to a quarter of the band, as
//      framing watches clamp it): centred on the targets when the command claims `center`, about the current centre when not;
//   2. if that zoom is below the floor (`preferredZoom - maxAutoZoomOut`, never under `zoomRange.min`; without `maxAutoZoomOut`,
//      the whole range below `preferredZoom`), drop the preferred targets and fit the required ones alone;
//   3. cap the zoom at `preferredZoom` and clamp it to [floor, zoomRange.max]; centre at that zoom (a tilted centre depends on it);
//      an axis the command does not claim (`mutableAxes`) keeps the current camera's value.
// A single point is centred at `preferredZoom`; a band with no room keeps `preferredZoom`; no point at all keeps the camera.
import { FOV_DEG, rotate, unrotate } from '../core/fit';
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

type View = { heightPt: number; bearingDeg: number; pitchDeg: number; fovDeg: number };
type Band = { w: number; h: number };
type Extent = { x0: number; x1: number; y0: number; y1: number };

/** Points in the camera's ground frame: zoom-0 pt about their mean, rotated so x is right and y away from the camera. */
class Frame {
  readonly pts: [number, number][];
  private readonly ox: number;
  private readonly oy: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  private readonly D: number;
  private readonly sinP: number;
  private readonly cosP: number;

  constructor(
    points: readonly LonLat[],
    private readonly view: View,
  ) {
    const w = points.map(world);
    this.ox = w.reduce((s, p) => s + p[0], 0) / w.length;
    this.oy = w.reduce((s, p) => s + p[1], 0) / w.length;
    this.pts = w.map(([x, y]) => rotate(x - this.ox, this.oy - y, view.bearingDeg));
    const xs = this.pts.map(p => p[0]),
      ys = this.pts.map(p => p[1]);
    [this.minX, this.maxX, this.minY, this.maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    this.D = (0.5 * view.heightPt) / Math.tan((view.fovDeg * RAD) / 2);
    this.sinP = Math.sin(view.pitchDeg * RAD);
    this.cosP = Math.cos(view.pitchDeg * RAD);
  }

  toFrame(ll: LonLat): [number, number] {
    const [x, y] = world(ll);
    return rotate(x - this.ox, this.oy - y, this.view.bearingDeg);
  }
  toLonLat([x, y]: [number, number]): LonLat {
    const [e, n] = unrotate(x, y, this.view.bearingDeg);
    return lonLat(this.ox + e, this.oy - n);
  }

  /** The screen extent (pt about the band's centre) seen from `c` at `zoom`, as MapLibre's pinhole camera projects it; null when a
   * point is behind the camera (or at its horizon), where it cannot be framed. */
  extent(c: [number, number], zoom: number): Extent | null {
    const scale = 2 ** zoom;
    let x0 = Infinity,
      x1 = -Infinity,
      y0 = Infinity,
      y1 = -Infinity;
    for (const [x, y] of this.pts) {
      const px = (x - c[0]) * scale,
        py = (y - c[1]) * scale,
        den = this.D + py * this.sinP;
      if (den <= 1) return null;
      const sx = (px * this.D) / den,
        sy = (-py * this.cosP * this.D) / den;
      if (sx < x0) x0 = sx;
      if (sx > x1) x1 = sx;
      if (sy < y0) y0 = sy;
      if (sy > y1) y1 = sy;
    }
    return { x0, x1, y0, y1 };
  }

  /**
   * The centre that puts the projected box's middle on the band's centre at `zoom`. Flat, that is the ground box's middle; tilted,
   * the near side spreads more than the far side, so it sits nearer the camera. A point's screen y depends on the centre's y alone,
   * so y is solved first, then x at that depth.
   */
  centreAt(zoom: number): [number, number] {
    const mid: [number, number] = [(this.minX + this.maxX) / 2, (this.minY + this.maxY) / 2];
    if (this.sinP < 1e-9) return mid;
    const span = Math.max(this.maxX - this.minX, this.maxY - this.minY, 1e-9);
    // Moving the centre forward moves every point down and left on screen. A point behind the camera counts as the box sitting too
    // far down (y) or left (x), so the solve moves the centre back.
    const cy = solve(v => mean(this.extent([mid[0], v], zoom), 'y'), this.minY - span, this.maxY + span);
    const cx = solve(v => -mean(this.extent([v, cy], zoom), 'x'), this.minX - span, this.maxX + span);
    return [cx, cy];
  }

  /** The largest zoom in [MIN_FIT_ZOOM, MAX_FIT_ZOOM] at which every point is inside `band`, with the centre `at` (fixed) or
   * centred on the points (free); MIN_FIT_ZOOM when none is. */
  fitZoom(band: Band, at?: [number, number]): number {
    const fits = (zoom: number) => {
      const e = this.extent(at ?? this.centreAt(zoom), zoom);
      if (!e) return false;
      return at
        ? 2 * Math.max(-e.x0, e.x1) <= band.w + 1e-6 && 2 * Math.max(-e.y0, e.y1) <= band.h + 1e-6
        : e.x1 - e.x0 <= band.w + 1e-6 && e.y1 - e.y0 <= band.h + 1e-6;
    };
    if (fits(MAX_FIT_ZOOM)) return MAX_FIT_ZOOM;
    let lo = MIN_FIT_ZOOM,
      hi = MAX_FIT_ZOOM;
    for (let i = 0; i < 32; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) lo = mid;
      else hi = mid;
    }
    return lo;
  }
}

/** The middle of an extent on one axis; +1 (y) or -1 (x) when a point is behind the camera (see `Frame.centreAt`). */
function mean(e: Extent | null, axis: 'x' | 'y'): number {
  if (!e) return axis === 'y' ? 1 : -1;
  return axis === 'y' ? (e.y0 + e.y1) / 2 : (e.x0 + e.x1) / 2;
}

/** A root of an increasing function on [lo, hi] by bisection (the functions here are monotonic: moving the centre moves every point). */
function solve(f: (v: number) => number, lo: number, hi: number): number {
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) < 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * The centre and the largest zoom that put every point inside a band of `band.w` × `band.h` pt, centred on it, at this bearing and
 * pitch (see `Frame.centreAt` for the centre under tilt).
 */
export function fitPoints(points: readonly LonLat[], band: Band, view: View): { center: LonLat; zoom: number } {
  const f = new Frame(points, view);
  const zoom = f.fitZoom(band);
  return { center: f.toLonLat(f.centreAt(zoom)), zoom };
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
  const keep = { center: [cur.center[0], cur.center[1]] as LonLat, zoom: cur.zoom, bearingDeg, tilt };
  if (!all.length) return keep;

  const preferred = c.preferredZoom ?? cur.zoom;
  const ceiling = c.zoomRange.max;
  // As the iOS renderer: without maxAutoZoomOut the zoom may fall the whole range below preferredZoom.
  const floor = Math.max(c.zoomRange.min, preferred - (c.maxAutoZoomOut ?? ceiling - c.zoomRange.min));
  const clampZoom = (z: number) => Math.min(ceiling, Math.max(floor, Math.min(preferred, z)));
  const ins = viewport.insets;
  const bandW = viewport.widthPt - ins.left - ins.right,
    bandH = viewport.heightPt - ins.top - ins.bottom;
  const mx = Math.max(0, Math.min(c.marginPt ?? 0, bandW / 4)),
    my = Math.max(0, Math.min(c.marginPt ?? 0, bandH / 4));
  const band = { w: bandW - 2 * mx, h: bandH - 2 * my };
  const view = {
    heightPt: viewport.heightPt,
    bearingDeg,
    pitchDeg: tilt === 'tilted' ? TILTED_PITCH_DEG : 0,
    fovDeg: opts.fovDeg ?? FOV_DEG,
  };
  const freeCentre = mutable.has('center');

  // The zoom the points need: centred on them when the command may move the centre, about the current centre when it may not.
  // A band with no room (insets over the whole map, or a map not laid out yet) frames nothing: the zoom stays at preferredZoom.
  const needed = (pts: readonly LonLat[]): { pts: readonly LonLat[]; frame: Frame; zoom: number } => {
    const frame = new Frame(pts, view);
    if (!(band.w > 0 && band.h > 0)) return { pts, frame, zoom: preferred };
    return { pts, frame, zoom: frame.fitZoom(band, freeCentre ? undefined : frame.toFrame(cur.center)) };
  };
  let chosen = needed(all);
  if (chosen.zoom < floor && required.length && required.length < all.length) chosen = needed(required);
  const zoom = mutable.has('zoom') ? clampZoom(chosen.zoom) : cur.zoom;
  // The centre is worked out at the zoom the camera ends at: under tilt it depends on the zoom.
  // A single point is the centre exactly (no round trip through the projection).
  const one = chosen.pts.length === 1 ? chosen.pts[0]! : undefined;
  const center: LonLat = !freeCentre ? keep.center : one ? [one[0], one[1]] : chosen.frame.toLonLat(chosen.frame.centreAt(zoom));
  return { center, zoom, bearingDeg, tilt };
}
