// The trip planner opened before the stop index is in (the first moments of a launch, or a slow phone), on ?fixture data with the index
// held back: the sheet says it is planning, and once the index arrives it plans by itself, with no tap. No page errors.
//   node e2e/plan-before-index.mjs http://127.0.0.1:5199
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
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'en-US' });
  const page = await ctx.newPage();
  await startClockAt(page, '10:30');
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  // The index is built from the fixture's stop feeds: this one waits until the planner is open.
  let release;
  const held = new Promise(r => (release = r));
  await ctx.route('**/fixtures/GetRoute.json', async route => {
    await held;
    await route.continue();
  });
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus?.openPlan, null, { timeout: 90000 });

  // Two stops of one fixture route (tpe:R810), by their places: there is no index to read them from yet.
  await page.evaluate(() => {
    const at = (name, lat, lon) => ({ kind: 'pin', name, lat, lon });
    window.__tpbus.openPlan(at('End', 25.02967, 121.54906), at('Start', 25.01592, 121.56086));
  });
  await page.waitForFunction(() => window.__tpbus.planView?.status === 'loading', null, { timeout: 30000 });
  await page.waitForTimeout(1000);
  const early = await page.evaluate(() => ({ index: !!window.__tpbus.index, status: window.__tpbus.planView.status }));
  assert.deepEqual(early, { index: false, status: 'loading' }, 'no index yet, and the sheet is planning');
  assert.equal(await page.locator('#plan-sheet .pl-option').count(), 0);

  release();
  await page.waitForFunction(() => !!window.__tpbus.index, null, { timeout: 60000 });
  await page.locator('#plan-sheet .pl-option').first().waitFor({ timeout: 20000 });
  assert.equal(await page.evaluate(() => window.__tpbus.screen), 'plan');
  assert.deepEqual(errors, []);
  console.log('PASS: a plan opened before the stop index is worked out once the index is in');
} finally {
  await browser.close();
}
