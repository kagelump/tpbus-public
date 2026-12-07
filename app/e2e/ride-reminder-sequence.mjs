// Run through e2e/run.mjs under ?fixture&ridesim (#390). The get-off reminder's alert path end to end in the real UI: the bell starts a
// session on the simulated runtime (src/core/ride-reminder-sim.ts: the reference matcher plus the native shells' decisions), fixes along
// the route move it through the stop sequence, End and Undo go through the journey bar, the alert shows "Get off next", and nothing comes
// after it. The steps and the expected statuses are tests/fixtures/ride-reminder-sequence.json, which tests/ride-reminder-sim.test.ts runs
// headless and the headless journey controller of #367 must pass too; this flow adds what the UI shows at each step.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const scenario = JSON.parse(readFileSync(new URL('../tests/fixtures/ride-reminder-sequence.json', import.meta.url), 'utf8'));
const url = new URL(process.argv[2]);
url.searchParams.set('fixture', '');
url.searchParams.set('ridesim', '');
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const context = await browser.newContext({ locale: 'en-US', viewport: { width: 420, height: 860 } });
const { id, name: routeName, stops: names, positions } = scenario.route;
const destination = scenario.destinationOccurrence;
const stopIds = names.map((_, i) => `${id}:${i}`);
// The road shape the app snapshots for the reminder: one vertex per stop (route-shapes patterns are keyed by a hash of the stop ids).
let hash = 0x811c9dc5;
for (const char of stopIds.map(stop => `${stop},`).join('')) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
const deltas = positions
  .slice(1)
  .flatMap(([lon, lat], i) => [Math.round((lon - positions[i][0]) * 1e5), Math.round((lat - positions[i][1]) * 1e5)]);
const [lon0, lat0] = positions[0];
const patterns = {
  [`${id}:0`]: {
    h: hash >>> 0,
    p: [Math.round(lon0 * 1e5), Math.round(lat0 * 1e5), ...deltas],
    s: names.map((_, i) => Number(i > 0)),
    q: [3, 3],
  },
};
await context.route('**/geo/route-shapes.json', route => route.fulfill({ json: { v: 1, patterns } }));
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(String(error)));
const bar = page.locator('#journey-bar');
const sheet = page.locator('#route-sheet');
const bell = sheet.locator(`.rr-bell[data-occurrence="${destination}"]`);
const status = () => page.evaluate(() => window.__tpbusRideSim.getStatus());
const ready = () => page.waitForFunction(() => window.__tpbus?.index?.routes && !document.getElementById('loading'));

/** The bar's large line for a status, as the rider reads it. */
async function expectBar(expected, label) {
  if (expected.state === 'alerted') {
    await bar.locator('.jb-head').getByText('Get off next').waitFor();
    assert.equal(await bar.locator('[data-journey="end"]').count(), 0, `${label}: no End once alerted`);
  } else if (expected.state === 'cancelled') {
    await bar.getByText('Alert turned off').waitFor();
    await bar.locator('[data-journey="undo"]').waitFor();
    assert.equal(await bell.getAttribute('aria-pressed'), 'false', `${label}: the bell empties`);
  } else if (expected.remainingStops !== undefined) {
    const words = `${expected.remainingStops} stop${expected.remainingStops === 1 ? '' : 's'}`;
    await page.waitForFunction(words => document.querySelector('#journey-bar .jb-head')?.textContent?.trim() === words, words, {
      timeout: 5_000,
    });
    await bar.locator('[data-journey="end"]').waitFor();
    assert.equal(await bell.getAttribute('aria-pressed'), 'true', `${label}: the bell stays filled while tracking`);
  } else {
    await bar.locator('[data-journey="end"]').waitFor();
  }
}

try {
  await page.goto(url.href);
  await ready();
  await page.evaluate(
    ({ id, routeName, names, positions, stopIds }) => {
      const app = window.__tpbus,
        index = app.index;
      index.routes[id] = { id, name: routeName, departure: names[0], destination: names.at(-1), operator: '' };
      index.sequences[`${id}:0`] = names.map((name, i) => {
        const stopId = stopIds[i],
          [lon, lat] = positions[i];
        index.locations[stopId] = { id: stopId, name, lon, lat, address: '', bearing: '' };
        return { routeId: id, stopId, direction: 0, seq: i, locationId: stopId, name };
      });
      app.openRouteDetail(id, 0);
    },
    { id, routeName, names, positions, stopIds },
  );
  await sheet.locator(`.rd-stop[data-occurrence="${destination}"]`).click();
  await bell.waitFor();

  for (const [i, step] of scenario.steps.entries()) {
    const label = `step ${i} (${step.do ?? `fix t=${step.fix.t}s ${step.fix.alongM} m`})`;
    let observed;
    if (step.fix) {
      observed = await page.evaluate(fix => window.__tpbusRideSim.fix(fix), step.fix);
    } else if (step.do === 'start') {
      await bell.click();
      await bar.waitFor();
      observed = await status();
    } else if (step.do === 'undo') {
      await bar.locator('[data-journey="undo"]').click();
      await page.waitForFunction(() => window.__tpbusRideSim.published.at(-1)?.state === 'acquiring');
      observed = await status();
    } else if (step.do === 'end' && step.expect.reason === 'session-conflict') {
      // The UI offers no End for an ended session: the alert has Dismiss instead, which closes the bar.
      assert.equal(await bar.locator('[data-journey="end"]').count(), 0, `${label}: nothing to end`);
      const before = await page.evaluate(() => window.__tpbusRideSim.published.length);
      await bar.locator('[data-journey="dismiss"]').click();
      await bar.waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__tpbusRideSim.published.length), before, `${label}: dismiss sends nothing native`);
      continue;
    } else if (step.do === 'end') {
      await bar.locator('[data-journey="end"]').click();
      await page.waitForFunction(() => window.__tpbusRideSim.published.at(-1)?.state === 'cancelled');
      observed = await status();
    }
    for (const [key, value] of Object.entries(step.expect))
      assert.deepEqual(observed?.[key], value, `${label}: ${key} (status ${JSON.stringify(observed)})`);
    await expectBar(step.expect, label);
  }
  // The runtime raised one alert, and the session the UI started was for the scenario's stop on the scenario's route.
  const published = await page.evaluate(() => window.__tpbusRideSim.published);
  assert.equal(published.filter(s => s.state === 'alerted').length, 1, 'one alert');
  assert.ok(published.every(s => s.routeId === id && s.destinationOccurrence === destination));
  await page.screenshot({ path: new URL('out/ride-reminder-sequence.png', import.meta.url).pathname });
  assert.deepEqual(errors, []);
  console.log(`ride-reminder-sequence: ${scenario.steps.length} steps, ${published.length} statuses, one alert`);
} finally {
  await browser.close();
}
