import { describe, expect, it, vi } from 'vitest';
import * as routeMapCore from '../src/core/route-map';
import type { RouteMapStop } from '../src/core/route-map';
import type { CameraSnapshot, Detent } from '../src/core/navigation';
import {
  planRouteCamera,
  progressOf,
  routeFitViewport,
  routeFocusBand,
  type RouteLayout,
  type RouteMapFns,
} from '../src/features/route/model';
import { HANDLE_PX } from '../src/core/scene';
import { drawerHeight } from '../src/core/drawer';
import {
  routeBand,
  routeMapPadding,
  routePeekPx,
  routeSheetPx,
  routeFullPx,
  routeSideLandscape,
  routeSideSheetLeft,
  type Viewport,
} from '../src/shell/layout';

const layout: RouteLayout = {
  width: 390,
  height: 844,
  band: { top: 100, left: 12, right: 14, bottomExtra: 8 },
  sideLeft: 0,
  sizes: { peek: 120, main: 400, full: 760 },
  journeyBottom: 0,
};
// The side sheet from x = 470: the band's right inset is the sheet's width (844 - 470) plus the column's own 14.
const side: RouteLayout = {
  ...layout,
  width: 844,
  height: 390,
  band: { top: 100, left: 12, right: 844 - 470 + 14, bottomBase: 34 },
  sideLeft: 470,
  journeyBottom: 30,
};

describe('route layout', () => {
  it.each<[Detent, -1 | 0 | 1, number]>([
    ['peek', 1, 120],
    ['half', 0, 400],
    ['full', -1, 760],
  ])('%s: progress %d, the sheet band at the bottom', (detent, p, sheet) => {
    expect(progressOf(detent)).toBe(p);
    expect(routeFitViewport(detent, layout)).toEqual({
      width: 390,
      height: 844,
      padding: { top: 100, bottom: sheet + 8, left: 12, right: 14 },
    });
  });

  it('the side sheet: the map column left of it, the handle below, whatever the detent', () => {
    for (const d of ['peek', 'half', 'full'] as const)
      expect(routeFitViewport(d, side)).toEqual({ width: 470, height: 390, padding: { top: 100, bottom: 34, left: 12, right: 14 } });
  });

  it('derives from routeBand exactly what the old padding, side, side-left and handle inputs gave (step 3.5c)', () => {
    // The fit viewport before 3.5c, from routeMapPadding, routeSideLandscape, routeSideSheetLeft and HANDLE_PX.
    const legacy = (detent: Detent, vp: Viewport, controls: number, sizes: RouteLayout['sizes']) => {
      const base = routeMapPadding(controls);
      if (routeSideLandscape(vp))
        return {
          width: routeSideSheetLeft(vp),
          height: vp.h,
          padding: { top: base.top, bottom: HANDLE_PX, left: base.left, right: base.right },
        };
      return {
        width: vp.w,
        height: vp.h,
        padding: { top: base.top, bottom: drawerHeight(progressOf(detent), sizes) + base.bottomExtra, left: base.left, right: base.right },
      };
    };
    const viewports: Viewport[] = [
      { w: 390, h: 844 },
      { w: 360, h: 640 },
      { w: 430, h: 932 },
      { w: 844, h: 390 },
      { w: 667, h: 375 },
      { w: 932, h: 430 },
      { w: 400, h: 400 },
      { w: 1280, h: 800 },
    ];
    let rows = 0;
    for (const vp of viewports)
      for (const controls of [64, 111, 150]) {
        const sizes = { peek: routePeekPx(vp, 20), main: routeSheetPx(vp), full: routeFullPx(vp, 0, 100, controls) };
        const l: RouteLayout = {
          width: vp.w,
          height: vp.h,
          band: routeBand(vp, controls),
          sideLeft: routeSideSheetLeft(vp),
          sizes,
          journeyBottom: 0,
        };
        for (const d of ['peek', 'half', 'full'] as const) {
          expect(routeFitViewport(d, l), `${vp.w}x${vp.h} ${controls} ${d}`).toEqual(legacy(d, vp, controls, sizes));
          rows++;
        }
      }
    expect(rows).toBe(viewports.length * 3 * 3);
  });

  it('the focus band sits above the sheet (and the journey bar), with the pill and marker space', () => {
    expect(routeFocusBand('half', { ...layout, journeyBottom: 50 }, routeMapCore, 61)).toEqual({
      top: 100,
      bottom: 844 - 50 - 400 - 4,
      left: 12,
      right: 390 - 14,
      above: routeMapCore.ROUTE_FOCUS_PILL_SPACE_PX,
      below: routeMapCore.ROUTE_FOCUS_MARKER_SPACE_PX,
      pillHalfWidth: 61,
    });
    expect(routeFocusBand('half', side, routeMapCore, undefined)).toMatchObject({
      bottom: 390 - 30 - 4,
      right: 470 - 14,
      pillHalfWidth: undefined,
    });
  });
});

