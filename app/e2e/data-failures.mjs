// Issue #35: data update failures and recovery, in the real app against fixture data (scenario matrix: app/docs/data-failure-scenarios.md).
// The shared Worker wrapper (worker-fixture.mjs) rewrites the data worker's arrivals replies, so the real pollers, backoff, rendering
// and 10 s display tick run unchanged. Steps:
//   1. a stop shows rows;
//   2. a failed poll keeps the rows, says 更新失敗 with the fetch age and a retry countdown, and made exactly one request;
//   3. a second refresh tap within a moment makes no request and shows the countdown (retry-asks-now covers a later one, which asks);
//   4. offline then online: one new request within ~2 s of `online` (not after the backoff), and the error clears;
//   5. stop A → B → C with A's reply held 3 s: the late reply never repaints, the screen shows C's rows;
//   6. route sheet: a failed poll keeps the rows and says 更新失敗 with the fetch age and a retry countdown, a Retry tap
//      asks at once; offline reads 離線中, online recovers with one prompt request;
//   7. a lost worker reply: the stop leaves "updating" for an error after DataClient's 60 s timeout (slow: ~60 s).
//   8. a dead worker (terminated without an error event): the stop shows 更新失敗 after the timeout, the app starts a new worker,
//      and its polls succeed again with the rows kept (slow: ~100 s).
// City-level partial failures, source clocks and transport failures (HTTP status, corrupt gzip, stalled body) are vitest-only: the
// fixture has one feed with always-now clocks. Playwright's context.route()/setOffline() are not relied on for the worker's own
// fetches; setOffline() is used for navigator.onLine and the online/offline events, and the wrapper's failAll stands in for the dead
// network.
//   npm run dev -- --host 127.0.0.1 --port 5297
//   node e2e/data-failures.mjs http://127.0.0.1:5297
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { installWorkerFixture } from './worker-fixture.mjs';

