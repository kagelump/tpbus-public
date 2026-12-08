// The low-power follow mode (docs/low-power-ride-design.md): entering and leaving it, a WebGL context loss during the ride and one that
// the ride ends in, a pinch on a standing bus, a cleared canvas, all GPS lost with countdowns showing, and the normal ride unchanged.
//   npm run dev -- --host 127.0.0.1 --port 5331 --strictPort
//   CHROME=/opt/pw-browsers/chromium node e2e/low-power-ride.mjs http://127.0.0.1:5331/?fixture
// The live bus feeds are replaced by an empty feed; one synthetic bus is fed straight to the predictor.
// Renderer-neutral: the ride's camera, the buses and the countdowns are read through window.__tpbus.view (ui/view-hook.ts), not
// AppMap. The low-power basemap style (building, POI and countdown layers, pixel ratio) and the WebGL context loss are GL JS drawing,
// read on `view.gl` by layer id: a GL JS backend keeps those ids, or a later step ports these checks.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5331/');
url.searchParams.set('fixture', '');
const ROUTE = 'tpe:R810', // 敦化幹線
  DIR = 0,
  PATTERN = `${ROUTE}:${DIR}`,
  VEHICLE = 'tpe:E2E-LOW';
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
// The base map's points of interest (core/ride-power.ts RIDE_HIDDEN_SYMBOLS) are in the full base style, which comes with its sprite and
// fonts (public/map); the public repo's stand-in style has none, and there the flow checks that the ride did not add one.
const POI = fs.existsSync(new URL('../public/map', import.meta.url));
// The countdowns need the bundled signal data (a checkout without it reports the lost-GPS check not run) and a modelled plan in force,
// which the wall clock decides: the clock is pinned (it keeps running) to the mid-plan weekday tsdm-signal-heads uses, Wed 2026-12-02
// 10:30 Taipei. Re-pick the date if the bundle's calendar moves past it.
const SIGNALS = fs.existsSync(new URL('../public/geo/signal-state.json', import.meta.url));
const poiHidden = POI ? 'none' : 'absent',
  poiShown = POI ? 'visible' : 'absent';
fs.mkdirSync('e2e/out', { recursive: true });
const context = await browser.newContext({
  viewport: { width: 390, height: 780 },
  deviceScaleFactor: 3,
  locale: 'zh-TW',
  isMobile: true,
  hasTouch: true,
});
await context.addInitScript(() => {
  try {
    const k = 'tpbus.settings.v1';
    localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k) || '{}'), showBuses: true, lowPowerRide: true }));
  } catch {}
});
const emptyFeed = gzipSync(JSON.stringify({ EssentialInfo: { UpdateTime: '' }, BusInfo: [] }));
await context.route(/\/GetBusData\.gz(\?|$)/, route =>
  route.fulfill({
    status: 200,
    headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' },
    body: emptyFeed,
  }),
);
const page = await context.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
const wait = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 100 });
const shot = name => page.screenshot({ path: `e2e/out/low-power-${name}.png` });
const zoomRide = zoom =>
  page.evaluate(zoom => {
    const t = window.__tpbus;
    t.ride().touched = true;
    t.view.jumpTo({ zoom }, { user: true }); // a pinch: the ride keeps the new zoom
  }, zoom);

/** What the map and the bus canvas look like now. */
const state = () =>
  page.evaluate(() => {
    const t = window.__tpbus,
      v = t.view,
      m = v.gl,
      camera = v.camera(),
      cv = v.fleetCanvas();
    let inked = 0;
    if (cv && cv.width) {
      const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) inked++;
    }
    const r = t.ride();
    return {
      riding: !!r,
      flown: !!r && performance.now() - r.flight.at >= r.flight.ms && !v.moving(),
      low: !!r?.profile?.lowPower,
      pitch: camera.pitch,
      zoom: camera.zoom,
      solid: m.getLayoutProperty('building-3d', 'visibility') ?? 'visible',
      flatMax: m.getLayer('building')?.maxzoom,
      poi: m.getLayer('poi_r20') ? (m.getLayoutProperty('poi_r20', 'visibility') ?? 'visible') : 'absent',
      pixelRatio: m.getPixelRatio(),
      sigCd: m.getLayoutProperty('sig-cd', 'visibility') ?? 'visible',
      badges: v.signalBadges().length,
      inked,
      writable: !!m.style?._loaded,
    };
  });

