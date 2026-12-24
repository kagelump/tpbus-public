// Back during a started trip (features/plan/screen, features/trip/view), on ?fixture data: the trip goes on, and its pill over the map, a
// stop or a route is the way back to it. Covers: Back (the browser's, and Android's event) from a trip opened over the map, a stop and
// search; the pill, Back and the pill again, with no history piling up; ✕ after coming back; a get-off reminder running as well; another plan looked at meanwhile, whose
// place "Plan again" must not take; another Start, which replaces the trip; what the pill says when the last train is missed; and that it
// stays clear of the search box and ⋯. (What it says on arrival, and that it then goes, is in tests/trip-view.test.ts.) No page errors.
//   node e2e/trip-back.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startClockAt } from './clock-lib.mjs';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5199/');
url.searchParams.set('fixture', '');
url.searchParams.set('ridesim', ''); // the get-off reminder on the simulated runtime
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'en-US' });
  await ctx.grantPermissions(['geolocation']);
  // A bus route of four stops with a road shape, which the get-off reminder needs (patterns are keyed by a hash of the stop ids).
  const route = { id: 'tpe:rr', names: ['Boarding', 'Middle', 'Get off', 'End'] };
  const ids = route.names.map((_, i) => `${route.id}:${i},`).join('');
  const hash = [...ids].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 0x01000193), 0x811c9dc5) >>> 0;
  const shape = { h: hash, p: [12153200, 2503700, 200, 0, 200, 0, 200, 0], s: [0, 1, 1, 1], q: [3, 3] };
  await ctx.route('**/geo/route-shapes.json', r => r.fulfill({ json: { v: 1, patterns: { [`${route.id}:0`]: shape } } }));
  const page = await ctx.newPage();
  // A clock the flow can move on (as plan-trip does): time and the stamps of location fixes together.
  await page.addInitScript(() => {
    const now = Date.now;
    window.__later = 0;
    Date.now = () => now() + window.__later;
    const watch = Geolocation.prototype.watchPosition;
    Geolocation.prototype.watchPosition = function (ok, ...rest) {
      return watch.call(this, p => ok({ coords: p.coords, timestamp: p.timestamp + window.__later }), ...rest);
    };
  });
  await startClockAt(page, '23:05');
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  const S = await page.evaluate(async () => {
    const m = await (await fetch('/geo/metro.json')).json();
    return Object.fromEntries(
      m.stations.map(s => [s[0], { kind: 'place', name: s[3], lat: s[5], lon: s[4], station: s[0], anyPlatform: true }]),
    );
  });
  const near = { lat: S.A1.lat + 0.0025, lon: S.A1.lon };
  let nudge = 0.00001;
  /** Stands at `p`, a few fixes long, `minutes` after the flow's start. */
  const at = async (p, minutes = 0) => {
    await page.evaluate(m => (window.__later = Math.max(window.__later, m * 60000)), minutes);
    for (let i = 0; i < 3; i++) {
      nudge = -nudge;
      await ctx.setGeolocation({ latitude: p.lat + nudge, longitude: p.lon, accuracy: 10 });
      await page.waitForTimeout(400);
    }
  };
  await at(near);

  const pill = page.locator('#trip-pill.is-away .tp-dest');
  const depth = () => page.evaluate(() => window.__tpbus.navigation.stack.length);
  const tripTo = () => page.evaluate(() => window.__tpbus.tripState?.destination.name ?? null);
  const onScreen = s => page.waitForFunction(k => window.__tpbus.screen === k, s, { timeout: 10000 });
  const start = async station => {
    await page.evaluate(to => window.__tpbus.openPlan(to), S[station]);
    await page
      .locator('#plan-sheet .pl-state-btn[data-act="locate"]')
      .click({ timeout: 1500 })
      .catch(() => {});
    await page.locator('#plan-sheet .pl-start').waitFor({ timeout: 60000 });
    await page.waitForFunction(() => window.__tpbus.planView?.status === 'live', null, { timeout: 60000 });
    await page.locator('#plan-sheet .pl-start').click();
    await page.locator('#trip-sheet .tp-panel').waitFor();
    assert.equal(await tripTo(), S[station].name);
  };
  const browserBack = () => page.evaluate(() => history.back());
  const endTrip = async () => {
    await page.locator('#trip-pill:not(.is-away) .tp-end').click();
    await page.waitForFunction(() => !window.__tpbus.tripState);
  };

  // ---- Over the map: one Back shows the map, and the trip goes on.
  await start('A12');
  await page.locator('#trip-pill .tp-end').focus();
  await browserBack();
  await onScreen('map');
  await pill.waitFor();
  assert.equal(await tripTo(), S.A12.name, 'Back must not end the trip');
  assert.match(await pill.getAttribute('aria-label'), /^Back to trip: .+, arriving about \d\d:\d\d$/);
  // A keyboard or a screen reader that was in the trip is on the way back to it.
  await page.waitForFunction(() => document.activeElement?.matches('#trip-pill.is-away .tp-dest'));
  const box = await pill.boundingBox();
  const search = await page.locator('#searchbox').boundingBox();
  assert.ok(box.y >= search.y + search.height, `the pill is under the search box: ${JSON.stringify([box, search])}`);
  assert.ok(box.height >= 44, 'a full tap target');
  assert.ok(await page.locator('#menubtn').isVisible(), 'the map has its own controls');
  // The pill goes back to it, and Back to the map again: no history piles up.
  for (let i = 0; i < 2; i++) {
    await pill.click();
    await onScreen('plan');
    await page.locator('#trip-sheet .tp-panel').waitFor();
    assert.equal(await depth(), 1);
    assert.equal(await page.locator('#trip-pill .tp-end').isVisible(), true);
    // Android's own Back asks the page first: taken, and the same thing.
    const taken = await page.evaluate(() => !window.dispatchEvent(new CustomEvent('tpbus:android-back', { cancelable: true })));
    assert.equal(taken, true, "Android's Back stays in the app");
    await onScreen('map');
    await pill.waitFor();
    assert.equal(await depth(), 0);
  }
  // The nearby sheet over it, resized meanwhile, and down again: the pill is still there.
  const homeTo = async detent => {
    await page.locator('#home-handle').click();
    await page.waitForFunction(d => window.__tpbus.homeState.detent === d, detent);
    await page.waitForTimeout(700);
  };
  await homeTo(0);
  await homeTo(-1);
  await page.setViewportSize({ width: 390, height: 720 });
  await page.waitForTimeout(300);
  await homeTo(1);
  await page.setViewportSize({ width: 390, height: 780 });
  await page.waitForTimeout(600);
  assert.equal(await pill.isVisible(), true, 'the pill is back once the nearby sheet is down');
  // Full-screen search has the whole screen.
  await page.locator('#q').click();
  await page.waitForFunction(() => document.body.classList.contains('search-full'));
  assert.equal(await pill.isVisible(), false, 'no pill over search');
  // The keys go first, then search, as ever.
  for (let i = 0; i < 3 && !(await pill.isVisible()); i++) {
    await browserBack();
    await page.waitForTimeout(500);
  }
  await pill.waitFor();
  assert.equal(await tripTo(), S.A12.name);
  // ✕ after coming back ends it, on the map.
  await pill.click();
  await onScreen('plan');
  await endTrip();
  await onScreen('map');
  assert.equal(await page.locator('#trip-pill').isVisible(), false);

  // ---- Over a stop: Back lands there, the pill in the search box's place and clear of ⋯.
  await page.evaluate(() => window.__tpbus.selectPlace(window.__tpbus.places[0].id));
  await onScreen('stop');
  await start('A12');
  await browserBack();
  await onScreen('stop');
  await pill.waitFor();
  await page.waitForFunction(() => document.getElementById('top').classList.contains('bar-away'));
  const over = await pill.boundingBox();
  const menu = await page.locator('#menubtn').boundingBox();
  assert.ok(over.y < 20 && over.x + over.width <= menu.x, `clear of ⋯: ${JSON.stringify([over, menu])}`);
  // Under it on the way back: the same frame, not another.
  await pill.click();
  await onScreen('plan');
  assert.equal(await depth(), 2);
  await browserBack();
  await onScreen('stop');

  // ---- A get-off reminder runs as well: its bar is above the pill, and ✕ on the trip's own screen still takes the tap.
  await page.evaluate(({ id, names }) => {
    const { index } = window.__tpbus;
    index.routes[id] = { id, name: 'Test', departure: names[0], destination: names[3], operator: '' };
    index.sequences[`${id}:0`] = names.map((name, i) => {
      const stopId = `${id}:${i}`;
      index.locations[stopId] = { id: stopId, name, lon: 121.532 + i * 0.002, lat: 25.037, address: '', bearing: '' };
      return { routeId: id, stopId, direction: 0, seq: i, locationId: stopId, name };
    });
    window.__tpbus.openRouteDetail(id, 0);
  }, route);
  await page.locator('#route-sheet .rd-stop[data-occurrence="2"]').click();
  await page.locator('#route-sheet .rr-bell[data-occurrence="2"]').click();
  const bar = page.locator('#journey-bar');
  await bar.locator('[data-journey="end"]').waitFor();
  const below = async (l, what) => {
    const [b, p] = [await bar.boundingBox(), await l.boundingBox()];
    assert.ok(p.y >= b.y + b.height, `${what} is below the reminder's bar: ${JSON.stringify([b, p])}`);
  };
  await below(pill, 'the pill over a route');
  await pill.click();
  await onScreen('plan');
  await below(page.locator('#trip-pill .tp-end'), '✕');
  await endTrip();
  await bar.locator('[data-journey="end"]').waitFor(); // Back and ✕ are the trip's: the reminder goes on
  await bar.locator('[data-journey="end"]').click();
  await bar.waitFor({ state: 'hidden', timeout: 20000 });
  await page.evaluate(() => window.__tpbus.selectPlace(window.__tpbus.places[0].id));
  await onScreen('stop');
  await start('A12');
  await browserBack();
  await onScreen('stop');

  // ---- Another plan meanwhile leaves the trip alone; its place is not the trip's.
  await page.evaluate(to => window.__tpbus.openPlan(to), S.BL12);
  await onScreen('plan');
  await page.waitForFunction(() => window.__tpbus.planView?.trip.to?.station === 'BL12');
  assert.ok((await pill.textContent()).includes(S.A12.name), 'the pill over another plan is the trip’s');
  assert.equal(await tripTo(), S.A12.name);
  await browserBack();
  await onScreen('stop');
  await pill.waitFor();

  // ---- The rider may miss the last train: "Plan again" shows a new plan, and the trip goes on under it.
  const far = { lat: S.A1.lat + 0.0055, lon: S.A1.lon };
  await at(far, 29);
  await pill.click();
  await onScreen('plan');
  const atTrip = await depth();
  await page.locator('#trip-sheet [data-act="again"]').focus({ timeout: 45000 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__tpbus.planView?.trip.to?.station === 'A12');
  assert.equal(await tripTo(), S.A12.name, 'Plan again must not end a trip that may still go');
  await pill.waitFor();
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  assert.match(await pill.textContent(), /Your trip: you might miss the last train/);
  await page.waitForFunction(() => document.activeElement?.matches('#plan-sheet .pl-end[data-end="from"]')); // not lost with the button
  // Back, ✕ and the pill all return to the trip, with no history piling up.
  const ways = [
    [browserBack, '#trip-sheet [data-act="again"]'],
    [() => page.locator('#plan-sheet .pl-close').click(), '#trip-sheet [data-act="again"]'],
    [() => pill.click(), '#trip-pill .tp-end'],
  ];
  for (const [way, focus] of ways) {
    await way();
    await page.locator('#trip-sheet .tp-panel').waitFor();
    assert.equal(await depth(), atTrip);
    await page.waitForFunction(sel => document.activeElement?.matches(sel), focus, { timeout: 5000 }); // not lost with the plan
    await page.locator('#trip-sheet [data-act="again"]').click();
    await pill.waitFor();
    assert.equal(await depth(), atTrip + 1);
  }
  // No pill over the map while a point is picked on it.
  await page.locator('#plan-sheet .pl-end[data-end="to"]').click();
  await page.locator('#plan-picker .pk-row').filter({ hasText: 'on map' }).first().click();
  await page.locator('#plan-picker .mp-set').waitFor();
  assert.equal(await pill.isVisible(), false, 'no pill while a point is picked on the map');
  await page.locator('#plan-picker .mp-cancel').click();
  await pill.waitFor();
  await browserBack();
  await page.locator('#trip-sheet .tp-panel').waitFor();
  await browserBack();
  await onScreen('stop');

  // ---- The last train goes without the rider: the pill says it, once aloud.
  await at(far, 36);
  await page.waitForFunction(
    () => /Last train has left/.test(document.querySelector('#trip-pill.is-away .tp-msg')?.textContent ?? ''),
    null,
    {
      timeout: 45000,
    },
  );
  assert.equal(await page.locator('#trip-pill + [role="status"]').textContent(), 'Last train has left');
  await pill.click();
  await page.locator('#trip-sheet [data-act="again"]').click();
  await page.waitForFunction(() => !window.__tpbus.tripState && window.__tpbus.planView?.trip.to?.station === 'A12');
  await page.waitForFunction(() => document.activeElement?.matches('#plan-sheet .pl-end[data-end="from"]'));

  // ---- Another Start replaces the trip.
  await page.evaluate(() => window.__tpbus.back());
  await onScreen('stop');
  await at(S.BL12);
  await start('BL11');
  await browserBack();
  await onScreen('stop');
  await start('G12');
  await browserBack();
  await onScreen('stop');
  await page.waitForFunction(() => /Back to trip/.test(document.querySelector('#trip-pill .tp-dest')?.getAttribute('aria-label') ?? ''));
  assert.equal(await tripTo(), S.G12.name);
  assert.ok((await pill.textContent()).includes(S.G12.name), 'the pill is of the new trip');
  assert.deepEqual(errors, []);
  console.log('trip-back: ok');
} finally {
  await browser.close();
}
