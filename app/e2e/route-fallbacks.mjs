// Restored from a removed flow. Run through e2e/run.mjs, or: CHROME=... node e2e/route-fallbacks.mjs http://127.0.0.1:5358/
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5358/');
url.searchParams.set('fixture', '');
const routeId = 'tpe:R11411'; // 299 has both directions in the fixture.
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const context = await browser.newContext({ viewport: { width: 390, height: 780 }, locale: 'en', reducedMotion: 'reduce' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
const sheet = page.locator('#route-sheet');
const rows = sheet.locator('.rd-stop');
// The route overlay the app last asked the map for (renderer-neutral): its links, solid and dashed, and its stop markers.
const routeOverlay = () =>
  page.evaluate(() => {
    const scene = window.__tpbus.view.routeScene();
    return { lines: scene ? scene.line.length + scene.approx.length : 0, stops: scene ? scene.stops.length : 0 };
  });
const open = direction =>
  page.evaluate(
    ({ routeId, direction }) => {
      window.__tpbus.openRouteDetail(routeId, direction);
    },
    { routeId, direction },
  );
const waitReady = () => page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60_000 });
const waitSettled = () => page.waitForFunction(() => Math.abs(window.__tpbus.ctl.p) < 0.002 && !window.__tpbus.ctl.isCameraMoving());
const camera = () => page.evaluate(() => window.__tpbus.view.camera());
const selection = () =>
  page.evaluate(() => {
    const route = window.__tpbus.route;
    return [route.selectedStopId, route.selectedOccurrence];
  });

