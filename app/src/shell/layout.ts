// shell/layout: the one place the sheets' geometry is computed (docs/architecture/app-shell.md#layout-model). Phase 1 step 1.7a: the
// stop and route sheet sizes, the top padding under the search bar and the route map's padding, as pure functions of the viewport and
// a few measurements, and `configureSheet`, which a screen calls when it mounts instead of writing `ctl.topPx` and its siblings.
//
// Since 1.7b it holds them in `state`, one store: the SceneController reads and writes its geometry through `sheetCell` (its `closeTo`
// sets the handle peek there too), and the page reads the sheet sizes here, never from the controller. Nothing subscribes yet: readers
// pull with `state.get()` where they read before, and the sheet's height stays derived from the controller's position on read.
//
// Since 1.7c it also gives the free map's visible band (`homeBand`: the top bar and the zero-state sheet's visible height), which the
// pan handler hands to core's `visibleCentre`; the camera stays out of this module. Since 3.5a it gives the framing insets: `framing`
// (core/framing, pure, re-exported here) for each mode, from the stored sheet geometry and the route band (`routeBand`), which the
// controller frames each scene with; the free map's top padding is the stored sheet's top (`configureSheet('free')`), as core's
// `framing({ kind: 'map' })` reads it. Not here yet (recorded in the migration plan): the exclusion rects. The DOM is measured by bootstrap.ts, through
// `LayoutEnv`: this module reads nothing itself.

import { INITIAL_SHEET, type SheetGeometry } from '../core/drawer';
import type { RouteBand } from '../core/framing';
import { HANDLE_PX } from '../core/scene';
import { store, type ReadStore } from '../core/store';

export { INITIAL_SHEET, type SheetGeometry };
export { framing, mapFraming, type FramingGeometry, type FramingInsets, type FramingMode, type RouteBand } from '../core/framing';

/** The viewport in CSS px. */
export interface Viewport {
  w: number;
  h: number;
}

/** What bootstrap.ts measures for the layout. Each formula reads only what it needs: some run per frame (no layout reads while animating). */
export interface LayoutEnv {
  viewport(): Viewport;
  /** The top safe-area inset plus the journey bar at the top and at the bottom (a padding probe: env() cannot be read from JS). */
  safeTopPx(): number;
  /** The search bar's resting bottom edge: layout offsets (the bar slides away by transform, which they ignore). */
  searchBarBottomPx(): number;
  /** The journey bar's height when it sits at the bottom: the sheets stand on it. */
  journeyBottomPx(): number;
  /** The stop tabs' bottom padding (the bottom safe area plus 8). */
  tabsPaddingBottomPx(): number;
  /** The zero-state (home) sheet's visible height, rounded; 0 while it is hidden. */
  homeSheetPx(): number;
}

/** The free map's visible band, as core's `visibleCentre` takes it: the search bar's top padding above, the home sheet below. */
export interface HomeBand {
  topPx: number;
  sheetPx: number;
}

/** The band from its two measurements (pure): the top bar from the search bar's resting bottom, the home sheet as measured. */
export const homeBand = (searchBarBottom: number, homeSheet: number): HomeBand => ({
  topPx: topBarPx(searchBarBottom),
  sheetPx: homeSheet,
});

/**
 * Which sheet a screen configures. `free` (the map and search) sets the top padding and the full height only: the sheet and peek heights
 * stay as the last sheet (or the controller's own `closeTo`) left them, which the FABs and the search bar's slide read.
 */
export type SheetKind = 'stop' | 'route' | 'free';
/**
 * The sheet geometry a resize or rotation sets for the mounted screen: the route's for the route and the planner (its plan, place search
 * and trip sheets open in the route geometry; the stop geometry made their full sheet cover the map, hidden outright on iOS), else the
 * stop sheet's.
 */
export const resizeSheetKind = (mounted: string | null): 'route' | 'stop' => (mounted === 'route' || mounted === 'plan' ? 'route' : 'stop');

// ---- the formulas (pure)

/** The bottom safe area from the tabs' padding. */
export const safeBottomPx = (tabsPaddingBottom: number) => Math.max(0, tabsPaddingBottom - 8);
/** Bottom of the search bar's resting position + 12, rounded up. */
export const topBarPx = (searchBarBottom: number) => Math.ceil(searchBarBottom + 12);

export const stopSheetPx = (vp: Viewport) => Math.round(vp.h * 0.6);
/** The sliding search bar leaves the stop sheet at full detent: it covers the whole viewport above the journey bar. */
export const stopFullPx = (vp: Viewport, journeyBottom: number) => Math.max(1, vp.h - journeyBottom);
export const stopPeekPx = (vp: Viewport, tabsPaddingBottom: number) => Math.min(stopSheetPx(vp) - 1, 148 + safeBottomPx(tabsPaddingBottom));

