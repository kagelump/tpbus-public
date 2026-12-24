// Run through e2e/run.mjs under ?fixture&ridesim, on the simulated runtime (src/sim/ride-reminder.ts: the reference matcher plus the
// native shells' decisions, and its test controls). Journey mode: the bell in the route list, inline problems, the journey bar (End,
// Undo, a notification tap) and the Debug variants (bell on every row, bar at the bottom).
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2]);
url.searchParams.set('fixture', '');
url.searchParams.set('ridesim', '');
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
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(String(error)));
const bar = page.locator('#journey-bar');
const focusKey = () => page.evaluate(() => document.activeElement?.dataset.focusKey);
const sheet = page.locator('#route-sheet');
const bell = occurrence => sheet.locator(`.rr-bell[data-occurrence="${occurrence}"]`);
const sim = (fn, arg) => page.evaluate(fn, arg);
/** Location fixes along the route, 24 m every 3 s at 8 m/s (as tests/fixtures/ride-reminder-sequence.json), from where the last ended. */
let along = 20,
  t = 0;
const ride = async (fixes = 1, extra = {}) => {
  let status;
  for (let i = 0; i < fixes; i++, along += 24, t += 3)
    status = await sim(fix => window.__tpbusRideSim.fix(fix), { t, alongM: along, speedMps: 8, ...extra });
  return status;
};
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
/** After a reload (the simulated session is kept, as a relaunch finds the native one): the test route again. */
const reload = async () => {
  await page.reload();
  await ready();
  await addTestRoute();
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
  // The row reveals its bell a frame after it opens (the list restores its offset as it repaints first): wait for that frame.
  const fits = () =>
    bell(2).evaluate(button => {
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
  let bellCenter = await fits();
  for (let i = 0; !bellCenter && i < 20; i++) bellCenter = (await page.waitForTimeout(50), await fits());
  assert.ok(
    bellCenter,
    `the bell fits and can be tapped inside a short route panel after selecting a stop: ${await bell(2).evaluate(button => {
      const t = button.getBoundingClientRect(),
        l = button.closest('.rd-stops').getBoundingClientRect(),
        hit = document.elementFromPoint((t.left + t.right) / 2, (t.top + t.bottom) / 2);
      return JSON.stringify({ bell: [t.left, t.top, t.right, t.bottom], list: [l.left, l.top, l.right, l.bottom], hit: hit?.className });
    })}`,
  );
  assert.equal(await bell(2).locator('.sr-only').textContent(), 'Notify me before this stop · Original stop'); // a name as text
  assert.equal(await bell(2).getAttribute('aria-pressed'), 'false');
  await sheet.locator('.rr-inline').getByText('Simulation:', { exact: false }).waitFor();
  // A permission failure shows under the stop with Settings; there is no dialog and no journey bar.
  await sim(() => window.__tpbusRideSim.refuseStart('permission-notification'));
  await page.mouse.click(bellCenter.x, bellCenter.y);
  const inline = sheet.locator('.rr-inline');
  await inline
    .getByText('The alert isn’t on: This app can’t show notifications. Allow notifications in Settings', { exact: false })
    .waitFor();
  assert.equal(await bar.isVisible(), false);
  assert.equal(await page.locator('dialog[open]').count(), 0, 'no dialog');
  await inline.locator('[data-ride-action="settings"]').click();
  await sim(() => window.__tpbusRideSim.nativeOrder(20)); // until the reload below
  // Back in the app the alert turns itself on, and the line under the stop says so. A tap that still follows "tap the bell again" is
  // answered and leaves it on; the next one turns it off.
  await page.evaluate(() => {
    for (const hidden of [true, false]) {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    }
    delete document.hidden; // the page's own again: a reload's hidden event must not read as a return
  });
  const filled = sheet.locator('.rr-bell[data-occurrence="2"][aria-pressed="true"]');
  await inline.getByText('The alert is on.', { exact: true }).waitFor();
  await filled.waitFor();
  assert.equal(await inline.getByText('tap the bell again', { exact: false }).count(), 0, 'the refusal is gone');
  await bell(2).click();
  await inline.getByText('The alert is already on. To turn it off, tap the bell again.', { exact: true }).waitFor();
  assert.equal(await filled.count(), 1, 'the tap the refusal asked for leaves the alert on');
  await bell(2).click();
  await sheet.locator('.rr-bell[data-occurrence="2"][aria-pressed="false"]').waitFor();
  await bar.locator('[data-journey="undo"]').waitFor();
  // One tap turns the alert on: the bell fills and keeps focus, and the journey bar shows the ride.
  await bell(2).click();
  await sheet.locator('.rr-bell[data-occurrence="2"][aria-pressed="true"]').waitFor();
  assert.equal(await focusKey(), 'rr:bell:2', 'focus stays on the bell after a one-tap start');
  assert.equal(await inline.getByText('The alert isn’t on', { exact: false }).count(), 0, 'the problem clears');
  await bar.waitFor();
  await bar.locator('.jb-dest').getByText('Original stop', { exact: true }).waitFor();
  // Two fixes along the route and the matcher is tracking: two stops to go, Middle next.
  assert.deepEqual(await ride(2).then(s => [s.state, s.remainingStops, s.nextOccurrence]), ['tracking', 2, 1]);
  await bar.locator('.jb-head.big').getByText('2 stops', { exact: true }).waitFor();
  // No ETA from the fixture and no plate: the small row stays, empty, so the bar keeps its height.
  assert.equal(await bar.locator('.jb-meta').count(), 1, 'the small row stays while the ride is in progress');
  assert.equal((await bar.locator('.jb-meta').textContent()).trim(), '', 'no ETA from the fixture and no plate: the small row is empty');
  // The get-off stop's row says how far the rider's own ride goes, by the bar's count.
  await sheet.locator('.rd-li[data-occurrence="2"] .rr-ride').getByText('Your ride: ~2 stops', { exact: true }).waitFor();
  assert.match(await sheet.locator('.rd-stop[data-occurrence="2"] > .sr-only').textContent(), /alert on, Your ride: ~2 stops$/);
  assert.equal(await sheet.locator('.rr-ride').count(), 1);
  assert.equal(await bar.locator('.jb-bell svg').count(), 1, 'the bell says what the bar is');
  assert.equal(await bar.locator('.jb-next').count(), 0, 'the next stop is marked in the list, not repeated in the bar');
  assert.equal(await bar.locator('.jl-bus text').textContent(), 'Test route', 'the bus carries the route number');
  assert.match(
    await bar.locator('.jb-main > .sr-only').textContent(),
    /^Original stop\. Route Test route\. 2 stops left\. Next stop: Middle\.$/,
  );
  assert.ok(await page.evaluate(() => document.body.classList.contains('jb-top')), 'the bar is at the top by default');
  const topInset = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--jt')));
  assert.ok(topInset > 40, `the top inset makes room for the bar (--jt ${topInset})`);
  await sheet.locator('.rd-stop[data-occurrence="1"]').locator('.rr-mark').getByText('Next stop').waitFor(); // the visible tag (the name says it too)
  const config = await sim(() => window.__tpbusRideSim.starts.at(-1));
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

  // Another stop on the same ride moves the alert there (the runtime takes a change once the new session is tracking).
  assert.equal((await ride(2)).state, 'tracking');
  await sheet.locator('.rd-stop[data-occurrence="3"]').click();
  await bell(3).click();
  await bar.locator('.jb-dest').getByText('New destination', { exact: true }).waitFor();
  await sheet.locator('.rr-bell[data-occurrence="3"][aria-pressed="true"]').waitFor();
  const moved = await ride();
  assert.deepEqual([moved.destinationOccurrence, moved.state], [3, 'tracking']);
  const stopsLeft = `${moved.remainingStops} stop${moved.remainingStops === 1 ? '' : 's'}`;
  await bar.locator('.jb-head').getByText(stopsLeft, { exact: true }).waitFor();

  // A stale fix never shows a count: the bar says the position is uncertain, with no bus.
  await ride(1, { ageMs: 20_000 });
  await bar.locator('.jb-head').getByText('Position uncertain').waitFor();
  assert.equal(await sheet.locator('.rr-ride').count(), 0, 'no count of the rider’s ride from stale progress');
  assert.equal(await bar.locator('.jl-bus').count(), 0);
  assert.equal(await bar.locator('.jb-route').textContent(), 'Test route', 'without a line, the route number sits before the words');
  assert.equal(await sheet.getByText('Next stop').count(), 0, 'no Next stop tag from stale progress');
  // The alert, once past the stop before the get-off stop: "Get off next" with a dismiss button instead of End.
  let alerted;
  for (let i = 0; i < 20 && alerted?.state !== 'alerted'; i++) alerted = await ride();
  assert.deepEqual([alerted.state, alerted.alert], ['alerted', 'next']);
  await bar.locator('.jb-head').getByText('Get off next').waitFor();
  await bar.locator('.jl-pulse').waitFor();
  assert.equal(await bar.locator('[data-journey="end"]').count(), 0);
  await bar.locator('[data-journey="dismiss"]').click();
  await bar.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--jt').trim()), '0px');

  // A new ride to the same stop, kept across reloads. A notification tap that launches the app (the opened session, read at start) shows
  // the route at the get-off stop, even when a stale event races the read; the slot's read waits until the test route is back.
  await bell(3).click();
  await bar.locator('.jb-dest').getByText('New destination', { exact: true }).waitFor();
  await sim(() => window.__tpbusRideSim.getStatus().then(s => window.__tpbusRideSim.tap(s.sessionId, { race: true, atLaunch: true })));
  await reload();
  await sim(() => window.__tpbusRideSim.releaseLaunch());
  await bar.locator('.jb-dest').getByText('New destination', { exact: true }).waitFor();
  await sheet.locator('.rd-li.sel[data-occurrence="3"]').waitFor();
  // A tap while the app runs (`sessionOpened`) for a replaced session opens nothing; the bar still opens the current ride.
  await reload();
  await bar.locator('.jb-dest').getByText('New destination', { exact: true }).waitFor();
  assert.equal(await sheet.locator('.rd-li.sel').count(), 0, 'nothing opens without a tap');
  const reads = await sim(() => window.__tpbusRideSim.reads.status);
  await sim(() => window.__tpbusRideSim.tap('replaced-session', { race: true }));
  await page.waitForFunction(before => window.__tpbusRideSim.reads.status > before, reads); // the late status read answered
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50))); // and the page took it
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