try {
  let releaseIndex;
  const indexHeld = new Promise(resolve => {
    releaseIndex = resolve;
  });
  await context.route('**/fixtures/GetRoute.json', async route => {
    await indexHeld;
    await route.continue();
  });
  const deepLink = new URL(url);
  deepLink.hash = '#/route/' + encodeURIComponent(routeId) + '/0';
  await page.goto(deepLink.href);
  try {
    await sheet.getByRole('status').filter({ hasText: 'Loading route…' }).waitFor();
    assert.equal(await sheet.locator('.rd-row-skeleton:visible').count(), 6);
    assert.equal(
      await sheet
        .locator('.rd-row-skeleton')
        .first()
        .evaluate(el => getComputedStyle(el).animationName),
      'none',
    );
    assert.equal(await rows.count(), 0);
    // (The old flow also asserted no map yet. The map now comes up before the stop data (bootstrap.ts `afterData`), so that is a race.)
    assert.deepEqual(await routeOverlay().catch(() => ({ lines: 0, stops: 0 })), { lines: 0, stops: 0 }); // nothing drawn for the route yet
    assert.ok(
      await sheet.locator('#rd-title').evaluate(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return !!document.elementFromPoint(x + width / 2, y + height / 2)?.closest('#route-sheet');
      }),
    );
    // Boot still moves the map to its launch camera while the route waits for the index; take the camera once that has settled.
    // The map comes up after the sheet shows its loading state, and only then takes its launch camera: wait for it, or the loop below
    // can settle on the camera from before it and the drag then sees the launch camera arrive.
    await page.waitForFunction(() => window.__tpbus?.view != null, null, { timeout: 30_000 });
    const navCamera = () => page.evaluate(() => JSON.stringify(window.__tpbus.navigation.current.camera));
    let loadingCamera = await navCamera();
    for (let settled = false; !settled;) {
      await page.waitForTimeout(750);
      const next = await navCamera();
      settled = next === loadingCamera;
      loadingCamera = next;
    }
    loadingCamera = JSON.parse(loadingCamera);
    const box = await sheet.locator('.rd-loading-stops').boundingBox();
    await page.mouse.move(box.x + 30, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 30, box.y + 10);
    await page.mouse.up();
    assert.deepEqual(await page.evaluate(() => window.__tpbus.navigation.current.camera), loadingCamera);
    await page.keyboard.press('Escape');
    assert.equal(await sheet.isVisible(), false);
    assert.equal(await page.evaluate(() => window.__tpbus.screen), 'map');

    await page.evaluate(id => {
      const t = window.__tpbus;
      t.openRouteDetail(id, 0, { source: 'search', badge: { name: '299' } });
    }, routeId);
    assert.equal(await sheet.locator('.rd-badge-code').textContent(), '299');
  } finally {
    releaseIndex();
  }
  await waitReady();
  await waitSettled();
  assert.equal(await rows.count(), 59);
  assert.ok((await routeOverlay()).lines > 0);

  await page.evaluate(() => window.__tpbus.back());
  assert.equal(await page.evaluate(() => window.__tpbus.screen), 'map');
  const mapCamera = await camera();
  await page.evaluate(() => window.__tpbus.openRouteDetail('tpe:R-missing'));
  assert.equal(await page.locator('#toast').textContent(), 'No data for this route');
  assert.equal(await page.evaluate(() => window.__tpbus.screen), 'map');
  assert.equal(await sheet.isVisible(), false);
  assert.deepEqual(await routeOverlay(), { lines: 0, stops: 0 });
  assert.deepEqual(await camera(), mapCamera);

  // Keep a real fixture response for a later successful retry and inject the first fetch failure.
  await page.clock.install();
  // Only this route's requests count (the home panel's poller and loop requests share data.arrivals).
  await page.evaluate(id => {
    const t = window.__tpbus;
    const arrivals = t.data.arrivals.bind(t.data);
    window.arrivalAttempts = 0;
    t.data.arrivals = (ids, scope) => {
      if (scope?.routeId !== id) return arrivals(ids, scope);
      window.arrivalAttempts++;
      return window.arrivalAttempts === 1
        ? new Promise((_, reject) => {
            window.failRouteArrivals = reject;
          })
        : arrivals(ids, scope);
    };
  }, routeId);
  await open(0);
  await waitSettled();
  await sheet.getByRole('status').filter({ hasText: 'Loading arrival times…' }).waitFor();
  assert.equal(await sheet.locator('.rd-eta-skeleton').count(), 59);
  assert.equal(
    await sheet
      .locator('.rd-eta-skeleton')
      .first()
      .evaluate(el => getComputedStyle(el).animationName),
    'none',
  );
  await page.evaluate(() => window.failRouteArrivals(new Error('injected ETA failure')));
  await sheet.getByRole('status').filter({ hasText: 'Could not update arrival times' }).waitFor();
  // Hold the page clock so the poller's automatic retry cannot fire before the Retry tap on a loaded machine.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000); // a second ahead: the clock keeps running until the call lands
  assert.equal(await sheet.locator('.rd-eta-skeleton').count(), 0);
  assert.equal(await rows.count(), 59);
  await rows.first().click();
  assert.equal(await rows.first().getAttribute('aria-expanded'), 'true');
  // The failure note says arrival times could not be updated (nothing was fetched yet) and counts down to the poller's
  // automatic retry; the Retry button inside the backoff does not fetch early, it only leaves the countdown (retry-scheduled).
  const fallback = sheet.locator('.rd-fallback');
  const countdown = fallback.locator('.rd-retry-countdown');
  const countdownSeconds = async () =>
    Number((await countdown.textContent()).match(/^Retrying automatically in about (\d+) seconds$/)?.[1]);
  const firstWait = await countdownSeconds();
  assert.ok(firstWait > 0, await countdown.textContent());
  assert.equal(await fallback.getByRole('status').textContent(), 'Could not update arrival times');
  await sheet.getByRole('button', { name: 'Retry' }).click();
  // The repaint can wait out the list's scroll-idle window after the row tap (PR 91, 350 ms): step past it on the paused clock.
  await page.clock.runFor(400);
  await sheet.getByRole('button', { name: 'Retry' }).waitFor({ state: 'detached' });
  assert.equal(await fallback.getByRole('status').textContent(), 'Could not update arrival times');
  assert.ok((await countdownSeconds()) <= firstWait);
  assert.equal(await page.evaluate(() => window.arrivalAttempts), 1);
  assert.equal(await rows.first().getAttribute('aria-expanded'), 'true');
  await page.clock.fastForward((firstWait + 1) * 1000);
  await page.clock.resume();
  // The expanded first row shows its time in the expansion ("Next …") and hides the row's own .rd-eta (why the old flow timed out).
  await sheet.locator('.rd-eta').first().waitFor({ state: 'attached' });
  await sheet.locator('.rd-eta:visible').first().waitFor();
  assert.equal(await page.evaluate(() => window.arrivalAttempts), 2);
  assert.equal(await sheet.getByText('Could not update arrival times', { exact: false }).count(), 0);
  const selected = await selection();
  assert.equal(selected[1], 0);

  // Inject a refreshed index through the same callback used by the worker.
  await page.evaluate(id => {
    const t = window.__tpbus;
    window.originalFixtureIndex = t.index;
    const key = id + ':0';
    const sequence = t.index.sequences[key];
    const replacement = sequence.map((stop, i) => (i === 0 ? { ...stop, nameEn: 'Updated first stop' } : stop));
    t.data.onIndex({ ...t.index, sequences: { ...t.index.sequences, [key]: replacement } }, 'test');
  }, routeId);
  assert.match(await rows.first().locator(':scope > .sr-only').textContent(), /Updated first stop/); // the row's name
  assert.deepEqual(await selection(), selected);
  assert.ok((await routeOverlay()).lines > 0);

  // Replace the selected identity and leave exactly one geocoded stop, then redraw at the live camera. The other visits point at
  // boarding locations the index does not have (RouteVisit.locationId is never null in a parsed index; the predictor relies on that).
  await page.evaluate(id => {
    const t = window.__tpbus;
    const key = id + ':0';
    const sequence = t.index.sequences[key];
    const replacement = sequence.map((stop, i) => ({
      ...stop,
      stopId: i === 0 ? 'new-stop-id' : stop.stopId,
      locationId: i === 0 ? stop.locationId : `tpe:missing-location-${i}`,
    }));
    t.data.onIndex({ ...t.index, sequences: { ...t.index.sequences, [key]: replacement } }, 'test');
  }, routeId);
  assert.deepEqual(await selection(), [null, null]);
  assert.equal(await rows.count(), 59);
  await sheet.getByText('The source provides too few stop coordinates to draw the route').waitFor();
  assert.deepEqual(await routeOverlay(), { lines: 0, stops: 1 });

  // Enter this direction again and verify its lone marker doesn't change the centre or zoom.
  await page.evaluate(() => window.__tpbus.closeRouteToMap());
  const beforeSparse = await camera();
  await open(0);
  await waitSettled();
  const sparse = await camera();
  assert.deepEqual(sparse.center, beforeSparse.center);
  assert.equal(sparse.zoom, beforeSparse.zoom);
  assert.deepEqual(await routeOverlay(), { lines: 0, stops: 1 });

  // Refresh the active direction out of the index. Keep the route mounted and offer the available direction.
  await page.evaluate(id => {
    const t = window.__tpbus;
    const original = window.originalFixtureIndex;
    t.data.onIndex({ ...original, sequences: { ...original.sequences, [id + ':0']: [] } }, 'test');
  }, routeId);
  await sheet.getByRole('status').filter({ hasText: 'No stop sequence is available for this direction.' }).waitFor();
  assert.equal(await page.evaluate(() => window.__tpbus.screen), 'route');
  assert.equal(await rows.count(), 0);
  assert.deepEqual(await routeOverlay(), { lines: 0, stops: 0 });
  await sheet.getByRole('button', { name: /^View / }).click();
  assert.equal(await rows.count(), 61);
  assert.ok((await routeOverlay()).lines > 0);

  // Go offline with the static index already loaded and reopen the route using existing data.
  await page.evaluate(() => window.__tpbus.closeRouteToMap());
  await context.setOffline(true);
  await page.waitForFunction(() => !navigator.onLine);
  const beforeOffline = await page.evaluate(() => window.arrivalAttempts);
  await open(1);
  await sheet.getByRole('status').filter({ hasText: 'Offline' }).waitFor();
  assert.equal(await rows.count(), 61);
  assert.ok((await routeOverlay()).lines > 0);
  assert.equal(await page.evaluate(() => window.arrivalAttempts), beforeOffline);
  await context.setOffline(false);
  await page.waitForFunction(before => window.arrivalAttempts === before + 1, beforeOffline);
  // The entire route can also be removed by a refresh while it is already open.
  await page.evaluate(id => {
    const t = window.__tpbus;
    const routes = { ...t.index.routes };
    delete routes[id];
    t.data.onIndex({ ...t.index, routes }, 'test');
  }, routeId);
  await sheet.getByText('This route is no longer in the data').waitFor();
  assert.equal(await page.evaluate(() => window.__tpbus.screen), 'route');
  assert.equal(await rows.count(), 0);
  assert.deepEqual(await routeOverlay(), { lines: 0, stops: 0 });
  assert.deepEqual(errors, []);
  console.log(
    '#50 route loading, absent routes, empty directions, missing coordinates, ETA loading and retry, index refresh, and offline entry passed',
  );
} finally {
  await browser.close();
}
