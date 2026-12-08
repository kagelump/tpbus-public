import { afterEach, describe, expect, it, vi } from 'vitest';
import { drawerHeight } from '../src/core/drawer';
import { HANDLE_PX, sceneAt, type SceneFrame } from '../src/core/scene';
import { geometryCell, SceneController, type SheetGeometryCell } from '../src/ui/controller';
import type { MapAdapter } from '../src/ui/map-adapter';
import {
  framing,
  homeBand,
  mapFraming,
  routeBand,
  INITIAL_SHEET,
  Layout,
  routeControlsTopPx,
  routeFullPx,
  routeMapPadding,
  routePeekPx,
  routeSheetPx,
  routeSideLandscape,
  routeSideSheetLeft,
  sheetGeometry,
  stopFullPx,
  stopPeekPx,
  stopSheetPx,
  topBarPx,
  type LayoutEnv,
  type SheetGeometry,
  type Viewport,
} from '../src/shell/layout';

// shell/layout (steps 1.7a–1.7c): the sheet geometry main.ts computed inline before, now in one place.

/** main.ts's formulas before 1.7a, verbatim but for the measurements passed in, as the reference the move must match. */
const legacy = {
  topBarPx: (bar: number) => Math.ceil(bar + 12),
  stopSheetPx: (h: number) => Math.round(h * 0.6),
  stopFullPx: (h: number, jb: number) => Math.max(1, h - jb),
  stopPeekPx: (h: number, tabsPad: number) => Math.min(legacy.stopSheetPx(h) - 1, 148 + Math.max(0, tabsPad - 8)),
  routeSideLandscape: (w: number, h: number) => h <= 420 && w >= 480,
  routeSheetPx: (w: number, h: number) => (h <= 420 ? Math.round(h * (w >= 480 ? 0.72 : 0.497)) : Math.round(h * 0.5)),
  routePeekPx: (w: number, h: number, tabsPad: number) => {
    const safeBottom = Math.max(0, tabsPad - 8);
    const compactPeek = h <= 420 && w < 480 ? 150 + safeBottom : 148 + safeBottom;
    return Math.min(legacy.routeSheetPx(w, h) - 1, Math.max(112, compactPeek));
  },
  routeControlsTopPx: (safeTop: number, bar: number) => Math.max(64 + safeTop, bar + 6),
  routeFullPx: (w: number, h: number, jb: number, bar: number, safeTop: number) => {
    const top = legacy.topBarPx(bar);
    const topGap = legacy.routeSideLandscape(w, h)
      ? 64
      : Math.max(top + (w < 260 && h <= 420 ? 40 : 52), legacy.routeControlsTopPx(safeTop, bar) + 48);
    return Math.max(legacy.routeSheetPx(w, h) + 1, h - jb - topGap);
  },
};

const VIEWPORTS: Viewport[] = [
  { w: 390, h: 780 }, // portrait phone
  { w: 375, h: 667 },
  { w: 320, h: 640 },
  { w: 844, h: 390 }, // short landscape: the route sheet is a side column
  { w: 852, h: 393 },
  { w: 420, h: 400 }, // short and narrow (compact peek)
  { w: 160, h: 320 }, // tiny (w < 260, h <= 420)
  { w: 1100, h: 760 },
];
const MEASURES = [
  { safeTop: 0, bar: 58, jb: 0, tabsPad: 8 },
  { safeTop: 47, bar: 105, jb: 0, tabsPad: 42 }, // notch and home indicator
  { safeTop: 47, bar: 105, jb: 64, tabsPad: 42 }, // the journey bar at the bottom
  { safeTop: 120, bar: 30, jb: 0, tabsPad: 0 }, // a safe top deeper than the bar (the route controls' 64 + safe-top floor)
];

