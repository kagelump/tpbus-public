/** Drawer progress: -1 = full, 0 = main, 1 = peek. */
export type DrawerStop = -1 | 0 | 1;
export interface DrawerSizes {
  peek: number;
  main: number;
  full: number;
}
export function drawerHeight(p: number, s: DrawerSizes): number {
  return p < 0 ? s.main + Math.min(1, -p) * (s.full - s.main) : s.main - Math.min(1, p) * (s.main - s.peek);
}
export function drawerProgress(height: number, s: DrawerSizes): number {
  return height >= s.main
    ? -Math.min(1, (height - s.main) / Math.max(1, s.full - s.main))
    : Math.min(1, (s.main - height) / Math.max(1, s.main - s.peek));
}
/** Extra height (px, half-pixel steps) the handle needs so content clears the top safe area: how far the sheet's top edge (`viewportH - sheetH`) has risen into it. */
export function handleExtraPx(safeTopPx: number, viewportH: number, sheetH: number): number {
  return Math.round(Math.min(safeTopPx, Math.max(0, safeTopPx - (viewportH - sheetH))) * 2) / 2;
}
/** A fast flick advances at most one state from the current position. */
export function drawerTarget(p: number, velocity: number): DrawerStop {
  if (velocity > 500) return p >= 0 ? 1 : p > -1 ? 0 : -1;
  if (velocity < -500) return p <= 0 ? -1 : p < 1 ? 0 : 1;
  return p < -0.5 ? -1 : p > 0.5 ? 1 : 0;
}

/** The sheet geometry the controller frames with (CSS px): the drawer's three heights, the band under the top bar and a right-hand pad. */
export interface SheetGeometry {
  topPx: number;
  padRight: number;
  fullPx: number;
  sheetPx: number;
  peekPx: number;
  /**
   * Set when the sheet at full still leaves map showing (the route geometry, which the route, plan, place search and trip sheets use:
   * a band above it in portrait, a column beside it in short landscape). Unset: a full sheet covers the whole map (the stop sheet).
   */
  fullLeavesMap?: true;
}
/** The geometry before any screen configures one (the controller's old field defaults). */
export const INITIAL_SHEET: Readonly<SheetGeometry> = Object.freeze({ sheetPx: 400, peekPx: 145, fullPx: 800, topPx: 70, padRight: 0 });

/**
 * The zero-state sheet's stops: core/drawer's three, plus 2, put away below peek (#465) so the map is unobstructed; the Nearby FAB brings
 * it back. Its progress carries on past peek: 1 peek, 2 put away (0 px). Only the home sheet has it: the stop and route sheets keep
 * `DrawerStop`, so their progress never passes 1.
 */
export type HomeStop = DrawerStop | 2;
export const HOME_AWAY: HomeStop = 2;
/** `drawerHeight`, carried on below peek down to nothing at 2. */
export function homeDrawerHeight(p: number, s: DrawerSizes): number {
  return p > 1 ? s.peek * Math.max(0, 2 - p) : drawerHeight(p, s);
}
/** `drawerProgress`, carried on below peek. */
export function homeDrawerProgress(height: number, s: DrawerSizes): number {
  return height < s.peek ? 2 - Math.max(0, height) / Math.max(1, s.peek) : drawerProgress(height, s);
}
/**
 * Where a released drag of the home sheet settles. Above peek it is `drawerTarget`. Below it, the sheet is put away only when it was
 * dragged most of the way out (more than half its peek height), or flicked down once clearly below peek (a quarter of it), so a flick from
 * mid that overshoots peek a little still lands at peek. A flick up from below peek comes back to peek.
 */
export function homeDrawerTarget(p: number, velocity: number): HomeStop {
  if (p <= 1) return drawerTarget(Math.max(-1, p), velocity);
  if (velocity < -500) return 1;
  if (velocity > 500 && p > 1.25) return 2;
  return p > 1.5 ? 2 : 1;
}
