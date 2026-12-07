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
}
/** The geometry before any screen configures one (the controller's old field defaults). */
export const INITIAL_SHEET: Readonly<SheetGeometry> = Object.freeze({ sheetPx: 400, peekPx: 145, fullPx: 800, topPx: 70, padRight: 0 });
