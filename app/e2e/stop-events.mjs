// Live stop events (the cities' "A2" GetBusEvent feed, core/stop-events.ts) on the route view: a bus that reports leaving the selected stop
// stops being its next bus, and nothing short of that clears it. Everything goes through the app's own feeds: the flow serves Taipei's
// GetBusData (one bus held two stops short of the selected one) and GetBusEvent (whatever the step under test needs), and `?fixture` asks
// no live host (asserted: no request leaves for the cities' blob host).
//   npm run dev -- --host 127.0.0.1 --port 5332 --strictPort
//   CHROME=/opt/pw-browsers/chromium node e2e/stop-events.mjs http://127.0.0.1:5332/
// Steps, each judged over at least one event poll (A2_POLL_MS, 15 s) and 1.5 s after it, so a clear would have had its chance:
//   1. no events: the bus is the highlighted next bus (the FAB's bus, `rideFabVehicle`), and the near gate starts polling the events;
//   2. events that must NOT clear it: at an earlier stop, left the stop before the selected one, left the stop at the same position in
//      the other direction's sequence, and a leave of the selected stop in a feed copy older than the last one read. After each, the bus's
//      stored event (`__tpbus.stopEvents`) is checked, so a row the parser drops cannot pass for one the rule ignored. Each event is stamped a few seconds
//      before the poll that reads it, so the bus's own fresh GPS (core/stop-events `gpsOverrideS`) never decides the step and each check
//      fails on its own rule. Event age and a stale feed are left to tests/stop-events.test.ts: here a newer GPS report would mask them.
//   3. it reports leaving the selected stop: the highlight moves off the bus within one poll.
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5332/');
url.searchParams.set('fixture', '');
const ROUTE = 'tpe:R810', // 敦化幹線: the fixture data's other flows use it too
  DIR = 0,
  PATTERN = `${ROUTE}:${DIR}`,
  BUS = 'E2E-A2',
  VEHICLE = `tpe:${BUS}`,
  SELECTED = 10, // the selected stop occurrence; the bus is held between SELECTED - 2 and SELECTED - 1
  POLL_MS = 15_000;