const exe = process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome`;
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--use-angle=swiftshader'] });
const base = new URL(process.argv[2] || 'http://127.0.0.1:5297/');
if (!base.searchParams.has('fixture')) base.searchParams.set('fixture', '');

const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'zh-TW' });
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', e => pageErrors.push(String(e)));
await page.addInitScript(installWorkerFixture);

const requests = () => page.evaluate(() => window.__workerControl.requests.length);
const banner = () => page.evaluate(() => (document.getElementById('banner').hidden ? '' : document.getElementById('banner').textContent));
const status = () => page.evaluate(() => document.getElementById('refreshstatus').textContent);
const cards = () => page.locator('#card-content .bus:not(.ph)').count();
const idle = () =>
  page.waitForFunction(() => document.getElementById('stoprefresh').getAttribute('aria-busy') !== 'true', null, { timeout: 15000 });
const setControl = patch => page.evaluate(p => Object.assign(window.__workerControl, p), patch);

async function openPlace(id) {
  await page.evaluate(id => window.__tpbus.selectPlace(id), id);
  await page.waitForFunction(id => window.__tpbus.place?.id === id, id, { timeout: 15000 });
}

try {
  await page.goto(base.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60000 });
  // Three fixture stops that each have arrival rows.
  const stops = await page.evaluate(() => {
    const t = window.__tpbus;
    const withVisits = t.places.filter(p => p.locations.some(l => (t.index.visitsByLocation[l.id] ?? []).length > 0));
    const first = withVisits.filter(p => p.name === '信義敦化路口').sort((a, b) => b.locations.length - a.locations.length)[0];
    const others = withVisits.filter(p => p.id !== first.id && p.name !== first.name);
    return [first, others[0], others[1]].map(p => ({ id: p.id, name: p.name, locations: p.locations.map(l => l.id) }));
  });
  assert.equal(stops.length, 3);
  assert.ok(stops.every(Boolean), 'the fixture needs three stops with arrivals');

  // 1. rows
  await openPlace(stops[0].id);
  await page.waitForFunction(() => window.__tpbus.result && document.querySelectorAll('#card-content .bus:not(.ph)').length > 0, null, {
    timeout: 30000,
  });
  await idle();
  const rowsBefore = await cards();
  console.log(`1. ${stops[0].name}: ${rowsBefore} rows`);

  // 2. a failed poll (no retry hint, like a dead connection)
  await setControl({ failAll: true });
  let n = await requests();
  await page.evaluate(() => document.getElementById('stoprefresh').click());
  await page.waitForFunction(() => window.__workerControl.errors.length > 0, null, { timeout: 15000 });
  await page.waitForFunction(() => /更新失敗，顯示 \d+ (?:秒|分鐘)前取得的資料/.test(document.getElementById('banner').textContent), null, {
    timeout: 15000,
  });
  assert.equal(await requests(), n + 1, 'one failed poll is one request');
  assert.equal(await cards(), rowsBefore, 'the previous rows stay on screen after a failure');
  assert.match(await status(), /更新失敗，約 \d+ 秒後自動重試/);
  assert.doesNotMatch(await banner(), /已更新/);
  console.log(`2. failure keeps ${rowsBefore} rows: "${await banner()}" / "${await status()}"`);

  // 3. a second refresh tap at once: no request, countdown shown
  n = await requests();
  await page.evaluate(() => document.getElementById('stoprefresh').click());
  await page.waitForTimeout(500);
  assert.equal(await requests(), n, 'two refresh taps in a moment are one request');
  assert.match(await status(), /剛剛試過，約 \d+ 秒後自動重試/);
  console.log(`3. a second refresh tap: no request, "${await status()}"`);

  // 4. offline, then online: an immediate retry instead of waiting out the backoff
  await context.setOffline(true);
  await page.waitForFunction(() => !navigator.onLine, null, { timeout: 5000 });
  await page.waitForTimeout(300);
  n = await requests();
  await setControl({ failAll: false });
  const tOnline = Date.now();
  await context.setOffline(false);
  await page.waitForFunction(k => window.__workerControl.requests.length > k, n, { timeout: 2500 });
  await page.waitForFunction(() => !/更新失敗/.test(document.getElementById('banner').textContent), null, { timeout: 5000 });
  await idle();
  assert.equal(await requests(), n + 1, 'reconnecting makes exactly one request');
  assert.doesNotMatch(await status(), /更新失敗|剛剛試過/);
  console.log(`4. online → one request and recovery in ${Date.now() - tOnline} ms`);

  // 5. A → B → C with A's reply held for 3 s
  await idle();
  await closeAndWait();
  await setControl({ delay: 3000 });
  const delivered = await page.evaluate(() => window.__workerControl.delivered);
  await openPlace(stops[0].id);
  await page.waitForTimeout(150);
  await openPlace(stops[1].id);
  await page.waitForTimeout(150);
  await openPlace(stops[2].id);
  await page.waitForFunction(k => window.__workerControl.delivered >= k + 3, delivered, { timeout: 15000 }); // A's late reply included
  await page.waitForTimeout(300);
  const shown = await page.evaluate(() => ({
    place: window.__tpbus.place?.id,
    locations: [...document.querySelectorAll('#card-content .bus:not(.ph)')].map(el => el.dataset.locationId),
    result: (window.__tpbus.result?.arrivals ?? []).map(a => a.locationId),
  }));
  assert.equal(shown.place, stops[2].id);
  assert.ok(shown.locations.length > 0, 'C has rows');
  assert.ok(
    shown.locations.every(id => stops[2].locations.includes(id)),
    `only C's rows on screen: ${JSON.stringify(shown.locations.slice(0, 5))}`,
  );
  assert.ok(
    shown.result.every(id => stops[2].locations.includes(id)),
    'the late reply for A never became the visible result',
  );
  console.log(`5. A → B → C with a held reply for A: ${stops[2].name} shows only its own ${shown.locations.length} rows`);

  // 6. route sheet: a failed poll keeps the rows with their fetch age and a retry countdown; a Retry tap
  //    asks at once; offline → 離線中, online → recovers
  await closeAndWait();
  await page.evaluate(() => window.__tpbus.openRouteDetail('tpe:R11411', 0));
  await page.locator('#route-sheet .rd-eta').first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(300); // let the first route poll settle so the refresh below starts a request
  const routeRows = await page.locator('#route-sheet .rd-eta').count();
  await setControl({ failAll: true });
  n = await requests();
  assert.equal(await page.evaluate(() => window.__tpbus.refreshRoutePoll()), 'started');
  const routeNote = () => page.evaluate(() => document.querySelector('#route-sheet .rd-fallback')?.textContent ?? '');
  await page.waitForFunction(
    () => /更新失敗，顯示 \d+ (?:秒|分鐘)前取得的資料/.test(document.getElementById('route-sheet').textContent),
    null,
    {
      timeout: 15000,
    },
  );
  assert.equal(await requests(), n + 1, 'one failed route poll is one request');
  assert.match(await routeNote(), /約 \d+ 秒後自動重試/);
  assert.equal(await page.locator('#route-sheet .rd-eta').count(), routeRows, 'the route rows stay on screen after a failure');
  n = await requests();
  await page.waitForTimeout(3000); // past PRESS_MS since the refresh above
  await page.locator('#route-sheet .rd-arrival-retry').click();
  await page.waitForTimeout(500);
  assert.equal(await requests(), n + 1, 'a Retry tap asks at once, and once');
  assert.match(await routeNote(), /更新失敗，顯示 \d+ (?:秒|分鐘)前取得的資料 · 約 \d+ 秒後自動重試 · 重試$/);
  console.log(`6a. route failure keeps ${routeRows} rows: "${await routeNote()}"`);
  await setControl({ failAll: false });
  await context.setOffline(true);
  await page.waitForFunction(() => /離線中/.test(document.getElementById('route-sheet').textContent), null, { timeout: 5000 });
  n = await requests();
  await page.waitForTimeout(500);
  assert.equal(await requests(), n, 'no route polls while offline');
  await context.setOffline(false);
  await page.waitForFunction(k => window.__workerControl.requests.length > k, n, { timeout: 2500 });
  await page.waitForFunction(() => !/離線中/.test(document.getElementById('route-sheet').textContent), null, { timeout: 5000 });
  await page.locator('#route-sheet .rd-eta').first().waitFor({ timeout: 10000 });
  await page.waitForFunction(() => !/更新失敗|自動重試/.test(document.getElementById('route-sheet').textContent), null, { timeout: 5000 });
  console.log('6. route sheet: 離線中 while offline, prompt request and ETAs on reconnect');

  // 7. a lost worker reply ends in an error after the 60 s DataClient timeout, never an endless "updating"
  await page.evaluate(() => window.__tpbus.closeRouteToMap?.());
  await openPlace(stops[0].id);
  await page.waitForFunction(() => document.querySelectorAll('#card-content .bus:not(.ph)').length > 0, null, { timeout: 15000 });
  await idle();
  await page.waitForTimeout(13_000); // past the gate's 12 s reuse window, so the next poll really asks
  await setControl({ dropNext: true });
  await page.evaluate(() => document.getElementById('stoprefresh').click());
  await page.waitForFunction(() => window.__workerControl.dropped.length > 0, null, { timeout: 15000 });
  assert.equal(await page.locator('#stoprefresh').getAttribute('aria-busy'), 'true');
  await page.waitForFunction(() => /更新失敗/.test(document.getElementById('banner').textContent), null, { timeout: 75000 });
  assert.match(await banner(), /更新失敗，顯示 \d+ (?:秒|分鐘)前取得的資料/);
  assert.equal(await page.locator('#stoprefresh').getAttribute('aria-busy'), 'false');
  assert.ok((await cards()) > 0, 'rows kept');
  console.log(`7. lost reply → "${await banner()}" after the timeout`);

  // 8. a dead worker: its calls are never answered; the app replaces it and polling recovers without a relaunch
  await page.waitForTimeout(2_000); // restarts are spaced RESTART_MIN_INTERVAL_MS (60 s) from the one step 7's timeout caused
  const startedBefore = await page.evaluate(() => window.__workerControl.started);
  assert.equal(await page.evaluate(() => window.__workerControl.kill()), true);
  const asked = await requests();
  await page.waitForFunction(k => window.__workerControl.requests.length > k, asked, { timeout: 40000 }); // the poller's retry, to the dead worker
  await page.waitForFunction(n => window.__workerControl.started > n, startedBefore, { timeout: 75000 }); // after the 60 s timeout
  assert.ok((await cards()) > 0, 'rows kept while the worker is dead');
  const okBefore = await page.evaluate(() => window.__workerControl.responses.filter(r => !r.fail).length);
  await page.waitForFunction(n => window.__workerControl.responses.filter(r => !r.fail).length > n, okBefore, { timeout: 60000 });
  await page.waitForFunction(() => !/更新失敗|自動重試/.test(document.getElementById('banner').textContent), null, { timeout: 15000 });
  assert.ok((await cards()) > 0, 'rows still shown after the new worker answered');
  console.log('8. dead worker → 更新失敗, a new worker started, polls succeed again');

  assert.deepEqual(pageErrors, []);
  console.log('Issue #35 data failure flow passed');
} finally {
  await browser.close();
}

async function closeAndWait() {
  await page.evaluate(() => window.__tpbus.closePlace());
  await page.waitForFunction(() => !window.__tpbus.place, null, { timeout: 5000 });
}
