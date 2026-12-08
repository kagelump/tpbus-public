// The GL JS backend's camera fit (Contract §4, "Bounded automatic zoom precedence"): a pure, cameraForBounds-style fit of a
// `CameraCommand`'s `fit` target, under the map's own projection (Web Mercator, 512-pt tiles, MapLibre's pinhole camera at the
// command's bearing and tilt). It follows the iOS renderer's `resolveTargetAxes` (NativeRendererController.swift), so both backends
// frame a target the same way:
//   1. clamp `preferredZoom` to `zoomRange`; the floor is `preferredZoom - maxAutoZoomOut` (without `maxAutoZoomOut`, the whole
//      range below `preferredZoom`), never under `zoomRange.min`;
//   2. fit every target (required and preferred), centred on them, in the framing band less `marginPt` (clamped to a quarter of the
//      band, as framing watches clamp it);
//   3. if they do not fit at the zoom the camera ends at (the fitted zoom capped at `preferredZoom` and clamped to
//      [floor, zoomRange.max] when the command claims `zoom`; the current zoom when not), drop the preferred targets and fit the
//      required ones alone;
//   4. centre at that zoom (a tilted centre depends on it); an axis the command does not claim (`mutableAxes`) keeps the current
//      camera's value, so a zoom-only fit takes the zoom of the centred fit and keeps the current centre, as iOS does.
// A single point is centred at `preferredZoom`; a band with no room keeps `preferredZoom`; no point at all keeps the camera.
import { FOV_DEG, TILTED_PITCH_DEG, rotate, unrotate } from '../core/fit';
import type { CameraAxes, FitConstraints, FitTarget, Insets, LonLat, TiltLevel } from '../renderer-api';

const TILE_PT = 512;
const RAD = Math.PI / 180;
/** Zoom levels the fit searches (MapLibre's own range). */
const MIN_FIT_ZOOM = 0,
  MAX_FIT_ZOOM = 24;
/** How closely the fit searches: the zoom, the box's overflow of the band (a fraction of it), the centre (screen pt), and how far
 * below the applied zoom the fitted one must be to shed targets. */
const ZOOM_TOL = 1e-7,
  OVERFLOW_TOL = 1e-9,
  CENTRE_TOL_PT = 1e-6,
  SHED_TOL = 1e-6;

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

