// The trip planner (features/plan, features/trip), end to end on ?fixture data, through the page's own router, sheet and Back. Covers:
// ⋯ → Plan a trip opens the destination picker over the plan sheet, its ‹ returns to the plan and the plan's ✕ closes it to the map;
// a plan from your location with location off says so, and its Turn on location plans from where you are; the options list with the
// first selected and its steps (a ride, a fare line); ⇅ swaps the ends and plans again; a ride opens its route and Back returns to the
// same plan, option still selected; Start (from your location, leaving now) makes it the active trip with its own sheet and pill, and the
// pill's ✕ ends it and leaves the planner for the map; a plan from a stop offers View route and a line that plans from your location.
// No page errors throughout.
//   node e2e/plan-trip.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5199/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });

  // Two stops of one fixture route: the first and the seventh. You stand at the first.
  const ends = await page.evaluate(() => {
    const i = window.__tpbus.index;
    const s = i.sequences['tpe:R810:0'];
    const end = v => {
      const l = i.locations[v.locationId];
      return { kind: 'stop', name: v.nameEn || v.name, lat: l.lat, lon: l.lon, locationId: v.locationId };
    };
    return { from: end(s[0]), to: end(s[6]) };
  });
  await ctx.grantPermissions(['geolocation']);
  await ctx.setGeolocation({ latitude: ends.from.lat, longitude: ends.from.lon, accuracy: 10 });
  const screen = () => page.evaluate(() => window.__tpbus.screen);
  const planView = () => page.evaluate(() => window.__tpbus.planView);
  const planned = () =>
    page.waitForFunction(() => window.__tpbus.planView?.status === 'live' && document.querySelector('#plan-sheet .pl-option'), null, {
      timeout: 60000,
    });
  const title = () => page.locator('#pl-title').textContent();

  // ---- ⋯ → Plan a trip: the planner opens on its destination picker; ‹ goes back to the plan sheet.
  await page.locator('#menubtn').click();
  await page.locator('#planbtn').click();
  await page.locator('#plan-picker:not([hidden]) .pk-input').waitFor({ timeout: 30000 });
  assert.equal(await screen(), 'plan');
  assert.equal(await page.locator('#plan-picker .pk-input').getAttribute('aria-label'), 'Search for a destination');
  await page.locator('#plan-picker .pk-back').click();
  await page.locator('#plan-sheet:not([hidden])').waitFor();
  assert.equal(await page.locator('#plan-picker').isHidden(), true);
  await page.locator('#plan-sheet .pl-close').click();
  await page.waitForFunction(() => window.__tpbus.screen === 'map', null, { timeout: 15000 });

  // ---- A plan from your location before location is on: the planner says so and offers to turn it on; that plans from where you are.
  await page.evaluate(to => window.__tpbus.openPlan(to), ends.to);
  await page.waitForFunction(() => window.__tpbus.planView?.problem === 'noLocation', null, { timeout: 30000 });
  // With only the destination known, the map goes to it at street zoom, above the sheet.
  await page.waitForFunction(
    p => {
      const view = window.__tpbus.view;
      const top = document.getElementById('sheet').getBoundingClientRect().top;
      const { x, y } = view.project([p.lon, p.lat]);
      return Math.abs(view.camera().zoom - 15.5) < 0.05 && x >= 0 && x <= innerWidth && y >= 0 && y <= top;
    },
    ends.to,
    { timeout: 15000 },
  );
  await page.locator('#plan-sheet .pl-state-btn[data-act="locate"]').click();
  await planned();
  assert.equal(await title(), `Routes to ${ends.to.name}`);
  let v = await planView();
  assert.ok(v.from?.you, 'the trip starts at your location');
  assert.ok(v.plan.itineraries.length >= 1, 'at least one option');
  const options = page.locator('#plan-sheet .pl-option');
  assert.equal(await options.first().getAttribute('aria-pressed'), 'true', 'the first option is selected');
  assert.ok((await page.locator('#plan-sheet .pl-ride').count()) >= 1, 'the selected option shows its ride');
  assert.match((await page.locator('#plan-sheet .pl-fare-line').textContent()) ?? '', /NT\$\d+/);
  const firstBus = v.plan.itineraries[0].legs.find(l => l.kind === 'bus');
  assert.ok(firstBus, 'the first option rides a bus');

  // ---- ⇅ swaps the ends and plans again; swapping back restores the trip.
  await page.locator('#plan-sheet .pl-swap').click();
  await page.waitForFunction(() => window.__tpbus.planView?.trip.from?.kind === 'stop', null, { timeout: 30000 });
  v = await planView();
  assert.equal(v.trip.from?.kind, 'stop', 'after ⇅ the trip starts at the stop');
  assert.equal(v.trip.to?.kind, 'you', 'after ⇅ the trip ends at your location');
  await page.locator('#plan-sheet .pl-swap').click();
  await page.waitForFunction(() => window.__tpbus.planView?.trip.from?.kind === 'you', null, { timeout: 30000 });
  await planned();

  // ---- A ride opens its route at the boarding stop; Back returns to the same plan with the option still selected.
  const selected = await options.first().getAttribute('data-key');
  await page.locator('#plan-sheet .pl-ride').first().click();
  await page.waitForFunction(() => window.__tpbus.screen === 'route', null, { timeout: 30000 });
  assert.equal(await page.evaluate(() => window.__tpbus.route?.routeId), firstBus.routeId);
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => window.__tpbus.screen === 'plan', null, { timeout: 30000 });
  await planned();
  assert.equal(await page.locator(`#plan-sheet .pl-option[data-key="${selected}"]`).getAttribute('aria-pressed'), 'true');

  // ---- Start: the active trip with its own sheet and the destination pill; the pill's ✕ ends it and leaves the planner for the map.
  await page.locator('#plan-sheet .pl-start').click();
  await page.waitForFunction(() => window.__tpbus.tripState && !document.getElementById('trip-sheet').hidden, null, { timeout: 30000 });
  assert.equal(await page.locator('#plan-sheet').isHidden(), true);
  assert.equal(await page.locator('#trip-pill').isHidden(), false);
  await page.locator('#trip-pill .tp-end').click();
  await page.waitForFunction(() => !window.__tpbus.tripState && window.__tpbus.screen === 'map', null, { timeout: 30000 });
  assert.equal(await page.locator('#trip-sheet').isHidden(), true);
  assert.equal(await page.locator('#trip-pill').isHidden(), true);
  assert.equal(await page.locator('#plan-sheet').isHidden(), true);

  // ---- A plan from a stop (not your location) can't be followed: its button says it opens the route, and the line under it plans
  // the same trip from your location, which brings Start back.
  await page.evaluate(e => window.__tpbus.openPlan(e.to, e.from), ends);
  await planned();
  const view = page.locator('#plan-sheet .pl-start.is-view');
  assert.match((await view.textContent()) ?? '', /^View /);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  if (process.env.SHOT) {
    await page.locator('#plan-sheet .pl-from-you').scrollIntoViewIfNeeded();
    await page.screenshot({ path: process.env.SHOT.replace(/\.png$/, '-scrolled.png') });
  }
  await page.locator('#plan-sheet .pl-from-you').click();
  await page.waitForFunction(() => window.__tpbus.planView?.trip.from?.kind === 'you', null, { timeout: 30000 });
  await planned();
  await page.locator('#plan-sheet .pl-start:not(.is-view)').waitFor({ timeout: 30000 });
  assert.equal(await page.locator('#plan-sheet .pl-from-you').count(), 0);

  // ---- A long trip (the route's first stop to its last): the map frames it in the part above the half sheet, both ends in view (the
  // first fit used to be for the peek's taller band, which left the trip under the sheet).
  const far = await page.evaluate(() => {
    const i = window.__tpbus.index;
    const s = i.sequences['tpe:R810:0'];
    const end = v => {
      const l = i.locations[v.locationId];
      return { kind: 'stop', name: v.nameEn || v.name, lat: l.lat, lon: l.lon, locationId: v.locationId };
    };
    return { from: end(s[0]), to: end(s[s.length - 1]) };
  });
  await page.evaluate(e => window.__tpbus.openPlan(e.to, e.from), far);
  await planned();
  await page.waitForFunction(
    e => {
      const view = window.__tpbus.view;
      const top = document.getElementById('sheet').getBoundingClientRect().top;
      return [e.from, e.to].every(p => {
        const { x, y } = view.project([p.lon, p.lat]);
        return x >= 0 && x <= innerWidth && y >= 0 && y <= top;
      });
    },
    far,
    { timeout: 15000 },
  );

  assert.deepEqual(errors, [], 'no page errors');
  console.log('plan-trip: ok');
} finally {
  await browser.close();
}
