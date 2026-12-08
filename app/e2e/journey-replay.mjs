// `?replay=journey&ridesim` (step 5.4): the Active Journey's Start → alert scenario in the real UI, on the same session the kernel
// scenario replays (src/sim/journey-scenario.ts, tests/kernel-journey.test.ts). Two made-up routes run from the boarding stop to the
// get-off stop. The rider opens the boarding stop, whose arrivals show both routes from the session (labelled simulated); the journey
// plans both as candidates and commits to the first (through the diagnostics surface: no screen plans a journey yet); the bell on the
// get-off stop starts the simulated reminder on that route; and the session's device track rides it, on the session's clock, through
// tracking and approaching to "Get off next", one alert.
//   node e2e/journey-replay.mjs http://127.0.0.1:5199/ journey-replay
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const base = new URL(process.argv[2] || 'http://127.0.0.1:5199/'),
  tag = process.argv[3] || 'journey-replay';
const SPEED = 5,
  /** sim/journey-scenario's JOURNEY_SCENARIO: the session's start, the ride's first fix, the stops and routes. */
  RECORDED_AT = '2026-11-16T08:00:00+08:00',
  RIDE_START_T = 150_000,
  BOARDING = 'tpe:L9101',
  ALIGHTING = 'tpe:L9104',
  ROUTE1 = 'tpe:R9001',
  ROUTE2 = 'tpe:R9002',
  GET_OFF = 3; // route 1's displayed occurrence of the get-off stop
const START = Date.parse(RECORDED_AT);

