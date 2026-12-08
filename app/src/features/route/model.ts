// Route mode's camera planning (step 2.5a), pure: the fit viewport and focus band for a detent, from the route layout's measurements, and
// the route camera plan for one detent. main.ts measures (layout, the live camera, the pills) and applies the plan. The route-map maths
// come in as a parameter so a browser flow can still fault-inject `fitRouteFrame` through `__tpbus.routeMap` (direction-switch).
import { drawerHeight } from '../../core/drawer';
import type * as RouteMapCore from '../../core/route-map';
import type { RouteFocusBand, RouteMapStop, RouteViewport } from '../../core/route-map';
import type { CameraSnapshot, Detent } from '../../core/navigation';
import type { RouteBand } from '../../core/framing';

export type RouteMapFns = Pick<
  typeof RouteMapCore,
  | 'routeUsableBandHeight'
  | 'limitedBandFocusStop'
  | 'focusRouteCamera'
  | 'fitRouteFrame'
  | 'ROUTE_MIN_USABLE_BAND_PX'
  | 'ROUTE_SELECTED_ZOOM_FLOOR'
  | 'ROUTE_FIT_MIN_ZOOM'
  | 'ROUTE_FOCUS_PILL_SPACE_PX'
  | 'ROUTE_FOCUS_MARKER_SPACE_PX'
>;

/** The route screen's measurements (shell/layout's formulas over the page), as the planning reads them. */
export interface RouteLayout {
  width: number;
  height: number;
  /**
   * The route band as the map is framed with it (shell/layout's `routeBand`, `layoutModel.routeBand()`), in the page's coordinates. The
   * fits read their band from it (step 3.5c), so the fit and the rendered padding have one source.
   */
  band: Readonly<RouteBand>;
  /** The side sheet's left edge: the width of the map column beside it (read only in short landscape, the band's fixed bottom). */
  sideLeft: number;
  sizes: { peek: number; main: number; full: number };
  /** The journey bar's height when it sits at the bottom. */
  journeyBottom: number;
}

export function progressOf(d: Detent): -1 | 0 | 1 {
  return d === 'peek' ? 1 : d === 'full' ? -1 : 0;
}

/** The band is the side sheet's: a fixed bottom over its handle, the map in the column left of it (short landscape). */
export const routeBandSide = (band: Readonly<RouteBand>): boolean => band.bottomBase !== undefined && band.bottomBase !== null;

/**
 * Fit viewport for one detent: the route band (`l.band`) in the fits' coordinates, including the real full-sheet band. In short
 * landscape the fits work in the map column left of the side sheet (its width, and a symmetric margin in `fitStopCamera`), where the band
 * is the page's: the column's right inset is the band's less the side sheet's width.
 */
export function routeFitViewport(detent: Detent, l: RouteLayout): RouteViewport {
  const b = l.band;
  if (routeBandSide(b))
    return {
      width: l.sideLeft,
      height: l.height,
      padding: { top: b.top, bottom: b.bottomBase!, left: b.left, right: b.right - (l.width - l.sideLeft) },
    };
  const sheet = drawerHeight(progressOf(detent), l.sizes);
  return {
    width: l.width,
    height: l.height,
    padding: { top: b.top, bottom: sheet + (b.bottomExtra ?? 0), left: b.left, right: b.right },
  };
}

/**
 * The truthful live band for a selected/context marker and its pill: below the persistent top chrome, above the live sheet (or left of
 * the side sheet), with the pill/halo space reserved around the point. `pillHalfWidth`: half the widest known pill plus 4 px, so a narrow
 * side-sheet map column fits the complete pill, not just its anchor (undefined when none exists yet: the anchor check still runs).
 */