describe('planRouteCamera', () => {
  const live: CameraSnapshot = { center: [121.5, 25.03], zoom: 13, pitch: 45, bearing: 20 };
  const stop = (occurrence: number, lon: number): RouteMapStop =>
    ({ occurrence, stopId: `s${occurrence}`, locationId: `l${occurrence}`, location: { lon, lat: 25.03 } }) as never;
  const stops = [stop(0, 121.5), stop(1, 121.51), stop(2, 121.52)];
  const base = (o: Partial<Parameters<typeof planRouteCamera>[0]> = {}) => ({
    stops,
    viewport: routeFitViewport('half', layout),
    band: vi.fn(() => routeFocusBand('half', layout, routeMapCore, undefined)),
    current: vi.fn(() => live),
    contextOccurrence: null,
    selectedOccurrence: null,
    forceWhole: false,
    compact: false,
    ...o,
  });
  const fake = (o: Partial<RouteMapFns> = {}): RouteMapFns => ({ ...routeMapCore, ...o });
  const flat = { ...live, pitch: 0, bearing: 0 };

  it('fewer than two stops: the live camera, flat, unavailable', () => {
    const a = base({ stops: [stops[0]!] });
    expect(planRouteCamera(a, routeMapCore)).toEqual({
      camera: flat,
      truncated: false,
      limited: false,
      fits: false,
      fitState: 'unavailable',
    });
  });

  it.each<[string, { fits: boolean; zoom: number }, string]>([
    ['fits', { fits: true, zoom: 14 }, 'full'],
    ['at the minimum zoom', { fits: false, zoom: routeMapCore.ROUTE_FIT_MIN_ZOOM }, 'partial'],
    ['neither', { fits: false, zoom: 12 }, 'unavailable'],
  ])('a fitted frame that %s is %s', (_, cam, fitState) => {
    const camera = { center: [121.51, 25.03] as [number, number], pitch: 0, bearing: 0, ...cam };
    const fitRouteFrame = vi.fn(() => ({ camera, selection: { truncated: true } }) as never);
    const a = base();
    expect(planRouteCamera(a, fake({ fitRouteFrame }))).toEqual({ camera, truncated: true, limited: false, fits: cam.fits, fitState });
    expect(a.current).not.toHaveBeenCalled(); // the live camera is read only on the paths that need it
    expect(a.band).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<Parameters<typeof planRouteCamera>[0]>, string]>([
    ['no context', {}, 'whole'],
    ['a context', { contextOccurrence: 1 }, 'context'],
    ['a context, forced whole', { contextOccurrence: 1, forceWhole: true }, 'whole'],
  ])('%s frames %s', (_, o, mode) => {
    const fitRouteFrame = vi.fn(() => ({ camera: null, selection: { truncated: false } }) as never);
    const a = base({ ...o, compact: true });
    planRouteCamera(a, fake({ fitRouteFrame }));
    expect(fitRouteFrame).toHaveBeenCalledWith(stops, mode, a.viewport, {
      contextOccurrence: a.contextOccurrence,
      compact: true,
      forceWhole: a.forceWhole,
    });
  });

  it('a fit that throws warns and keeps the live camera, flat', () => {
    const warn = vi.fn();
    const boom = new Error('boom');
    const plan = planRouteCamera(
      base(),
      fake({
        fitRouteFrame: () => {
          throw boom;
        },
      }),
      warn,
    );
    expect(plan).toEqual({ camera: flat, truncated: false, limited: false, fits: false, fitState: 'unavailable' });
    expect(warn).toHaveBeenCalledWith('[tpbus] route camera fit skipped:', boom);
  });

  it('a band too small: the focus stop placed at least at the selected zoom, or the live camera flat', () => {
    const tiny = { width: 390, height: 844, padding: { top: 100, bottom: 700, left: 12, right: 14 } };
    const placed = { center: [121.51, 25.03] as [number, number], zoom: 16, pitch: 0, bearing: 0 };
    const focusRouteCamera = vi.fn(() => ({ camera: placed, visible: true }));
    const a = base({ viewport: tiny, selectedOccurrence: 1 });
    expect(planRouteCamera(a, fake({ focusRouteCamera }))).toEqual({
      camera: placed,
      truncated: false,
      limited: true,
      fits: true,
      fitState: 'full',
    });
    expect(focusRouteCamera).toHaveBeenCalledWith({
      point: { lon: 121.51, lat: 25.03 },
      current: { ...live, zoom: routeMapCore.ROUTE_SELECTED_ZOOM_FLOOR },
      viewport: tiny,
      band: a.band(),
    });
    const hidden = planRouteCamera(
      base({ viewport: tiny, selectedOccurrence: 1 }),
      fake({ focusRouteCamera: () => ({ camera: placed, visible: false }) }),
    );
    expect(hidden).toEqual({ camera: flat, truncated: false, limited: true, fits: false, fitState: 'unavailable' });
  });

  it('a band too small with no focus stop falls through to the fit', () => {
    const tiny = { width: 390, height: 844, padding: { top: 100, bottom: 700, left: 12, right: 14 } };
    const fitRouteFrame = vi.fn(() => ({ camera: null, selection: { truncated: false } }) as never);
    planRouteCamera(base({ viewport: tiny }), fake({ fitRouteFrame, limitedBandFocusStop: () => null }));
    expect(fitRouteFrame).toHaveBeenCalledOnce();
  });

  it('agrees with the real route-map fit on a plain route', () => {
    const plan = planRouteCamera(base(), routeMapCore);
    const frame = routeMapCore.fitRouteFrame(stops, 'whole', routeFitViewport('half', layout), {
      contextOccurrence: null,
      compact: false,
      forceWhole: false,
    });
    expect(plan.camera).toEqual(frame.camera);
  });
});
