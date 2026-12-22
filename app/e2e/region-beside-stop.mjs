// A region that finishes loading while one of its stops is open: the stops around the open one reach the map at once, the open sheet
// does not change, a neighbour opens from the map, and closing takes the region's data whole.
// The fixture has no regions, so the flow hands the page two indexes in place of the data worker's: the fixture's with a coach stop laid
// (as the boot bundle does), then the same with that county's stops.
//   npm run dev -- --host 127.0.0.1 --port 5198 --strictPort
//   node e2e/region-beside-stop.mjs http://127.0.0.1:5198
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5198/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});

/** In the page: give it the fixture's index with these scheduled routes laid (`[route id, its stops]`), as `core/intercity` lays a bundle. */
function lay({ regions, routes, stops }) {
  const t = window.__tpbus,
    base = (window.__bare ??= t.index);
  const index = structuredClone(base);
  index.sources = [...(base.sources ?? ['tpe']), ...regions];
  index.intercity = { regions, builds: {}, live: {}, timetable: {} };
  for (const [id, [name, lat, lon]] of Object.entries(stops)) index.locations[id] = { id, name, address: '', lat, lon, bearing: '' };
  const template = Object.values(base.routes)[0];
  for (const [id, name, at] of routes) {
    index.routes[id] = { ...structuredClone(template), id, name, nameEn: name };
    index.sequences[`${id}:0`] = at.map((locationId, seq) => {
      const visit = { routeId: id, stopId: `${id}.${seq}`, direction: 0, seq, locationId, name: stops[locationId][0] };
      if (seq < at.length - 1) (index.visitsByLocation[locationId] ??= []).push(visit);
      return visit;
    });
  }
  t.data.onIndex(index, 'region');
}
const COACH = { 'kl:L1': ['臺中車站', 24.1364, 120.6837], 'kl:L2': ['朝馬', 24.17, 120.64] };
const COUNTY = { 'txg:L1': ['第一廣場', 24.1371, 120.6834], 'txg:L2': ['火車站前', 24.1369, 120.6843] };
const boot = { regions: ['kl'], stops: COACH, routes: [['kl:R1', '1620', ['kl:L1', 'kl:L2']]] };
const withRegion = {
  regions: ['kl', 'txg'],
  stops: { ...COACH, ...COUNTY },
  routes: [...boot.routes, ['txg:R1', '300', ['txg:L1', 'kl:L1', 'kl:L2']], ['txg:R2', '51', ['txg:L2', 'txg:L1', 'kl:L2']]],
};

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'zh-TW' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });

  await page.evaluate(lay, boot);
  await page.evaluate(() => window.__tpbus.selectPlace('place:kl:L1'));
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.ctl.p < 0.05, null, { timeout: 20000 });
  await page.waitForFunction(() => /1620/.test(document.getElementById('sheet').innerText), null, { timeout: 20000 });
  await page.waitForTimeout(1500); // its first (empty) answer is in
  // GL-specific: which stops GL JS draws now (`view.gl` is the raw GL JS map).
  const drawn = () =>
    page.evaluate(() => [
      ...new Set(
        window.__tpbus.view.gl
          .queryRenderedFeatures()
          .flatMap(f => Object.values(f.properties))
          .filter(id => /^(kl|txg):L/.test(String(id))),
      ),
    ]);
  const sheet = () => page.evaluate(() => document.getElementById('sheet').innerText);
  const before = await sheet(),
    place = await page.evaluateHandle(() => window.__tpbus.place);
  assert.ok(!(await drawn()).some(id => id.startsWith('txg:')), 'no stops of the county yet');

  await page.evaluate(lay, withRegion);
  await page.waitForFunction(() => window.__tpbus.places.some(p => p.id === 'place:txg:L1'), null, { timeout: 10000 });
  await page.waitForFunction(
    () => window.__tpbus.view.gl.queryRenderedFeatures().some(f => Object.values(f.properties).includes('txg:L1')),
    null,
    { timeout: 10000 },
  );
  const around = await drawn();
  assert.ok(around.includes('txg:L1') && around.includes('txg:L2'), `the neighbours are drawn: ${around}`);
  await page.waitForTimeout(1500);
  assert.equal(await sheet(), before, 'the open sheet reads as before');
  assert.equal(await page.evaluate(p => window.__tpbus.place === p, place), true, 'the same stop is open');
  assert.doesNotMatch(before, /300/, 'the route the region adds here waits for the stop to close');
  console.log(`stop open: ${around.length} stops drawn, sheet unchanged`);

  // a neighbour opens over it, as any stop does
  await page.evaluate(() => window.__tpbus.selectPlace('place:txg:L1'));
  await page.waitForFunction(() => window.__tpbus.place?.id === 'place:txg:L1', null, { timeout: 10000 });
  await page.waitForFunction(() => /51/.test(document.getElementById('sheet').innerText), null, { timeout: 10000 });

  await page.evaluate(() => window.__tpbus.closePlace());
  await page.waitForFunction(() => !window.__tpbus.place && window.__tpbus.screen === 'map', null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => window.__tpbus.index.visitsByLocation['kl:L1'].length), 2, 'closing takes the region whole');
  await page.evaluate(() => window.__tpbus.selectPlace('place:kl:L1'));
  await page.waitForFunction(() => /300/.test(document.getElementById('sheet').innerText), null, { timeout: 10000 });
  assert.deepEqual(errors, []);
  console.log('region-beside-stop passed');
} finally {
  await browser.close();
}