describe('shell/layout formulas', () => {
  it('match main.ts before 1.7a on every viewport and measurement', () => {
    for (const vp of VIEWPORTS)
      for (const m of MEASURES) {
        const at = `${vp.w}x${vp.h} ${JSON.stringify(m)}`;
        expect(topBarPx(m.bar), at).toBe(legacy.topBarPx(m.bar));
        expect(stopSheetPx(vp), at).toBe(legacy.stopSheetPx(vp.h));
        expect(stopFullPx(vp, m.jb), at).toBe(legacy.stopFullPx(vp.h, m.jb));
        expect(stopPeekPx(vp, m.tabsPad), at).toBe(legacy.stopPeekPx(vp.h, m.tabsPad));
        expect(routeSideLandscape(vp), at).toBe(legacy.routeSideLandscape(vp.w, vp.h));
        expect(routeSideSheetLeft(vp), at).toBe(Math.round(vp.w * 0.38));
        expect(routeSheetPx(vp), at).toBe(legacy.routeSheetPx(vp.w, vp.h));
        expect(routePeekPx(vp, m.tabsPad), at).toBe(legacy.routePeekPx(vp.w, vp.h, m.tabsPad));
        const controls = routeControlsTopPx(m.safeTop, m.bar);
        expect(controls, at).toBe(legacy.routeControlsTopPx(m.safeTop, m.bar));
        expect(routeMapPadding(controls), at).toEqual({ top: controls + 48, left: 24, right: 24, bottomExtra: 24 });
        expect(routeFullPx(vp, m.jb, topBarPx(m.bar), controls), at).toBe(legacy.routeFullPx(vp.w, vp.h, m.jb, m.bar, m.safeTop));
      }
  });

  it('picks the branches it should', () => {
    expect(routeSideLandscape({ w: 844, h: 390 })).toBe(true);
    expect(routeSideLandscape({ w: 420, h: 400 })).toBe(false);
    expect(routeSheetPx({ w: 844, h: 390 })).toBe(281); // 72% in the side column
    expect(routeSheetPx({ w: 420, h: 400 })).toBe(199); // 49.7% when short and narrow
    expect(routePeekPx({ w: 420, h: 400 }, 8)).toBe(150); // the compact peek
    expect(routePeekPx({ w: 160, h: 200 }, 8)).toBe(98); // clamped under the sheet height, below the 112 floor
    expect(stopPeekPx({ w: 390, h: 200 }, 8)).toBe(119); // clamped under the stop sheet
    expect(routeFullPx({ w: 844, h: 390 }, 0, 70, 120)).toBe(326); // side column: a fixed 64 px gap
    expect(routeFullPx({ w: 160, h: 320 }, 0, 70, 70)).toBe(202); // tiny: the top bar + 40 (110) loses to the route controls + 48 (118)
    expect(routeControlsTopPx(120, 30)).toBe(184); // the safe top's floor wins over a short bar
  });

  it('sheetGeometry: route uses the route band for its top, stop and free the top bar (or the one passed in)', () => {
    const m = { vp: { w: 390, h: 780 }, safeTop: 47, searchBarBottom: 105, journeyBottom: 0, tabsPaddingBottom: 42 };
    expect(sheetGeometry('route', m)).toEqual({ topPx: 159, padRight: 0, fullPx: 611, sheetPx: 390, peekPx: 182 });
    expect(sheetGeometry('stop', m)).toEqual({ topPx: 117, padRight: 0, fullPx: 780, sheetPx: 468, peekPx: 182 });
    expect(sheetGeometry('stop', { ...m, topBar: 99 }).topPx).toBe(99);
    expect(sheetGeometry('free', m)).toEqual(sheetGeometry('stop', m));
  });
});