/** Short landscape: the route sheet becomes a right-hand column. */
export const routeSideLandscape = (vp: Viewport) => vp.h <= 420 && vp.w >= 480;
export const routeSideSheetLeft = (vp: Viewport) => Math.round(vp.w * 0.38);
export function routeSheetPx(vp: Viewport): number {
  if (vp.h <= 420) return Math.round(vp.h * (vp.w >= 480 ? 0.72 : 0.497));
  // The route list needs the map more than the stop card does: half is ~50% on every portrait size.
  return Math.round(vp.h * 0.5);
}
export function routePeekPx(vp: Viewport, tabsPaddingBottom: number): number {
  const safeBottom = safeBottomPx(tabsPaddingBottom);
  const compactPeek = vp.h <= 420 && vp.w < 480 ? 150 + safeBottom : 148 + safeBottom;
  return Math.min(routeSheetPx(vp) - 1, Math.max(112, compactPeek));
}
/** The map's route controls sit below the search bar, including the safe area. */
export const routeControlsTopPx = (safeTop: number, searchBarBottom: number) => Math.max(64 + safeTop, searchBarBottom + 6);
/** The band the route map reserves for its controls and the live sheet. */
export const routeMapPadding = (controlsTop: number) => ({ top: controlsTop + 48, left: 24, right: 24, bottomExtra: 24 });
/**
 * The route map's band as the controller frames it: the controls' padding, and in short landscape the side sheet's column on the right
 * (24 px inside the usable map column's edge too) over the handle; else the live sheet below, plus `bottomExtra`.
 */
export function routeBand(vp: Viewport, controlsTop: number): RouteBand {
  const used = routeMapPadding(controlsTop);
  if (routeSideLandscape(vp))
    return {
      top: used.top,
      left: used.left,
      right: vp.w - routeSideSheetLeft(vp) + used.right,
      bottomBase: HANDLE_PX,
      column: { width: routeSideSheetLeft(vp), right: used.right },
    };
  return { top: used.top, left: used.left, right: used.right, bottomExtra: used.bottomExtra };
}
export function routeFullPx(vp: Viewport, journeyBottom: number, topBar: number, controlsTop: number): number {
  // Leave map controls above the full sheet in portrait. The short-landscape map has its own column.
  const topGap = routeSideLandscape(vp) ? 64 : Math.max(topBar + (vp.w < 260 && vp.h <= 420 ? 40 : 52), controlsTop + 48);
  return Math.max(routeSheetPx(vp) + 1, vp.h - journeyBottom - topGap);
}

/** The geometry of one sheet, from one set of measurements. `topBar` is the stop and free screens' top padding. */
export function sheetGeometry(
  kind: SheetKind,
  m: { vp: Viewport; safeTop: number; searchBarBottom: number; journeyBottom: number; tabsPaddingBottom: number; topBar?: number },
): SheetGeometry {
  const topBar = m.topBar ?? topBarPx(m.searchBarBottom);
  if (kind === 'route') {
    const controlsTop = routeControlsTopPx(m.safeTop, m.searchBarBottom);
    return {
      topPx: routeMapPadding(controlsTop).top,
      padRight: 0,
      fullPx: routeFullPx(m.vp, m.journeyBottom, topBarPx(m.searchBarBottom), controlsTop),
      sheetPx: routeSheetPx(m.vp),
      peekPx: routePeekPx(m.vp, m.tabsPaddingBottom),
      fullLeavesMap: true,
    };
  }
  return {
    topPx: topBar,
    padRight: 0,
    fullPx: stopFullPx(m.vp, m.journeyBottom),
    sheetPx: stopSheetPx(m.vp),
    peekPx: stopPeekPx(m.vp, m.tabsPaddingBottom),
  };
}

// ---- the model

/** The layout as the page reads it. */
export interface LayoutState {
  /** The top safe area and journey bar as last measured (the per-frame handle growth reads it). */
  safeTopPx: number;
  /** How far the search bar slides away, as last measured (the per-frame slide must not read layout). */
  barTravelPx: number;
  /** The sheet geometry the controller frames with. */
  sheet: Readonly<SheetGeometry>;
}

export class Layout {
  private readonly s;
  readonly state: ReadStore<LayoutState>;
  /** The controller's geometry, by shape (ui/controller's `SheetGeometryCell`): one copy for the controller and the page. */
  readonly sheetCell: { get(): Readonly<SheetGeometry>; set(next: SheetGeometry): void };
  private lastHandleExtra = -1;

  constructor(private readonly env: LayoutEnv) {
    this.s = store<LayoutState>({ safeTopPx: 0, barTravelPx: 80, sheet: { ...INITIAL_SHEET } });
    this.state = { get: this.s.get, subscribe: this.s.subscribe };
    this.sheetCell = { get: () => this.s.get().sheet, set: sheet => this.s.set({ ...this.s.get(), sheet }) };
  }

