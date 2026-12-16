// Issue #10 pre-merge focus-loss review: a focused arrival row disappears because the source update
// removed it. Focus must move to a surviving arrival or to the selected boarding side's control,
// #a11ystatus must explain the move exactly once, and a later refresh/interval must not repeat it.
// This also runs the same check after a language toggle and after a source fetch error.
//
// The fixture intercepts the app's data Worker *result* before DataClient sees it (window.Worker is
// wrapped before boot; only the `data/worker.ts` URL is wrapped, MapLibre's workers are untouched).
// The intercepted `arrivals` response has one logical row removed, every row for the selected side
// removed, or is replaced by a source error. The real poller, renderCards(), focus snapshot/restore,
// live region and 10-second interval therefore run unchanged; the fixture feed files are not edited.
//
// A refresh is requested by calling #stoprefresh's click handler programmatically so the pointer
// activation does not itself move focus to the refresh button. That models an automatic poll result
// arriving while a row is focused. (Stop view has no peek layout any more, docs/stop-sheet-peek-design.md, so the old peek-layout
// scenario is gone: below mid the stop closes into the zero-state sheet.)
//   npm run dev -- --host 127.0.0.1 --port 5297
//   node e2e/focus-loss.mjs http://127.0.0.1:5297
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { installWorkerFixture } from './worker-fixture.mjs';

const exe = process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome`;
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--use-angle=swiftshader'] });
const base = new URL(process.argv[2] || 'http://127.0.0.1:5297/');
if (!base.searchParams.has('fixture')) base.searchParams.set('fixture', '');

async function open(locale) {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(String(e)));
  await page.addInitScript(installWorkerFixture);
  await page.goto(base.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60000 });
  const place = await page.evaluate(
    () => window.__tpbus.places.filter(p => p.name === '信義敦化路口').sort((a, b) => b.locations.length - a.locations.length)[0],
  );
  assert.ok(place && place.locations.length >= 2, 'fixture stop needs several boarding sides');
  await page.evaluate(id => window.__tpbus.selectPlace(id), place.id);
  await page.waitForFunction(
    () => window.__tpbus.place && window.__tpbus.result && document.querySelectorAll('#card-content .bus:not(.ph)').length > 0,
    null,
    { timeout: 30000 },
  );
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    window.__a11yMutations = [];
    const el = document.getElementById('a11ystatus');
    new MutationObserver(() => window.__a11yMutations.push({ at: performance.now(), text: el.textContent })).observe(el, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  return { context, page, pageErrors };
}

const focused = page =>
  page.evaluate(() => {
    const el = document.activeElement;
    return {
      tag: el?.tagName ?? null,
      id: el?.id ?? '',
      key: el?.getAttribute('data-focus-key') ?? null,
      text: (el?.textContent ?? '').trim().slice(0, 60),
      body: el === document.body,
      insideCards: !!el?.closest('#card-content'),
      insideTabs: !!el?.closest('#tabs'),
      visible: !!el?.getClientRects().length,
    };
  });
const a11y = page =>
  page.evaluate(() => ({
    text: document.getElementById('a11ystatus').textContent,
    role: document.getElementById('a11ystatus').getAttribute('role'),
    live: document.getElementById('a11ystatus').getAttribute('aria-live'),
    mutations: window.__a11yMutations.length,
  }));
const targetCard = page =>
  page
    .locator('#card-content .bus:not(.ph)')
    .first()
    .evaluate(el => ({
      key: el.dataset.focusKey,
      route: (el.querySelector('.route')?.textContent ?? '').trim(),
      routeId: el.dataset.routeId,
      direction: Number(el.dataset.direction),
      locationId: el.dataset.locationId,
    }));
const attr = value => String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/** Wait until no stop poll request is in flight, then request one without moving focus away from a card. */
async function refreshWithoutFocusChange(page) {
  await page.waitForFunction(() => document.getElementById('stoprefresh').getAttribute('aria-busy') !== 'true', null, { timeout: 15000 });
  await page.evaluate(() => document.getElementById('stoprefresh').click());
}
async function refreshAndWaitForDelivery(page) {
  const before = await page.evaluate(() => window.__workerControl.delivered);
  await refreshWithoutFocusChange(page);
  await page.waitForFunction(n => window.__workerControl.delivered > n, before, { timeout: 15000 });
  await page.waitForFunction(() => document.getElementById('stoprefresh').getAttribute('aria-busy') !== 'true', null, { timeout: 15000 });
}
async function removeOne(page, target) {
  const before = await page.evaluate(() => window.__workerControl.delivered);
  await page.evaluate(t => {
    window.__workerControl.remove = { routeId: t.routeId, direction: t.direction, locationId: t.locationId };
  }, target);
  await refreshWithoutFocusChange(page);
  // Wait for the actual rewritten response delivery, not just the DOM, so the next assertion cannot race the poller.
  await page.waitForFunction(n => window.__workerControl.delivered > n, before, { timeout: 15000 });
  await page.waitForFunction(
    key => !document.querySelector(`#card-content .bus:not(.ph)[data-focus-key="${CSS.escape(key)}"]`),
    target.key,
    {
      timeout: 15000,
    },
  );
}
/** After a source error the poller backs off; retry the real refresh control until data returns. */
async function removeOneAfterBackoff(page, target, timeoutMs = 35000) {
  // Both the poller and the shared ETA gate back off after a failure; let that deadline pass before
  // asking again so the retry does not immediately consume another backoff window.
  await page.waitForTimeout(21_000);
  await page.evaluate(t => {
    window.__workerControl.remove = { routeId: t.routeId, direction: t.direction, locationId: t.locationId };
  }, target);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await page.waitForFunction(() => document.getElementById('stoprefresh').getAttribute('aria-busy') !== 'true', null, {
        timeout: 2000,
      });
      await page.evaluate(() => document.getElementById('stoprefresh').click());
      await page.waitForFunction(
        key => !document.querySelector(`#card-content .bus:not(.ph)[data-focus-key="${CSS.escape(key)}"]`),
        target.key,
        {
          timeout: 1500,
        },
      );
      return;
    } catch {
      /* still backing off: try again when the control accepts a refresh */
    }
  }
  throw new Error('the focused row never disappeared after the source error backoff');
}

