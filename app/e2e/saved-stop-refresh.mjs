// Saved stop, source clock and manual refresh (restores issue7-flow, removed in the 2026-11-25 cleanup; tpbus#140). Against fixture data:
//   1. ☆ saves one boarding side; ⋯ → 收藏站牌 lists it and its row reopens that side;
//   2. the reopened stop words its source clock as the feed published it (資料時間 HH:MM:SS on the status line, which the quiet
//      phases keep for screen readers), and ↻ carries the age measured from that clock (剛剛), in its label too;
//   3. a ↻ tap (its reply held 2 s by worker-fixture.mjs) keeps the previous rows on screen while it loads (aria-busy="true"), then settles on a lasting result state that
//      still names the source clock; aria-busy returns to "false" and focus stays on ↻.
// The multi-stop Home board and its ⌂ button are gone (map-first Home, PR #36; then the zero-state sheet), and the source clock moved
// from #sourcestatus to the ↻ age label and #refreshstatus.
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/saved-stop-refresh.mjs http://127.0.0.1:5199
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
await page.addInitScript(installWorkerFixture); // only to hold one reply, so the loading state can be read
const CLOCK = /資料時間 (\d\d:\d\d:\d\d)/;
const sheet = () =>
  page.evaluate(() => ({
    status: document.getElementById('refreshstatus').textContent,
    statusHidden: document.getElementById('refreshstatus').hidden,
    age: document.getElementById('refreshage').textContent,
    label: document.querySelector('#stoprefresh > .sr-only')?.textContent, // its name (ui/button-name)
    busy: document.getElementById('stoprefresh').getAttribute('aria-busy'),
    rows: document.querySelectorAll('#card-content .bus:not(.ph)').length,
    focus: document.activeElement?.id ?? '',
    phase: window.__tpbus.stopState?.refresh?.phase ?? null,
    // The clock the app should word, read in the same turn as the status line: the Taipei feed's published clock (the saved side is
    // a Taipei one), in Taipei time. The fixture's clock is always now, so a later read could see a newer poll.
    clock: window.__tpbus.result ? new Date(window.__tpbus.result.sourceUpdatedAt + 8 * 3600_000).toISOString().slice(11, 19) : null,
  }));

try {
  const url = new URL(process.argv[2] || 'http://127.0.0.1:5199/');
  if (!url.searchParams.has('fixture')) url.searchParams.set('fixture', '');
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60000 });

  // 1. Save one side, close, reopen it from the 收藏 tab.
  await page.locator('#q').fill('信義敦化路口');
  await page.locator('#results .search-hit').first().waitFor();
  await page.locator('#results .search-hit').first().click();
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.selLoc);
  const saved = await page.evaluate(() => ({ place: window.__tpbus.place.id, loc: window.__tpbus.selLoc }));
  await page.locator('#savestop').click();
  assert.equal(await page.locator('#savestop').getAttribute('aria-pressed'), 'true');
  await page.locator('#closeplace').click();
  await page.waitForFunction(() => document.querySelector('#sheet').hidden, null, { timeout: 5000 });
  await page.locator('#menubtn').click();
  await page.locator('#favbtn').click();
  await page.waitForFunction(() => window.__tpbus.homeState.tab === 'starred');
  await page.locator(`#home-panel .hr[data-loc="${saved.loc}"]`).click();
  await page.waitForFunction(s => window.__tpbus.place?.id === s.place && window.__tpbus.selLoc === s.loc, saved, { timeout: 30000 });
  assert.ok(saved.loc.startsWith('tpe:'), 'a Taipei side');
  console.log(`1. saved ${saved.loc} reopens from 已加星號`);

  // 2. The source clock, as published.
  await page.waitForFunction(() => document.querySelectorAll('#card-content .bus:not(.ph)').length > 0, null, { timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('stoprefresh').getAttribute('aria-busy') === 'false', null, { timeout: 30000 });
  await page.waitForFunction(re => new RegExp(re).test(document.getElementById('refreshstatus').textContent), CLOCK.source, {
    timeout: 30000,
  });
  const opened = await sheet();
  assert.equal(opened.statusHidden, false, 'the status line stays in the live region');
  assert.equal(CLOCK.exec(opened.status)[1], opened.clock, `the source clock as published: "${opened.status}"`);
  assert.equal(opened.age, '剛剛', 'the fixture feed is current, so ↻ reads 剛剛');
  assert.match(opened.label, /重新整理到站時間（剛剛）/, '↻ names the age for screen readers');
  console.log(`2. "${opened.status}", ↻ ${opened.age}`);

  // 3. Manual refresh: rows kept while loading, a lasting result state with the clock, focus kept on ↻.
  const refresh = page.locator('#stoprefresh');
  await refresh.focus();
  // The delay holds the next reply, so no other reply may be in flight to take it; the tap follows in the same turn.
  await page.waitForFunction(() => window.__workerControl.requests.length === window.__workerControl.responses.length, null, {
    timeout: 15000,
  });
  await page.evaluate(() => {
    window.__workerControl.delay = 2000;
    document.getElementById('stoprefresh').click();
  });
  await page.waitForFunction(() => document.getElementById('stoprefresh').getAttribute('aria-busy') === 'true', null, { timeout: 5000 });
  const loading = await sheet();
  assert.equal(loading.phase, 'loading');
  assert.equal(loading.rows, opened.rows, 'the previous rows stay on screen while ↻ loads');
  await page.waitForFunction(() => document.getElementById('stoprefresh').getAttribute('aria-busy') === 'false', null, { timeout: 30000 });
  const done = await sheet();
  assert.ok(['ok', 'reused', 'unchanged'].includes(done.phase), `a refresh settles on a result, not ${done.phase}`);
  assert.match(done.status, CLOCK, `the result state names the source clock: "${done.status}"`);
  assert.equal(done.rows > 0, true);
  assert.equal(done.focus, 'stoprefresh', 'focus stays on ↻');
  await page.waitForTimeout(2500);
  const later = await sheet();
  // A poll may land meanwhile (the fixture's clock is always now), so the wording may move on, but never back to nothing.
  assert.match(later.status, CLOCK, `the result state lasts: "${later.status}"`);
  assert.equal(later.focus, 'stoprefresh');
  console.log(`3. ↻ kept ${loading.rows} rows while loading (busy ${loading.busy}); then "${done.status}", focus on ↻`);

  assert.deepEqual(errors, []);
  console.log('saved-stop-refresh passed');
} finally {
  await browser.close();
}