  get safeTopPx(): number {
    return this.s.get().safeTopPx;
  }
  get barTravelPx(): number {
    return this.s.get().barTravelPx;
  }
  /** The sheet geometry now (what the controller frames with). */
  get sheet(): Readonly<SheetGeometry> {
    return this.s.get().sheet;
  }
  /** The drawer's three heights, as `drawerHeight` takes them. */
  sizes(): { peek: number; main: number; full: number } {
    const g = this.sheet;
    return { peek: g.peekPx, main: g.sheetPx, full: g.fullPx };
  }

  /** A resize or rotation: measure the safe top and the bar's travel again. */
  measure(): void {
    this.s.set({ ...this.s.get(), safeTopPx: this.env.safeTopPx(), barTravelPx: this.topBarPx() + 4 });
  }

  /**
   * The handle's growth into the top safe area for a sheet `sheetH` tall, when it changed since the last call (else null): the caller
   * writes it to the `--handle-extra` CSS variable only then.
   */
  handleExtraChange(sheetH: number, extraFor: (safeTop: number, viewportH: number, sheetH: number) => number): number | null {
    const extra = extraFor(this.safeTopPx, this.env.viewport().h, sheetH);
    if (extra === this.lastHandleExtra) return null;
    this.lastHandleExtra = extra;
    return extra;
  }

  /**
   * Configure the controller for `kind`'s sheet and return what was written. `topBar`: the top padding the screen already measured.
   * Reads only the measurements it writes from (a stop opens on a tap: no layout read the old inline code did not do).
   */
  configureSheet(
    kind: SheetKind,
    topBar?: number,
  ): Readonly<Partial<SheetGeometry> & Pick<SheetGeometry, 'topPx' | 'padRight' | 'fullPx'>> {
    const env = this.env,
      vp = env.viewport();
    if (kind === 'route') {
      const g = sheetGeometry('route', {
        vp,
        safeTop: this.safeTopPx,
        searchBarBottom: env.searchBarBottomPx(),
        journeyBottom: env.journeyBottomPx(),
        tabsPaddingBottom: env.tabsPaddingBottomPx(),
      });
      this.sheetCell.set(g);
      return g;
    }
    const top = { topPx: topBar ?? topBarPx(env.searchBarBottomPx()), padRight: 0, fullPx: stopFullPx(vp, env.journeyBottomPx()) };
    if (kind === 'free') {
      const { fullLeavesMap: _, ...kept } = this.sheet; // the full height is the stop's again: it covers the map
      this.sheetCell.set({ ...kept, ...top });
      return top;
    }
    const g = { ...top, sheetPx: stopSheetPx(vp), peekPx: stopPeekPx(vp, env.tabsPaddingBottomPx()) };
    this.sheetCell.set(g);
    return g;
  }

  /**
   * The band of the map the person sees on the free map, between the search bar and the zero-state sheet. Read when the map comes to
   * rest after a pan of the person's own (derived on read, like the sheet's height: the home sheet moves per frame and a published
   * copy would be stale inside a move).
   */
  homeBand(): HomeBand {
    return homeBand(this.env.searchBarBottomPx(), this.env.homeSheetPx());
  }

  // One formula each, reading only its own measurements (callers include per-gesture and fit paths).
  journeyBottomPx(): number {
    return this.env.journeyBottomPx();
  }
  topBarPx(): number {
    return topBarPx(this.env.searchBarBottomPx());
  }
  stopSheetPx(): number {
    return stopSheetPx(this.env.viewport());
  }
  stopFullPx(): number {
    return stopFullPx(this.env.viewport(), this.env.journeyBottomPx());
  }
  stopPeekPx(): number {
    return stopPeekPx(this.env.viewport(), this.env.tabsPaddingBottomPx());
  }
  routeSideLandscape(): boolean {
    return routeSideLandscape(this.env.viewport());
  }
  routeSideSheetLeft(): number {
    return routeSideSheetLeft(this.env.viewport());
  }
  routeSheetPx(): number {
    return routeSheetPx(this.env.viewport());
  }
  routePeekPx(): number {
    return routePeekPx(this.env.viewport(), this.env.tabsPaddingBottomPx());
  }
  routeControlsTopPx(): number {
    return routeControlsTopPx(this.safeTopPx, this.env.searchBarBottomPx());
  }
  routeMapPadding(): { top: number; left: number; right: number; bottomExtra: number } {
    return routeMapPadding(this.routeControlsTopPx());
  }
  /** The route screen's band, measured now (the controller stores it when the route screen lays out). */
  routeBand(): RouteBand {
    return routeBand(this.env.viewport(), this.routeControlsTopPx());
  }
  routeFullPx(): number {
    const bottom = this.env.searchBarBottomPx();
    return routeFullPx(this.env.viewport(), this.env.journeyBottomPx(), topBarPx(bottom), routeControlsTopPx(this.safeTopPx, bottom));
  }
}