/** Feed the synthetic bus a fix every 2 s at `window.__e2eBus.speed` m/s along the route, from `s0`. */
const startFeeder = s0 =>
  page.evaluate(
    ({ PATTERN, ROUTE, DIR, VEHICLE, s0 }) => {
      const pr = window.__tpbus.predictor,
        sh = pr.shapeFor(PATTERN);
      const at = s => {
        let k = 0;
        while (k < sh.n - 2 && sh.cum[k + 1] < s) k++;
        const a = sh.vertex(k),
          b = sh.vertex(k + 1),
          l = sh.cum[k + 1] - sh.cum[k] || 1,
          u = Math.max(0, Math.min(1, (s - sh.cum[k]) / l));
        return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, dx: (b.x - a.x) / l, dy: (b.y - a.y) / l };
      };
      const fix = (s, t, speed) => {
        const p = at(s);
        return {
          vehicle: VEHICLE,
          source: 'tpe',
          routeId: ROUTE,
          pathId: null,
          dir: DIR,
          lat: sh.frame.lat(p.y),
          lon: sh.frame.lon(p.x),
          speedMps: speed,
          azDeg: ((Math.atan2(p.dx, p.dy) * 180) / Math.PI + 360) % 360,
          t,
          status: 'normal',
        };
      };
      const B = (window.__e2eBus = { s: s0, speed: 8, last: Date.now() });
      const now = Date.now();
      pr.ingest({
        source: 'tpe',
        publishedAt: now,
        receivedAt: now,
        fixes: [fix(s0 - 32, now - 4000, 8), fix(s0 - 16, now - 2000, 8), fix(s0, now, 8)],
        dropped: {},
      });
      setInterval(() => {
        const t = Date.now();
        B.s += (B.speed * (t - B.last)) / 1000;
        B.last = t;
        pr.ingest({ source: 'tpe', publishedAt: t, receivedAt: t, fixes: [fix(B.s, t, B.speed)], dropped: {} });
      }, 2000);
    },
    { PATTERN, ROUTE, DIR, VEHICLE, s0 },
  );
const ride = async () => {
  await wait(() => !document.getElementById('ride-fab')?.hidden);
  await page.locator('#ride-fab').click();
  await wait(() => {
    const r = window.__tpbus.ride();
    // flown, a ride step has run since the flight ended, and the leg's fit is at rest (on a slow runner the state could otherwise be read
    // mid-fit)
    return !!r?.lastBus && r.lastStep - r.flight.at >= r.flight.ms && !window.__tpbus.view.moving();
  });
};
/** Lose the WebGL context, run `during` while it is gone, then restore it and wait for the rebuilt style. */
const loseContext = async during => {
  await page.evaluate(() => {
    const gl = window.__tpbus.view.gl.painter.context.gl;
    window.__e2eLose = gl.getExtension('WEBGL_lose_context');
    window.__e2eLose.loseContext();
  });
  await wait(() => !window.__tpbus.view.gl.style?._loaded);
  if (during) await during();
  await page.evaluate(() => window.__e2eLose.restoreContext());
  await wait(() => !!window.__tpbus.view.gl.style?._loaded, null, 30000);
  await page.waitForTimeout(500);
};

