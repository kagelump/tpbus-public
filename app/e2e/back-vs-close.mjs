// #52 Back vs Close (restored from issue43-route-mode). Back reverses one destination and keeps the rest of the
// exploration history; ✕ (and ⋯ → 收藏站牌) leaves to the map and clears it. Covers: map → stop → route → Back → Back to the same map
// camera; Search → stop → ‹ back to the query and the hit; Stop → Stop ‹ (names the previous stop, restores its frame) vs ✕; a stop
// reached from a route row: ✕ clears the route too; ⋯ → 收藏站牌 over an open stop; and system Back walking the history and then
// releasing at the map root, also in one press after ✕; and Search → stop → route, where one Back by any way lands on the stop,
// never on the results, which also stay closed when house numbers or the stop data arrive late. Asserts through window.__tpbus state and the DOM only.
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/back-vs-close.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import {
  ROUTE,
  STOP_A,
  baseUrl,
  frame,
  launch,
  open,
  openStop,
  sameCamera,
  stack,
  stubLiveFeeds,
  waitFocusKey,
  waitSettled,
  offHostRequests,
} from './stop-journey-lib.mjs';

const browser = await launch();
const errors = [];
const closeWithX = async page => {
  await page.locator('#closeplace').click();
  await page.waitForFunction(() => window.__tpbus.screen === 'map' && document.getElementById('sheet').hidden, null, { timeout: 5000 });
};

async function mapStopRouteBackBack() {
  const { context, page } = await open(browser, errors);
  try {
    const map0 = await frame(page);
    assert.equal(map0.kind, 'map');
    const placeA = await openStop(page);
    await waitSettled(page, 0);
    await page.evaluate(r => window.__tpbus.openRouteDetail(r), ROUTE);
    await page.waitForFunction(() => window.__tpbus.screen === 'route');
    assert.deepEqual(await stack(page), ['map', 'stop']);
    await page.evaluate(() => window.__tpbus.back());
    await page.waitForFunction(id => window.__tpbus.screen === 'stop' && window.__tpbus.place?.id === id, placeA);
    await page.evaluate(() => window.__tpbus.back());
    await page.waitForFunction(() => window.__tpbus.screen === 'map' && document.getElementById('sheet').hidden, null, { timeout: 5000 });
    const map1 = await frame(page);
    assert.equal(map1.kind, 'map');
    assert.deepEqual(await stack(page), []);
    assert.ok(
      sameCamera(map1.camera, map0.camera),
      `Back ×2 did not restore the map camera: ${JSON.stringify([map1.camera, map0.camera])}`,
    );
  } finally {
    await context.close();
  }
}

async function searchStopBack() {
  const { context, page } = await open(browser, errors);
  try {
    await page.locator('#q').fill('信義敦化');
    await page.locator('#results .search-hit').first().waitFor();
    const hit = page.locator('#results .search-hit').first();
    const hitKey = await hit.getAttribute('data-focus-key');
    await hit.click();
    await page.waitForFunction(() => window.__tpbus.screen === 'stop');
    assert.deepEqual(await stack(page), ['map', 'search']);
    const search = await page.evaluate(() => window.__tpbus.navigation.stack.at(-1));
    assert.equal(search.query, '信義敦化');
    assert.equal(await page.locator('#stopback').isVisible(), true, 'a stop opened from Search has ‹');
    assert.equal(await page.locator('#stopback').getAttribute('aria-label'), '返回 搜尋');
    await page.locator('#stopback').click();
    await page.waitForFunction(() => window.__tpbus.screen === 'search' && !document.getElementById('results').hidden);
    assert.equal(await page.locator('#q').inputValue(), '信義敦化', 'Back keeps the query');
    assert.equal(await page.locator('#sheet').isHidden(), true);
    assert.deepEqual(await stack(page), ['map']);
    await waitFocusKey(page, hitKey, 5000);
    // Escape leaves Search for the map.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__tpbus.screen === 'map');
    assert.deepEqual(await stack(page), []);
  } finally {
    await context.close();
  }
}

/** One Back, each way a rider can ask for it. */
const BACKS = {
  android: page => page.evaluate(() => window.dispatchEvent(new Event('tpbus:android-back', { cancelable: true }))),
  browser: page => page.evaluate(() => history.back()),
  escape: page => page.keyboard.press('Escape'),
  chevron: page => page.evaluate(() => document.getElementById(window.__tpbus.screen === 'route' ? 'routeback' : 'stopback').click()),
};
async function openStopFromSearch(page, query) {
  await page.locator('#q').fill(query);
  const hit = page.locator('#results .search-hit[data-i]:not(.r)').first();
  await hit.waitFor();
  await hit.click();
  await page.waitForFunction(() => window.__tpbus.screen === 'stop');
  return page.evaluate(() => window.__tpbus.place.id);
}
/** The stop itself is on screen, with no results over it. */
const onStop = (page, id) =>
  page.waitForFunction(
    i => window.__tpbus.screen === 'stop' && window.__tpbus.place?.id === i && document.getElementById('results').hidden,
    id,
    { timeout: 5000 },
  );