describe('Layout', () => {
  afterEach(() => void vi.unstubAllGlobals());
  function make(vp: Viewport = { w: 390, h: 780 }) {
    const env = {
      vp,
      safeTop: 47,
      bar: 105,
      jb: 0,
      tabsPad: 42,
      home: 0,
      reads: 0,
    };
    const e: LayoutEnv = {
      viewport: () => env.vp,
      safeTopPx: () => (env.reads++, env.safeTop),
      searchBarBottomPx: () => env.bar,
      journeyBottomPx: () => env.jb,
      tabsPaddingBottomPx: () => env.tabsPad,
      homeSheetPx: () => env.home,
    };
    return { env, layout: new Layout(e) };
  }

  it('measure caches the safe top and the bar travel; nothing is measured before it', () => {
    const { env, layout } = make();
    expect(layout.safeTopPx).toBe(0);
    expect(layout.barTravelPx).toBe(80); // the slide's default before the first layout
    layout.measure();
    expect(layout.safeTopPx).toBe(47);
    expect(layout.barTravelPx).toBe(121); // the top bar (117) + 4
    env.safeTop = 60;
    expect(layout.safeTopPx).toBe(47); // cached until the next measure
    expect(env.reads).toBe(1);
  });

  it("starts at the controller's old defaults", () => {
    const { layout } = make();
    expect(layout.sheet).toEqual(INITIAL_SHEET);
    expect(INITIAL_SHEET).toEqual({ sheetPx: 400, peekPx: 145, fullPx: 800, topPx: 70, padRight: 0 });
    expect(layout.sizes()).toEqual({ peek: 145, main: 400, full: 800 });
    expect(geometryCell().get()).toEqual(INITIAL_SHEET); // a controller made without a layout starts the same
  });

  it('configureSheet writes all five for a stop or route sheet, and only the top, right pad and full height for the free map', () => {
    const { layout } = make();
    layout.measure();
    const writes: SheetGeometry[] = [];
    layout.state.subscribe(st => writes.push(st.sheet));
    layout.configureSheet('route');
    expect(layout.sheet).toEqual({ topPx: 159, padRight: 0, fullPx: 611, sheetPx: 390, peekPx: 182 });
    expect(writes).toHaveLength(1); // one write per configure
    layout.sheetCell.set({ ...layout.sheet, peekPx: 30 }); // the controller's own closeTo writes the handle peek on the way to the map
    const g = layout.configureSheet('free');
    expect(g.topPx).toBe(117);
    expect(layout.sheet).toEqual({ topPx: 117, padRight: 0, fullPx: 780, sheetPx: 390, peekPx: 30 });
    layout.configureSheet('stop', 99);
    expect(layout.sheet).toEqual({ topPx: 99, padRight: 0, fullPx: 780, sheetPx: 468, peekPx: 182 });
    expect(layout.sizes()).toEqual({ peek: 182, main: 468, full: 780 });
  });

  it("the controller reads and writes its geometry through the layout's cell", () => {
    const { layout } = make();
    layout.measure();
    const cell: SheetGeometryCell = layout.sheetCell; // ui/controller's shape
    const adapter = { apply() {}, setInteractive() {}, setMarchPaused() {} } as unknown as MapAdapter;
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const ctl = new SceneController(adapter, cell);
    layout.configureSheet('stop', 80);
    expect([ctl.topPx, ctl.sheetPx, ctl.peekPx, ctl.fullPx]).toEqual([80, 468, 182, 780]); // the controller sees the layout's write
    ctl.padRight = 40; // the route's side column writes its right pad on the controller
    ctl.closeTo(0); // on the way to the map: the handle peek and no right pad, written into the layout
    expect(layout.sheet).toMatchObject({ peekPx: HANDLE_PX, padRight: 0, sheetPx: 468 });
    expect(ctl.sizes()).toEqual(layout.sizes());
  });

  it('handleExtraChange answers only when the growth changed', () => {
    const { layout } = make({ w: 390, h: 800 });
    layout.measure();
    const extra = (safeTop: number, h: number, sheetH: number) => Math.max(0, Math.round(safeTop - (h - sheetH)));
    expect(layout.handleExtraChange(400, extra)).toBe(0);
    expect(layout.handleExtraChange(500, extra)).toBeNull(); // still 0
    expect(layout.handleExtraChange(780, extra)).toBe(27);
    expect(layout.handleExtraChange(780, extra)).toBeNull();
  });

  it('configureSheet reads only the measurements it writes from', () => {
    const read: string[] = [];
    const env: LayoutEnv = {
      viewport: () => ({ w: 390, h: 780 }),
      safeTopPx: () => (read.push('safeTop'), 47),
      searchBarBottomPx: () => (read.push('bar'), 105),
      journeyBottomPx: () => (read.push('jb'), 0),
      tabsPaddingBottomPx: () => (read.push('tabs'), 42),
      homeSheetPx: () => (read.push('home'), 0),
    };
    const layout = new Layout(env);
    const take = (f: () => unknown) => ((read.length = 0), f(), [...read].sort());
    expect(take(() => layout.configureSheet('stop', 99))).toEqual(['jb', 'tabs']); // the stop's own top bar: no layout read for it
    expect(take(() => layout.configureSheet('free'))).toEqual(['bar', 'jb']); // no sheet or peek, so no tabs
    expect(take(() => layout.configureSheet('route'))).toEqual(['bar', 'jb', 'tabs']); // the safe top is the cached one
  });

  it('the route band follows the cached safe top, the rest live measurements', () => {
    const { env, layout } = make({ w: 844, h: 390 });
    layout.measure();
    env.bar = 20; // a short bar: the safe-top floor decides
    expect(layout.routeControlsTopPx()).toBe(111);
    expect(layout.routeMapPadding().top).toBe(159);
    expect(layout.routeSideLandscape()).toBe(true);
    expect(layout.routeSideSheetLeft()).toBe(321);
    expect(layout.routeFullPx()).toBe(326);
    env.jb = 64;
    expect(layout.journeyBottomPx()).toBe(64);
    expect(layout.stopFullPx()).toBe(326);
  });

  it('homeBand is the top bar and the home sheet, measured live: hidden is 0, and no sheet geometry is read', () => {
    const { env, layout } = make();
    expect(layout.homeBand()).toEqual({ topPx: legacy.topBarPx(105), sheetPx: 0 }); // the home sheet hidden: the band is the top bar
    env.home = 212; // the home sheet at peek
    env.bar = 120.4;
    expect(layout.homeBand()).toEqual({ topPx: 133, sheetPx: 212 });
    expect(homeBand(120.4, 212)).toEqual(layout.homeBand());
    expect(env.reads).toBe(0); // the safe top is not part of it
  });

  it('homeBand reads the bar before the home sheet, as the pan handler did', () => {
    const read: string[] = [];
    const layout = new Layout({
      viewport: () => ({ w: 390, h: 780 }),
      safeTopPx: () => (read.push('safeTop'), 47),
      searchBarBottomPx: () => (read.push('bar'), 105),
      journeyBottomPx: () => (read.push('jb'), 0),
      tabsPaddingBottomPx: () => (read.push('tabs'), 42),
      homeSheetPx: () => (read.push('home'), 300),
    });
    layout.homeBand();
    expect(read).toEqual(['bar', 'home']);
  });
});