function assertNotBody(state, where) {
  assert.equal(state.body, false, `focus fell to <body> ${where}`);
  assert.equal(state.visible, true, `focus target is not visible ${where}: ${JSON.stringify(state)}`);
}

async function survivingRowScenario() {
  const { context, page, pageErrors } = await open('zh-TW');
  try {
    const target = await targetCard(page);
    await page.locator(`#card-content .bus:not(.ph)[data-focus-key="${attr(target.key)}"]`).focus();
    assert.deepEqual((await focused(page)).key, target.key);

    await removeOne(page, target);
    const state = await focused(page);
    assertNotBody(state, 'after the focused row disappeared');
    assert.equal(state.insideCards, true, 'focus moves to a surviving arrival in the strip');
    assert.notEqual(state.key, target.key);
    assert.ok(
      (await page.locator(`#card-content .bus:not(.ph)[data-focus-key="${attr(state.key)}"]`).count()) === 1,
      'fallback is a real surviving arrival',
    );
    assert.equal(await page.locator('#a11ystatus').getAttribute('role'), 'status');
    assert.equal(await page.locator('#a11ystatus').getAttribute('aria-live'), 'polite');
    let live = await a11y(page);
    assert.match(live.text, new RegExp(`${target.route} 已不在目前到站清單中`), live.text);
    assert.equal(live.mutations, 1, 'the move is announced exactly once');

    // A later refresh with the same surviving rows must not repeat the announcement.
    await refreshAndWaitForDelivery(page);
    live = await a11y(page);
    assert.equal(live.mutations, 1, 'a later refresh does not re-announce');
    assert.equal((await focused(page)).key, state.key, 'focus stays on the surviving row across the refresh');

    // The app's own 10-second interval rerender must also be silent.
    await page.waitForTimeout(10_600);
    live = await a11y(page);
    assert.equal(live.mutations, 1, 'the 10-second rerender does not re-announce');
    assert.equal((await focused(page)).key, state.key, 'focus stays on the surviving row across the interval');
    assert.deepEqual(pageErrors, []);
    console.log('focus loss → surviving bus, announced once (zh-Hant): passed');
  } finally {
    await context.close();
  }
}

