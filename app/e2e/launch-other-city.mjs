// The app opened in another city than it was last used in: the position saved there shows first, then the real one, far away. The map
// goes to the rider and that county's stops are asked for and listed, unless the rider already touched the app: then the map stays and
// only the sheet follows. While the county loads the sheet says so, not that there are no stops.
// An app left open for half an hour and brought back in another city does the same, unless it is touched before the position comes; a map
// never touched does so after any absence.
// The fixture has no regions, so the flow serves a manifest and answers the page's ask in place of the data worker.
//   npm run dev -- --host 127.0.0.1 --port 5198 --strictPort
//   node e2e/launch-other-city.mjs http://127.0.0.1:5198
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
const TAIPEI = [25.0478, 121.517],
  TAICHUNG = [24.162, 120.6483];
const manifest = {
  format: 'sched-regions/1',
  regions: [{ id: 'txg', name: '臺中市', nameEn: 'Taichung', bbox: [120.46, 23.99, 121.46, 24.45], file: 'txg.json.gz', sources: ['txg'] }],
};

/** In the page, before the app: the last launch's position, and a device whose real position comes when the flow says so. */
function device({ saved, real }) {
  localStorage.setItem('tpbus.lastFix.v1', JSON.stringify({ lat: saved[0], lon: saved[1], accuracy: 10, takenAt: Date.now() - 20_000 }));
  const waiting = [];
  const fix = () => ({
    coords: { latitude: real[0], longitude: real[1], accuracy: 10, heading: null, speed: null, altitude: null, altitudeAccuracy: null },
    timestamp: Date.now(),
  });
  let on = false;
  window.__fixComes = at => {
    on = true;
    if (at) real = at;
    for (const fn of waiting) fn(fix());
  };
  // The app goes to the background for `ms`, with no new position until the next __fixComes.
  const clock = Date.now;
  let ahead = 0,
    hidden = false;
  Date.now = () => clock() + ahead;
  Object.defineProperty(document, 'hidden', { get: () => hidden });
  Object.defineProperty(document, 'visibilityState', { get: () => (hidden ? 'hidden' : 'visible') });
  const show = v => {
    hidden = !v;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  window.__away = ms => {
    show(false);
    on = false;
    ahead += ms;
    show(true);
  };
  const ask = ok => (on ? setTimeout(() => ok(fix())) : waiting.push(ok));
  Object.defineProperty(navigator, 'geolocation', {
    value: { getCurrentPosition: ask, watchPosition: ok => (ask(ok), 1), clearWatch: () => {} },
  });
  Object.defineProperty(navigator, 'permissions', { value: { query: async () => ({ state: 'granted' }) } });
}
/** In the page: answer the ask for a region when the flow says so, with one county stop near the rider laid over the fixture's index. */
function regions() {
  const t = window.__tpbus;
  window.__asked = [];
  t.data.ensureRegions = ids => {
    window.__asked.push(...ids);
    return new Promise(resolve => {
      window.__answer = () => {
        const index = structuredClone(t.index);
        index.sources = [...(index.sources ?? ['tpe']), 'txg'];
        index.intercity = { regions: ['txg'], builds: {}, live: {}, timetable: {} };
        const route = { ...structuredClone(Object.values(index.routes)[0]), id: 'txg:R1', name: '300', nameEn: '300' };
        index.routes['txg:R1'] = route;
        index.sequences['txg:R1:0'] = [
          ['txg:L1', '市政府', 24.1625, 120.6487],
          ['txg:L2', '新光三越', 24.1652, 120.6437],
        ].map(([id, name, lat, lon], seq) => {
          index.locations[id] = { id, name, address: '', lat, lon, bearing: '' };
          const visit = { routeId: 'txg:R1', stopId: `txg:${seq}`, direction: 0, seq, locationId: id, name };
          index.visitsByLocation[id] = [visit];
          return visit;
        });
        t.data.onIndex(index, 'region');
        resolve({ loaded: ['txg'] });
      };
    });
  };
}
const errors = [];
async function open() {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'zh-TW' });
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('**/geo/sched/regions.json', r => r.fulfill({ json: manifest }));
  await page.addInitScript(device, { saved: TAIPEI, real: TAICHUNG });
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  await page.evaluate(regions);
  await page.waitForTimeout(1500); // the map has gone to the saved position and rests there
  return page;
}
const home = page => page.evaluate(() => document.getElementById('home-glance').innerText);
const kmTo = (page, [lat, lon]) =>
  page.evaluate(
    ([lat, lon]) => {
      const c = window.__tpbus.view.gl.getCenter();
      return Math.hypot((c.lat - lat) * 111, (c.lng - lon) * 101);
    },
    [lat, lon],
  );