// ---- framing insets (step 3.5a): one function for every mode, equal to the code paths that computed them before.

/** The insets as they were computed before 3.5a, verbatim but for the measurements passed in. */
const legacyFraming = {
  /** MapAdapter.setTopPadding. */
  map: (top: number) => ({ top, bottom: HANDLE_PX, left: 0, right: 0 }),
  /** The controller's stop frame: sceneAt's paddings. */
  stop: (p: number, g: SheetGeometry) => {
    const f = sceneAt(p, g.sheetPx, [121.5, 25.03], null, g.topPx, g.peekPx, g.padRight);
    return { top: f.paddingTop, bottom: f.paddingBottom, left: f.paddingLeft, right: f.paddingRight };
  },
  /** main.ts's applyRouteMapPadding (innerWidth is the viewport's width). */
  routePad: (vp: Viewport, controlsTop: number) => {
    const used = routeMapPadding(controlsTop);
    if (legacy.routeSideLandscape(vp.w, vp.h))
      return { top: used.top, left: used.left, right: vp.w - Math.round(vp.w * 0.38) + used.right, bottomBase: HANDLE_PX };
    return { top: used.top, left: used.left, right: used.right, bottomExtra: used.bottomExtra };
  },
  /** The controller's route frame, with the ride's band top when following. */
  route: (
    p: number,
    g: SheetGeometry,
    pad: { top: number; left: number; right: number; bottomExtra?: number; bottomBase?: number | null },
    ride: { top: (bottom: number) => number } | null,
  ) => {
    const bottom = pad.bottomBase ?? drawerHeight(p, { peek: g.peekPx, main: g.sheetPx, full: g.fullPx }) + (pad.bottomExtra ?? 0);
    return { top: ride ? ride.top(bottom) : pad.top, bottom, left: pad.left, right: pad.right };
  },
};
const DETENTS = [-1, -0.6, -0.3, 0, 0.4, 1];

