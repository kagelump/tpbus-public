// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { drawerHeight, type SheetGeometry } from '../src/core/drawer';
import { framing, mapFraming, type RouteBand } from '../src/core/framing';
import { HANDLE_PX, sceneAt, type SceneFrame } from '../src/core/scene';
import { SceneController, type SceneMapHost } from '../src/ui/controller';
import { NO_INTERACTIVITY } from './support/interactivity';
import { routeBand, routeControlsTopPx, routeMapPadding, sheetGeometry, topBarPx, type Viewport } from '../src/shell/layout';

// core/framing (step 3.5a): one function for the framing insets of every mode, equal to the code paths that computed them before.

/** The insets as they were computed before 3.5a, verbatim but for the measurements passed in. */
const legacy = {
  /** MapAdapter.setTopPadding. */
  map: (top: number) => ({ top, bottom: HANDLE_PX, left: 0, right: 0 }),
  /** The controller's stop frame: sceneAt's paddings, as sceneAt wrote them inline. */
  stop: (p: number, g: SheetGeometry) => ({
    top: g.topPx,
    bottom: g.padRight > 0 ? HANDLE_PX : g.sheetPx + (g.peekPx - g.sheetPx) * Math.min(1, Math.max(0, p)),
    left: 0,
    right: g.padRight,
  }),
  /** bootstrap.ts's applyRouteMapPadding (innerWidth is the viewport's width). */
  routePad: (vp: Viewport, controlsTop: number) => {
    const used = routeMapPadding(controlsTop);
    if (vp.h <= 420 && vp.w >= 480)
      return { top: used.top, left: used.left, right: vp.w - Math.round(vp.w * 0.38) + used.right, bottomBase: HANDLE_PX };
    return { top: used.top, left: used.left, right: used.right, bottomExtra: used.bottomExtra };
  },
  /** The controller's route frame, with the ride's band top when following. */
  route: (p: number, g: SheetGeometry, pad: RouteBand, rideTop: number | null) => {
    const bottom = pad.bottomBase ?? drawerHeight(p, { peek: g.peekPx, main: g.sheetPx, full: g.fullPx }) + (pad.bottomExtra ?? 0);
    return { top: rideTop ?? pad.top, bottom, left: pad.left, right: pad.right };
  },
};

const VIEWPORTS: Viewport[] = [
  { w: 390, h: 780 }, // portrait phone
  { w: 320, h: 640 },
  { w: 844, h: 390 }, // short landscape: the route sheet is a side column
  { w: 420, h: 400 }, // short and narrow
  { w: 160, h: 320 }, // tiny
  { w: 1100, h: 760 },
];
const MEASURES = [
  { safeTop: 0, bar: 58, jb: 0, tabsPad: 8 },
  { safeTop: 47, bar: 105, jb: 64, tabsPad: 42 }, // notch, home indicator and the journey bar
  { safeTop: 120, bar: 30, jb: 0, tabsPad: 0 }, // a safe top deeper than the bar
];
const DETENTS = [-1, -0.6, -0.3, 0, 0.4, 1];

