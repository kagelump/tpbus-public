// Route entry and exit (restored from the removed issue43-route-mode; the UX advisor's decision of 2026-12-07 is in
// docs/architecture/migration-plan.md, row 2.5). A `#/route/<id>/<direction>` link opens the route with no stop of yours, the link
// leaves the address bar, and Back walks out through a stop opened from a row to the map, where system Back is the browser's again.
// Every way out of a route (‹ at half, ‹ at peek, ✕ on a stop opened from a route row) leaves no route behind on the map: no route
// overlay, the free map's padding, no recenter button or route caption, and the zero-state sheet at peek.
// back-vs-close covers what ✕ and Back do to the history; route-rows covers that a reopened route starts fresh.
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/route-entry-exit.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import { baseUrl, launch, open as openPage, stubLiveFeeds, ROUTE } from './stop-journey-lib.mjs';
import { openRoute, row, routeFrame, settleRoute, waitRouteSettled, nextPaint } from './route-sheet-lib.mjs';

const browser = await launch();
const errors = [];
const PHONE = { width: 390, height: 780 };

const mounted = page => page.evaluate(() => window.__tpbus.diagnostics.mounted());
const still = page =>
  page.waitForFunction(() => !window.__tpbus.ctl.isCameraMoving() && !window.__tpbus.diagnostics.view().moving(), null, { timeout: 5000 });
/** What a route can leave on the map. */
const chrome = page =>
  page.evaluate(() => {
    const view = window.__tpbus.diagnostics.view();
    const shown = id => !document.getElementById(id).hidden;
    return {
      overlay: view.routeScene() !== null,
      padding: view.padding(),
      recenter: shown('route-recenter'),
      caption: shown('routecaption'),
      placePrompt: shown('route-place-toast'),
      routeSheet: shown('route-sheet'),
      home: shown('home') && document.getElementById('home').classList.contains('is-peek'),
    };
  });
/** Open a stop from a route row: select the row, then its 開啟站牌. */
async function openRowStop(page, occurrence) {
  await page.locator(row(occurrence)).click();
  await page.locator('#route-sheet .rd-expand .rd-open').click();
  await page.waitForFunction(() => window.__tpbus.diagnostics.mounted() === 'stop', null, { timeout: 10000 });
}

async function deepLinkAndBack() {
  const context = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true, locale: 'zh-TW', reducedMotion: 'reduce' });
  await stubLiveFeeds(context);
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  try {
    const link = new URL(baseUrl());
    link.hash = `#/route/${encodeURIComponent(ROUTE)}/1`;
    await page.goto(link.href);
    await page.waitForFunction(
      () => window.__tpbus?.diagnostics.mounted() === 'route' && document.querySelector('#route-sheet .rd-stop'),
      null,
      {
        timeout: 60000,
      },
    );
    await waitRouteSettled(page, 'half');
    const f = await routeFrame(page);
    assert.equal(f.routeId, ROUTE);
    assert.equal(f.direction, 1, 'the link’s direction was not opened');
    assert.ok(!f.contextLocationId && !f.contextStopId, 'a linked route has a stop of yours');
    assert.equal((await page.evaluate(() => window.__tpbus.diagnostics.view().routeScene())).stops.filter(s => s.ctx === 1).length, 0);
    assert.equal(await page.evaluate(() => location.hash), '', 'the route link stayed in the address bar');
    assert.deepEqual(
      await page.evaluate(() => window.__tpbus.diagnostics.nav().stack.map(f => f.kind)),
      ['map'],
      'a linked route does not go back to the map',
    );

    // A stop from a row, then system Back twice: the route as it was left, then the map.
    const visible = await page.evaluate(() => {
      const list = document.querySelector('#route-sheet .rd-stops').getBoundingClientRect();
      return [...document.querySelectorAll('#route-sheet .rd-stop[data-occurrence]:not([disabled])')]
        .map(el => ({ occ: Number(el.dataset.occurrence), r: el.getBoundingClientRect() }))
        .find(({ r }) => r.top >= list.top && r.bottom <= list.bottom)?.occ;
    });
    assert.ok(visible !== undefined, 'no row on screen');
    await openRowStop(page, visible);
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => window.__tpbus.diagnostics.mounted() === 'route', null, { timeout: 10000 });
    const back = await routeFrame(page);
    assert.equal(back.direction, 1);
    assert.equal(back.selectedOccurrence, visible, 'Back did not return to the row the stop was opened from');
    await page.evaluate(() => history.back());
    await page.waitForFunction(
      () => window.__tpbus.diagnostics.mounted() === 'map' && window.__tpbus.diagnostics.nav().stack.length === 0,
      null,
      {
        timeout: 10000,
      },
    );
    assert.equal(await page.evaluate(() => location.hash), '');
    // At the root the spare history entry is not re-armed (nor the link put back): the next system Back leaves the app.
    assert.equal(await page.evaluate(() => history.state?.tpbusBack ?? false), false, 'browser history was re-armed at the root');
    await page.evaluate(() => history.back());
    await page.waitForURL(u => u.href === 'about:blank', { timeout: 5000 });
  } finally {
    await context.close();
  }
}

/** `how`: ‹ at half, ‹ at peek, or ✕ on a stop opened from a route row. The camera is the person's before leaving, so the route had a
 *  recenter button up to take away. */