/** The county is asked for with the sheet saying it loads; once it is there, the stop beside the rider is listed. */
async function countyLoads(page, what) {
  await page.waitForFunction(() => window.__asked.includes('txg'), null, { timeout: 10000 });
  const loading = await home(page);
  assert.match(loading, /載入站牌資料/, `${what}: says the stops are loading: ${loading}`);
  assert.doesNotMatch(loading, /沒有收錄/, `${what}: does not say there are none`);
  await page.evaluate(() => window.__answer());
  await page.waitForFunction(() => /市政府/.test(document.getElementById('home-glance').innerText), null, { timeout: 10000 });
}

try {
  const page = await open();
  assert.ok((await kmTo(page, TAIPEI)) < 1, 'the saved position shows first');
  await page.evaluate(() => window.__fixComes());
  await countyLoads(page, 'untouched');
  await page.waitForTimeout(1500);
  const off = await kmTo(page, TAICHUNG);
  assert.ok(off < 1, `the map went to the rider: ${off} km away`);
  await page.close();
  console.log('untouched: the map and the sheet follow the real position');

  const used = await open();
  await used.touchscreen.tap(200, 300);
  await used.waitForTimeout(500);
  await used.evaluate(() => window.__fixComes());
  await countyLoads(used, 'touched');
  assert.ok((await kmTo(used, TAIPEI)) < 2, 'a map in use stays where it is');
  console.log('touched first: the map stays, the sheet lists the stops near the rider');
  await used.close();

  for (const touch of [false, true]) {
    const back = await open(TAIPEI);
    await back.touchscreen.tap(200, 300);
    await back.evaluate(at => window.__fixComes(at), TAIPEI);
    await back.waitForTimeout(1000);
    await back.evaluate(() => window.__away(40 * 60_000));
    await back.waitForTimeout(500);
    if (touch) await back.touchscreen.tap(200, 300);
    await back.evaluate(at => window.__fixComes(at), TAICHUNG);
    await countyLoads(back, touch ? 'back, touched' : 'back');
    await back.waitForTimeout(1500);
    if (touch) assert.ok((await kmTo(back, TAIPEI)) < 2, 'back and touched: the map stays');
    else assert.ok((await kmTo(back, TAICHUNG)) < 1, 'back in another city: the map went to the rider');
    await back.close();
  }
  // Never touched: after any absence, however late the position comes, the map goes where the sheet goes.
  const untouched = await open(TAIPEI);
  await untouched.evaluate(at => window.__fixComes(at), TAIPEI);
  await untouched.waitForTimeout(1500);
  await untouched.evaluate(() => window.__away(90_000));
  await untouched.waitForTimeout(500);
  await untouched.evaluate(at => window.__fixComes(at), TAICHUNG);
  await countyLoads(untouched, 'back soon, never touched');
  await untouched.waitForTimeout(1500);
  assert.ok((await kmTo(untouched, TAICHUNG)) < 1, 'never touched: the map went with the sheet');
  await untouched.close();
  console.log('back after 90 s, the map never touched: the map goes with the sheet');
  // A screen reader's tap is only a click: it counts as using the app.
  const spoken = await open(TAIPEI);
  await spoken.evaluate(at => window.__fixComes(at), TAIPEI);
  await spoken.waitForTimeout(1500);
  await spoken.evaluate(() => document.getElementById('home-handle').click());
  await spoken.evaluate(() => window.__away(90_000));
  await spoken.waitForTimeout(500);
  await spoken.evaluate(at => window.__fixComes(at), TAICHUNG);
  await countyLoads(spoken, 'back soon, used with a screen reader');
  await spoken.waitForTimeout(1500);
  assert.ok((await kmTo(spoken, TAIPEI)) < 2, 'used with a screen reader: the map stays');
  await spoken.close();
  const busy = await open(TAIPEI);
  await busy.locator('#q').tap();
  await busy.evaluate(at => window.__fixComes(at), TAIPEI);
  await busy.waitForTimeout(1000);
  await busy.evaluate(() => window.__away(40 * 60_000));
  await busy.evaluate(at => window.__fixComes(at), TAICHUNG);
  await busy.waitForFunction(() => window.__asked.includes('txg'), null, { timeout: 10000 });
  await busy.waitForTimeout(1500);
  assert.ok((await kmTo(busy, TAIPEI)) < 2, 'back with search open: the map stays');
  await busy.close();
  console.log('back after a while in another city: the map follows, unless touched first or with search open');

  assert.deepEqual(errors, []);
  console.log('launch-other-city passed');
} finally {
  await browser.close();
}