try {
  await page.clock.install({ time: new Date('2026-12-02T02:30:00Z') });
  await page.goto(url.href);
  await wait(() => window.__tpbus?.view?.loaded() && window.__tpbus.index && !document.getElementById('loading'), null, 60000);
  const dpr = await page.evaluate(() => devicePixelRatio);
  const occ = await page.evaluate(
    ({ ROUTE, DIR }) => {
      const t = window.__tpbus,
        seq = t.index.sequences[`${ROUTE}:${DIR}`],
        occ = Math.floor(seq.length / 3);
      t.openRouteDetail(ROUTE, DIR, { contextLocationId: seq[occ].locationId });
      return occ;
    },
    { ROUTE, DIR },
  );
  const stopS = await page
    .waitForFunction(
      ({ PATTERN, occ }) => {
        const sh = window.__tpbus.predictor?.shapeFor(PATTERN);
        return sh && sh.quality === 'road' && window.__tpbus.route?.selectedOccurrence === occ ? sh.stopS[occ] : null;
      },
      { PATTERN, occ },
      { timeout: 60000, polling: 250 },
    )
    .then(h => h.jsonValue());
  const before = await state();
  assert.equal(before.solid, 'visible');
  assert.equal(before.pixelRatio, dpr);
  await startFeeder(stopS - 900);

  // ---- entering: top down, flat, unmasked, at most 2x, countdowns on the canvas
  await ride();
  let s = await state();
  console.log('low-power ride:', JSON.stringify(s));
  assert.ok(s.low, 'the ride took the low-power profile');
  assert.equal(Math.round(s.pitch), 0, 'top down');
  assert.equal(s.solid, 'none', 'no 3D buildings');
  assert.equal(s.flatMax, 24, 'flat buildings at every zoom');
  assert.equal(s.poi, poiHidden, 'points of interest hidden');
  assert.equal(s.pixelRatio, Math.min(dpr, 2));
  assert.equal(s.sigCd, 'none', 'countdowns are drawn on the canvas, not the map');
  assert.ok(s.inked > 0, 'the bus is drawn');
  await shot('1-ride');

  // ---- a moving bus keeps changing its footprint while the camera stays fixed
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(500);
    // never quiet long enough to sleep (core/ride-power.ts rideMaySleep)
    const { quietFor, afterMs } = await page.evaluate(() => ({
      quietFor: window.__tpbus.view.fleetQuietMs(),
      afterMs: window.__tpbus.ride().profile.idleSleep?.afterMs,
    }));
    assert.ok(quietFor !== null && afterMs > 0, `the bus layer reports its quiet time (${quietFor}) and may sleep (${afterMs})`);
    assert.ok(quietFor < afterMs, `moving, the layer is not idle (quiet for ${Math.round(quietFor)} of ${afterMs} ms)`);
  }

  // ---- a pinch around a standing bus redraws the footprint at its new size
  await page.evaluate(() => (window.__e2eBus.speed = 0));
  await page.waitForTimeout(8000); // the predictor brings the bus to a stop
  const still = await state();
  await zoomRide(still.zoom + 1);
  await wait(z => window.__tpbus.view.camera().zoom > z + 0.9, still.zoom);
  await page.waitForTimeout(600);
  const zoomed = await state();
  console.log('pinch on a standing bus:', still.inked, '→', zoomed.inked);
  assert.ok(zoomed.inked > still.inked * 1.5, `the footprint grew with the zoom (${still.inked} → ${zoomed.inked} px)`);
  await page.locator('#ride-fab').click();
  await page.waitForTimeout(1000);

  // ---- a cleared canvas with nothing else changed is drawn again
  await page.evaluate(() => window.__tpbus.view.clearFleetCanvas());
  await page.waitForTimeout(800);
  s = await state();
  assert.ok(s.inked > 0, 'the canvas is drawn again after being cleared, though nothing moved');

  // ---- all GPS lost: countdowns stay on the canvas
  if (SIGNALS)
    await wait(() => window.__tpbus.view.signalBadges().length > 0, null, 20000).catch(e => {
      throw new Error(`no countdown badge within 20 s at the pinned clock: is it inside the signal bundle's calendar? (${e.message})`);
    });
  if (SIGNALS) {
    // zoomed out (a pinch leaves the ride there), so the heads ahead, and their countdowns, are on screen
    await zoomRide(14);
    await wait(() => window.__tpbus.view.camera().zoom < 14.5);
    await page.waitForTimeout(600);
    const onScreen = await page.evaluate(() => {
      const v = window.__tpbus.view,
        box = document.getElementById('map').getBoundingClientRect();
      return v.signalBadges().some(b => {
        const q = v.project([b.lon, b.lat]);
        return q.x > 0 && q.y > 50 && q.x < box.width && q.y < box.height;
      });
    });
    assert.ok(onScreen, 'a countdown is on screen');
    await page.evaluate(() => {
      const v = window.__tpbus.view.fleetView();
      window.__e2eFrame = v.frame;
      v.frame = () => [];
    });
    await page.waitForTimeout(1500);
    s = await state();
    assert.ok(s.inked > 0, 'with no bus to draw, the countdown badges are still drawn');
    // a ticking countdown redraws the canvas but is not motion: the layer still goes idle
    await page.waitForTimeout(2500);
    const quietFor = await page.evaluate(() => window.__tpbus.view.fleetQuietMs());
    assert.ok(
      quietFor !== null && quietFor > 1500,
      `still with a countdown ticking, the layer sleeps (quiet for ${Math.round(quietFor)} ms)`,
    );
    await page.evaluate(() => {
      window.__tpbus.view.fleetView().frame = window.__e2eFrame;
    });
    await page.locator('#ride-fab').click();
    await page.waitForTimeout(1000);
  } else console.log('not-run: the lost-GPS countdown check needs app/public/geo/signal-state.json, which this checkout does not have');

  // ---- a context loss during the ride: the rebuilt style is low-power again
  await loseContext();
  s = await state();
  console.log('after a context loss mid-ride:', JSON.stringify(s));
  assert.ok(s.riding && s.writable);
  assert.equal(s.solid, 'none');
  assert.equal(s.flatMax, 24);
  assert.equal(s.poi, poiHidden);
  assert.equal(s.sigCd, 'none');

  // ---- the ride ends while the context is lost: the rebuilt style is the normal map
  await loseContext(() => page.keyboard.press('Escape'));
  await wait(() => !window.__tpbus.diagnostics.follow());
  await page.waitForTimeout(1000);
  s = await state();
  console.log('after a ride ended during a context loss:', JSON.stringify(s));
  assert.equal(s.solid, 'visible', '3D buildings back');
  assert.equal(s.flatMax, before.flatMax, 'the flat layer back to its stylesheet zoom range, not the snapshot');
  assert.equal(s.poi, poiShown);
  assert.equal(s.pixelRatio, dpr);
  await shot('2-after');

  // ---- normal-power Smart Follow restores pitched styling
  await page.evaluate(() => document.getElementById('lowpowerbtn').click());
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('tpbus.settings.v1')).lowPowerRide), false);
  await page.evaluate(() => (window.__e2eBus.speed = 8));
  await ride();
  s = await state();
  console.log('normal ride:', JSON.stringify(s));
  assert.ok(!s.low);
  // the renderer's tilted level (core/fit TILTED_PITCH_DEG, 52°, as native) since step 3.6d; MapAdapter pitched to the profile's 55°
  assert.ok(s.pitch >= 50, 'the pitched Smart Follow camera');
  assert.equal(s.solid, 'visible');
  assert.equal(s.flatMax, before.flatMax);
  assert.equal(s.pixelRatio, dpr);
  assert.equal(s.sigCd, 'none', 'Smart Follow countdowns stay on the overlay');
  await shot('3-normal');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS low-power ride');
} finally {
  await browser.close();
}