// Back as soon as the route is mounted, while its sheet and camera still move, is the hard case: it must not count twice.
async function searchStopRouteBack(way) {
  const press = BACKS[way];
  const { context, page } = await open(browser, errors);
  try {
    const stop = await openStopFromSearch(page, '信義敦化');
    const card = '#card-content .bus:not(.ph)';
    await page.waitForFunction(c => document.querySelector(c), card, { timeout: 30000 });
    const openCard = () => page.evaluate(c => document.querySelector(c).click(), card);
    const onRoute = () => page.waitForFunction(() => window.__tpbus.screen === 'route', null, { polling: 5 });
    await openCard();
    await onRoute();
    assert.deepEqual(await stack(page), ['map', 'search', 'stop']);
    await press(page);
    await onStop(page, stop);
    await page.waitForTimeout(700); // past the transition: nothing late may take the stop away
    await onStop(page, stop);
    assert.deepEqual(await stack(page), ['map', 'search'], `${way}: one Back is one step`);
    if (way !== 'chevron') {
      // Back while the tapped card's route is still being prepared cancels it and stays on the stop.
      await openCard();
      await press(page);
      await page.waitForTimeout(1200); // longer than the wait for the road shape: the cancelled route must not open
      await onStop(page, stop);
      assert.deepEqual(await stack(page), ['map', 'search'], `${way}: Back during a route's entry stays on the stop`);
    }
    // Two quick presses are two steps, not more: the results the stop came from.
    await openCard();
    await onRoute();
    await press(page);
    await press(page);
    await page.waitForFunction(() => window.__tpbus.screen === 'search' && !document.getElementById('results').hidden);
    await page.waitForTimeout(300);
    assert.deepEqual(await stack(page), ['map'], `${way}: two Backs are two steps`);
  } finally {
    await context.close();
  }
}

// An address query loads its street's house numbers after the results show. A stop chosen meanwhile keeps the screen when they arrive.
async function lateHouseNumbersKeepTheStop() {
  const { context, page } = await open(browser, errors);
  let release;
  const held = new Promise(r => (release = r));
  const seen = new Set();
  let waiting = 0;
  try {
    // The first read of each file builds the street index; a second one is the house numbers being asked for.
    await context.route(/\.addresses\.tar/, async route => {
      const url = route.request().url();
      if (seen.has(url)) {
        waiting++;
        await held;
      }
      seen.add(url);
      await route.continue();
    });
    await page.locator('#q').fill('松仁路1');
    await page.locator('#results .search-hit[data-p]').first().waitFor({ timeout: 30000 });
    for (let i = 0; !waiting; i++) {
      assert.ok(i < 100, 'the house numbers were never asked for');
      await page.waitForTimeout(50);
    }
    await page.locator('#results .search-hit[data-i]:not(.r)').first().click();
    await page.waitForFunction(() => window.__tpbus.screen === 'stop');
    const stop = await page.evaluate(() => window.__tpbus.place.id);
    const loaded = page.waitForResponse(/\.addresses\.tar/);
    release();
    await (await loaded).finished();
    await page.waitForTimeout(1500); // unpacked and the search told
    await onStop(page, stop);
  } finally {
    release();
    await context.close();
  }
}

// A query typed before the stop data is in is searched when it arrives, unless the rider has closed the results since (a tap on the map
// beside the dropdown, on a wide screen: the query stays in the box).
async function lateStopDataKeepsResultsClosed() {
  for (const close of [true, false]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'zh-TW' });
    await stubLiveFeeds(context);
    let release;
    const held = new Promise(r => (release = r));
    await context.route('**/fixtures/GetRoute.json', async route => {
      await held;
      await route.continue();
    });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    try {
      await page.goto(baseUrl());
      await page.waitForFunction(() => window.__tpbus != null, null, { timeout: 60000 });
      await page.locator('#q').fill('信義敦化');
      await page.locator('#results .search-loading').waitFor();
      if (close) {
        await page.mouse.click(900, 400);
        await page.waitForFunction(() => document.getElementById('results').hidden);
      }
      release();
      await page.waitForFunction(() => window.__tpbus.places?.length > 0, null, { timeout: 60000 });
      if (close) {
        await page.waitForTimeout(1000);
        assert.equal(await page.locator('#results').isHidden(), true, 'the closed results stay closed when the stop data arrives');
        assert.equal(await page.evaluate(() => window.__tpbus.screen), 'map');
        await page.locator('#q').click(); // back in the box: the kept query is searched
      }
      await page.locator('#results .search-hit').first().waitFor({ timeout: 10000 });
    } finally {
      release();
      await context.close();
    }
  }
}