describe('framing', () => {
  it('equals the old code paths for every mode, detent, viewport (portrait and landscape) and measurement', () => {
    let rows = 0;
    for (const vp of VIEWPORTS)
      for (const m of MEASURES) {
        const meas = { vp, safeTop: m.safeTop, searchBarBottom: m.bar, journeyBottom: m.jb, tabsPaddingBottom: m.tabsPad };
        const stop = sheetGeometry('stop', meas),
          routeSheet = sheetGeometry('route', meas),
          controls = routeControlsTopPx(m.safeTop, m.bar);
        const band = routeBand(vp, controls);
        const { column, ...pageBand } = band;
        expect(pageBand, `${vp.w}x${vp.h}`).toEqual(legacy.routePad(vp, controls));
        expect(column, `${vp.w}x${vp.h}`).toEqual(vp.h <= 420 && vp.w >= 480 ? { width: Math.round(vp.w * 0.38), right: 24 } : undefined);
        const top = topBarPx(m.bar);
        expect(framing({ kind: 'map' }, { sheet: { ...stop, topPx: top }, route: null })).toEqual(legacy.map(top));
        expect(mapFraming(top)).toEqual(legacy.map(top));
        for (const p of DETENTS) {
          const at = `${vp.w}x${vp.h} ${JSON.stringify(m)} p=${p}`;
          expect(framing({ kind: 'stop', detent: p }, { sheet: stop, route: null }), at).toEqual(legacy.stop(p, stop));
          const padded = { ...stop, padRight: 40 }; // a right pad: the handle below (no screen sets one today)
          expect(framing({ kind: 'stop', detent: p }, { sheet: padded, route: null }), at).toEqual(legacy.stop(p, padded));
          expect(framing({ kind: 'route', detent: p }, { sheet: routeSheet, route: band }), at).toEqual(
            legacy.route(p, routeSheet, band, null),
          );
          const rideTop = 200 + p * 10;
          expect(framing({ kind: 'ride', detent: p, rideTop }, { sheet: routeSheet, route: band }), at).toEqual(
            legacy.route(p, routeSheet, band, rideTop),
          );
          rows += 4;
        }
      }
    expect(rows).toBe(VIEWPORTS.length * MEASURES.length * DETENTS.length * 4);
  });

  it('frames the stop sheet between main and peek, the side sheet over the handle and the portrait sheet above the drawer', () => {
    const sheet = { topPx: 159, padRight: 0, fullPx: 611, sheetPx: 390, peekPx: 182 };
    expect(framing({ kind: 'stop', detent: 0 }, { sheet, route: null })).toEqual({ top: 159, right: 0, bottom: 390, left: 0 });
    expect(framing({ kind: 'stop', detent: 0.5 }, { sheet, route: null }).bottom).toBe(286);
    expect(framing({ kind: 'stop', detent: 1 }, { sheet, route: null }).bottom).toBe(182);
    expect(framing({ kind: 'stop', detent: -1 }, { sheet, route: null }).bottom).toBe(390); // a full stop sheet frames as main
    expect(framing({ kind: 'stop', detent: 0.5 }, { sheet: { ...sheet, padRight: 40 }, route: null })).toEqual({
      top: 159,
      right: 40,
      bottom: HANDLE_PX,
      left: 0,
    });
    const side = routeBand({ w: 844, h: 390 }, 111);
    expect(side).toEqual({ top: 159, left: 24, right: 844 - 321 + 24, bottomBase: HANDLE_PX, column: { width: 321, right: 24 } });
    expect(framing({ kind: 'route', detent: 0 }, { sheet, route: side }).bottom).toBe(HANDLE_PX); // any detent
    const portrait = routeBand({ w: 390, h: 780 }, 111);
    expect(framing({ kind: 'route', detent: 0 }, { sheet, route: portrait }).bottom).toBe(390 + 24);
    expect(framing({ kind: 'route', detent: 1 }, { sheet, route: portrait }).bottom).toBe(182 + 24);
    expect(framing({ kind: 'route', detent: -1 }, { sheet, route: portrait }).bottom).toBe(611 + 24);
    expect(framing({ kind: 'ride', detent: 0, rideTop: 230 }, { sheet, route: portrait }).top).toBe(230);
    expect(framing({ kind: 'route', detent: 0 }, { sheet, route: null }).bottom).toBe(390); // no band yet: the stop sheet's
  });

  it("sceneAt's paddings are the stop mode's", () => {
    const g = { topPx: 117, padRight: 0, fullPx: 780, sheetPx: 468, peekPx: 182 };
    for (const p of DETENTS) {
      const f = sceneAt(p, g.sheetPx, [121.5, 25.03], null, g.topPx, g.peekPx, g.padRight);
      expect({ top: f.paddingTop, bottom: f.paddingBottom, left: f.paddingLeft, right: f.paddingRight }).toEqual(
        framing({ kind: 'stop', detent: p }, { sheet: g, route: null }),
      );
    }
  });
});

describe('SceneController frames with framing', () => {
  function controller() {
    const applied: SceneFrame[] = [];
    // The controller takes the adapter itself (no Deps interface yet; 3.5b's camera host port gives it one): the calls a render makes.
    const adapter = {
      apply: (f: SceneFrame) => void applied.push(f),
      setRouteMode() {},
      setMarchPaused() {},
    } as unknown as SceneMapHost;
    const ctl = new SceneController(adapter, undefined, NO_INTERACTIVITY);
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
        expect(last(), `stop ${p}`).toEqual(legacy.stop(p, STOP));
      }
      const band = routeBand(vp, 111);
      Object.assign(ctl, ROUTE);
      ctl.setRoutePadding(band);
      for (const p of [1, 0, -1]) {
        ctl.setP(p);
        ctl.render();
        expect(last(), `route ${vp.w} ${p}`).toEqual(legacy.route(p, ROUTE, band, null));
        expect(applied[applied.length - 1]!.channels).toMatchObject({ stylized: 0, markers: 0.65 });
      }
      let bandTop = 230;
      ctl.ride = { top: () => bandTop };
      for (const p of [1, 0]) {
        ctl.setP(p);
        bandTop += 5; // it eases during the entry flight: read each frame
        ctl.render();
        expect(last(), `ride ${vp.w} ${p}`).toEqual(legacy.route(p, ROUTE, band, bandTop));
      }
      ctl.ride = null;
      ctl.setRoutePadding(null);
      Object.assign(ctl, STOP);
      ctl.showFreeMap({ center: [121.5, 25.04], zoom: 15, pitch: 0, bearing: 0 });
      expect(last()).toEqual(legacy.map(STOP.topPx));
    }
  });

  it("reads the ride's band top once for a settle's compared frames", () => {
    const animated: SceneFrame[] = [];
    const adapter = {
      apply() {},
      setRouteMode() {},
      setMarchPaused() {},
      animateCamera: (f: SceneFrame) => void animated.push(f),
      stopCamera() {},
    } as unknown as SceneMapHost;
    const ctl = new SceneController(adapter, undefined, NO_INTERACTIVITY);
    ctl.hasPlace = true;
    Object.assign(ctl, ROUTE);
    ctl.setRoutePadding(routeBand({ w: 390, h: 780 }, 111));
    let reads = 0;
    ctl.ride = { top: () => (reads++, 230) };
    ctl.setP(0);
    reads = 0;
    ctl.settle(1, 300);
    expect(animated).toHaveLength(1); // the detent's framing changed: one native animation
    expect(reads).toBe(2); // one for the two compared frames, one for the animated frame
  });
});