describe('framing (step 3.5a)', () => {
  it('equals the old code paths for every mode, detent, viewport (portrait and landscape) and measurement', () => {
    let rows = 0;
    for (const vp of VIEWPORTS)
      for (const m of MEASURES) {
        const meas = { vp, safeTop: m.safeTop, searchBarBottom: m.bar, journeyBottom: m.jb, tabsPaddingBottom: m.tabsPad };
        const stop = sheetGeometry('stop', meas),
          routeSheet = sheetGeometry('route', meas),
          controls = routeControlsTopPx(m.safeTop, m.bar);
        const band = routeBand(vp, controls);
        expect(band, `${vp.w}x${vp.h}`).toEqual(legacyFraming.routePad(vp, controls));
        const top = topBarPx(m.bar);
        expect(framing({ kind: 'map' }, { sheet: { ...stop, topPx: top }, route: null })).toEqual(legacyFraming.map(top));
        expect(mapFraming(top)).toEqual(legacyFraming.map(top));
        for (const p of DETENTS) {
          const at = `${vp.w}x${vp.h} ${JSON.stringify(m)} p=${p}`;
          expect(framing({ kind: 'stop', detent: p }, { sheet: stop, route: null }), at).toEqual(legacyFraming.stop(p, stop));
          const padded = { ...stop, padRight: 40 }; // a right pad: the handle below (no screen sets one today)
          expect(framing({ kind: 'stop', detent: p }, { sheet: padded, route: null }), at).toEqual(legacyFraming.stop(p, padded));
          expect(framing({ kind: 'route', detent: p }, { sheet: routeSheet, route: band }), at).toEqual(
            legacyFraming.route(p, routeSheet, band, null),
          );
          const rideTop = 200 + p * 10;
          expect(framing({ kind: 'ride', detent: p, rideTop }, { sheet: routeSheet, route: band }), at).toEqual(
            legacyFraming.route(p, routeSheet, band, { top: () => rideTop }),
          );
          rows += 4;
        }
      }
    expect(rows).toBe(VIEWPORTS.length * MEASURES.length * DETENTS.length * 4);
  });

  it('frames the side sheet over the handle and the portrait sheet above the live drawer', () => {
    const side = routeBand({ w: 844, h: 390 }, 111);
    expect(side).toEqual({ top: 159, left: 24, right: 844 - 321 + 24, bottomBase: HANDLE_PX });
    const sheet = { topPx: 159, padRight: 0, fullPx: 611, sheetPx: 390, peekPx: 182 };
    expect(framing({ kind: 'route', detent: 0 }, { sheet, route: side }).bottom).toBe(HANDLE_PX); // any detent
    const portrait = routeBand({ w: 390, h: 780 }, 111);
    expect(framing({ kind: 'route', detent: 0 }, { sheet, route: portrait }).bottom).toBe(390 + 24);
    expect(framing({ kind: 'route', detent: 1 }, { sheet, route: portrait }).bottom).toBe(182 + 24);
    expect(framing({ kind: 'route', detent: -1 }, { sheet, route: portrait }).bottom).toBe(611 + 24);
    expect(framing({ kind: 'stop', detent: -1 }, { sheet, route: null }).bottom).toBe(390); // a full stop sheet frames as main
  });

  it('Layout.framing measures the free map top and the route band now', () => {
    const env: LayoutEnv = {
      viewport: () => ({ w: 844, h: 390 }),
      safeTopPx: () => 47,
      searchBarBottomPx: () => 105,
      journeyBottomPx: () => 0,
      tabsPaddingBottomPx: () => 42,
      homeSheetPx: () => 0,
    };
    const layout = new Layout(env);
    layout.measure();
    expect(layout.framing({ kind: 'map' })).toEqual(legacyFraming.map(117)); // the top bar, before any sheet was configured
    expect(layout.routeBand()).toEqual(legacyFraming.routePad({ w: 844, h: 390 }, layout.routeControlsTopPx()));
    layout.configureSheet('route');
    expect(layout.framing({ kind: 'route', detent: 0 })).toEqual(legacyFraming.route(0, layout.sheet, layout.routeBand(), null));
    layout.configureSheet('stop', 99);
    expect(layout.framing({ kind: 'stop', detent: 0.4 })).toEqual(legacyFraming.stop(0.4, layout.sheet));
  });
});