/** The convex hull of `pts` (Andrew's monotone chain); the points themselves when there are fewer than three. */
function hull(pts: [number, number][]): [number, number][] {
  if (pts.length < 3) return pts;
  const s = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const chain = (order: [number, number][]) => {
    const out: [number, number][] = [];
    for (const p of order) {
      while (out.length >= 2 && cross(out[out.length - 2]!, out[out.length - 1]!, p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return chain(s).concat(chain([...s].reverse()));
}

/**
 * Points in the camera's ground frame: zoom-0 pt about their mean, rotated so x is right and y away from the camera. Only the convex
 * hull is kept: the pinhole projection of the ground maps lines to lines while every point is in front of the camera, so the screen
 * extent and the nearest point (the one that goes behind the camera first) are both hull vertices. A long route leg keeps a few dozen.
 */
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
  /** The last centre `centreAt` solved: the next solve starts from it (warm start). */
  private last: [number, number] | undefined;

  constructor(
    points: readonly LonLat[],
    private readonly view: View,
  ) {
    const w = points.map(world);
    let sx = 0,
      sy = 0;
    for (const p of w) {
      sx += p[0];
      sy += p[1];
    }
    this.ox = sx / w.length;
    this.oy = sy / w.length;
    this.pts = hull(w.map(([x, y]) => rotate(x - this.ox, this.oy - y, view.bearingDeg)));
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (const [x, y] of this.pts) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    [this.minX, this.maxX, this.minY, this.maxY] = [minX, maxX, minY, maxY];
    this.D = (0.5 * view.heightPt) / Math.tan((view.fovDeg * RAD) / 2);
    this.sinP = Math.sin(view.pitchDeg * RAD);
    this.cosP = Math.cos(view.pitchDeg * RAD);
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
   * so y is solved first, then x at that depth; each to CENTRE_TOL_PT on screen, starting from the last centre solved.
   */
  centreAt(zoom: number): [number, number] {
    const mid: [number, number] = [(this.minX + this.maxX) / 2, (this.minY + this.maxY) / 2];
    if (this.sinP < 1e-9) return mid;
    const span = Math.max(this.maxX - this.minX, this.maxY - this.minY, 1e-9);
    const scale = 2 ** zoom,
      start = this.last ?? mid;
    const solveAt = (f: (v: number) => number, lo: number, hi: number, from: number) =>
      solve(f, lo, hi, { tol: CENTRE_TOL_PT / scale, ftol: CENTRE_TOL_PT, start: from, step: 1 / scale });
    // Moving the centre forward moves every point down and left on screen. A point behind the camera counts as the box sitting too
    // far down (y) or left (x), so the solve moves the centre back.
    const cy = solveAt(v => mean(this.extent([mid[0], v], zoom), 'y'), this.minY - span, this.maxY + span, start[1]);
    const cx = solveAt(v => -mean(this.extent([v, cy], zoom), 'x'), this.minX - span, this.maxX + span, start[0]);
    this.last = [cx, cy];
    return [cx, cy];
  }

  /** The largest zoom in [MIN_FIT_ZOOM, MAX_FIT_ZOOM] at which every point, centred on, is inside `band`; MIN_FIT_ZOOM when none
   * is. Flat, that is exact; tilted, the search starts from the flat fit, which the tilted one is near. */
  fitZoom(band: Band): number {
    const flat = Math.log2(Math.min(band.w / (this.maxX - this.minX), band.h / (this.maxY - this.minY)));
    const start = Math.min(MAX_FIT_ZOOM, Math.max(MIN_FIT_ZOOM, Number.isNaN(flat) ? MAX_FIT_ZOOM : flat));
    if (this.sinP < 1e-9) return start;
    // How far the projected box overflows the band (0: a tight fit); it grows with the zoom.
    const overflow = (zoom: number) => {
      const e = this.extent(this.centreAt(zoom), zoom);
      return e ? Math.max((e.x1 - e.x0) / band.w, (e.y1 - e.y0) / band.h) - 1 : Infinity;
    };
    if (overflow(MAX_FIT_ZOOM) <= 0) return MAX_FIT_ZOOM;
    return solve(overflow, MIN_FIT_ZOOM, MAX_FIT_ZOOM, { tol: ZOOM_TOL, ftol: OVERFLOW_TOL, start, step: 0.25 });
  }
}

/** The middle of an extent on one axis; +Infinity (y) or -Infinity (x) when a point is behind the camera (see `Frame.centreAt`). */
function mean(e: Extent | null, axis: 'x' | 'y'): number {
  if (!e) return axis === 'y' ? Infinity : -Infinity;
  return axis === 'y' ? (e.y0 + e.y1) / 2 : (e.x0 + e.x1) / 2;
}

/**
 * The root of an increasing function on [lo, hi]: a value where |f| < `ftol`, or else the largest value found where `f` is negative,
 * to `tol` (`lo` when `f` is nowhere negative). It brackets the root from `start` first, doubling `step` until `f` changes sign, then
 * closes in by false position (the Illinois variant), bisecting where `f` is infinite.
 */
function solve(f: (v: number) => number, lo: number, hi: number, o: { tol: number; ftol: number; start: number; step: number }): number {
  let flo = NaN,
    fhi = NaN,
    step = o.step;
  if (o.start > lo && o.start < hi) {
    const fs = f(o.start);
    if (Math.abs(fs) < o.ftol) return o.start;
    const up = fs < 0;
    if (up) [lo, flo] = [o.start, fs];
    else [hi, fhi] = [o.start, fs];
    for (let v = o.start + (up ? step : -step); up ? v < hi : v > lo; step *= 2, v = o.start + (up ? step : -step)) {
      const fv = f(v);
      if (fv < 0) [lo, flo] = [v, fv];
      else [hi, fhi] = [v, fv];
      if (fv < 0 !== up) break;
    }
  }
  if (Number.isNaN(flo)) flo = f(lo);
  if (flo >= 0) return lo;
  if (Number.isNaN(fhi)) fhi = f(hi);
  if (fhi < 0) return hi;
  let side = 0;
  // The cap is a backstop: the Illinois step at least halves the stale side's value, so the bracket closes well within it.
  for (let i = 0; i < 200 && hi - lo > o.tol; i++) {
    let v = (lo * fhi - hi * flo) / (fhi - flo);
    if (!(v > lo && v < hi)) v = (lo + hi) / 2;
    const fv = f(v);
    if (Math.abs(fv) < o.ftol) return v;
    if (fv < 0) {
      [lo, flo] = [v, fv];
      if (side < 0) fhi /= 2;
      side = -1;
    } else {
      [hi, fhi] = [v, fv];
      if (side > 0) flo /= 2;
      side = 1;
    }
  }
  return lo;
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

  const { min, max: ceiling } = c.zoomRange;
  const preferred = Math.min(ceiling, Math.max(min, c.preferredZoom ?? cur.zoom));
  // As the iOS renderer: without maxAutoZoomOut the zoom may fall the whole range below preferredZoom.
  const floor = Math.max(min, preferred - (c.maxAutoZoomOut ?? ceiling - min));
  // The zoom the camera ends at for a fitted zoom: capped at preferredZoom and clamped to the range when the command claims the
  // zoom, the current zoom when it does not.
  const applied = (z: number) => (mutable.has('zoom') ? Math.min(ceiling, Math.max(floor, Math.min(preferred, z))) : cur.zoom);
  const ins = viewport.insets;
  const bandW = viewport.widthPt - ins.left - ins.right,
    bandH = viewport.heightPt - ins.top - ins.bottom;
  const mx = Math.max(0, Math.min(c.marginPt ?? 0, bandW / 4)),
    my = Math.max(0, Math.min(c.marginPt ?? 0, bandH / 4));
  const band = { w: bandW - 2 * mx, h: bandH - 2 * my };
  const room = band.w > 0 && band.h > 0;
  const view = {
    heightPt: viewport.heightPt,
    bearingDeg,
    pitchDeg: tilt === 'tilted' ? TILTED_PITCH_DEG : 0,
    fovDeg: opts.fovDeg ?? FOV_DEG,
  };

  // The zoom the points need, centred on them whether or not the command may move the centre (as iOS). A band with no room (insets
  // over the whole map, or a map not laid out yet) frames nothing: the zoom stays at preferredZoom.
  const needed = (pts: readonly LonLat[]): { pts: readonly LonLat[]; frame: Frame; zoom: number } => {
    const frame = new Frame(pts, view);
    return { pts, frame, zoom: room ? frame.fitZoom(band) : preferred };
  };
  let chosen = needed(all);
  // Shed the preferred targets when they do not fit at the zoom the camera would end at.
  if (room && chosen.zoom < applied(chosen.zoom) - SHED_TOL && required.length && required.length < all.length) {
    chosen = needed(required);
  }
  const zoom = applied(chosen.zoom);
  // The centre is worked out at the zoom the camera ends at: under tilt it depends on the zoom.
  // A single point is the centre exactly (no round trip through the projection).
  const one = chosen.pts.length === 1 ? chosen.pts[0]! : undefined;
  const center: LonLat = !mutable.has('center') ? keep.center : one ? [one[0], one[1]] : chosen.frame.toLonLat(chosen.frame.centreAt(zoom));
  return { center, zoom, bearingDeg, tilt };
}
