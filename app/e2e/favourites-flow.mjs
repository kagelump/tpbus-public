// Issue #4 fixture flow (reconciled for the multi-favorites contract and the zero-state sheet, #328): first run
// stays on the map; the stop sheet's ☆ saves one physical boarding side as a favourite and any number
// of sides are kept — saving another side appends, it never replaces the first; ⋯ → 收藏站牌 raises the
// zero-state sheet on its 收藏 tab, which lists them and whose row opens the saved destination; the favourite
// of the side already on screen does not reload it or restart polling; a saved id the source no longer knows
// is kept and explained in the 收藏 tab; a #/stop/ deep link wins over the saved stops; a launch location fix
// near a favourite lands on the map with that side first in the sheet's carousel (it never opens by itself),
// and clearing the favourites leaves launch on the map.
// Run against a fixture dev server:
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/favourites-flow.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({
  executablePath: process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome`,
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'en-US' });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
const store = () => page.evaluate(() => JSON.parse(localStorage.getItem('tpbus.home.v1') ?? 'null'));
const waitReady = () => page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60000 });
try {
  const url = new URL(process.argv[2] || 'http://127.0.0.1:5199/');
  if (!url.searchParams.has('fixture')) url.searchParams.set('fixture', '');
  await page.goto(url.href);
  await waitReady();

  // First run: map-first, nothing saved, the zero-state sheet at peek. ⋯ → 收藏站牌 raises it on an empty 收藏 tab.
  assert.equal(await page.evaluate(() => window.__tpbus.homeId), null);
  assert.equal(await page.locator('#top').isHidden(), false);
  assert.equal(await page.locator('#sheet').isHidden(), true);
  assert.equal(await page.locator('#home').isHidden(), false);
  await page.locator('#menubtn').click();
  await page.locator('#favbtn').click();
  await page.waitForFunction(() => window.__tpbus.homeState.detent === -1 && window.__tpbus.homeState.tab === 'starred');
  assert.equal(await page.locator('#home-tab-starred').getAttribute('aria-selected'), 'true');
  assert.match(await page.locator('#home-panel').innerText(), /還沒有收藏|no favorite/i);
  await page.locator('#home-handle').click(); // full → peek
  await page.waitForFunction(() => window.__tpbus.homeState.detent === 1);
  assert.equal(await page.locator('#sheet').isHidden(), true);

  await page.locator('#q').fill('信義敦化路口');
  await page.locator('#results .search-hit').first().waitFor();
  await page.locator('#results .search-hit').first().click();
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.selLoc);
  const place = await page.evaluate(() => ({
    id: window.__tpbus.place.id,
    name: window.__tpbus.place.name,
    locs: window.__tpbus.place.locations.map(l => ({ id: l.id, lat: l.lat, lon: l.lon })),
  }));
  assert.ok(place.locs.length >= 2, 'fixture place needs at least two physical sides');

  // Save the selected side, switch tabs, then save the opposite side: the multi-favorites contract
  // keeps both (the fixed-away single-home "replace" behaviour would drop the first).
  assert.equal(await page.locator('#savestop').getAttribute('aria-pressed'), 'false');
  await page.locator('#savestop').click();
  assert.equal(await page.locator('#savestop').getAttribute('aria-pressed'), 'true');
  const firstId = await page.evaluate(() => window.__tpbus.selLoc);
  let saved = await store();
  assert.deepEqual(saved.order, [firstId]);
  assert.deepEqual(Object.keys(saved.stops), [firstId]);

  await page.locator('#tabs .tab').nth(1).click();
  await page.waitForFunction(id => window.__tpbus.selLoc !== id, firstId);
  const secondId = await page.evaluate(() => window.__tpbus.selLoc);
  assert.notEqual(firstId, secondId, 'opposite sides are distinct physical ids');
  assert.equal(await page.locator('#savestop').getAttribute('aria-pressed'), 'false');
  await page.locator('#savestop').click();
  saved = await store();
  assert.deepEqual(saved.order, [firstId, secondId]); // appended: the first favourite survives
  assert.deepEqual(Object.keys(saved.stops).sort(), [firstId, secondId].sort());
  assert.equal(await page.evaluate(() => window.__tpbus.homeId), firstId); // homeId = the first saved side

  // The favourite of the side already on screen must not reload it or restart polling: the same
  // arrivals result object stays on screen (a reload would replace it and reset its age).
  const before = await page.evaluate(() => {
    window.__homeResult = window.__tpbus.result;
    return { result: window.__tpbus.result, loc: window.__tpbus.selLoc };
  });
  await page.evaluate(id => window.__tpbus.openFavorite(id), secondId);
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.__tpbus.selLoc), before.loc);
  assert.equal(
    await page.evaluate(() => window.__tpbus.result === window.__homeResult),
    true,
    'same arrivals result object: no reload/restart',
  );

  // A different saved side still opens normally: the guard never blocks a real switch.
  await page.evaluate(id => window.__tpbus.openFavorite(id), firstId);
  await page.waitForFunction(id => window.__tpbus.selLoc === id, firstId, { timeout: 15000 });

  // Closing returns to the zero-state sheet at peek; a 收藏 row reopens that saved side straight into the stop sheet.
  await page.locator('#closeplace').click();
  await page.waitForFunction(() => document.querySelector('#sheet').hidden, null, { timeout: 5000 });
  await page.waitForFunction(() => window.__tpbus.homeState.shown && window.__tpbus.homeState.detent === 1);
  await page.locator('#menubtn').click();
  await page.locator('#favbtn').click();
  await page.waitForFunction(() => window.__tpbus.homeState.detent === -1 && window.__tpbus.homeState.tab === 'starred');
  await page.locator(`#home-panel .hr[data-loc="${secondId}"]`).click();
  await page.waitForFunction(id => window.__tpbus.place && window.__tpbus.selLoc === id, secondId, { timeout: 30000 });
  assert.equal(await page.evaluate(() => window.__tpbus.place.id), place.id);

  // With tabs off, the title is the visible boarding-side cue. Neither it nor the stop name
  // may clip beside the extra switch button on a narrow phone.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.locator('#menubtn').click();
  await page.locator('#tabsbtn').click();
  await page.waitForFunction(() => {
    const sheet = document.getElementById('sheet');
    return sheet.classList.contains('no-tabs') && !sheet.classList.contains('is-peek') && !window.__tpbus.ctl.isSettling();
  });
  assert.equal(await page.locator('#pname').textContent(), 'Xinyi & Dunhua Intersection');
  assert.equal(await page.locator('#direction').textContent(), 'Southbound to Daan Junior High School');
  const clippedLabels = await page.evaluate(() =>
    ['pname', 'direction'].filter(id => {
      const label = document.getElementById(id);
      return label.clientWidth === 0 || label.scrollWidth > label.clientWidth + 1 || label.scrollHeight > label.clientHeight + 1;
    }),
  );
  assert.deepEqual(clippedLabels, [], 'The stop name and boarding direction must both be readable');
  await page.locator('#menubtn').click();
  await page.locator('#tabsbtn').click();
  await page.setViewportSize({ width: 390, height: 780 });

  // Clearing one side keeps the other (never a replace/flush), and homeId follows the first saved side.
  await page.evaluate(id => window.__tpbus.openFavorite(id), firstId);
  await page.waitForFunction(id => window.__tpbus.selLoc === id, firstId, { timeout: 15000 });
  await page.locator('#savestop').click();
  saved = await store();
  assert.deepEqual(saved.order, [secondId]);
  assert.deepEqual(Object.keys(saved.stops), [secondId]);
  assert.equal(await page.evaluate(() => window.__tpbus.homeId), secondId);

  // A launch location fix near the saved side lands on the map with that side first in the carousel (#328: launch never opens a
  // stop by itself); one tap on the card opens it.
  // A real load with the hash cleared: a leftover #/stop hash would win as a deep link and mask the
  // launch path (and a hash-only goto is a same-document navigation the app strips anyway).
  const second = place.locs.find(l => l.id === secondId);
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude: second.lat, longitude: second.lon });
  url.hash = '';
  url.searchParams.set('t', 'launch');
  await page.goto(url.href);
  await waitReady();
  await page.waitForFunction(id => window.__tpbus.homeState.carousel[0] === id, secondId, { timeout: 30000 });
  assert.equal(await page.evaluate(() => window.__tpbus.place ?? null), null);
  assert.equal(await page.locator('#home .hc').first().getAttribute('data-loc'), secondId);
  await page.locator('#home .hc').first().click();
  await page.waitForFunction(id => window.__tpbus.place && window.__tpbus.selLoc === id, secondId, { timeout: 30000 });
  assert.equal(await page.locator('#savestop').getAttribute('aria-pressed'), 'true');

  // A saved id the source no longer knows is kept (the id survives in storage and as homeId) and the
  // 收藏 tab explains it instead of opening anything.
  await page.evaluate(() => {
    localStorage.setItem(
      'tpbus.home.v1',
      JSON.stringify({
        version: 1,
        order: ['tpe:L99999999'],
        stops: { 'tpe:L99999999': { id: 'tpe:L99999999', addedAt: Date.now(), pinned: [], hidden: [] } },
      }),
    );
  });
  url.hash = '';
  url.searchParams.set('t', 'missing');
  await page.goto(url.href);
  await waitReady();
  await page.locator('#menubtn').click();
  await page.locator('#favbtn').click();
  await page.waitForFunction(() => window.__tpbus.homeState.detent === -1 && window.__tpbus.homeState.tab === 'starred');
  assert.match(await page.locator('#home-panel').innerText(), /已不在目前資料中|no longer/i);
  assert.match(await page.locator('#home-panel').innerText(), /tpe:L99999999/);
  assert.equal(await page.evaluate(() => window.__tpbus.homeId), 'tpe:L99999999');
  assert.deepEqual((await store()).order, ['tpe:L99999999']);
  assert.equal(await page.locator('#sheet').isHidden(), true);

  // A deep link still opens the requested stop, even with a different saved id. (A changing query
  // param makes this a real load: a hash-only goto is a same-document navigation and the app strips
  // a deep-link stop hash outside a real boot.)
  url.hash = `#/stop/${encodeURIComponent(place.id)}`;
  url.searchParams.set('t', 'deeplink');
  await page.goto(url.href);
  await page.waitForFunction(id => window.__tpbus?.place?.id === id, place.id, { timeout: 60000 });

  // Clearing the favourites leaves launch on the map: nothing saved, nothing opens.
  await page.evaluate(
    id =>
      localStorage.setItem(
        'tpbus.home.v1',
        JSON.stringify({ version: 1, order: [id], stops: { [id]: { id, addedAt: Date.now(), pinned: [], hidden: [] } } }),
      ),
    secondId,
  );
  url.hash = '';
  url.searchParams.set('t', 'clear-open');
  await page.goto(url.href);
  await waitReady();
  await page.evaluate(id => window.__tpbus.openFavorite(id), secondId);
  await page.waitForFunction(id => window.__tpbus.selLoc === id, secondId, { timeout: 15000 });
  await page.locator('#savestop').click();
  assert.equal(await page.evaluate(() => window.__tpbus.homeId), null);
  url.searchParams.set('t', 'clear-launch');
  await page.goto(url.href);
  await waitReady();
  await page.waitForTimeout(500); // give a wrong launch auto-open a chance to show itself
  assert.equal(await page.evaluate(() => window.__tpbus.homeId), null);
  assert.equal(await page.evaluate(() => window.__tpbus.place ?? null), null);
  assert.equal(await page.locator('#sheet').isHidden(), true);

  assert.deepEqual(errors, []);
  console.log('Issue #4 fixture flow passed');
} finally {
  await browser.close();
}