async function expandedLastRowScenario() {
  const { context, page, pageErrors } = await open('zh-TW');
  try {
    const target = await targetCard(page);
    const locationId = await page.evaluate(() => window.__tpbus.selLoc);
    await page.evaluate(() => window.__tpbus.ctl.settle(0));
    await page.waitForFunction(() => !document.getElementById('sheet').classList.contains('is-peek'));
    await page.locator(`#card-content .bus:not(.ph)[data-focus-key="${attr(target.key)}"]`).focus();
    await page.evaluate(id => {
      window.__workerControl.removeAll = id;
    }, locationId);
    await refreshWithoutFocusChange(page);
    await page.waitForFunction(() => document.querySelectorAll('#card-content .bus:not(.ph)').length === 0, null, { timeout: 15000 });
    const state = await focused(page);
    assertNotBody(state, 'after the expanded strip emptied');
    assert.equal(state.insideTabs, true, 'focus moves to selected boarding-side tab');
    assert.equal(await page.locator('#tabs .tab[aria-pressed="true"]').evaluate(el => el === document.activeElement), true);
    assert.equal((await a11y(page)).mutations, 1);
    await refreshAndWaitForDelivery(page);
    assert.equal((await a11y(page)).mutations, 1, 'an empty-strip refresh does not reannounce');
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
}

async function toggleAndErrorScenario() {
  const { context, page, pageErrors } = await open('zh-TW');
  try {
    const target = await targetCard(page);
    await page.locator(`#card-content .bus:not(.ph)[data-focus-key="${attr(target.key)}"]`).focus();
    await page.evaluate(() => window.__tpbus.toggleLanguage());
    await page.waitForFunction(() => window.__tpbus.lang === 'en');
    assert.equal((await focused(page)).key, target.key, 'language toggle keeps focus on the same logical row');

    // A source/fetch error keeps the previous rows and must not announce a move.
    await page.evaluate(() => {
      window.__workerControl.failNext = true;
    });
    await refreshWithoutFocusChange(page);
    await page.waitForFunction(() => window.__workerControl.errors.length > 0, null, { timeout: 15000 });
    await page.waitForFunction(() => /Update failed/.test(document.getElementById('banner').textContent), null, { timeout: 15000 });
    assert.equal((await focused(page)).key, target.key, 'source error keeps focus on the row');
    assert.equal((await a11y(page)).mutations, 0, 'source error alone does not announce a move');

    // The next successful update after the error backoff drops that row: English wording, once, focus on a survivor.
    await removeOneAfterBackoff(page, target);
    const state = await focused(page);
    assertNotBody(state, 'after recovery from a source error removed the focused row');
    assert.equal(state.insideCards, true);
    let live = await a11y(page);
    assert.match(live.text, new RegExp(`${target.route} is no longer in the current arrivals list`), live.text);
    assert.equal(live.mutations, 1, 'the move after recovery is announced exactly once');
    await refreshAndWaitForDelivery(page);
    live = await a11y(page);
    assert.equal(live.mutations, 1, 'a later refresh after the error does not re-announce');
    assert.deepEqual(pageErrors, []);
    console.log('focus loss after language toggle + source error → surviving bus, announced once (en): passed');
  } finally {
    await context.close();
  }
}

try {
  await survivingRowScenario();
  await expandedLastRowScenario();
  await toggleAndErrorScenario();
  console.log('Issue #10 focus-loss fixture passed');
} finally {
  await browser.close();
}
