// The live bus position feed fails and recovers while a stop is open (app/bus-feeds.ts feeds.tpe → BusFeedPoller → predictor).
// With live buses on, Taipei's GetBusData first fails: the poller reports it (console warning), backs off instead of hammering the
// feed, and the stop's arrivals (a separate feed) keep working with no page error. When the feed comes back the next poll ingests it:
// the bus reaches the predictor and the stop is still open on the same side. New Taipei's feed is served empty throughout.
// Asserts through window.__tpbus state and the DOM only.
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/stop-bus-feed-recovery.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { baseUrl, launch, openStop, waitCards } from './stop-journey-lib.mjs';

const VEHICLE = 'E2E-385';
const browser = await launch();
const errors = [];
const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'zh-TW' });
await context.addInitScript(() => {
  try {
    const k = 'tpbus.settings.v1';
    localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k) || '{}'), showBuses: true }));
  } catch {
    /* storage unavailable: the flow's own assertion on live buses fails */
  }
});
const gz = obj => gzipSync(JSON.stringify(obj));
const headers = { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' };
/** Taipei local time, as the feed writes it. */
const taipeiNow = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
const tpe = { mode: 'fail', requests: [], row: null };
await context.route(/\/GetBusData\.gz(\?|$)/, route => {
  const url = route.request().url();
  if (!url.includes('/blobbus/'))
    return route.fulfill({ status: 200, headers, body: gz({ EssentialInfo: { UpdateTime: '' }, BusInfo: [] }) });
  tpe.requests.push({ at: Date.now(), mode: tpe.mode });
  if (tpe.mode === 'fail') return route.fulfill({ status: 503, headers, body: 'unavailable' });
  const BusInfo = tpe.row ? [{ ...tpe.row, DataTime: taipeiNow() }] : [];
  return route.fulfill({ status: 200, headers, body: gz({ EssentialInfo: { UpdateTime: taipeiNow() }, BusInfo }) });
});
const page = await context.newPage();
page.on('pageerror', e => errors.push(String(e)));
const warnings = [];
page.on('console', m => {
  if (m.type() === 'warning' && /bus feed unavailable/.test(m.text())) warnings.push(m.text());
});
try {
  await page.goto(baseUrl());
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60000 });
  await openStop(page);
  await waitCards(page);
  const stop = await page.evaluate(() => ({ placeId: window.__tpbus.place.id, selLoc: window.__tpbus.selLoc }));

  // 1. The first poll fails: reported once, not retried at once, and the stop's arrivals are untouched.
  const deadline = Date.now() + 20000;
  while (!warnings.length && Date.now() < deadline) await page.waitForTimeout(200);
  assert.ok(tpe.requests.length >= 1, 'the Taipei bus feed was never polled with live buses on');
  assert.ok(
    warnings.some(w => /\[tpbus\] tpe bus feed unavailable/.test(w)),
    `no failure report: ${JSON.stringify(warnings)}`,
  );
  assert.equal(await page.evaluate(() => window.__tpbus.predictor?.vehicleKeys().length ?? 0), 0);
  const failedAt = tpe.requests.at(-1).at;
  const cards = await page.evaluate(() => ({
    n: document.querySelectorAll('#card-content .bus:not(.ph)').length,
    banner: document.getElementById('banner').hidden ? '' : document.getElementById('banner').textContent,
    screen: window.__tpbus.screen,
  }));
  assert.ok(cards.n > 0, 'arrival cards vanished with the bus position feed');
  assert.equal(cards.screen, 'stop');
  assert.doesNotMatch(cards.banner, /更新失敗|Update failed/, 'a bus position failure is not an arrivals failure');

  // A real bus on a route that serves the open side, at the stop, for when the feed is back.
  tpe.row = await page.evaluate(() => {
    const t = window.__tpbus,
      loc = t.index.locations[t.selLoc];
    const routes = new Set((t.result?.arrivals ?? []).filter(a => a.routeId.startsWith('tpe:')).map(a => a.routeId));
    const entry = Object.entries(t.index.routeIdByPath ?? {}).find(([k, v]) => k.startsWith('tpe:P') && routes.has(v));
    if (!entry) return null;
    return {
      BusID: 'E2E-385',
      RouteID: entry[0].slice('tpe:P'.length),
      GoBack: '0',
      Longitude: String(loc.lon),
      Latitude: String(loc.lat),
      Speed: '0',
      Azimuth: '0',
      DutyStatus: '1',
      BusStatus: '0',
    };
  });
  assert.ok(tpe.row, 'no Taipei branch id serves the open side in the fixture index');
  tpe.mode = 'ok';

  // 2. Backoff: the retry waits about twice the 15 s period, then ingests the recovered feed.
  await page.waitForFunction(v => window.__tpbus.predictor?.vehicleKeys().some(k => k.endsWith(v)), VEHICLE, {
    timeout: 45000,
    polling: 250,
  });
  const retry = tpe.requests.find(r => r.at > failedAt);
  assert.ok(retry, 'no retry after the failure');
  assert.ok(retry.at - failedAt >= 25_000, `retried ${retry.at - failedAt} ms after a failure (no backoff)`);
  assert.equal(retry.mode, 'ok');
  const after = await page.evaluate(() => ({
    screen: window.__tpbus.screen,
    placeId: window.__tpbus.place?.id,
    selLoc: window.__tpbus.selLoc,
    n: document.querySelectorAll('#card-content .bus:not(.ph)').length,
  }));
  assert.deepEqual(
    { screen: after.screen, placeId: after.placeId, selLoc: after.selLoc },
    { screen: 'stop', placeId: stop.placeId, selLoc: stop.selLoc },
    'the stop stays open on the same side through the outage',
  );
  assert.ok(after.n > 0);
  // Back on the normal period after a success (not still backing off): the next poll comes about 15 s later.
  const okAt = retry.at;
  const until = Date.now() + 40000;
  while (!tpe.requests.some(r => r.at > okAt) && Date.now() < until) await page.waitForTimeout(250);
  const next = tpe.requests.find(r => r.at > okAt);
  assert.ok(next && next.at - okAt < 25_000, `after recovery the poll period did not reset: ${next ? next.at - okAt : 'none'} ms`);
  assert.deepEqual(errors, []);
  console.log(`bus feed failed, backed off ${Math.round((retry.at - failedAt) / 1000)} s and recovered on an open stop: passed`);
} finally {
  await browser.close();
}
