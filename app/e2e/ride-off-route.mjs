// A followed bus that goes off its modelled route keeps the route on the map (muted) and the rider's stop in the banner, and the
// ride's own line comes back as soon as the bus is on the route again.
//   npm run dev -- --host 127.0.0.1 --port 5330 --strictPort
//   CHROME=/opt/pw-browsers/chromium node e2e/ride-off-route.mjs http://127.0.0.1:5330/?fixture
// The live bus feeds are replaced by an empty feed; one synthetic bus is fed straight to the predictor, on the route, then off it (and
// quiet there), then back on it.
// Renderer-neutral but for one marked check: the ride's line is read as the app asked for it, through window.__tpbus.view (ui/view-hook.ts).
// Only `drawn` and the line's paint are read from the GL JS map (`view.gl`, its `ride-ahead` layer).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5330/');
url.searchParams.set('fixture', '');
const ROUTE = 'tpe:R810', // 敦化幹線
  DIR = 0,
  PATTERN = `${ROUTE}:${DIR}`,
  VEHICLE = 'tpe:E2E-186';
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
fs.mkdirSync('e2e/out', { recursive: true });
const context = await browser.newContext({ viewport: { width: 390, height: 780 }, locale: 'zh-TW', isMobile: true, hasTouch: true });
// live buses on (the ride needs them)
await context.addInitScript(() => {
  try {
    const k = 'tpbus.settings.v1';
    localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k) || '{}'), showBuses: true }));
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
const shot = name => page.screenshot({ path: `e2e/out/issue186-${name}.png` });

/** Feed fixes at a chosen publication time: each `[s metres along the route, metres to its left, seconds before publication]`. */
const feed = (now, fixes) =>
  page.evaluate(
    ({ now, fixes, PATTERN, ROUTE, DIR, VEHICLE }) => {
      const pr = window.__tpbus.predictor,
        sh = pr.shapeFor(PATTERN);
      const at = s => {
        let k = 0;
        while (k < sh.n - 2 && sh.cum[k + 1] < s) k++;
        const a = sh.vertex(k),
          b = sh.vertex(k + 1),
          l = sh.cum[k + 1] - sh.cum[k] || 1,
          u = Math.max(0, Math.min(1, (s - sh.cum[k]) / l)),
          dx = (b.x - a.x) / l,
          dy = (b.y - a.y) / l;
        return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, dx, dy };
      };
      const out = fixes.map(([s, left, ago]) => {
        const p = at(s),
          x = p.x - p.dy * left,
          y = p.y + p.dx * left;
        return {
          vehicle: VEHICLE,
          source: 'tpe',
          routeId: ROUTE,
          pathId: null,
          dir: DIR,
          lat: sh.frame.lat(y),
          lon: sh.frame.lon(x),
          speedMps: 6,
          azDeg: ((Math.atan2(p.dx, p.dy) * 180) / Math.PI + 360) % 360,
          t: now - ago * 1000,
          status: 'normal',
        };
      });
      const report = pr.ingest({ source: 'tpe', publishedAt: now, receivedAt: now, fixes: out, dropped: {} });
      // how far the fixes are from the route anywhere along it
      const lateral = out.map(f => Math.min(...sh.project(f.lat, f.lon).map(c => c.lateralM)));
      return { accepted: report.accepted, lateral, newest: Math.max(...out.map(f => f.t)) };
    },
    { now, fixes, PATTERN, ROUTE, DIR, VEHICLE },
  );
/** The ride's line and banner as the page has them (installed in the page as `window.__ride186`, so waits can poll it too). */
const installRideLine = () =>
  page.evaluate(() => {
    window.__ride186 = () => {
      const t = window.__tpbus,
        v = t.view,
        line = v.rideAhead(),
        box = document.getElementById('map').getBoundingClientRect(),
        r = t.ride();
      // the visible band: under the ride banner and above the sheet (the map's padding), not the whole map behind them
      const pad = v.padding();
      const inBox = p => {
        const { x, y } = v.project(p);
        return x >= 0 && y >= pad.top && x <= box.width && y <= box.height - pad.bottom;
      };
      const onScreen = (line?.points ?? []).filter(inBox).length;
      // GL JS: the line is drawn, not only asked for
      const drawn = v.gl ? (v.gl.getLayer('ride-ahead') ? v.gl.queryRenderedFeatures({ layers: ['ride-ahead'] }).length : 0) : onScreen;
      return {
        riding: !!r,
        // the entry flight has finished, and the camera (a leg's fit) is at rest
        flown: !!r && performance.now() - r.flight.at >= r.flight.ms && !v.moving(),
        // the followed bus is on screen (the camera has caught up with it)
        busShown: !!r?.lastBus && inBox([r.lastBus.displayLon, r.lastBus.displayLat]),
        features: line ? 1 : 0,
        muted: line?.muted ?? null,
        points: line?.points.length ?? 0,
        rendered: Math.min(onScreen, drawn),
        quality: r?.lastBus?.quality ?? null,
        title: document.getElementById('ride-title').textContent,
        sub: document.getElementById('ride-sub').hidden ? '' : document.getElementById('ride-sub').textContent,
      };
    };
  });
