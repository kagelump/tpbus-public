// The ways into the trip planner, on ?fixture data: the search bar's arrow asks where to; a stop card's arrow plans to the stop from far
// away and from it when the rider is there; a search row's arrow does the same, and Back returns to the results. No page errors.
//   node e2e/plan-doors.mjs http://127.0.0.1:5199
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
const HERE = { latitude: 25.0335, longitude: 121.5487, accuracy: 10 }; // Xinyi & Dunhua, where the fixture's stops are
const FAR = { latitude: 25.0478, longitude: 121.517, accuracy: 10 };
try {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 780 },
    hasTouch: true,
    isMobile: true,
    locale: 'en-US',
    permissions: ['geolocation'],
    geolocation: HERE,
  });
  const page = await ctx.newPage();
  await startClockAt(page, '10:30');
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus?.index && !document.getElementById('loading'), null, { timeout: 90000 });
  const name = sel => page.evaluate(s => document.querySelector(s).querySelector('.sr-only').textContent, sel);
  const end = which => page.locator(`#plan-sheet .pl-end[data-end="${which}"]`).textContent();
  const picking = () => page.locator('#plan-picker .pk-input').waitFor({ timeout: 20000 });
  const leavePlan = async () => {
    await page.locator('#plan-picker .pk-back').click();
    await page.locator('#plan-sheet .pl-end').first().waitFor();
  };

  // 1. The search bar, nothing open.
  assert.equal(await name('#q-plan'), 'Plan a trip');
  await page.locator('#q-plan').click();
  await picking();
  await leavePlan();
  assert.match(await end('from'), /Your location/);
  await page.goBack();
  await page.waitForFunction(() => window.__tpbus.screen === 'map');

  // 2. A search row's arrow: from the stop when there, to it from far away, and Back to the results.
  await page.locator('#q').click();
  await page.locator('#q').fill('dunhua');
  const go = page.locator('#results li.go:not(.m) .hit-go').first();
  await go.waitFor();
  const label = await go.textContent();
  assert.match(label, /^Plan from here, /);
  const stop = label.replace('Plan from here, ', '');
  await go.click();
  await picking();
  assert.equal(await page.locator('#plan-picker .pk-from').textContent(), `From ${stop}`);
  await leavePlan();
  assert.ok((await end('from')).includes(stop), `from ${stop}`);
  await page.goBack();
  await go.waitFor();
  assert.equal(await page.inputValue('#q'), 'dunhua');
  await ctx.setGeolocation(FAR);
  // The row takes its name when the list is drawn.
  await page.waitForFunction(
    () => {
      const q = document.getElementById('q');
      q.dispatchEvent(new Event('input', { bubbles: true }));
      return document.querySelector('#results li.go:not(.m) .hit-go')?.textContent.startsWith('Routes to here, ');
    },
    null,
    { timeout: 20000, polling: 500 },
  );
  await go.click();
  await page.locator('#plan-sheet .pl-end').first().waitFor({ timeout: 20000 });
  assert.ok((await end('to')).includes(stop), `to ${stop}`);
  assert.match(await end('from'), /Your location/);
  await page.goBack();
  await go.waitFor();
  assert.equal(await page.inputValue('#q'), 'dunhua');
  assert.equal(await page.locator('#q-plan').isVisible(), false, 'search in use: the box has no arrow');

  // 3. A stop card: from it when there, to it from far away.
  await ctx.setGeolocation(HERE);
  await page.locator('#results li.go:not(.m) .search-hit').first().click();
  await page.locator('#stopplan').waitFor();
  await page.waitForFunction(() => document.querySelector('#stopplan .sr-only').textContent === 'Plan from here');
  await page.locator('#stopplan').click();
  await picking();
  assert.equal(await page.locator('#plan-picker .pk-from').textContent(), `From ${stop}`);
  await leavePlan();
  assert.ok((await end('from')).includes(stop), `from ${stop}`);
  await page.goBack();
  await page.waitForFunction(() => window.__tpbus.screen === 'stop');
  await ctx.setGeolocation(FAR);
  await page.waitForFunction(() => document.querySelector('#stopplan .sr-only').textContent === 'Routes to here', null, { timeout: 20000 });
  await page.locator('#stopplan').click();
  await page.locator('#plan-sheet .pl-end').first().waitFor();
  assert.ok((await end('to')).includes(stop), `to ${stop}`);
  assert.equal(await page.locator('#plan-picker').isVisible(), false);

  // 4. The doors' chunk does not load: a stop row's arrow says so and leaves the results as they are.
  const broken = await ctx.newPage();
  await startClockAt(broken, '10:30');
  await broken.route(/doors[^/]*\.(ts|js)/, r => r.abort());
  await broken.goto(url.href);
  await broken.waitForFunction(() => window.__tpbus?.index && !document.getElementById('loading'), null, { timeout: 90000 });
  await broken.locator('#q').click();
  await broken.locator('#q').fill('dunhua');
  await broken.locator('#results li.go:not(.m) .hit-go').first().click();
  await broken.getByText("Can't open trip planning right now").first().waitFor();
  assert.equal(await broken.locator('#results li.go:not(.m) .hit-go').first().isVisible(), true);
  await broken.close();
  assert.deepEqual(errors, []);
  console.log('PASS: the search bar, a search row and a stop card open the planner filled in');
} finally {
  await browser.close();
}
