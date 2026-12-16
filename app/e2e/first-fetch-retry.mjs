// First-fetch failure countdown (restores first-load-retry-flow, removed in the 2026-11-25 cleanup; tpbus#140; PR #25's review
// regression). A stop whose FIRST arrivals fetch fails has no result yet, and the 10 s display tick (core/refresh displayRefreshTarget)
// must still repaint its "更新失敗，約 N 秒後自動重試" countdown, which once froze at its first value because the tick waited for a result.
// The tick only renders: no request may leave while the countdown moves; the poller retries once at the deadline. data-failures covers the same countdown with rows on screen.
// worker-fixture.mjs fails every arrivals reply (failAll: no retry hint, like a dead connection) from before the stop opens, so the
// real poller, backoff and tick run unchanged.
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/first-fetch-retry.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { installWorkerFixture } from './worker-fixture.mjs';

const browser = await chromium.launch({
  executablePath: process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome`,
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'zh-TW' });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
await page.addInitScript(installWorkerFixture);
const COUNTDOWN = /更新失敗，約 (\d+) 秒後自動重試/;
const state = () =>
  page.evaluate(() => ({
    status: document.getElementById('refreshstatus').textContent,
    hidden: document.getElementById('refreshstatus').hidden,
    rows: document.querySelectorAll('#card-content .bus:not(.ph)').length,
    content: document.getElementById('card-content').textContent,
    banner: document.getElementById('banner').hidden ? '' : document.getElementById('banner').textContent,
    requests: window.__workerControl.requests.length,
    stop: window.__tpbus.stopState,
  }));
const seconds = s => Number(COUNTDOWN.exec(s.status)?.[1] ?? NaN);

try {
  const url = new URL(process.argv[2] || 'http://127.0.0.1:5199/');
  if (!url.searchParams.has('fixture')) url.searchParams.set('fixture', '');
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60000 });

  // Every arrivals reply fails from here on, so the stop's first fetch fails before any result exists.
  await page.evaluate(() => (window.__workerControl.failAll = true));
  await page.locator('#q').fill('信義敦化路口');
  await page.locator('#results .search-hit').first().waitFor();
  await page.locator('#results .search-hit').first().click();
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.selLoc);
  await page.waitForFunction(re => new RegExp(re).test(document.getElementById('refreshstatus').textContent), COUNTDOWN.source, {
    timeout: 15000,
  });
  const first = await state();
  assert.equal(first.stop.result, null, 'no result ever arrived');
  assert.equal(first.hidden, false, 'the countdown is on screen');
  assert.equal(first.rows, 0);
  assert.match(first.banner, /無法取得到站資料，將自動重試/, `the failure is named: "${first.banner}"`);
  assert.doesNotMatch(first.content, /載入到站時間/, 'a failed first fetch does not claim to be still loading');
  const s1 = seconds(first);
  assert.ok(s1 >= 15, `a first failure shows the backoff countdown: ${first.status}`);

  // The display tick (every 10 s) moves the countdown with no request.
  await page.waitForFunction(
    ([re, s1]) => {
      const m = new RegExp(re).exec(document.getElementById('refreshstatus').textContent);
      return m && Number(m[1]) < s1;
    },
    [COUNTDOWN.source, s1],
    { timeout: 15000 },
  );
  const moved = await state();
  assert.ok(seconds(moved) < s1, `the countdown moved with no result: ${s1} → ${seconds(moved)}`);
  assert.equal(moved.requests, first.requests, 'the display tick never fetches');
  assert.equal(moved.stop.result, null);
  console.log(`countdown ${s1} → ${seconds(moved)} s with ${moved.requests - first.requests} requests`);

  // At the deadline the poller itself retries, once.
  await page.waitForFunction(n => window.__workerControl.requests.length > n, first.requests, { timeout: (s1 + 10) * 1000 });
  await page.waitForTimeout(500);
  assert.equal((await state()).requests, first.requests + 1, 'one retry at the deadline');
  console.log('the poller retried once at the deadline');

  assert.deepEqual(errors, []);
  console.log('first-fetch-retry passed');
} finally {
  await browser.close();
}
