// Issue #263: a device clock that runs fast must read as a clock problem, not as old data. The page's clock (`Date`) runs 12 min ahead
// of the data worker's and the dev server's (which answers the proxy's `GET /ntpc/time`, vite.config.ts), so the fixture feed, stamped
// in the worker at receipt, reads 12 min old on the page. Steps:
//   1. a normal clock: the stop shows times, and the trusted clock is never asked (data that reads fresh spends no Worker request);
//   2. the clock 12 min fast: the stop hides its times, its notice says 裝置時間快了約 12 分鐘 (not 資料已過舊), and the rows say
//      請檢查裝置時間; one trusted-time request across several polls (the rate limit).
//   npm run dev -- --host 127.0.0.1 --port 5297
//   node e2e/device-clock.mjs http://127.0.0.1:5297
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const exe = process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome`;
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--use-angle=swiftshader'] });
const base = new URL(process.argv[2] || 'http://127.0.0.1:5297/');
if (!base.searchParams.has('fixture')) base.searchParams.set('fixture', '');
const pageErrors = [];

/** Runs the page's `Date` (only on the main thread: a page init script never reaches workers) `ms` ahead. Self-contained for addInitScript. */
function fastClock(ms) {
  const Real = Date;
  class Fast extends Real {
    constructor(...args) {
      if (args.length) super(...args);
      else super(Real.now() + ms);
    }
    static now() {
      return Real.now() + ms;
    }
  }
  globalThis.Date = Fast;
}

async function openStop(skewMs) {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'zh-TW' });
  const page = await context.newPage();
  page.on('pageerror', e => pageErrors.push(String(e)));
  if (skewMs) await page.addInitScript(fastClock, skewMs);
  const timeRequests = [];
  page.on('request', r => {
    if (new URL(r.url()).pathname === '/ntpc/time') timeRequests.push(r.url());
  });
  await page.goto(base.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60000 });
  const id = await page.evaluate(() => {
    const t = window.__tpbus;
    const withVisits = t.places.filter(p => p.locations.some(l => (t.index.visitsByLocation[l.id] ?? []).length > 0));
    return (withVisits.find(p => p.name === '信義敦化路口') ?? withVisits[0]).id;
  });
  await page.evaluate(id => window.__tpbus.selectPlace(id), id);
  await page.waitForFunction(() => window.__tpbus.result && document.querySelectorAll('#card-content .bus:not(.ph)').length > 0, null, {
    timeout: 30000,
  });
  return { context, page, timeRequests };
}
const banner = page => page.evaluate(() => (document.getElementById('banner').hidden ? '' : document.getElementById('banner').textContent));
const cardText = page => page.evaluate(() => document.getElementById('card-content').textContent);

try {
  // 1. a correct clock
  {
    const { context, page, timeRequests } = await openStop(0);
    await page.waitForTimeout(1500);
    assert.doesNotMatch(await banner(page), /過舊|裝置時間/, 'fresh data has no freshness notice');
    assert.match(await cardText(page), /分|進站/, 'the stop shows times');
    assert.equal(timeRequests.length, 0, 'fresh data never asks the trusted clock');
    console.log('1. correct clock: times shown, no trusted-time request');
    await context.close();
  }
  // 2. the device clock 12 min fast
  {
    const { context, page, timeRequests } = await openStop(12 * 60_000);
    await page.waitForFunction(() => /裝置時間快了約 1[12] 分鐘/.test(document.getElementById('banner').textContent), null, {
      timeout: 15000,
    });
    const text = await banner(page);
    assert.doesNotMatch(text, /過舊/, `not blamed on the data: ${text}`);
    assert.match(text, /暫不顯示到站時間/, 'times stay hidden');
    assert.match(await cardText(page), /請檢查裝置時間/, 'rows ask to check the device clock');
    assert.doesNotMatch(await cardText(page), /資料過舊/);
    // More polls while still stale: the trusted clock is not asked again within the interval.
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => document.getElementById('stoprefresh').click());
      await page.waitForTimeout(800);
    }
    assert.equal(timeRequests.length, 1, `one trusted-time request, got ${timeRequests.length}`);
    console.log(`2. clock 12 min fast: "${text}"; ${timeRequests.length} trusted-time request`);
    await context.close();
  }
  assert.deepEqual(pageErrors, []);
  console.log('device-clock: ok');
} finally {
  await browser.close();
}
