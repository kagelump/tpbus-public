// The map's own overlay sources (a stop's lanes, islands, crossings and tap targets; the route; the "you" cone and ring) are empty on the
// plain map. MapLibre loads a tile per view tile for every GeoJSON source with a visible layer on each view change, even an empty one
// (13 sources x 4 tiles on a two-level zoom), so their layers are hidden while they are empty (ui/source-writer.ts). This flow checks
// that a pan and a zoom on the plain map load none of their tiles, and that what a stop and a route show still arrives and is tappable.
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
  'arrows',
  'locs',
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
      const a = window.__tpbus.adapter;
      await a.whenBaseShown(15000);
      await a.whenIdle(8000);
    });
  await settle();
  await page.evaluate(sources => {
    const m = window.__tpbus.adapter.map;
    window.__overlayLoads = {};
    m.on('sourcedataloading', e => {
      if (e.tile && sources.includes(e.sourceId)) window.__overlayLoads[e.sourceId] = (window.__overlayLoads[e.sourceId] || 0) + 1;
    });
  }, SOURCES);
  const takeLoads = () =>
    page.evaluate(() => {
      const r = window.__overlayLoads;
      window.__overlayLoads = {};
      return r;
    });
  /** Pan, zoom in two levels and back out: on the plain map none of this may load an overlay tile. */
  const moveAbout = async () => {
    await takeLoads();
    await page.evaluate(() => window.__tpbus.adapter.map.panBy([300, 200], { duration: 500 }));
    await page.waitForTimeout(900);
    await page.evaluate(() => {
      const m = window.__tpbus.adapter.map;
      m.easeTo({ zoom: m.getZoom() + 2, duration: 600 });
    });
    await page.waitForTimeout(1000);
    await settle();
    await page.evaluate(() => {
      const m = window.__tpbus.adapter.map;
      m.easeTo({ zoom: m.getZoom() - 2, duration: 600 });
    });
    await page.waitForTimeout(1000);
    await settle();
    return takeLoads();
  };
  /**
   * The zero-state carousel's card in view draws its side's lanes and bay on the plain map (docs/stop-sheet-peek-design.md: a closed stop
   * stays as card 0): those two sources hold data then, so they load tiles; every other overlay source must still load none.
   */
  const plainMapLoads = async () => {
    const loads = await moveAbout();
    const cardLanes = await page.evaluate(() => window.__tpbus.adapter.laneDraw.length > 0);
    if (!cardLanes) return loads;
    const { lanes: _l, bays: _b, ...rest } = loads;
    return rest;
  };
  const rendered = layers =>
    page.evaluate(ls => {
      const m = window.__tpbus.adapter.map;
      return m.queryRenderedFeatures({ layers: ls.filter(l => m.getLayer(l)) }).length;
    }, layers);

  assert.deepEqual(await plainMapLoads(), {}, 'a pan and a zoom on the plain map loaded overlay tiles');

  // A stop: its lanes, island and tap targets (the side pins and direction arrows) are drawn and found by a tap query.
  assert.ok(await page.evaluate(id => window.__tpbus.places.some(p => p.id === id), PLACE), `${PLACE} is not in the fixture`);
  await page.evaluate(id => window.__tpbus.selectPlace(id), PLACE);
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.ctl.p < 0.05, null, { timeout: 15000 });
  await page.waitForTimeout(1500);
  await settle();
  const lanes = await rendered([0, 1, 2, 3, 4].flatMap(k => [`st-lane${k}`, `st-edge${k}`, `st-ghost${k}`]));
  const islands = await rendered(['isl-area', 'isl-edge', 'isl-shadow', 'isl-top']);
  const pins = await rendered(['st-pin']);
  const arrows = await rendered(['st-arrow']);
  console.log(`stop ${PLACE}: ${lanes} lane, ${islands} island, ${pins} pin, ${arrows} arrow features rendered`);
  assert.ok(lanes > 0, 'the stop shows no lanes');
  assert.ok(islands > 0, 'the stop shows no island');
  assert.ok(pins > 0, 'the stop has no side tap targets');
  assert.ok(arrows > 0, 'the stop has no arrow tap targets');

  // A real tap on another side's pin selects that side.
  const tap = await page.evaluate(() => {
    const t = window.__tpbus,
      m = t.adapter.map,
      sel = t.place.locations.map(l => l.id);
    for (const f of m.queryRenderedFeatures({ layers: ['st-pin'] })) {
      if (f.properties.sel) continue;
      const p = m.project(f.geometry.coordinates),
        r = m.getCanvas().getBoundingClientRect();
      if (p.x > 30 && p.y > 120 && p.x < r.width - 30 && p.y < r.height * 0.45)
        return { lid: f.properties.lid, x: r.left + p.x, y: r.top + p.y, sel };
    }
    return null;
  });
  if (tap) {
    await page.mouse.click(tap.x, tap.y);
    await page.waitForTimeout(800);
    const now = await page.evaluate(() => window.__tpbus.adapter.lastSel);
    console.log(`tapped side ${tap.lid}: selected ${now}`);
    assert.equal(now, tap.lid, 'a tap on a side pin did not select it');
  } else console.log('no unselected side pin in the upper map: tap check skipped');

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
  console.log('ok: empty overlay sources load no tiles; a stop and a route still draw and take taps');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