const rideLine = () => page.evaluate(() => window.__ride186());
const waitForRide = async (phase, fn) => {
  try {
    await wait(fn);
  } catch (error) {
    throw new Error(`${phase}: ${JSON.stringify(await rideLine())}`, { cause: error });
  }
};

try {
  await page.goto(url.href);
  await wait(() => window.__tpbus?.view?.loaded() && window.__tpbus.index && !document.getElementById('loading'), null, 60000);
  await installRideLine();
  // the stop a third of the way along the route; the bus starts 700 m before it
  const pick = await page.evaluate(
    ({ ROUTE, DIR }) => {
      const t = window.__tpbus,
        seq = t.index.sequences[`${ROUTE}:${DIR}`],
        occ = Math.floor(seq.length / 3);
      t.openRouteDetail(ROUTE, DIR, { contextLocationId: seq[occ].locationId });
      return { occ, name: t.index.locations[seq[occ].locationId].name };
    },
    { ROUTE, DIR },
  );
  // the selected stop's distance along the route, and the stop before it
  const [prevS, stopS] = await page
    .waitForFunction(
      ({ PATTERN, occ }) => {
        const sh = window.__tpbus.predictor?.shapeFor(PATTERN);
        return sh && sh.quality === 'road' && window.__tpbus.route?.selectedOccurrence === occ ? [sh.stopS[occ - 1], sh.stopS[occ]] : null;
      },
      { PATTERN, occ: pick.occ },
      { timeout: 60000, polling: 250 },
    )
    .then(h => h.jsonValue());
  const s0 = stopS - 700;
  /**
   * With the bus at `s`, is the selected stop the next one? The bus only moves on (the fixes are exact; the view's estimate runs a few tens
   * of metres ahead while the page catches up), so a stop already behind it stays behind; one ahead must be clear of that.
   */
  const pickIsNext = s => {
    if (prevS < s) return true;
    assert.ok(prevS - s > 50, `the stop before the selected one (at ${prevS} m) is too near ahead of the bus (${s} m) to tell`);
    return false;
  };
  // Jump wall time between observations but let it tick normally within each phase: the real bus view uses elapsed time to fade in.
  // Leave performance.now and requestAnimationFrame on the real browser clock for the ride camera and map.
  await page.evaluate(() => {
    const realNow = Date.now;
    let offset = 0;
    Date.now = () => realNow() + offset;
    window.__advanceRideClock = t => {
      offset += Math.max(0, t - Date.now());
    };
  });
  const epoch = await page.evaluate(() => Date.now());
  const onRoute = await feed(epoch, [
    [s0 - 360, 0, 70],
    [s0 - 180, 0, 40],
    [s0, 0, 10],
  ]);
  assert.equal(onRoute.accepted, 3, 'the on-route fixes are accepted');
  await wait(() => !document.getElementById('ride-fab')?.hidden);
  await page.locator('#ride-fab').click();
  // the entry flight has landed on the bus and the road ahead is on screen
  await waitForRide('entry', () => {
    const l = window.__ride186();
    return !!window.__tpbus.ride()?.lastBus && l.flown && l.title.startsWith('下一站') && l.features === 1 && l.rendered > 0;
  });
  const before = await rideLine();
  console.log('on route:', JSON.stringify(before));
  assert.equal(before.features, 1);
  assert.notEqual(before.muted, true, 'on the route the line is the road ahead');
  // The selected stop is named with its distance: on the one line when it is the next stop, else below.
  const namesPick = (l, next) =>
    next ? l.title.startsWith(`下一站下車：${pick.name} · `) && l.sub === '' : l.sub.startsWith(`你的站 ${pick.name}：`);
  assert.ok(namesPick(before, pickIsNext(s0)), JSON.stringify(before));
  await shot('1-on-route');

  const playbackDelay = await page.evaluate(() => Date.now() - window.__tpbus.view.fleetView().playTime);
  const playAt = t => page.evaluate(t => window.__advanceRideClock(t), t + playbackDelay);
  // Two fixes 120 m to the side, well after the previous fix so the predictor does not reject them as a GPS jump.
  const offAt = Math.max(onRoute.newest + 18_000, await page.evaluate(() => Date.now()));
  const off = await feed(offAt, [
    [s0 + 60, 120, 4],
    [s0 + 80, 120, 0],
  ]);
  assert.equal(off.accepted, 2, 'the off-route fixes are accepted');
  assert.ok(Math.min(...off.lateral) > 100, `the off-route fixes are off the route: ${off.lateral}`);
  // Let the real view re-anchor just after the second fix, independent of how long graphics and fixture downloads took.
  await playAt(off.newest + 1000);
  // the banner says so, and once the camera has settled on the bus the muted route is drawn and on screen with it: the bus is framed with
  // the route beside it, not centred alone with the route 120 m away off the side of a phone screen (checked only mid-flight, this flaked)
  await waitForRide('off route', () => {
    const l = window.__ride186();
    return l.quality === 'offRoute' && l.title === '未依路線行駛' && l.muted === true && l.flown && l.busShown && l.rendered > 0;
  });
  const during = await rideLine();
  console.log('off route:', JSON.stringify(during));
  assert.equal(during.title, '未依路線行駛', 'the title says the bus is off its route');
  assert.equal(during.sub, `你的站 ${pick.name}`, 'the selected stop stays in the banner, with no count or time');
  assert.equal(during.features, 1, 'the route is still drawn');
  assert.equal(during.muted, true, 'the route is drawn muted while the bus is off it');
  assert.ok(during.points > before.points, 'the muted line is the whole route, not the road ahead');
  assert.ok(during.busShown && during.rendered > 0, 'the muted route is on screen with the bus');
  const paint = await page.evaluate(() => {
    const m = window.__tpbus.view.gl;
    return (
      m && {
        visible: m.getLayoutProperty('ride-ahead', 'visibility') !== 'none',
        opacity: m.getPaintProperty('ride-ahead', 'line-opacity'),
      }
    );
  });
  if (paint) {
    // GL JS: the muted line is drawn faint
    assert.ok(paint.visible);
    assert.deepEqual(paint.opacity?.[0], 'case', 'the line opacity depends on whether it is muted');
  }
  await shot('2-off-route');

  // Sample after the banner's 60 s quiet threshold but before the bus's hide limit (90 s for these reports).
  await playAt(off.newest + 75_000);
  await waitForRide('quiet off route', () => /^GPS \d+ 秒未更新$/.test(window.__ride186().sub));
  const quiet = await rideLine();
  console.log('quiet off route:', JSON.stringify(quiet));
  assert.equal(quiet.title, '未依路線行駛', 'a quiet off-route bus keeps its off-route title');
  assert.equal(quiet.muted, true, 'and its route stays drawn muted');
  // Past its hide limit and the 90 s stale threshold: the ridden bus is never hidden, but the banner says it stopped reporting. What the
  // ride step is handed each frame is the View's own output: the bus must still be in it, not only in the ride's last copy.
  await playAt(off.newest + 95_000);
  await waitForRide('silent off route', () => {
    const l = window.__ride186();
    return l.quality === 'stale' && l.sub === '這班車已停止回報';
  });
  const silent = await rideLine();
  console.log('silent off route:', JSON.stringify(silent));
  // GL-specific: the GL bus layer draws the ridden bus from its track, which the fleet coordinator still sends (pinned, contract §7).
  const input = await page.evaluate(
    vehicle => window.__tpbus.diagnostics.gl().buses.lastBuses?.find(b => b.id === vehicle && b.fade > 0)?.id ?? null,
    VEHICLE,
  );
  assert.equal(input, VEHICLE, 'the map still draws the ridden bus');
  assert.equal(silent.title, '未依路線行駛', 'and keeps its off-route title');
  assert.equal(silent.muted, true, 'and its route stays drawn muted');

  // A fresh fix after the quiet period puts the bus back on its road, without rewinding the test clock.
  const back = await feed(off.newest + 105_000, [[s0 + 200, 0, 0]]);
  assert.equal(back.accepted, 1);
  await playAt(back.newest + 1000);
  await waitForRide('back on route', () => {
    const l = window.__ride186();
    return l.quality !== 'offRoute' && l.title.startsWith('下一站') && l.muted !== true && l.features === 1;
  });
  const after = await rideLine();
  console.log('back on route:', JSON.stringify(after));
  assert.notEqual(after.muted, true, 'back on the route the line is the road ahead again');
  assert.ok(namesPick(after, pickIsNext(s0 + 200)), JSON.stringify(after));
  await shot('3-back-on-route');

  // ending the ride (the follow button at the ride's own zoom) clears the ride's line
  await page.locator('#ride-fab').click();
  await wait(() => {
    const l = window.__ride186();
    return !l.riding && l.features === 0;
  });
  assert.deepEqual(errors, []);
  console.log('issue186 ride off route: ok');
} finally {
  await browser.close();
}
