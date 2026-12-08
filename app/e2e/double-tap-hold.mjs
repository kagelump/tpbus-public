// Issue #135: on the free map, the second touch of a double tap must be kept from the system's own gestures (on iOS, holding it brings
// up the text-selection magnifier), while the map's own gestures keep working. Real touch events through CDP:
// - a first tap is left alone (its click still opens a stop, once the double-tap window has passed);
// - a double tap, or a double tap and drag, that starts on a stop zooms without opening it;
// - the second touch of a double tap is default-prevented, on the free map and in the stop view;
// - double-tap zoom and double-tap-and-drag zoom still zoom; a touch elsewhere (the search field) is never prevented.
// The magnifier itself only exists on iOS, so this checks the page's side of it; confirm the loupe is gone on an iPhone.
//   npm run dev -- --host 127.0.0.1 --port 5197 --strictPort
//   node e2e/double-tap-hold.mjs http://127.0.0.1:5197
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
const pause = ms => new Promise(r => setTimeout(r, ms));
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  await page.waitForFunction(() => window.__tpbus.view?.loaded(), null, { timeout: 30000 });
  // Every touchstart that reaches the window, and whether the page prevented it (the map's listener runs first, on its container).
  await page.evaluate(() => {
    window.__starts = [];
    window.addEventListener('touchstart', e =>
      window.__starts.push({ prevented: e.defaultPrevented, target: e.target.id || e.target.className }),
    );
  });
  const cdp = await page.context().newCDPSession(page);
  // Touches carry their own timestamps, advanced only by `wait`: MapLibre and the guard time taps from the event timestamps, and a
  // busy page or slow CDP round trips would otherwise stretch a quick double tap past MapLibre's 500 ms window.
  let clock = 0;
  const fresh = () => (clock = Date.now() / 1000); // a new gesture starts at real time
  const wait = ms => ((clock += ms / 1000), pause(ms));
  const touch = (type, x, y) =>
    cdp.send('Input.dispatchTouchEvent', { type, timestamp: clock, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const tap = async (x, y) => {
    await touch('touchStart', x, y);
    await wait(40);
    await touch('touchEnd', x, y);
  };
  const starts = () => page.evaluate(() => window.__starts.splice(0));
  const zoom = () => page.evaluate(() => window.__tpbus.view.camera().zoom);
  const settle = () => page.waitForFunction(() => !window.__tpbus.view.moving(), null, { timeout: 10000 });
  // The map starts a tap zoom a frame after the touch ends: wait for the zoom itself, not for "not moving".
  const zoomedBy = (z0, d) =>
    page
      .waitForFunction(([z0, d]) => window.__tpbus.view.camera().zoom - z0 > d, [z0, d], { timeout: 5000 })
      .then(
        () => true,
        () => false,
      );
  const free = await page.evaluate(() => window.__tpbus.screen === 'map' && !window.__tpbus.place && !window.__tpbus.route);
  assert.ok(free, 'starts on the free map');
  const [x, y] = [195, 260]; // bare map in the ?fixture launch view

  // a double tap: the first touch is left alone, the second is prevented, and the map zooms in by one step
  const before = await page.evaluate(() => ({ moving: window.__tpbus.view.moving(), zoom: window.__tpbus.view.camera().zoom }));
  let z0 = await zoom();
  fresh();
  await tap(x, y);
  await wait(120);
  await tap(x, y);
  const zoomedIn = await zoomedBy(z0, 0.8);
  await settle();
  let s = await starts();
  assert.deepEqual(
    s.map(t => t.prevented),
    [false, true],
    `first touch free, second prevented: ${JSON.stringify(s)}`,
  );
  assert.ok(
    zoomedIn,
    `double tap still zooms in (at ${x},${y}; before ${JSON.stringify(before)}; after ${JSON.stringify(
      await page.evaluate(() => ({
        place: window.__tpbus.place?.id ?? null,
        zoom: window.__tpbus.view.camera().zoom,
        starts: window.__starts,
      })),
    )}; touches ${JSON.stringify(s)})`,
  );

  // double tap and hold (the #135 gesture), then drag down: prevented on landing, and the drag still zooms
  await pause(700); // past the double-tap window: a tap this soon after the last one is a third tap, and rightly prevented too
  z0 = await zoom();
  fresh();
  await tap(x, y);
  await wait(120);
  await touch('touchStart', x, y);
  s = await starts();
  assert.deepEqual(
    s.map(t => t.prevented),
    [false, true],
    `the held second touch is prevented as it lands: ${JSON.stringify(s)}`,
  );
  await wait(700); // held still, where iOS would bring up the magnifier
  for (let i = 1; i <= 10; i++) {
    await touch('touchMove', x, y + i * 12);
    await wait(16);
  }
  await touch('touchEnd', x, y + 120);
  assert.ok(await zoomedBy(z0, 0.3), 'double-tap-and-drag still zooms');
  await settle();

  // two taps far apart are not a double tap: neither is prevented
  await pause(700);
  fresh();
  await tap(100, 200);
  await wait(120);
  await tap(300, 420);
  await settle();
  s = await starts();
  assert.deepEqual(
    s.map(t => t.prevented),
    [false, false],
    `taps 200+ px apart are two single taps: ${JSON.stringify(s)}`,
  );

  // a single tap still clicks: it opens the stop under it
  await pause(600);
  await page.evaluate(() => window.__tpbus.view.jumpTo({ zoom: Math.max(window.__tpbus.view.camera().zoom, 16) }));
  // A stop dot in the open map: below the search bar and far enough above the zero-state sheet (#328) for the 120 px drag-zoom.
  const findStop = () =>
    page.evaluate(() => {
      // GL-specific: the stop dots as GL JS drew them, by source (`view.gl` is the raw GL JS map).
      const t = window.__tpbus,
        m = t.view.gl,
        home = document.getElementById('home'),
        sheetTop = home && !home.hidden ? home.getBoundingClientRect().top : innerHeight,
        top = document.getElementById('top').getBoundingClientRect().bottom + 20;
      const pts = m
        .queryRenderedFeatures({
          layers: m
            .getStyle()
            .layers.filter(l => l.source === 'stops')
            .map(l => l.id),
        })
        .map(f => m.project(f.geometry.coordinates))
        .filter(pt => pt.y > top && pt.y < sheetTop - 140 && pt.x > 20 && pt.x < innerWidth - 70);
      return pts[0] ? { x: pts[0].x, y: pts[0].y } : null;
    });
  let stopPt = await findStop();
  assert.ok(stopPt, 'a stop dot is drawn');
  fresh();
  await tap(stopPt.x, stopPt.y);
  await page.waitForFunction(() => window.__tpbus.place, null, { timeout: 15000 });
  s = await starts();
  assert.equal(s[0]?.prevented, false, 'the tap that opened the stop was not prevented');

  // the search field is outside the map: two quick taps on it are never prevented
  await page.evaluate(() => window.__tpbus.closePlace());
  await page.waitForFunction(() => !window.__tpbus.place && window.__tpbus.screen === 'map', null, { timeout: 15000 });
  await pause(600);

  // a double tap, and a double tap and drag, that start on a stop are zooms: neither opens the stop under the first tap
  for (const drag of [false, true]) {
    await page.evaluate(() => window.__tpbus.view.jumpTo({ zoom: 16 }));
    await settle();
    stopPt = await findStop();
    assert.ok(stopPt, 'a stop dot is drawn');
    z0 = await zoom();
    fresh();
    await tap(stopPt.x, stopPt.y);
    await wait(120);
    if (drag) {
      await touch('touchStart', stopPt.x, stopPt.y);
      await wait(60);
      for (let i = 1; i <= 10; i++) {
        await touch('touchMove', stopPt.x, stopPt.y + i * 12);
        await wait(16);
      }
      await touch('touchEnd', stopPt.x, stopPt.y + 120);
    } else await tap(stopPt.x, stopPt.y);
    assert.ok(await zoomedBy(z0, 0.3), `double tap${drag ? ' and drag' : ''} on a stop zooms`);
    await settle();
    await pause(800); // past the double-tap window
    const opened = await page.evaluate(() => window.__tpbus.place?.id ?? null);
    assert.equal(opened, null, `double tap${drag ? ' and drag' : ''} on a stop leaves it closed`);
  }
  await starts();
  await starts();
  const box = await page.locator('input[type="search"], #q, input').first().boundingBox();
  assert.ok(box, 'a search field');
  fresh();
  await tap(box.x + box.width / 2, box.y + box.height / 2);
  await wait(120);
  await tap(box.x + box.width / 2, box.y + box.height / 2);
  s = await starts();
  assert.ok(s.length >= 2 && s.every(t => !t.prevented), `search field touches are left alone: ${JSON.stringify(s)}`);
  assert.deepEqual(errors, []);
  console.log('double tap and hold: second touch prevented on the free map; zoom, drag-zoom, stop tap and search field unaffected');
} finally {
  await browser.close();
}