describe('SceneController frames with framing (step 3.5a)', () => {
  afterEach(() => void vi.unstubAllGlobals());
  function controller() {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const applied: SceneFrame[] = [];
    const adapter = {
      apply: (f: SceneFrame) => void applied.push(f),
      setInteractive() {},
      setRouteMode() {},
      setMarchPaused() {},
    } as unknown as MapAdapter;
    const ctl = new SceneController(adapter);
    ctl.hasPlace = true;
    const last = () => {
      const f = applied[applied.length - 1]!;
      return { top: f.paddingTop, bottom: f.paddingBottom, left: f.paddingLeft, right: f.paddingRight };
    };
    return { ctl, applied, last };
  }
  const STOP: SheetGeometry = { topPx: 117, padRight: 0, fullPx: 780, sheetPx: 468, peekPx: 182 };
  const ROUTE: SheetGeometry = { topPx: 159, padRight: 0, fullPx: 611, sheetPx: 390, peekPx: 182 };

  it('the stop, route, ride and free-map frames carry the old insets at each detent', () => {
    for (const vp of [
      { w: 390, h: 780 },
      { w: 844, h: 390 },
    ]) {
      const { ctl, applied, last } = controller();
      Object.assign(ctl, STOP);
      for (const p of [1, 0, -1]) {
        ctl.setP(p);
        ctl.render();
        expect(last(), `stop ${p}`).toEqual(legacyFraming.stop(p, STOP));
      }
      const band = routeBand(vp, 111);
      Object.assign(ctl, ROUTE);
      ctl.setRoutePadding(band);
      for (const p of [1, 0, -1]) {
        ctl.setP(p);
        ctl.render();
        expect(last(), `route ${vp.w} ${p}`).toEqual(legacyFraming.route(p, ROUTE, band, null));
        expect(applied[applied.length - 1]!.channels).toMatchObject({ stylized: 0, markers: 0.65 });
      }
      let bandTop = 230;
      ctl.ride = { top: () => bandTop };
      for (const p of [1, 0]) {
        ctl.setP(p);
        bandTop += 5; // it eases during the entry flight: read each frame
        ctl.render();
        expect(last(), `ride ${vp.w} ${p}`).toEqual(legacyFraming.route(p, ROUTE, band, { top: () => bandTop }));
      }
      ctl.ride = null;
      ctl.setRoutePadding(null);
      Object.assign(ctl, STOP);
      ctl.showFreeMap({ center: [121.5, 25.04], zoom: 15, pitch: 0, bearing: 0 });
      expect(last()).toEqual(legacyFraming.map(STOP.topPx));
    }
  });
});
