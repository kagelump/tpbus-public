// The map's own overlay sources (a stop's lanes, islands, crossings and tap targets; the route; the "you" cone and ring) are empty on the
// plain map. MapLibre loads a tile per view tile for every GeoJSON source with a visible layer on each view change, even an empty one
// (13 sources x 4 tiles on a two-level zoom), so their layers are hidden while they are empty (backends/gl-js/source-writer.ts). This flow checks
// that a pan and a zoom on the plain map load none of their tiles, and that what a stop and a route show still arrives and is tappable.
// The bus map sources (`bus-fix`, `bus-trail`, `bus-pt`, `bus-label`) draw only with `?nooverlay`: with the bus canvas on (live buses
// shown, synthetic ones here) they load no tiles and get no data through the moves and a route's open and close (MapLibre audit F9b;
// folded in from the retired bus-sources-idle, step 3.7).
// GL-specific throughout (the GL JS backend's sources and layers): `view.gl` and the diagnostics' `gl()`.
// Needs no base map tiles: the overlay sources are local GeoJSON.
//   npm run dev -- --host 127.0.0.1 --port 5197 --strictPort
//   node e2e/empty-overlay-sources.mjs http://127.0.0.1:5197
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5197/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const errors = [];
const SOURCES = [
  'route',
  'route-approx',
  'route-casing',
  'route-stops',
  'islands',
  'zebra',
  'lanes',
  'bays',
  'chevs',
  'you-cone',
  'you-acc',
];
/** The bus map sources, empty while the bus canvas draws the buses. */
const BUS_SOURCES = ['bus-fix', 'bus-trail', 'bus-pt', 'bus-label'];
/** A stop in the fixture's launch view with mapped lanes and a platform island. */
const PLACE = 'place:tpe:L2286';
const ROUTE = 'tpe:R11411';

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  const settle = () =>
    page.evaluate(async () => {
      const v = window.__tpbus.view;
      await v.whenBaseShown(15000);
      await v.whenIdle(8000);
    });
  await settle();
  // The live buses on the canvas, with synthetic ones (a dev build's `setFakeFleet`), so the bus sources would have something to hold.
  await page.evaluate(() => document.getElementById('busesbtn').click());
  await page.waitForFunction(() => window.__tpbus.view.fleetView(), null, { timeout: 15000 });
  await page.evaluate(() => window.__tpbus.diagnostics.gl().buses.setFakeFleet(40));
  await page.waitForFunction(() => window.__tpbus.view.fleetShown() > 0, null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => window.__tpbus.diagnostics.gl().buses.overlayOn), true, 'the canvas draws the buses');
  await settle();
  await page.evaluate(
    sources => {
      const m = window.__tpbus.view.gl;
      window.__overlayLoads = {};
      m.on('sourcedataloading', e => {
        if (e.tile && sources.includes(e.sourceId)) window.__overlayLoads[e.sourceId] = (window.__overlayLoads[e.sourceId] || 0) + 1;
      });
      // and no data for the bus sources: an empty `setData` still costs a worker round trip and a reload
      for (const id of sources.slice(-4)) {
        const s = m.getSource(id),
          setData = s.setData;
        s.setData = function (...a) {
          window.__overlayLoads[`${id} setData`] = (window.__overlayLoads[`${id} setData`] || 0) + 1;
          return setData.apply(this, a);
        };
      }
    },
    [...SOURCES, ...BUS_SOURCES],
  );
  const takeLoads = () =>
    page.evaluate(() => {
      const r = window.__overlayLoads;
      window.__overlayLoads = {};
      return r;
    });
  /** Pan, zoom in two levels and back out: on the plain map none of this may load an overlay tile. */
  const moveAbout = async () => {
    await takeLoads();
    await page.evaluate(() => window.__tpbus.view.gl.panBy([300, 200], { duration: 500 }));
    await page.waitForTimeout(900);
    await page.evaluate(() => {
      const v = window.__tpbus.view;
      v.easeTo({ zoom: v.camera().zoom + 2 }, 600);
    });
    await page.waitForTimeout(1000);
    await settle();
    await page.evaluate(() => {
      const v = window.__tpbus.view;
      v.easeTo({ zoom: v.camera().zoom - 2 }, 600);
    });
    await page.waitForTimeout(1000);
    await settle();
    return takeLoads();
  };
  /**
   * The zero-state carousel's card in view draws its side's lanes and bay on the plain map, and from z16 its bus platforms and the crossings near it
   * (docs/stop-sheet-peek-design.md: a closed stop stays as card 0): those sources hold data then, so they load tiles; every other overlay
   * source must still load none.
   */
  const plainMapLoads = async () => {
    const streetRest = (await page.evaluate(() => window.__tpbus.view.camera().zoom)) + 2;
    const loads = await moveAbout();
    // The card in view (homeState.marks.active): its lanes and bay at any zoom it is highlighted, and its platforms and crossings only
    // once the map rests at street zoom (features/home/controller.ts CARD_STREET_MIN_ZOOM), which the zoom in two levels reached from z14.
    const card = await page.evaluate(() => !!window.__tpbus.homeState.marks.active);
    if (!card) return loads;
    const { lanes: _l, bays: _b, ...rest } = loads;
    if (!(streetRest >= 16)) return rest;
    const { islands: _i, zebra: _z, ...off } = rest;
    return off;
  };
  const rendered = layers =>
    page.evaluate(ls => {
      const m = window.__tpbus.view.gl;
      return m.queryRenderedFeatures({ layers: ls.filter(l => m.getLayer(l)) }).length;
    }, layers);

  assert.deepEqual(await plainMapLoads(), {}, 'a pan and a zoom on the plain map loaded overlay tiles');

  // A stop: its lanes and island are drawn, and its sides' tap targets (on gl the side label pills, GL's DOM markers) are there.
  assert.ok(await page.evaluate(id => window.__tpbus.places.some(p => p.id === id), PLACE), `${PLACE} is not in the fixture`);
  await page.evaluate(id => window.__tpbus.selectPlace(id), PLACE);
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.ctl.p < 0.05, null, { timeout: 15000 });
  await page.waitForTimeout(1500);
  await settle();
  await page.waitForFunction(() => window.__tpbus.diagnostics.gl().labels.items.some(it => !it.wrap.classList.contains('pending')), null, {
    timeout: 15000,
  });
  const lanes = await rendered([0, 1, 2, 3, 4].flatMap(k => [`st-lane${k}`, `st-edge${k}`, `st-ghost${k}`]));
  const islands = await rendered(['isl-area', 'isl-edge', 'isl-shadow', 'isl-top']);
  const pills = await page.evaluate(() => window.__tpbus.diagnostics.gl().labels.items.length);
  console.log(`stop ${PLACE}: ${lanes} lane, ${islands} island features rendered, ${pills} side pills`);
  assert.ok(lanes > 0, 'the stop shows no lanes');
  assert.ok(islands > 0, 'the stop shows no island');
  assert.ok(pills >= 2, 'the stop has no side tap targets');

  // A real tap on another side's pill selects that side.
  const tap = await page.evaluate(() => {
    const r = window.__tpbus.view.gl.getCanvas().getBoundingClientRect();
    for (const it of window.__tpbus.diagnostics.gl().labels.items) {
      if (it.el.classList.contains('sel')) continue;
      const b = it.el.getBoundingClientRect(),
        x = b.left + b.width / 2,
        y = b.top + b.height / 2;
      if (
        x > r.left + 30 &&
        y > r.top + 120 &&
        x < r.right - 30 &&
        y < r.top + r.height * 0.45 &&
        document.elementFromPoint(x, y) === it.el
      )
        return { lid: it.pill.lid, x, y };
    }
    return null;
  });
  assert.ok(tap, `no unselected side pill of stop ${PLACE} in the upper map to tap`);
  await page.mouse.click(tap.x, tap.y);
  await page.waitForTimeout(800);
  const now = await page.evaluate(() => window.__tpbus.diagnostics.stop()?.locId);
  console.log(`tapped side ${tap.lid}: selected ${now}`);
  assert.equal(now, tap.lid, 'a tap on a side pill did not select it');

  await page.evaluate(() => window.__tpbus.closePlace());
  await page.waitForTimeout(2500);
  await settle();
  assert.equal(
    await page.evaluate(() => window.__tpbus.homeState.carousel[0] === window.__tpbus.homeState.marks.active),
    true,
    'the closed stop is the card in view',
  );
  assert.deepEqual(await plainMapLoads(), {}, 'after closing a stop, a pan and a zoom loaded overlay tiles besides the card in view');

  // A route: its stops are drawn and tappable; closed again, the plain map loads none of its tiles.
  await page.evaluate(id => window.__tpbus.openRouteDetail(id, 0), ROUTE);
  await page.waitForTimeout(3000);
  await settle();
  const routeStops = await rendered(['rt-hit']);
  console.log(`route ${ROUTE}: ${routeStops} stop tap targets rendered`);
  assert.ok(routeStops > 0, 'the route has no stop tap targets');
  await page.evaluate(() => window.__tpbus.closeRouteToMap());
  await page.waitForTimeout(2500);
  await settle();
  assert.deepEqual(await plainMapLoads(), {}, 'after closing a route, a pan and a zoom loaded overlay tiles besides the card in view');

  assert.deepEqual(errors, []);
  console.log('ok: empty overlay and bus sources load no tiles; a stop and a route still draw and take taps');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
