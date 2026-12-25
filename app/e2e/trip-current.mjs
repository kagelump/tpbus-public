// A started trip stays current (features/trip/controller), on ?fixture data with the stop's arrivals replaced: hidden, it asks for nothing;
// back, at once, with the last time and its age until the answer. The bus that pulled in keeps its times; on it, the sheet names its route
// and what is left before anything else does; left behind, it says so. No page errors.
//   node e2e/trip-current.mjs http://127.0.0.1:5199 [folder for screenshots] [language]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startClockAt } from './clock-lib.mjs';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5199/');
url.searchParams.set('fixture', '');
const shots = process.argv[3];
const locale = process.argv[4] || 'en-US';
const zh = locale !== 'en-US';
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
try {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 780 },
    ...(shots ? { deviceScaleFactor: 2 } : {}),
    hasTouch: true,
    isMobile: true,
    locale,
    permissions: ['geolocation'],
  });
  const page = await ctx.newPage();
  // A clock the flow can move on: time and the stamps of location fixes together. And a page it can hide.
  await page.addInitScript(() => {
    const now = Date.now;
    window.__later = 0;
    Date.now = () => now() + window.__later;
    const watch = Geolocation.prototype.watchPosition;
    Geolocation.prototype.watchPosition = function (ok, ...rest) {
      return watch.call(this, p => ok({ coords: p.coords, timestamp: p.timestamp + window.__later }), ...rest);
    };
    window.__hide = v => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => v });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (v ? 'hidden' : 'visible') });
      document.dispatchEvent(new Event('visibilitychange'));
    };
  });
  await startClockAt(page, '10:30');
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  // Two stops of one fixture route, nine stops apart. You stand at the first.
  await ctx.setGeolocation({ latitude: 25.04, longitude: 121.55, accuracy: 10 });
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  const way = await page.evaluate(() => {
    const { sequences, locations } = window.__tpbus.index;
    for (const [key, seq] of Object.entries(sequences)) {
      if (!key.startsWith('tpe:') || seq.length < 16) continue;
      const at = seq.slice(2, 12).map(v => locations[v.locationId]);
      if (at.every(Boolean)) return { key, stops: at.map(l => ({ name: l.name, lat: l.lat, lon: l.lon })) };
    }
    return null;
  });
  assert.ok(way, 'a fixture route with ten stops');
  let [board, next] = way.stops;
  const end = way.stops.at(-1);
  let nudge = 0.00001;
  const stand = async (p, n = 3) => {
    for (let i = 0; i < n; i++) {
      nudge = -nudge;
      await ctx.setGeolocation({ latitude: p.lat + nudge, longitude: p.lon, accuracy: 10 });
      await page.waitForTimeout(300);
    }
  };
  const later = ms => page.evaluate(m => void (window.__later += m), ms);
  // Every route of the stop comes in `minutes`, as of now; `hold`: the answer waits for `release`.
  await page.evaluate(() => {
    const feed = (window.__feed = { asked: 0, minutes: 14, hold: false, release: null });
    window.__tpbus.data.arrivals = async ids => {
      if (ids.length !== 1) return { arrivals: [], fetchedAt: Date.now() }; // the home sheet's own
      feed.asked++;
      if (feed.hold) await new Promise(r => (feed.release = r));
      const now = Date.now();
      const arrivals = ids.flatMap(id =>
        (window.__tpbus.index.visitsByLocation[id] ?? []).map(v => ({
          ...v,
          status: 'eta',
          etaSeconds: (feed.minutes + (feed.own && v.routeId !== feed.own ? 6 : 0)) * 60, // the trip's own bus first
          sourceUpdatedAt: now,
        })),
      );
      return { arrivals, fetchedAt: now, sourceUpdatedAt: now };
    };
  });
  const feed = o => page.evaluate(x => void Object.assign(window.__feed, x), o);
  const text = () => page.evaluate(() => document.querySelector('#trip-sheet .tp-now-box').innerText.replace(/\s+/g, ' '));
  const says = re => page.waitForFunction(r => new RegExp(r).test(document.querySelector('#trip-sheet .tp-now-box')?.innerText.replace(/\s+/g, ' ')), re.source, { timeout: 10000 }).catch(async () => assert.fail(`not ${re}: ${await text()}`)); // prettier-ignore
  const shot = async name => {
    if (!shots) return;
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(shots, `${zh ? 'zh' : 'en'}-${name}.png`) });
  };
  const start = async () => {
    await stand(board);
    await page.evaluate(e => window.__tpbus.openPlan({ kind: 'place', name: e.name, lat: e.lat, lon: e.lon }), end);
    await page
      .locator('#plan-sheet .pl-state-btn[data-act="locate"]')
      .click({ timeout: 1500 })
      .catch(() => {});
    await page.waitForFunction(() => window.__tpbus.planView?.status === 'live', null, { timeout: 60000 });
    const key = await page.evaluate(() => {
      const v = window.__tpbus.planView;
      return v.rows[v.itineraries.findIndex(i => i.legs.filter(l => l.kind === 'bus').length === 1)]?.key;
    });
    assert.ok(key, 'an option by one bus');
    await page.locator(`#plan-sheet .pl-option[data-key="${key}"]`).tap();
    await page.locator('#plan-sheet .pl-start').click();
    await page.locator('#trip-sheet .tp-panel').waitFor();
    // To the stop the option boards at.
    [board, next] = await page.evaluate(() => {
      const { index, tripState } = window.__tpbus;
      const l = tripState.itinerary.legs.find(l => l.kind === 'bus');
      return index.sequences[`${l.routeId}:${l.direction}`].slice(l.boarding, l.boarding + 2).map(v => index.locations[v.locationId]);
    });
    await page.evaluate(() => void (window.__feed.own = window.__tpbus.tripState.itinerary.legs.find(l => l.kind === 'bus').routeId));
    await stand(board);
    await page.waitForFunction(() => window.__tpbus.tripState?.stage === 'wait', null, { timeout: 15000 });
  };
  const min = zh ? '分' : 'min';
  // A route's number opens the route at a stop, and the way back is the trip, still going.
  const opensRouteAt = async (number, stop, back) => {
    await number.tap();
    await page.waitForFunction(() => window.__tpbus.screen === 'route', null, { timeout: 10000 });
    const at = await page.evaluate(() => {
      const { index, navigation } = window.__tpbus;
      const f = navigation.current;
      return index.locations[index.sequences[`${f.routeId}:${f.direction}`][f.selectedOccurrence].locationId].name;
    });
    assert.equal(at, stop.name, 'the stop it opens at');
    await page.locator('#trip-pill.is-away .tp-dest').waitFor();
    await back();
    await page.locator('#trip-sheet .tp-panel').waitFor();
    assert.ok(await page.evaluate(() => window.__tpbus.tripState), 'the trip goes on');
  };
  const browserBack = () => page.evaluate(() => history.back());
  const pill = () => page.locator('#trip-pill.is-away .tp-dest').tap();

  // ---- The phone locked for five minutes.
  await start();
  await says(new RegExp(`14 ?${min}`));
  await shot('1-waiting');
  await opensRouteAt(page.locator('#trip-sheet .tp-row .tp-badge.is-main'), board, browserBack);
  await opensRouteAt(page.locator('#trip-sheet button.pl-ride').first(), board, pill);
  await page.evaluate(() => window.__hide(true));
  await page.waitForTimeout(500);
  const asked = await page.evaluate(() => window.__feed.asked);
  await page.waitForTimeout(22000);
  assert.equal(await page.evaluate(() => window.__feed.asked), asked, 'hidden, nothing is asked for');
  await later(5 * 60000 - 22500);
  await feed({ hold: true, minutes: 9 });
  await page.evaluate(() => window.__hide(false));
  await says(zh ? /約 9 分\s*5 分鐘前更新/ : /~9 min\s*updated 5 min ago/);
  assert.equal(await page.evaluate(() => window.__feed.asked), asked + 1, 'back, it asks at once');
  await shot('2-unlocked');
  await page.evaluate(() => {
    window.__feed.hold = false;
    window.__feed.release();
  });
  await says(new RegExp(`(^|\\D)9 ?${min}`));

  // ---- The bus pulls in; the feed goes on to the next one, and the rider is still at the stop three minutes later.
  const poll = async () => {
    await page.evaluate(() => (window.__hide(true), window.__hide(false)));
    await page.waitForTimeout(300);
  };
  await feed({ minutes: 0 });
  await poll();
  const arriving = zh ? /進站/ : /Arriving/;
  await says(arriving);
  await feed({ minutes: 18 });
  await poll();
  await says(arriving);
  await later(3 * 60000);
  await poll();
  await stand(board);
  await says(zh ? /上一班已離站/ : /That bus has left/);
  await says(/18/);
  await shot('3-left');

  // ---- The next one: on board before anything names it, with its own arrival.
  await feed({ minutes: 0 });
  await poll();
  await says(arriving);
  const due = await page.evaluate(() => window.__tpbus.tripState.itinerary.arriveAt);
  await feed({ minutes: 20 });
  await poll();
  await later(20000);
  // 105 and 140 m along: nearer than the plain "left at bus speed" rule asks for.
  const m = Math.hypot((next.lat - board.lat) * 111195, (next.lon - board.lon) * 100800);
  const along = d => ({ lat: board.lat + ((next.lat - board.lat) * d) / m, lon: board.lon + ((next.lon - board.lon) * d) / m });
  await stand(along(105));
  assert.equal(await page.evaluate(() => window.__tpbus.tripState.stage), 'wait', 'one place is not the ride yet');
  await later(6000);
  await stand(along(140));
  await page.waitForFunction(() => window.__tpbus.tripState?.stage === 'ride', null, { timeout: 10000 });
  await says(zh ? /約 \d+ 站/ : /~\d+ stops/);
  assert.equal(await page.evaluate(() => window.__tpbus.tripState.itinerary.arriveAt), due, 'its times are kept');
  assert.equal(await page.locator('#trip-sheet .tp-ridehead .tp-badge.is-main').count(), 1, 'its route is named');
  await shot('4-on-board');
  await opensRouteAt(page.locator('#trip-sheet .tp-ridehead .tp-badge.is-main'), next, browserBack);

  // ---- Locked, the bus drives past the get-off stop. Unlocked beyond it, the trip says so, for sure once the bus is seen to drive on.
  const beyond = await page.evaluate(() => {
    const { index, tripState } = window.__tpbus;
    const l = tripState.itinerary.legs.find(l => l.kind === 'bus');
    return index.sequences[`${l.routeId}:${l.direction}`].slice(l.alighting, l.alighting + 4).map(v => index.locations[v.locationId]);
  });
  // The first two stops after it that are far enough apart to drive between.
  const far = (a, b) => Math.hypot((b.lat - a.lat) * 111195, (b.lon - a.lon) * 100800);
  const from = beyond.findIndex((p, i) => i > 0 && beyond[i + 1] && far(p, beyond[i + 1]) > 200 && far(p, beyond[0]) > 200);
  assert.ok(from > 0, 'a stretch of the route after the get-off stop');
  const between = t => ({
    lat: beyond[from].lat + t * (beyond[from + 1].lat - beyond[from].lat),
    lon: beyond[from].lon + t * (beyond[from + 1].lon - beyond[from].lon),
  });
  await page.evaluate(() => window.__hide(true));
  await later(20 * 60000);
  await page.evaluate(() => window.__hide(false));
  await stand(between(0.1), 1);
  await says(zh ? /正在確認位置/ : /Checking where you are/);
  await later(6000);
  await stand(between(0.1), 2);
  await says(zh ? /已過下車站.*請在下一站下車.*走回/ : /You’re past your stop.*Get off at the next stop.*back to/);
  await shot('5-past');
  await later(12000);
  await stand(between(0.8), 2);
  await says(zh ? /已過站：.*請在下一站「.+」下車/ : /You’ve passed .*Get off at the next stop, /);
  await shot('6-passed');
  await page.locator('#trip-sheet [data-act="again"]').tap();
  await page.locator('#plan-sheet .pl-option').first().waitFor({ timeout: 60000 });
  await page.locator('#trip-pill.is-away .is-warn').waitFor();
  assert.match(await page.locator('#trip-pill .tp-msg').innerText(), zh ? /已過站/ : /passed your stop/i);
  await shot('7-way-back');
  await page.locator('#trip-pill.is-away .tp-dest').tap();
  await page.locator('#trip-sheet .tp-panel').waitFor();
  await page.locator('#trip-pill .tp-end').click();
  assert.deepEqual(errors, []);
  console.log(`trip-current: ok, ${way.key}`);
} finally {
  await browser.close();
}
