// The bus map sources (`bus-fix`, `bus-trail`, `bus-pt`, `bus-label`) only draw with `?nooverlay`; with the canvas on they are empty.
// An empty GeoJSON source with a visible layer still loads a tile per view tile on every camera change, and `setData` of an empty
// collection still costs a worker round trip and a reload (MapLibre audit F9b). With the canvas on, a zoom and a route open and close
// load no tiles for them and send them no data; with `?nooverlay` the map layers still draw the dots, trails, report dots and labels.
// Buses: `setFakeFleet` (dev builds). Base map tiles are not needed.
//   npm run dev -- --host 127.0.0.1 --port 5224 --strictPort
//   CHROME=/opt/pw-browsers/chromium node e2e/bus-sources-idle.mjs http://127.0.0.1:5224/?fixture
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const IDS = ['bus-fix', 'bus-trail', 'bus-pt', 'bus-label'];
const url = new URL(process.argv[2] || 'http://127.0.0.1:5224/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const errors = [];

/** Open the fleet map at z15.5 with synthetic buses, counting tile loads and `setData` calls on the bus sources. */
async function open(nooverlay) {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 } });
  page.on('pageerror', e => errors.push(String(e)));
  const u = new URL(url.href);
  if (nooverlay) u.searchParams.set('nooverlay', '');
  await page.goto(u.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  await page.evaluate(IDS => {
    const m = window.__tpbus.adapter.map;
    window.__bus = { loads: 0, setData: 0 };
    m.on('sourcedataloading', e => {
      if (e.tile && IDS.includes(e.sourceId)) window.__bus.loads++;
    });
    for (const id of IDS) {
      const s = m.getSource(id),
        setData = s.setData;
      s.setData = function (...a) {
        window.__bus.setData++;
        return setData.apply(this, a);
      };
    }
  }, IDS);
  await page.evaluate(() => document.getElementById('busesbtn').click());
  await page.waitForFunction(() => window.__tpbus.adapter.buses.view, null, { timeout: 15000 });
  await page.evaluate(() => window.__tpbus.adapter.map.jumpTo({ zoom: 15.5 }));
  await page.evaluate(() => window.__tpbus.adapter.buses.setFakeFleet(40));
  await page.waitForFunction(() => window.__tpbus.adapter.buses.counts.drawn > 0, null, { timeout: 15000 });
  await page.waitForTimeout(1500);
  return page;
}
const take = page =>
  page.evaluate(() => {
    const r = window.__bus;
    window.__bus = { loads: 0, setData: 0 };
    return r;
  });

try {
  const page = await open(false);
  assert.equal(await page.evaluate(() => window.__tpbus.adapter.buses.overlayOn), true, 'the canvas draws the buses');
  await take(page);
  await page.evaluate(() => window.__tpbus.adapter.map.easeTo({ zoom: 16.5, duration: 500 }));
  await page.waitForTimeout(1500);
  const zoom = await take(page);
  console.log('zoom +1:', JSON.stringify(zoom));
  assert.deepEqual(zoom, { loads: 0, setData: 0 }, 'a zoom loads no tiles for the empty bus sources');
  await page.evaluate(() => {
    const t = window.__tpbus,
      seq = t.index.sequences['tpe:R810:0'];
    t.openRouteDetail('tpe:R810', 0, { contextLocationId: seq[5].locationId });
  });
  await page.waitForFunction(() => window.__tpbus.route, null, { timeout: 15000 });
  await page.waitForTimeout(3000);
  const opened = await take(page);
  console.log('route open:', JSON.stringify(opened));
  assert.deepEqual(opened, { loads: 0, setData: 0 }, 'opening a route leaves the empty bus sources alone');
  await page.evaluate(() => window.__tpbus.closeRouteToMap());
  await page.waitForTimeout(3000);
  const closed = await take(page);
  console.log('route close:', JSON.stringify(closed));
  assert.deepEqual(closed, { loads: 0, setData: 0 }, 'closing a route leaves the empty bus sources alone');
  await page.close();

  // ?nooverlay: the map layers draw the buses
  const map = await open(true);
  const { drawn, labelData, labelVisible } = await map.evaluate(IDS => {
    const m = window.__tpbus.adapter.map;
    return {
      drawn: Object.fromEntries(IDS.map(id => [id, m.queryRenderedFeatures({ layers: [id] }).length])),
      labelData: m.querySourceFeatures('bus-label').length,
      labelVisible: !!m.getLayer('bus-label') && (m.getLayoutProperty('bus-label', 'visibility') ?? 'visible') === 'visible',
    };
  }, IDS);
  console.log('?nooverlay drawn:', JSON.stringify(drawn), 'bus-label data:', labelData);
  // Labels need glyphs, which `?fixture` takes from the bundled fonts only (no outside request): the public app repo has none (#543).
  // There the labels cannot draw, so the flow checks that their layer is shown and their source holds the buses' labels.
  const fonts = fs.existsSync(new URL('../public/map/fonts', import.meta.url));
  if (!fonts) console.log('no bundled fonts in this checkout: bus-label checked by its data, not drawn');
  for (const id of IDS) if (fonts || id !== 'bus-label') assert.ok(drawn[id] > 0, `?nooverlay draws ${id}`);
  assert.ok(labelVisible, '?nooverlay shows the bus-label layer');
  assert.ok(labelData > 0, '?nooverlay sends the bus labels to their source');
  await map.close();
  assert.deepEqual(errors, []);
  console.log('ok: the bus map sources load nothing while the canvas draws the buses');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