async function stopToStopBackVsClose() {
  const { context, page } = await open(browser, errors);
  try {
    const placeA = await openStop(page);
    await waitSettled(page, 0);
    const a = await frame(page);
    const placeB = await openStop(page, '捷運忠孝敦化站');
    assert.notEqual(placeB, placeA);
    const b = await frame(page);
    const bPlace = await page.evaluate(() => ({ lon: window.__tpbus.place.lon, lat: window.__tpbus.place.lat }));
    assert.ok(
      Math.hypot(b.freeCamera.center[0] - bPlace.lon, b.freeCamera.center[1] - bPlace.lat) < 0.01,
      'Stop B got its own free camera at the stop, not Stop A’s',
    );
    assert.deepEqual(await stack(page), ['map', 'stop']);
    assert.equal(await page.locator('#stopback').isVisible(), true, 'Stop → Stop shows ‹');
    assert.match(await page.locator('#stopback').getAttribute('aria-label'), new RegExp(`返回 ${STOP_A}`));
    await page.locator('#stopback').click();
    await page.waitForFunction(id => window.__tpbus.screen === 'stop' && window.__tpbus.place?.id === id, placeA);
    const aBack = await frame(page);
    assert.equal(aBack.locationId, a.locationId, 'Back to Stop A keeps its side');
    assert.ok(sameCamera(aBack.camera, a.camera), 'Back to Stop A changed its camera');
    assert.ok(sameCamera(aBack.freeCamera, a.freeCamera), 'Back to Stop A changed its free camera');
    assert.equal(await page.locator('#stopback').isHidden(), true);

    // Close from Stop B leaves to the map and drops Stop A from the history (Back would have gone to Stop A).
    await openStop(page, '捷運忠孝敦化站');
    assert.deepEqual(await stack(page), ['map', 'stop']);
    await closeWithX(page);
    assert.deepEqual(await stack(page), [], '✕ clears the exploration history');
    assert.equal(await page.evaluate(() => window.__tpbus.place), null);
  } finally {
    await context.close();
  }
}

async function routeRowStopClose() {
  const { context, page } = await open(browser, errors);
  try {
    await openStop(page);
    await page.waitForFunction(() => document.querySelectorAll('#card-content .bus:not(.ph)').length > 0, null, { timeout: 30000 });
    await page.evaluate(() => document.querySelector('#card-content .bus:not(.ph)').click());
    await page.waitForFunction(() => window.__tpbus.screen === 'route');
    await page.evaluate(() => document.querySelector('#route-sheet .rd-stop:not([disabled])').click());
    await page.locator('#route-sheet .rd-open').first().waitFor({ state: 'visible' });
    await page.evaluate(() => document.querySelector('#route-sheet .rd-open').click());
    await page.waitForFunction(() => window.__tpbus.screen === 'stop');
    assert.deepEqual(await stack(page), ['map', 'stop', 'route']);
    await closeWithX(page);
    assert.deepEqual(await stack(page), [], '✕ from a stop reached by a route clears the route and the first stop too');
    assert.equal(await page.evaluate(() => window.__tpbus.route), null);
    assert.equal(await page.evaluate(() => window.__tpbus.routeOverlayInput()), null);
    assert.equal(await page.locator('#route-sheet').isHidden(), true);
  } finally {
    await context.close();
  }
}

async function favoritesMenuOverStop() {
  const { context, page } = await open(browser, errors);
  try {
    await openStop(page);
    await page.evaluate(r => window.__tpbus.openRouteDetail(r), ROUTE);
    await page.waitForFunction(() => window.__tpbus.screen === 'route');
    await page.evaluate(() => window.__tpbus.back());
    await page.waitForFunction(() => window.__tpbus.screen === 'stop');
    // ⋯ → 收藏站牌 over an open stop closes it at once (closePlaceNow) and raises the zero-state sheet on 收藏.
    await page.locator('#menubtn').click();
    await page.locator('#favbtn').click();
    await page.waitForFunction(() => window.__tpbus.homeState.tab === 'starred' && window.__tpbus.homeState.detent === -1);
    const s = await page.evaluate(() => ({
      screen: window.__tpbus.screen,
      place: window.__tpbus.place,
      selLoc: window.__tpbus.selLoc,
      result: window.__tpbus.result,
      stop: window.__tpbus.stopState.refresh,
      stack: window.__tpbus.navigation.stack.length,
      sheetHidden: document.getElementById('sheet').hidden,
    }));
    assert.deepEqual(s, { screen: 'map', place: null, selLoc: null, result: null, stop: null, stack: 0, sheetHidden: true });
  } finally {
    await context.close();
  }
}