export function routeFocusBand(detent: Detent, l: RouteLayout, m: RouteMapFns, pillHalfWidth: number | undefined): RouteFocusBand {
  const viewport = routeFitViewport(detent, l),
    pad = viewport.padding;
  const bottom = routeBandSide(l.band)
    ? l.height - l.journeyBottom - 4
    : Math.min(l.height - l.journeyBottom - drawerHeight(progressOf(detent), l.sizes), l.height) - 4;
  return {
    top: pad.top,
    bottom,
    left: pad.left,
    right: viewport.width - pad.right,
    above: m.ROUTE_FOCUS_PILL_SPACE_PX,
    below: m.ROUTE_FOCUS_MARKER_SPACE_PX,
    pillHalfWidth,
  };
}

export type RouteFitState = 'full' | 'partial' | 'unavailable';
export interface RouteCameraPlan {
  camera: CameraSnapshot;
  truncated: boolean;
  limited: boolean;
  fits: boolean;
  fitState: RouteFitState;
}

/**
 * Resolve the route camera for one detent. A full sheet can leave only a narrow map strip; there we deliberately preserve the
 * selected/context stop instead of pretending the whole context window still fits. `current` (the live camera, or the frame's own) and
 * `band` are read only on the paths that need them, as before.
 */
export function planRouteCamera(
  a: {
    stops: readonly RouteMapStop[];
    viewport: RouteViewport;
    band: () => RouteFocusBand;
    current: () => CameraSnapshot;
    contextOccurrence: number | null;
    selectedOccurrence: number | null;
    forceWhole: boolean;
    compact: boolean;
  },
  m: RouteMapFns,
  warn: (message: string, e: unknown) => void = () => {},
): RouteCameraPlan {
  const flat = (): CameraSnapshot => ({ ...a.current(), pitch: 0, bearing: 0 });
  if (a.stops.length < 2) return { camera: flat(), truncated: false, limited: false, fits: false, fitState: 'unavailable' };
  if (m.routeUsableBandHeight(a.viewport) < m.ROUTE_MIN_USABLE_BAND_PX) {
    const focus = m.limitedBandFocusStop(a.stops, a.selectedOccurrence, a.contextOccurrence);
    if (focus) {
      // The limited band is only useful when the marker *and* its pill fit between Back and the live sheet.
      // Never inherit a zoom from the live stop-view camera behind the child.
      const now = a.current();
      const placed = m.focusRouteCamera({
        point: { lon: focus.location.lon, lat: focus.location.lat },
        current: { ...now, zoom: Math.max(now.zoom, m.ROUTE_SELECTED_ZOOM_FLOOR) },
        viewport: a.viewport,
        band: a.band(),
      });
      if (placed.visible) return { camera: placed.camera, truncated: false, limited: true, fits: true, fitState: 'full' };
      return { camera: { ...now, pitch: 0, bearing: 0 }, truncated: false, limited: true, fits: false, fitState: 'unavailable' };
    }
  }
  // An explicit "frame whole route" request always wins over a context window, even when a context
  // occurrence exists (the action is a retry/expansion, not a context refit).
  const mode = a.forceWhole || a.contextOccurrence === null ? 'whole' : 'context';
  try {
    const frame = m.fitRouteFrame(a.stops, mode, a.viewport, {
      contextOccurrence: a.contextOccurrence,
      compact: a.compact,
      forceWhole: a.forceWhole,
    });
    if (frame.camera) {
      const fitState: RouteFitState = frame.camera.fits
        ? 'full'
        : Math.abs(frame.camera.zoom - m.ROUTE_FIT_MIN_ZOOM) < 1e-6
          ? 'partial'
          : 'unavailable';
      return { camera: frame.camera, truncated: frame.selection.truncated, limited: false, fits: frame.camera.fits, fitState };
    }
  } catch (e) {
    warn('[tpbus] route camera fit skipped:', e);
  }
  // On a fit failure, keep the current top-down camera and leave the sheet usable.
  return { camera: flat(), truncated: false, limited: false, fits: false, fitState: 'unavailable' };
}
