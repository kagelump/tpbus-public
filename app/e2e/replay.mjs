// `?replay=<name>&speed=<n>` (step 4.7, src/app/dev-data.ts): the real UI on a recorded session. The flow builds its session from the
// `?fixture` files (Taipei's static tables, two ETA downloads 150 s apart, empty bus GPS and stop events) and serves it as
// /fixtures/sessions/flow.tpsession.json. It checks that the page's clock is the session's, running at ×5; that a stop shows the
// session's ETAs, labelled simulated; that the app's own poll picks up the later download when the session reaches it; and that no feed
// host is asked.
//   node e2e/replay.mjs http://127.0.0.1:5199/ replay
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const base = new URL(process.argv[2] || 'http://127.0.0.1:5199/'),
  tag = process.argv[3] || 'replay';
const fx = n => JSON.parse(fs.readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), 'utf8'));

const RECORDED_AT = '2026-11-16T09:00:00+08:00',
  START = Date.parse(RECORDED_AT),
  SWITCH_T = 150_000,
  SPEED = 5;
/** Taipei's feed clock: local time, `YYYY/MM/DD HH:mm:ss`. */
const taipeiTime = ms => new Date(ms + 8 * 3600_000).toISOString().slice(0, 19).replace(/-/g, '/').replace('T', ' ');
const eta = fx('GetEstimateTime');
const etaAt = (t, seconds) => ({
  ...eta,
  EssentialInfo: { ...eta.EssentialInfo, UpdateTime: taipeiTime(START + t - 5000) },
  BusInfo: eta.BusInfo.map(r => ({ ...r, EstimateTime: String(seconds) })),
});
const empty = { EssentialInfo: { UpdateTime: '' }, BusInfo: [] };
const entry = (t, feed, body) => ({ t, city: 'tpe', feed, receivedAt: START + t, body });
const session = {
  format: 'tpsession/1',
  recordedAt: RECORDED_AT,
  source: 'e2e/replay.mjs',
  feeds: [
    entry(0, 'static', { loc: fx('GetStopLocation'), stop: fx('GetStop'), route: fx('GetRoute') }),
    entry(0, 'eta', etaAt(0, 900)),
    entry(0, 'gps', empty),
    entry(0, 'events', empty),
    entry(SWITCH_T, 'eta', etaAt(SWITCH_T, 120)),
  ],
};

const b = await chromium.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'],
});
const ctx = await b.newContext({
  viewport: { width: 390, height: 780 },
  deviceScaleFactor: 2,
  hasTouch: true,
  isMobile: true,
  locale: 'zh-TW',
});
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', e => errs.push('pageerror ' + e));
// A replay keeps the live base map (unlike `?fixture`), and this flow resolves no other host: the map's failed downloads are expected.
page.on('console', m => {
  if (m.type() === 'error' && !/404|Failed to load resource|ERR_NAME_NOT_RESOLVED|\[tpbus\] map error/.test(m.text())) errs.push(m.text());
});
const feedHosts = [];
ctx.on('request', r => {
  if (/blob\.core\.windows\.net/.test(r.url())) feedHosts.push(r.url());
});
await page.route('**/fixtures/sessions/flow.tpsession.json.gz', r => r.fulfill({ status: 404, body: 'not found' }));
await page.route('**/fixtures/sessions/flow.tpsession.json', r =>
  r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(session) }),
);
fs.mkdirSync('e2e/out', { recursive: true });
const shot = n => page.screenshot({ path: `e2e/out/${tag}-${n}.png` });
/** The session time on the page, ms since its start. */
const sessionT = () => page.evaluate(start => Date.now() - start, START);
try {
  await page.goto(new URL(`?replay=flow&speed=${SPEED}`, base).href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  const t0 = await sessionT();
  assert.ok(t0 >= 0 && t0 < SWITCH_T, `the page's clock is the session's (${t0} ms after its start)`);
  // ×5: two real seconds are about ten session seconds.
  const real0 = Date.now();
  await page.waitForTimeout(2000);
  const ran = (await sessionT()) - t0,
    real = Date.now() - real0;
  assert.ok(ran > real * 3 && ran < real * 7, `the session clock ran ${ran} ms in ${real} ms real (×${SPEED})`);
  await shot('1-map');

  // A stop on the session's index shows the session's ETAs, labelled simulated.
  await page.fill('#q', '信義敦化');
  await page.locator('#results .search-hit').first().waitFor({ timeout: 15000 });
  await page.locator('#results .search-hit').first().click();
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.result, null, { timeout: 30000 });
  const first = await page.evaluate(() => {
    const r = window.__tpbus.result;
    return { simulated: r.simulated, etas: r.arrivals.map(a => a.etaSeconds).filter(s => s != null) };
  });
  assert.equal(first.simulated, true, 'replayed arrivals are labelled simulated');
  assert.ok(first.etas.length > 0, 'the stop has ETAs from the session');
  const tOpen = await sessionT();
  if (tOpen < SWITCH_T) assert.ok(Math.min(...first.etas) > 600, `before ${SWITCH_T} ms the first download answers (${first.etas})`);
  else console.log(`the stop opened after the second download (${tOpen} ms): only the later ETAs are checked`);
  await page.waitForFunction(() => /模擬資料/.test(document.body.innerText), null, { timeout: 10000 });
  await shot('2-stop');

  // The stop's own poll reads the later download once the session reaches it.
  await page.waitForFunction(
    () => {
      const r = window.__tpbus.result;
      return r && r.arrivals.some(a => a.etaSeconds != null && a.etaSeconds <= 180);
    },
    null,
    { timeout: 90000 },
  );
  const tLater = await sessionT();
  assert.ok(tLater >= SWITCH_T, `the later ETAs showed at ${tLater} ms, not before the session's ${SWITCH_T} ms`);
  await shot('3-later');

  assert.deepEqual(feedHosts, [], 'a replay asks no feed host');
  assert.deepEqual(errs, [], 'no page errors');
  console.log(`replay ok: opened at ${tOpen} ms, later ETAs at ${tLater} ms (session time)`);
} finally {
  await b.close();
}
