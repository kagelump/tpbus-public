// A started trip stays the option its rider picked (features/trip/controller), on ?fixture data: the slowest option of a plan, picked by a
// tap and started, is still the trip after several refreshes of its times, with the fastest one minutes sooner. No page errors.
//   node e2e/trip-picked.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startClockAt } from './clock-lib.mjs';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5199/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
try {
  const YOU = { latitude: 25.0441, longitude: 121.5066 }; // by Ximen
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 780 },
    hasTouch: true,
    isMobile: true,
    locale: 'en-US',
    permissions: ['geolocation'],
    geolocation: { ...YOU, accuracy: 10 },
  });
  const page = await ctx.newPage();
  await startClockAt(page, '10:30');
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  await page.evaluate(async () => {
    const m = await (await fetch('/geo/metro.json')).json();
    const s = m.stations.find(s => s[0] === 'R15'); // Jiantan
    window.__tpbus.openPlan({ kind: 'place', name: s[3], lat: s[5], lon: s[4], station: s[0], anyPlatform: true });
  });
  await page
    .locator('#plan-sheet .pl-state-btn[data-act="locate"]')
    .click({ timeout: 1500 })
    .catch(() => {});
  await page.waitForFunction(() => window.__tpbus.planView?.status === 'live' && window.__tpbus.planView.itineraries.length > 1, null, {
    timeout: 60000,
  });
  const rides = 'i => i.legs.filter(l => l.kind !== "walk").map(l => l.routeId + ">" + l.to.locationId)';
  const options = await page.evaluate(
    `window.__tpbus.planView.itineraries.map((i, n) => ({ rides: (${rides})(i), at: i.arriveAt, key: window.__tpbus.planView.rows[n]?.key }))`,
  );
  const slowest = options.filter(o => o.key && o.rides.length).reduce((a, b) => (b.at > a.at ? b : a));
  const gain = (slowest.at - Math.min(...options.map(o => o.at))) / 60000;
  assert.ok(gain > 5, `another option is clearly sooner (${gain} min)`);

  const row = page.locator(`#plan-sheet .pl-option[data-key="${slowest.key}"]`);
  await row.tap(); // scrolls to it, again when the list is drawn anew under it
  await page.waitForFunction(
    k => document.querySelector(`#plan-sheet .pl-option[data-key="${k}"]`)?.getAttribute('aria-pressed') === 'true',
    slowest.key,
  );
  await page.locator('#plan-sheet .pl-start').click();
  await page.locator('#trip-sheet .tp-panel').waitFor();
  // Its times are refreshed as it starts and every 20 s: watch three.
  const trip = () => page.evaluate(`(${rides})(window.__tpbus.tripState.itinerary)`);
  for (let s = 0; s < 45; s++) {
    await ctx.setGeolocation({ ...YOU, latitude: YOU.latitude + (s % 2) * 1e-5, accuracy: 10 });
    await page.waitForTimeout(1000);
    assert.deepEqual(await trip(), slowest.rides, `still the picked trip after ${s + 1} s`);
  }
  assert.deepEqual(errors, []);
  console.log(`trip-picked: ok, ${slowest.rides.join(', ')} kept though ${Math.round(gain)} min slower`);
} finally {
  await browser.close();
}