const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'],
});
const context = await browser.newContext({ locale: 'en-US', viewport: { width: 420, height: 860 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
// A replay keeps the live base map, and this flow resolves no other host: the map's failed downloads are expected.
page.on('console', m => {
  if (m.type() === 'error' && !/404|Failed to load resource|ERR_NAME_NOT_RESOLVED|\[tpbus\] map error/.test(m.text()))
    errors.push(m.text());
});

// The routes' road shapes (geo/route-shapes.json, which a session does not carry yet): one vertex per stop, hashed by the stop
// locations as the app hashes them. Read from the page's index once it is in, so the flow repeats none of the scenario's coordinates.
let shapes;
const shapesReady = new Promise(resolve => (shapes = resolve));
await context.route('**/geo/route-shapes.json', async route => route.fulfill({ json: { v: 1, patterns: await shapesReady } }));
const patternOf = (locations, ids) => {
  let h = 0x811c9dc5;
  for (const ch of ids.map(id => `${id},`).join('')) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193);
  const pts = ids.map(id => [Math.round(locations[id].lon * 1e5), Math.round(locations[id].lat * 1e5)]);
  const p = pts.flatMap(([x, y], i) => (i ? [x - pts[i - 1][0], y - pts[i - 1][1]] : [x, y]));
  return { h: h >>> 0, p, s: ids.map((_, i) => Number(i > 0)), q: [ids.length - 1, ids.length - 1] };
};

fs.mkdirSync('e2e/out', { recursive: true });
const shot = n => page.screenshot({ path: `e2e/out/${tag}-${n}.png` });
const sessionT = () => page.evaluate(start => Date.now() - start, START);
const diag = () => page.evaluate(() => window.__tpbus.diagnostics.journey());
const bar = page.locator('#journey-bar');
let watch;
try {
  const url = new URL(base);
  url.searchParams.set('replay', 'journey');
  url.searchParams.set('speed', String(SPEED));
  url.searchParams.set('ridesim', '');
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus?.index?.routes && !document.getElementById('loading'), null, { timeout: 90_000 });
  const { locations, sequences } = await page.evaluate(
    routes => {
      const index = window.__tpbus.index;
      const sequences = Object.fromEntries(routes.map(id => [id, index.sequences[`${id}:0`].map(v => v.locationId)]));
      const ids = new Set(Object.values(sequences).flat());
      return { locations: Object.fromEntries([...ids].map(id => [id, index.locations[id]])), sequences };
    },
    [ROUTE1, ROUTE2],
  );
  shapes(Object.fromEntries(Object.entries(sequences).map(([id, ids]) => [`${id}:0`, patternOf(locations, ids)])));
  assert.deepEqual(await diag(), { stage: 'idle', ended: null, trip: null, candidates: [] }, 'no journey before the start');

  // Start: the boarding stop from search. Its arrivals are the session's, both routes, labelled simulated.
  await page.fill('#q', '模擬上車站');
  await page.locator('#results .search-hit').first().waitFor({ timeout: 15_000 });
  await page.locator('#results .search-hit').first().click();
  await page.waitForFunction(
    ([a, b]) => {
      const r = window.__tpbus.result;
      return r?.simulated && [a, b].every(id => r.arrivals.some(x => x.routeId === id && x.etaSeconds != null));
    },
    [ROUTE1, ROUTE2],
    { timeout: 30_000 },
  );
  await shot('1-boarding-stop');

  // The journey's candidates: both routes reach the get-off stop; the rider commits to the first.
  await page.evaluate(([from, to]) => window.__tpbus.diagnostics.actions.planJourney(from, to), [BOARDING, ALIGHTING]);
  const planned = await diag();
  assert.deepEqual(
    planned.candidates.map(c => [c.routeId, c.boarding, c.alighting, c.retired]),
    [
      [ROUTE1, 0, GET_OFF, null],
      [ROUTE2, 1, GET_OFF + 1, null],
    ],
    'two candidate routes at their own occurrences',
  );
  await page.evaluate(c => window.__tpbus.diagnostics.actions.commitJourney(c), planned.candidates[0]);
  assert.deepEqual(
    (await diag()).candidates.map(c => c.retired),
    ['committed', 'outranked'],
    'committing retires the other route',
  );

  // The route from the stop, and the bell on the get-off stop.
  await page.evaluate(id => window.__tpbus.diagnostics.actions.openRoute(id, 0), ROUTE1);
  const sheet = page.locator('#route-sheet');
  await sheet.locator(`.rd-stop[data-occurrence="${GET_OFF}"]`).click();
  const bell = sheet.locator(`.rr-bell[data-occurrence="${GET_OFF}"]`);
  await bell.waitFor();
  await bell.click();
  await bar.locator('[data-journey="end"]').waitFor({ timeout: 15_000 });
  const startedAt = await sessionT();
  assert.ok(startedAt < RIDE_START_T, `the reminder started (${startedAt} ms) before the ride's first fix (${RIDE_START_T} ms)`);
  const started = await diag();
  assert.equal(started.stage, 'planned');
  assert.deepEqual(started.trip, { routeId: ROUTE1, direction: 0, boarding: 0, destination: GET_OFF });
  assert.deepEqual(
    started.candidates.map(c => [c.routeId, c.retired]),
    [
      [ROUTE1, 'committed'],
      [ROUTE2, 'outranked'],
    ],
  );
  await shot('2-started');

  // The device track rides the bus on the session's clock: the bar counts the stops down, then says to get off.
  const stages = new Set();
  watch = setInterval(
    () =>
      diag().then(
        d => d && stages.add(d.stage),
        () => {},
      ),
    250,
  );
  await bar.locator('.jb-head').getByText('Get off next').waitFor({ timeout: 120_000 });
  clearInterval(watch);
  await shot('3-alert');
  const done = await diag();
  assert.equal(done.stage, 'arrived');
  assert.equal(done.ended, 'reminderTerminal');
  for (const stage of ['onboard', 'approaching']) assert.ok(stages.has(stage), `the journey went through ${stage} (${[...stages]})`);
  const published = await page.evaluate(() => window.__tpbusRideSim.published);
  const states = published.map(s => s.state);
  assert.ok(states.includes('tracking') && states.includes('approaching'), `tracking then approaching (${states})`);
  assert.equal(states.filter(s => s === 'alerted').length, 1, 'one alert');
  assert.ok(published.every(s => s.routeId === ROUTE1 && s.destinationOccurrence === GET_OFF));
  assert.deepEqual(errors, [], 'no page errors');
  console.log(
    `journey-replay ok: started at ${startedAt} ms, ${published.length} statuses, alert at ${await sessionT()} ms (session time)`,
  );
} finally {
  clearInterval(watch);
  await browser.close();
}
