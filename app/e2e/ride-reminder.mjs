// Run through e2e/run.mjs under ?fixture with a simulated native bridge. Journey mode (#343): the bell in the route list, inline
// problems, the journey bar (End, Undo, a notification tap) and the Debug variants (bell on every row, bar at the bottom).
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2]);
url.searchParams.set('fixture', '');
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const context = await browser.newContext({ locale: 'en-US', viewport: { width: 420, height: 860 } });
const id = 'tpe:ride-reminder-fixture';
const names = ['Boarding', 'Middle', 'Original stop', 'New destination'];
const positions = [
  [121.532, 25.037],
  [121.534, 25.037],
  [121.536, 25.037],
  [121.538, 25.037],
];
const stopIds = names.map((_, i) => `${id}:${i}`);
let hash = 0x811c9dc5;
for (const char of stopIds.map(stop => `${stop},`).join('')) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
const patterns = { [`${id}:0`]: { h: hash >>> 0, p: [12153200, 2503700, 200, 0, 200, 0, 200, 0], s: [0, 1, 1, 1], q: [3, 3] } };
await context.route('**/geo/route-shapes.json', route => route.fulfill({ json: { v: 1, patterns } }));
await context.addInitScript(() => {
  const saved = () => JSON.parse(sessionStorage.getItem('reminder-test-session') || 'null');
  const listeners = new Map();
  const save = (status, route) => {
    sessionStorage.setItem('reminder-test-session', JSON.stringify({ status, route }));
    listeners.get('statusChanged')?.(status);
    return { status };
  };
  // The native runtime pushing a new status (progress, the alert), as the plugin's statusChanged event does.
  window.__rideFixtureEmit = extra => {
    const { status, route } = saved();
    save({ ...status, ...extra }, route);
  };
  // A notification tap waits until the test has put its route back into the reloaded index (the real route data is always there).
  let openGate;
  const gate = new Promise(resolve => (openGate = resolve));
  window.__rideFixtureOpen = () => openGate();
  window.__tpbusRideReminderFixture = {
    getCapabilities: async () => ({ version: 1, backgroundTracking: true }),
    addListener: async (type, fn) => {
      listeners.set(type, fn);
      return { remove: async () => listeners.delete(type) };
    },
    getOpenedSession: async () => {
      if (sessionStorage.getItem('reminder-test-open')) await gate;
      const sessionId = sessionStorage.getItem('reminder-test-open');
      sessionStorage.removeItem('reminder-test-open');
      if (sessionId && sessionStorage.getItem('reminder-test-race')) {
        setTimeout(
          () => listeners.get('statusChanged')?.({ ...saved().status, sessionId: 'replaced-session', destinationName: 'Replaced stop' }),
          0,
        );
      }
      return sessionId ? { sessionId } : null;
    },
    getStatus: async () => {
      if (sessionStorage.getItem('reminder-test-race')) {
        sessionStorage.removeItem('reminder-test-race');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      return saved()?.status ?? null;
    },
    getRouteSnapshot: async ({ sessionId }) => (saved()?.status.sessionId === sessionId ? saved().route : null),
    openSettings: async () => sessionStorage.setItem('reminder-test-denial-handled', '1'),
    start: async config => {
      if (!sessionStorage.getItem('reminder-test-denial-handled')) return { reason: 'permission-notification' };
      sessionStorage.setItem('reminder-test-config', JSON.stringify({ ...config, route: undefined }));
      return save(
        {
          state: 'tracking',
          confidence: 'high',
          lastFixAtMs: Date.now(),
          nextOccurrence: 1,
          remainingStops: 2,
          remainingDistanceM: 410,
          routeId: config.route.routeId,
          routeName: config.route.routeName,
          direction: config.route.direction,
          sessionId: config.sessionId,
          expiresAtMs: config.expiresAtMs,
          destinationOccurrence: config.destinationOccurrence,
          destinationRevision: 0,
          destinationName: config.route.stops[config.destinationOccurrence].name,
          notificationSubmission: 'none',
        },
        config.route,
      );
    },
    updateDestination: async request => {
      const { status, route } = saved();
      if (status.sessionId !== request.sessionId || status.destinationRevision !== request.destinationRevision)
        return { reason: 'session-conflict' };
      return save(
        {
          ...status,
          destinationRevision: 1,
          destinationOccurrence: request.occurrence,
          destinationName: route.stops[request.occurrence].name,
          remainingStops: 1,
        },
        route,
      );
    },
    stop: async ({ sessionId }) => {
      const { status, route } = saved();
      if (status.sessionId !== sessionId) return { reason: 'session-conflict' };
      return save({ ...status, state: 'cancelled' }, route);
    },
  };
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(String(error)));
const bar = page.locator('#journey-bar');
const focusKey = () => page.evaluate(() => document.activeElement?.dataset.focusKey);
const sheet = page.locator('#route-sheet');
const bell = occurrence => sheet.locator(`.rr-bell[data-occurrence="${occurrence}"]`);
const addTestRoute = (open = false) =>
  page.evaluate(
    ({ id, names, positions, stopIds, open }) => {
      const app = window.__tpbus,
        index = app.index;
      index.routes[id] = { id, name: 'Test route', departure: names[0], destination: names.at(-1), operator: '' };
      index.sequences[`${id}:0`] = names.map((name, i) => {
        const stopId = stopIds[i],
          [lon, lat] = positions[i];
        index.locations[stopId] = { id: stopId, name, lon, lat, address: '', bearing: '' };
        return { routeId: id, stopId, direction: 0, seq: i, locationId: stopId, name };
      });
      if (open) app.openRouteDetail(id, 0);
    },
    { id, names, positions, stopIds, open },
  );
/** After a reload: the test route again, then the pending notification tap (if any). */
const reload = async () => {
  await page.reload();
  await ready();
  await addTestRoute();
  await page.evaluate(() => window.__rideFixtureOpen());
};
const ready = () => page.waitForFunction(() => window.__tpbus?.index?.routes && !document.getElementById('loading'));
try {
  await page.goto(url.href);
  await ready();
  await addTestRoute(true);
  const row = sheet.locator('.rd-stop[data-occurrence="2"]');
  await row.waitFor();
  await page.setViewportSize({ width: 420, height: 620 });
  // Decided variant: no bell until a stop's row opens; then one bell, in that row's actions.
  assert.equal(await sheet.locator('.rr-bell').count(), 0, 'no bell before a stop is opened');
  await row.click();
  await bell(2).waitFor();
  assert.equal(await sheet.locator('.rr-bell').count(), 1, 'only the opened stop has a bell');
  const bellCenter = await bell(2).evaluate(button => {
    const target = button.getBoundingClientRect(),
      list = button.closest('.rd-stops').getBoundingClientRect(),
      x = (target.left + target.right) / 2,
      y = (target.top + target.bottom) / 2;
    return target.height >= 44 &&
      target.width >= 44 &&
      target.left >= list.left &&
      target.right <= list.right &&
      target.top >= list.top &&
      target.bottom <= list.bottom &&
      button.contains(document.elementFromPoint(x, y))
      ? { x, y }
      : null;
  });
  assert.ok(bellCenter, 'the bell fits and can be tapped inside a short route panel after selecting a stop');
  assert.equal(await bell(2).locator('.sr-only').textContent(), 'Notify me before this stop · Original stop'); // a name as text (#449)
  assert.equal(await bell(2).getAttribute('aria-pressed'), 'false');
  await sheet.locator('.rr-inline').getByText('Simulation:', { exact: false }).waitFor();
  // A permission failure shows under the stop with Settings; there is no dialog and no journey bar.
  await page.mouse.click(bellCenter.x, bellCenter.y);
  const inline = sheet.locator('.rr-inline');
  await inline.getByText('Allow notifications for this app in Settings, so it can alert you', { exact: false }).waitFor();
  assert.equal(await bar.isVisible(), false);
  assert.equal(await page.locator('dialog[open]').count(), 0, 'no dialog');
  await inline.locator('[data-ride-action="settings"]').click();
  // Once allowed, one tap turns the alert on: the bell fills and keeps focus, and the journey bar shows the ride.
  await bell(2).click();
  await sheet.locator('.rr-bell[data-occurrence="2"][aria-pressed="true"]').waitFor();
  assert.equal(await focusKey(), 'rr:bell:2', 'focus stays on the bell after a one-tap start');
  assert.equal(await inline.getByText('Allow notifications', { exact: false }).count(), 0, 'the problem clears');
  await bar.waitFor();
  await bar.locator('.jb-dest').getByText('Original stop', { exact: true }).waitFor();
  assert.equal(await bar.locator('.jb-head.big').textContent(), '2 stops', 'the stops left, large');
  // No ETA from the fixture and no plate: the small row stays, empty, so the bar keeps its height.
  assert.equal(await bar.locator('.jb-meta').count(), 1, 'the small row stays while the ride is in progress');
  assert.equal((await bar.locator('.jb-meta').textContent()).trim(), '', 'no ETA from the fixture and no plate: the small row is empty');
  assert.equal(await bar.locator('.jb-bell svg').count(), 1, 'the bell says what the bar is');
  assert.equal(await bar.locator('.jb-next').count(), 0, 'the next stop is marked in the list, not repeated in the bar');
  assert.equal(await bar.locator('.jl-bus text').textContent(), 'Test route', 'the bus carries the route number');
  assert.match(await bar.locator('.jb-main').getAttribute('aria-label'), /^Original stop\. 2 stops left\. Next stop: Middle\.$/);
  assert.ok(await page.evaluate(() => document.body.classList.contains('jb-top')), 'the bar is at the top by default');
  const topInset = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--jt')));
  assert.ok(topInset > 40, `the top inset makes room for the bar (--jt ${topInset})`);
  await sheet.locator('.rd-stop[data-occurrence="1"]').getByText('Next stop').waitFor();
  const config = await page.evaluate(() => JSON.parse(sessionStorage.getItem('reminder-test-config')));
  assert.equal(config.alertVia, undefined, 'the decided alert path sends no override');
  // GL-specific: the route stops as GL JS draws them (`view.gl` is the raw GL JS map).
  await page.waitForFunction(() =>
    window.__tpbus.view?.gl
      ?.getSource('route-stops')
      ?.serialize()
      .data.features.some(f => f.properties.rideDestination === 1 && f.properties.occ === 2),
  );

  // End from the bar: the bar offers Undo (focused), the bell empties; Undo restarts the same ride.
  await bar.locator('[data-journey="end"]').click();
  await bar.getByText('Alert turned off').waitFor();
  assert.equal(await focusKey(), 'jb:undo', 'focus moves to Undo after End');
  assert.equal(await bell(2).getAttribute('aria-pressed'), 'false');
  await bar.locator('[data-journey="undo"]').click();
  await bar.locator('[data-journey="end"]').waitFor();
  assert.equal(await bell(2).getAttribute('aria-pressed'), 'true');
  // The filled bell turns the alert off too, and keeps focus.
  await bell(2).click();
  await bar.getByText('Alert turned off').waitFor();
  assert.equal(await focusKey(), 'rr:bell:2', 'focus stays on the bell when it ends the ride');
  await bell(2).click();
  await bar.locator('[data-journey="end"]').waitFor();

  // Another stop on the same ride moves the alert there.
  await sheet.locator('.rd-stop[data-occurrence="3"]').click();
  await bell(3).click();
  await bar.locator('.jb-dest').getByText('New destination', { exact: true }).waitFor();
  assert.equal(await bar.locator('.jb-head').textContent(), '1 stop');
  await sheet.locator('.rr-bell[data-occurrence="3"][aria-pressed="true"]').waitFor();

  // A stale fix never shows a count: the bar says the position is uncertain, with no bus.
  await page.evaluate(() => window.__rideFixtureEmit({ lastFixAtMs: Date.now() - 20_000 }));
  await bar.locator('.jb-head').getByText('Position uncertain').waitFor();
  assert.equal(await bar.locator('.jl-bus').count(), 0);
  assert.equal(await bar.locator('.jb-route').textContent(), 'Test route', 'without a line, the route number sits before the words');
  assert.equal(await sheet.getByText('Next stop').count(), 0, 'no Next stop tag from stale progress');
  // The alert: "Get off next" with a dismiss button instead of End.
  await page.evaluate(() => window.__rideFixtureEmit({ state: 'alerted', alert: 'next', lastFixAtMs: Date.now() }));
  await bar.locator('.jb-head').getByText('Get off next').waitFor();
  await bar.locator('.jl-pulse').waitFor();
  assert.equal(await bar.locator('[data-journey="end"]').count(), 0);
  await bar.locator('[data-journey="dismiss"]').click();
  await bar.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--jt').trim()), '0px');

  // A notification tap (the opened session) shows the route at the get-off stop, even when a stale event races the read.
  await page.evaluate(() => window.__rideFixtureEmit({ state: 'tracking', alert: undefined, lastFixAtMs: Date.now() }));
  await page.evaluate(() => {
    const { status } = JSON.parse(sessionStorage.getItem('reminder-test-session'));
    sessionStorage.setItem('reminder-test-open', status.sessionId);
    sessionStorage.setItem('reminder-test-race', '1');
  });
  await reload();
  await bar.locator('.jb-dest').getByText('New destination', { exact: true }).waitFor();
  await sheet.locator('.rd-li.sel[data-occurrence="3"]').waitFor();
  // A tap for a replaced session opens nothing; the bar still opens the current ride.
  await page.evaluate(() => {
    sessionStorage.setItem('reminder-test-open', 'replaced-session');
    sessionStorage.setItem('reminder-test-race', '1');
  });
  await reload();
  await bar.locator('.jb-dest').getByText('New destination', { exact: true }).waitFor();
  assert.equal(await sheet.locator('.rd-li.sel').count(), 0, 'a replaced session opens nothing');
  await bar.locator('[data-journey="open"]').click();
  await sheet.locator('.rd-li.sel[data-occurrence="3"]').waitFor();

  // Debug variants: a bell on every row (but the first stop), and the bar at the bottom with the sheets lifted above it.
  await page.evaluate(() => {
    localStorage.setItem('tpbus.debug.journeyBell', 'list');
    localStorage.setItem('tpbus.debug.journeyBar', 'bottom');
  });
  await reload();
  await bar.waitFor();
  await bar.locator('[data-journey="open"]').click();
  await bell(3).waitFor();
  assert.deepEqual(
    await sheet.locator('.rr-bell').evaluateAll(bells => bells.map(b => Number(b.dataset.occurrence))),
    [1, 2, 3],
    'every stop after the first has a bell',
  );
  assert.equal(await bell(3).getAttribute('aria-pressed'), 'true');
  const layout = await page.evaluate(() => {
    const barBox = document.getElementById('journey-bar').getBoundingClientRect();
    const sheetBox = document.getElementById('sheet').getBoundingClientRect();
    return {
      bottom: document.body.classList.contains('jb-bottom'),
      barBottom: barBox.bottom,
      barTop: barBox.top,
      sheet: sheetBox.bottom,
      h: innerHeight,
    };
  });
  assert.ok(layout.bottom && layout.h - layout.barBottom < 40, `the bar sits at the bottom (${JSON.stringify(layout)})`);
  assert.ok(layout.sheet <= layout.barTop + 1, `the sheet stays above the bar (${JSON.stringify(layout)})`);
  await bell(3).click();
  await bar.getByText('Alert turned off').waitFor();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
