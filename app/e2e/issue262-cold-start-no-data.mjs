// Issue #262: a cold start with no cached stop data, an unreadable bundled seed and no network. Runs the real data worker (no ?fixture)
// in a fresh browser context, so IndexedDB is empty, and makes the seed and every outside host fail through context.route (Chromium
// routes the dedicated worker's fetches too). Steps:
//   1. the launch shows the error panel ("無法載入站牌資料，請連線後重試") with a retry, not an empty map;
//   2. a retry that fails again shows the panel again, ready for another try;
//   3. with the seed readable again, a retry loads the stop data, removes the panel and the app is usable.
//   npm run dev -- --host 127.0.0.1 --port 5297
//   node e2e/issue262-cold-start-no-data.mjs http://127.0.0.1:5297
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const cached = `${process.env.HOME}/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome`;
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const base = new URL(process.argv[2] || 'http://127.0.0.1:5297/');
base.searchParams.delete('fixture'); // the real cache → seed → live path

const context = await browser.newContext({ viewport: { width: 390, height: 780 }, locale: 'zh-TW' });
let seedBlocked = true;
const blocked = new Set();
// Only the dev server's own app files get through: no seed (while blocked), no feeds, no proxy, no tiles.
await context.route(/./, route => {
  const u = new URL(route.request().url());
  const seed = u.pathname.startsWith('/seed-static');
  if (u.origin === base.origin && (!seed || !seedBlocked)) return route.continue();
  blocked.add(seed ? u.pathname : u.hostname);
  return route.abort('internetdisconnected');
});
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', e => pageErrors.push(String(e)));

const panelText = () => page.evaluate(() => document.getElementById('startup-error')?.textContent ?? null);
const retryButton = '#startup-error [data-startup-retry]';
const waitForPanel = () =>
  page.waitForFunction(
    () => {
      const b = document.querySelector('#startup-error [data-startup-retry]');
      return b && !b.disabled;
    },
    null,
    { timeout: 30000 },
  );

try {
  await page.goto(base.href);
  // 1. the error state
  await waitForPanel();
  assert.match(await panelText(), /無法載入站牌資料，請連線後重試/);
  assert.equal(await page.locator(retryButton).textContent(), '重試');
  assert.ok(blocked.has('/seed-static.json.gz'), 'the bundled seed was asked for and failed');
  assert.ok(
    [...blocked].some(h => h.endsWith('tcgbusfs.blob.core.windows.net')),
    'the live feeds were tried after the seed failed',
  );
  assert.equal(await page.evaluate(() => window.__tpbus.places.length), 0, 'no stop data was loaded');
  await page.screenshot({ path: new URL('out/issue262-error.png', import.meta.url).pathname });
  console.log(`1. cold start with nothing to load: "${await panelText()}"`);

  // 2. still offline: the retry fails and the panel comes back
  await page.click(retryButton);
  await waitForPanel();
  assert.match(await panelText(), /無法載入站牌資料/);
  assert.equal(await page.evaluate(() => window.__tpbus.places.length), 0);
  console.log('2. a failed retry shows the error again');

  // 3. the seed can be read again: the retry loads it
  seedBlocked = false;
  await page.click(retryButton);
  await page.waitForFunction(() => !document.getElementById('startup-error') && window.__tpbus.places.length > 0, null, {
    timeout: 30000,
  });
  const places = await page.evaluate(() => window.__tpbus.places.length);
  assert.ok(places > 1000, `the seed's stops loaded (${places})`);
  assert.equal(await page.locator('#loading').count(), 0, 'the splash is gone');
  console.log(`3. retry loaded ${places} places from the seed; the error is gone`);

  assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  console.log('PASS issue262-cold-start-no-data');
} finally {
  await browser.close();
}