async function exitLeavesNoRoute(how) {
  const { context, page } = await openPage(browser, errors, PHONE, { reducedMotion: 'reduce' });
  try {
    await still(page);
    const free = await chrome(page);
    assert.deepEqual(
      { ...free, padding: null },
      {
        overlay: false,
        padding: null,
        recenter: false,
        caption: false,
        placePrompt: false,
        routeSheet: false,
        home: true,
      },
    );
    await openRoute(page, { occurrence: 10 });
    await waitRouteSettled(page, 'half');
    // A pan, so the route offers its recenter button.
    const sheetTop = await page.evaluate(() => document.getElementById('sheet').getBoundingClientRect().top);
    await page.mouse.move(150, sheetTop / 2);
    await page.mouse.down();
    await page.mouse.move(220, sheetTop / 2 + 50, { steps: 12 });
    await page.mouse.up();
    await page.waitForFunction(() => window.__tpbus.diagnostics.nav().current.follow === 'user', null, { timeout: 5000 });
    await still(page);
    const inRoute = await chrome(page);
    assert.equal(inRoute.overlay, true);
    assert.equal(inRoute.recenter, true);
    assert.notDeepEqual(inRoute.padding, free.padding);
    if (how === 'back at peek') await settleRoute(page, 'peek');
    if (how === 'stop ✕') {
      await openRowStop(page, 11);
      await page.locator('#closeplace').click();
    } else await page.locator('#route-sheet .rd-back').click();
    await page.waitForFunction(() => window.__tpbus.diagnostics.mounted() === 'map' && document.getElementById('sheet').hidden, null, {
      timeout: 10000,
    });
    await nextPaint(page);
    await still(page);
    assert.deepEqual(await chrome(page), free, `${how} left route chrome on the map`);
    assert.equal(await mounted(page), 'map');
  } finally {
    await context.close();
  }
}

/** A route picked from search with the rider's position known opens at their nearest stop, in the direction whose stop is nearer. */
async function searchOpensNearest() {
  const at = { latitude: 25.0333, longitude: 121.5495 }; // beside 信義敦化路口, on ROUTE
  const context = await browser.newContext({
    viewport: PHONE,
    hasTouch: true,
    isMobile: true,
    locale: 'zh-TW',
    reducedMotion: 'reduce',
    geolocation: { ...at, accuracy: 10 },
    permissions: ['geolocation'],
  });
  await stubLiveFeeds(context);
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  try {
    await page.goto(baseUrl());
    await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60000 });
    await page.waitForFunction(() => window.__tpbus.homeState?.origin?.source === 'you', null, { timeout: 30000 });
    const want = await page.evaluate(
      ({ routeId, at }) => {
        const m = s => Math.hypot((s.location.lat - at.latitude) * 111195, (s.location.lon - at.longitude) * 100779);
        return window.__tpbus.buildRouteDetail(routeId).directions.map(d => {
          const best = d.stops.filter(s => s.location && !s.passBy).sort((a, b) => m(a) - m(b))[0];
          return { occurrence: best.occurrence, name: best.name, m: m(best) };
        });
      },
      { routeId: ROUTE, at },
    );
    const name = await page.evaluate(id => window.__tpbus.buildRouteDetail(id).name, ROUTE);
    await page.locator('#q').fill(name);
    await page.locator(`#results [data-focus-key^="search:${ROUTE}:"]`).first().click();
    await waitRouteSettled(page, 'half');
    const f = await routeFrame(page);
    const first = Math.abs(want[0].m - want[1].m) <= 50 ? 0 : want[0].m < want[1].m ? 0 : 1;
    assert.equal(f.direction, first, JSON.stringify(want));
    const check = async direction => {
      const f = await routeFrame(page);
      assert.deepEqual([f.direction, f.selectedOccurrence, f.contextLocationId], [direction, want[direction].occurrence, null]);
      const tag = page.locator('#route-sheet .near-tag');
      assert.equal(await tag.count(), 1);
      assert.equal(await tag.textContent(), '離你最近');
      const seen = await page.locator(row(want[direction].occurrence)).evaluate(el => {
        const r = el.getBoundingClientRect(),
          l = el.closest('.rd-stops').getBoundingClientRect();
        return r.top >= l.top - 1 && r.bottom <= l.bottom + 1;
      });
      assert.ok(seen, 'the nearest stop’s row is out of view');
      assert.equal(await page.locator('#route-sheet .ctx-tag').count(), 0);
    };
    await check(first);
    await page.locator('#route-sheet .rd-dir').click();
    await page.waitForFunction(d => window.__tpbus.diagnostics.nav().current.direction === d, 1 - first);
    await waitRouteSettled(page, 'half');
    await check(1 - first);
  } finally {
    await context.close();
  }
}

try {
  await searchOpensNearest();
  console.log('route from search: opens at the rider’s nearest stop in either direction: passed');
  await deepLinkAndBack();
  console.log('route link: opens with no stop of yours, leaves the address bar, Back walks out to the map and releases: passed');
  for (const how of ['back at half', 'back at peek', 'stop ✕']) {
    await exitLeavesNoRoute(how);
    console.log(`route exit (${how}): no overlay, the free map's padding, no recenter or caption, the zero-state sheet at peek: passed`);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