async function searchOverRouteBack() {
  const { context, page } = await open(browser, errors);
  try {
    await openStop(page);
    await page.waitForFunction(() => document.querySelectorAll('#card-content .bus:not(.ph)').length > 0, null, { timeout: 30000 });
    await page.evaluate(() => document.querySelector('#card-content .bus:not(.ph)').click());
    await page.waitForFunction(() => window.__tpbus.screen === 'route');
    const first = await frame(page);
    // At peek the route leaves the search bar on screen: a search over the mounted route is a transient overlay, not a destination.
    await page.evaluate(() => window.__tpbus.ctl.settle(1));
    await waitSettled(page, 1);
    await page.locator('#q').click();
    await page.keyboard.type('2');
    const hit = page.locator(`#results .search-hit.r:not([data-focus-key^="search:${first.routeId}:"])`).first();
    await hit.waitFor({ timeout: 10000 });
    await hit.click();
    await page.waitForFunction(id => window.__tpbus.screen === 'route' && window.__tpbus.navigation.current.routeId !== id, first.routeId);
    const second = await frame(page);
    assert.equal(second.origin.kind, 'search', 'the second route remembers it came from a search');
    assert.equal(second.origin.query, '2');
    assert.deepEqual(await stack(page), ['map', 'stop', 'route']);
    // Back returns to the first route and puts the search overlay back over it, query intact (searchOverlayForBack → reopenSearchOverlay).
    await page.evaluate(() => window.__tpbus.back());
    await page.waitForFunction(id => window.__tpbus.screen === 'route' && window.__tpbus.navigation.current.routeId === id, first.routeId);
    await page.waitForFunction(
      () => !document.getElementById('results').hidden && document.querySelectorAll('#results .search-hit').length > 0,
    );
    assert.equal(await page.locator('#q').inputValue(), '2', 'Back restores the query over the first route');
    assert.deepEqual(await stack(page), ['map', 'stop']);
  } finally {
    await context.close();
  }
}

async function systemBackReleasesAtRoot() {
  const { context, page } = await open(browser, errors);
  try {
    await openStop(page);
    await page.evaluate(r => window.__tpbus.openRouteDetail(r), ROUTE);
    await page.waitForFunction(() => window.__tpbus.screen === 'route');
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => window.__tpbus.screen === 'stop');
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => window.__tpbus.screen === 'map' && window.__tpbus.navigation.stack.length === 0);
    // At the root the spare history entry is not re-armed, so the next system Back is the browser's and leaves the app.
    assert.equal(await page.evaluate(() => history.state?.tpbusBack ?? false), false, 'browser history was re-armed at the root');
    await page.evaluate(() => history.back());
    await page.waitForURL(u => u.href === 'about:blank', { timeout: 5000 });
  } finally {
    await context.close();
  }
}

// #639: ✕ leaves the spare history entry armed (nothing disarms it). The browser Back that spends it has nothing in the app to close, so
// the app passes it on: one press leaves the page, never a swallowed no-op goBack first.
async function browserBackAfterCloseLeavesInOnePress() {
  const { context, page } = await open(browser, errors);
  try {
    await openStop(page);
    await closeWithX(page);
    assert.deepEqual(await stack(page), []);
    await page.evaluate(() => history.back());
    await page.waitForURL(u => u.href === 'about:blank', { timeout: 5000 });
  } finally {
    await context.close();
  }
}

try {
  await mapStopRouteBackBack();
  console.log('map → stop → route → Back → Back restores the map camera: passed');
  await searchStopBack();
  console.log('Search → stop → ‹ restores the query and the hit: passed');
  await Promise.all(Object.keys(BACKS).map(searchStopRouteBack));
  console.log('Search → stop → route: one Back lands on the stop (Android, browser, Escape, ‹): passed');
  await lateHouseNumbersKeepTheStop();
  console.log('late house numbers do not bring the results back over a chosen stop: passed');
  await lateStopDataKeepsResultsClosed();
  console.log('late stop data does not bring closed results back: passed');
  await stopToStopBackVsClose();
  console.log('Stop → Stop: ‹ restores Stop A, ✕ clears the history: passed');
  await routeRowStopClose();
  console.log('Stop → route → Stop: ✕ clears the route: passed');
  await favoritesMenuOverStop();
  console.log('⋯ → 已加星號的站牌 over a stop closes it: passed');
  await searchOverRouteBack();
  console.log('route at peek → search → another route → Back restores the first route with the search overlay: passed');
  await systemBackReleasesAtRoot();
  console.log('system Back walks the history and releases at the root: passed');
  await browserBackAfterCloseLeavesInOnePress();
  console.log('browser Back after ✕ leaves in one press (#639): passed');
  assert.deepEqual(errors, []);
  assert.deepEqual(offHostRequests, [], 'a fixture flow requested a live data host');
} finally {
  await browser.close();
}