/** Taipei local time, as the feeds write it (`2026-12-14 00:06:20`; UpdateTime uses slashes). */
const taipei = (ms, sep = '-') => {
  const d = new Date(ms + 8 * 3600_000).toISOString();
  return `${d.slice(0, 10).replaceAll('-', sep)} ${d.slice(11, 19)}`;
};
const feedHeaders = { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' };

const browser = await chromium.launch({
  executablePath: process.env.CHROME || undefined,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
let failed = false;
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
  await context.addInitScript(() => {
    try {
      const k = 'tpbus.settings.v1';
      localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k) || '{}'), showBuses: true }));
    } catch {}
  });
  /** What the served feeds hold: the bus (its fix and branch id) once placed, and the stop-event rows of the step. */
  const served = { bus: null, events: [], eventClock: null, lastClock: 0, eventPolls: 0, live: [] };
  context.on('request', r => {
    if (new URL(r.url()).host === 'tcgbusfs.blob.core.windows.net') served.live.push(r.url());
  });
  await context.route(/\/GetBusData\.gz(\?|$)/, r => {
    const now = Date.now(),
      taipeiFeed = r.request().url().includes('blobbus'),
      b = served.bus;
    const rows =
      taipeiFeed && b
        ? [
            {
              BusID: BUS,
              RouteID: String(b.branch),
              GoBack: String(DIR),
              Longitude: b.lon.toFixed(6),
              Latitude: b.lat.toFixed(6),
              Speed: '0',
              Azimuth: String(Math.round(b.heading)),
              DataTime: taipei(b.frozenAt ?? now - 2000),
              DutyStatus: '0',
              BusStatus: '0',
            },
          ]
        : [];
    return r.fulfill({
      headers: feedHeaders,
      body: gzipSync(JSON.stringify({ EssentialInfo: { UpdateTime: taipei(now, '/') }, BusInfo: rows })),
    });
  });
  await context.route(/\/GetBusEvent\.gz(\?|$)/, r => {
    const now = Date.now(),
      taipeiFeed = r.request().url().includes('blobbus');
    if (taipeiFeed) served.eventPolls++;
    // `eventClock: 'older'` serves a copy one second older than the last one served (an old CDN copy); its rows are stamped as usual.
    const clock = taipeiFeed && served.eventClock === 'older' ? served.lastClock - 1000 : now;
    if (taipeiFeed && served.eventClock !== 'older') served.lastClock = clock;
    // Rows are stamped `ago` before the clock of the copy that carries them.
    const rows = taipeiFeed
      ? served.events.map(({ ago, ...e }) => ({ BusID: BUS, DutyStatus: '0', BusStatus: '0', ...e, DataTime: taipei(clock - ago) }))
      : [];
    return r.fulfill({
      headers: feedHeaders,
      body: gzipSync(JSON.stringify({ EssentialInfo: { UpdateTime: taipei(clock, '/') }, BusInfo: rows })),
    });
  });

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const wait = (fn, arg, timeout = 30_000) => page.waitForFunction(fn, arg, { timeout, polling: 100 });
  const fab = () => page.evaluate(() => window.__tpbus.rideFabVehicle() ?? null);
  /** The highlight over `ms`: every vehicle it named (polled every 250 ms). */
  const watch = async ms => {
    const seen = new Set();
    for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(250)) seen.add(await fab());
    return [...seen];
  };
  /** Serve `events` and hold for an event poll and 1.5 s after it; returns every vehicle the highlight named meanwhile. */
  const step = async (name, events, o = {}) => {
    served.events = events;
    served.eventClock = o.clock ?? null;
    const from = served.eventPolls;
    const seen = await watch(POLL_MS + 1500);
    assert.ok(served.eventPolls - from >= 1, `${name}: the events were polled (${served.eventPolls - from} polls)`);
    console.log(`  ${name}: ${served.eventPolls - from} polls, highlight ${JSON.stringify(seen)}`);
    return seen;
  };

  await page.goto(url.href);
  await wait(() => window.__tpbus?.view?.loaded() && window.__tpbus.index && !document.getElementById('loading'), null, 60_000);
  const geo = await page.evaluate(
    ({ ROUTE, DIR, PATTERN, SELECTED }) => {
      const t = window.__tpbus,
        stops = t.index.sequences[PATTERN];
      t.openRouteDetail(ROUTE, DIR, { contextLocationId: stops[SELECTED].locationId });
      return { stops: stops.map(s => s.stopId), otherLength: t.index.sequences[`${ROUTE}:${1 - DIR}`]?.length ?? 0 };
    },
    { ROUTE, DIR, PATTERN, SELECTED },
  );
  await wait(PATTERN => window.__tpbus.predictor?.shapeFor(PATTERN)?.quality === 'road', PATTERN, 60_000);
  assert.equal(await page.evaluate(() => window.__tpbus.route?.selectedOccurrence), SELECTED, 'the route opens on the selected stop');
  // The bus: halfway between the two stops before the selected one, standing still (GPS alone never takes it past).
  served.bus = await page.evaluate(
    ({ PATTERN, SELECTED }) => {
      const t = window.__tpbus,
        shape = t.predictor.shapeFor(PATTERN),
        s = (shape.stopS[SELECTED - 2] + shape.stopS[SELECTED - 1]) / 2,
        p = shape.pointAt(s);
      return { lat: shape.frame.lat(p.y), lon: shape.frame.lon(p.x), heading: p.heading };
    },
    { PATTERN, SELECTED },
  );
  served.bus.branch = await page.evaluate(ROUTE => {
    // The branch (path) id the GPS feed writes for this route (the index maps `tpe:P<path>` to its route).
    const path = Object.entries(window.__tpbus.index.routeIdByPath).find(([, v]) => v === ROUTE)?.[0];
    return Number(path.replace(/^tpe:P/, ''));
  }, ROUTE);
  const stopNo = occ => Number(geo.stops[occ].replace(/^tpe:S/, ''));

  // 1. The bus is the next bus, and with it two stops away the route view starts polling the stop events.
  await wait(v => window.__tpbus.rideFabVehicle() === v, VEHICLE, 45_000);
  const before = served.eventPolls;
  await page.waitForTimeout(POLL_MS + 1500);
  assert.ok(served.eventPolls > before, 'the near gate polls the stop events while the bus is near the selected stop');
  console.log(`ok   the bus is the next bus; stop events polled (${served.eventPolls - before} in ${POLL_MS / 1000 + 1.5} s)`);

  // 2. Events that must not clear it.
  const row = (occ, onStop, ago, dir = DIR) => ({
    RouteID: String(served.bus.branch),
    GoBack: String(dir),
    StopID: String(stopNo(occ)),
    CarOnStop: onStop ? '1' : '0',
    ago,
  });
  /** The bus's stored event and its city's accepted feed clock, from the route view's log. */
  const stored = () =>
    page.evaluate(v => {
      const city = window.__tpbus.stopEvents?.cities.tpe,
        e = city?.byVehicle.get(v);
      return {
        publishedAt: city?.publishedAt ?? null,
        event: e && !e.conflict ? { pattern: e.pattern, occurrence: e.occurrence, onStop: e.onStop } : null,
      };
    }, VEHICLE);
  /** The step's events keep the bus the next bus, and the log holds `expect` for it (the row was read, not dropped by the parser). */
  const keeps = async (name, events, expect, o) => {
    const seen = await step(name, events, o);
    assert.deepEqual(seen, [VEHICLE], `${name}: the bus stays the next bus`);
    assert.deepEqual((await stored()).event, expect, `${name}: the log holds the event the step served`);
  };
  await keeps('at the stop two before', [row(SELECTED - 2, true, 3_000)], { pattern: PATTERN, occurrence: SELECTED - 2, onStop: true });
  await keeps('left the stop before the selected one', [row(SELECTED - 1, false, 3_000)], {
    pattern: PATTERN,
    occurrence: SELECTED - 1,
    onStop: false,
  });
  const otherDir = await page.evaluate(
    ({ ROUTE, DIR, SEL }) => {
      // the stop at the same position in the other direction's sequence (the selected stop's id is on this direction only)
      const seq = window.__tpbus.index.sequences[`${ROUTE}:${1 - DIR}`];
      return seq ? Number(seq[Math.min(SEL, seq.length - 1)].stopId.replace(/^tpe:S/, '')) : null;
    },
    { ROUTE, DIR, SEL: SELECTED },
  );
  if (otherDir !== null)
    await keeps('left a stop on the other direction', [{ ...row(SELECTED, false, 3_000, 1 - DIR), StopID: String(otherDir) }], {
      pattern: `${ROUTE}:${1 - DIR}`,
      occurrence: Math.min(SELECTED, geo.otherLength - 1),
      onStop: false,
    });
  // A feed copy older than the last one read (an old CDN copy) says it left: the log ignores the whole copy, so the bus keeps its last
  // event and the city its feed clock.
  const last = await stored();
  await keeps('an older feed copy says it left', [row(SELECTED, false, 3_000)], last.event, { clock: 'older' });
  assert.equal((await stored()).publishedAt, last.publishedAt, 'the older copy left the feed clock as it was');
  console.log('ok   no event short of leaving the selected stop clears the highlight');

  // 3. It reports leaving the selected stop: the highlight moves off it at the next poll. Its GPS stops moving on (the last report is
  // re-served), as when a bus's GPS lags its events, so no newer report can outvote the leave while the flow watches.
  served.bus.frozenAt = Date.now() - 2000;
  served.events = [row(SELECTED, false, 0)];
  served.eventClock = null;
  const t0 = Date.now();
  await wait(v => window.__tpbus.rideFabVehicle() !== v, VEHICLE, POLL_MS + 10_000);
  console.log(
    `ok   leaving the selected stop clears the highlight (${((Date.now() - t0) / 1000).toFixed(1)} s, one poll is ${POLL_MS / 1000} s)`,
  );
  // ...and it stays cleared at the following poll.
  const after = await watch(POLL_MS + 1500);
  assert.ok(!after.includes(VEHICLE), `the cleared bus stays cleared (${JSON.stringify(after)})`);

  assert.deepEqual(served.live, [], 'fixture mode asks no live feed host');
  assert.deepEqual(errors, [], 'no page errors');
  console.log('ok   fixture mode asked no live feed host; no page errors');
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
