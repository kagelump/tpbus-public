// core/framing: the framing insets, the band of the map the camera frames into, for every mode the sheet controller and the map hosts
// frame in (refactor step 3.5a). One pure function from the mode and the stored sheet geometry; shell/layout's layout model re-exports
// it and builds its inputs from its measurements, the controller frames each scene with it, and `MapAdapter`'s top padding takes the
// free map's insets from it. Pure, here in core/ because ui/ (the controller, the GL host) does not import shell/.

import { drawerHeight, type SheetGeometry } from './drawer';
import { HANDLE_PX, stopPadding } from './scene';

/** Insets in CSS px. */
export interface FramingInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * The route map's band: the top under the map controls, the side margins and how the bottom is found (`bottomBase`: a fixed bottom, the
 * side sheet's handle; else the live drawer's height plus `bottomExtra`). shell/layout's `routeBand` computes it from the viewport.
 */
export interface RouteBand {
  top: number;
  left: number;
  right: number;
  bottomExtra?: number;
  bottomBase?: number | null;
  /**
   * Short landscape: the map column left of the side sheet, in its own coordinates, as the route fits work in it (features/route's
   * `routeFitViewport`): its width (the side sheet's left edge) and its right inset. Absent with the sheet below. Framing reads the page's
   * `right` instead.
   */
  column?: { width: number; right: number };
}

/**
 * What the camera frames for. `detent` is the drawer's progress (-1 full, 0 main, 1 peek; the controller's held detent); `rideTop` the
 * follow-a-bus band's top (features/follow's `bandTop`), which replaces the route band's.
 * - `map`: the free map and search: the top bar above, the sheet's handle below.
 * - `stop`: a place's sheet, between its main height and its peek (a full sheet frames as main).
 * - `route`, `ride`: the route band, above the live drawer (or beside the side sheet).
 */
export type FramingMode =
  | { kind: 'map' }
  | { kind: 'stop'; detent: number }
  | { kind: 'route'; detent: number }
  | { kind: 'ride'; detent: number; rideTop: number };

/** The stored inputs the insets come from: the sheet geometry and, on the route screen, its band. */
export interface FramingGeometry {
  sheet: Readonly<SheetGeometry>;
  route: Readonly<RouteBand> | null;
}

/** The free map's insets under a top padding of `top`. */
export const mapFraming = (top: number): FramingInsets => ({ top, right: 0, bottom: HANDLE_PX, left: 0 });

/** The insets for `mode`. A route or ride mode without a route band frames as the stop sheet (the controller's route padding unset). */
export function framing(mode: FramingMode, g: FramingGeometry): FramingInsets {
  const s = g.sheet;
  if (mode.kind === 'map') return mapFraming(s.topPx);
  if (mode.kind === 'stop' || !g.route) {
    const f = stopPadding(mode.detent, s.sheetPx, s.peekPx, s.topPx, s.padRight);
    return { top: f.paddingTop, right: f.paddingRight, bottom: f.paddingBottom, left: f.paddingLeft };
  }
  const r = g.route;
  const bottom = r.bottomBase ?? drawerHeight(mode.detent, { peek: s.peekPx, main: s.sheetPx, full: s.fullPx }) + (r.bottomExtra ?? 0);
  return { top: mode.kind === 'ride' ? mode.rideTop : r.top, right: r.right, bottom, left: r.left };
}
