// Visual smoke run for the map-first UI. Route content is hosted by the bottom sheet (#43).
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/smoke.mjs http://127.0.0.1:5199/?fixture smoke
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const url = process.argv[2] || 'http://127.0.0.1:5199/?fixture',
  tag = process.argv[3] || 'smoke';
const defaultExe = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const exe = process.env.CHROME || (fs.existsSync(defaultExe) ? defaultExe : undefined);
// `?fixture` is hermetic: no host but the dev server. Other hosts do not resolve (this also covers the data worker, which page events do
// not see), and every request to one is recorded and fails the flow.
const b = await chromium.launch({
  executablePath: exe,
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
page.on('console', m => {
  if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) errs.push(m.text());
});
const offHost = [];
ctx.on('request', r => {
  const u = new URL(r.url());
  if (/^(https?|wss?):$/.test(u.protocol) && !['127.0.0.1', 'localhost'].includes(u.hostname)) offHost.push(r.url());
});
fs.mkdirSync('e2e/out', { recursive: true });
const shot = n => page.screenshot({ path: `e2e/out/${tag}-${n}.png` });
try {
  const t0 = Date.now();
  await page.goto(url);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  console.log('ready ms', Date.now() - t0);
  await shot('1-map');
  // 1. Search: hits exist and the first hit is the place we typed.
  const QUERY = '信義敦化';
  await page.fill('#q', QUERY);
  await page.locator('#results .search-hit').first().waitFor({ timeout: 10000 });
  const nres = await page.locator('#results .search-hit').count();
  assert.ok(nres >= 1, `search "${QUERY}" returned no hits`);
  const firstLabel = await page
    .locator('#results .search-hit')
    .first()
    .locator('.search-hit-text')
    .evaluate(el => el.firstChild.textContent);
  console.log('search results', nres, firstLabel);
  assert.ok(firstLabel.includes(QUERY), `first hit label ${JSON.stringify(firstLabel)} does not contain ${QUERY}`);
  await shot('2-search');

  // 2. Choosing it opens the stop sheet for that place (state, not just a selector).
  await page.locator('#results .search-hit').first().click();
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.result, null, { timeout: 30000 });
  const placeInfo = await page.evaluate(() => {
    const t = window.__tpbus;
    return { name: t.place.name, ids: t.place.locations.map(l => l.id), selLoc: t.selLoc, screen: t.screen, p: t.ctl.p };
  });
  console.log('place', placeInfo.name, 'locs=' + placeInfo.ids.length, 'screen', placeInfo.screen, 'p', placeInfo.p);
  assert.ok(placeInfo.name.includes(QUERY) || firstLabel.includes(placeInfo.name), `opened place ${placeInfo.name} is not ${firstLabel}`);
  assert.ok(placeInfo.ids.length >= 1, 'place has no boarding sides');
  assert.ok(placeInfo.ids.includes(placeInfo.selLoc), `selected side ${placeInfo.selLoc} is not one of the place's sides`);
  // The typed diagnostics surface (src/app/diagnostics.ts) reads the same state as the old keys.
  const diagStop = await page.evaluate(() => {
    const d = window.__tpbus.diagnostics;
    return { version: d.version, mounted: d.mounted(), stop: d.stop(), legacy: window.__tpbus.legacy === window.__tpbus };
  });
  assert.equal(diagStop.version, 2, 'diagnostics surface version');
  assert.ok(diagStop.legacy, '__tpbus.legacy aliases the old keys');
  assert.equal(diagStop.mounted, 'stop', 'diagnostics: the stop screen is mounted');
  assert.equal(diagStop.stop?.locId, placeInfo.selLoc, 'diagnostics: the stop side matches');
  assert.equal(diagStop.stop?.hasResult, true, 'diagnostics: the stop has arrivals');
  await page.waitForFunction(() => window.__tpbus.ctl.p === 1 || window.__tpbus.ctl.p === 0, null, { timeout: 10000 });
  console.log(
    'cards',
    await page.locator('#card-content .bus:not(.ph)').count(),
    '|',
    (await page.locator('#cards').innerText()).split('\n').slice(0, 8).join(' / '),
  );
  console.log('banner', (await page.locator('#banner').isVisible()) ? await page.locator('#banner').innerText() : '-');
  await shot('3-stop');

  // 3. Each detent step reaches the expected detent (p: 1 peek, 0 half, -1 full).
  const settleTo = async stop => {
    await page.evaluate(q => window.__tpbus.ctl.settle(q), stop);
    await page.waitForFunction(q => window.__tpbus.ctl.p === q, stop, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__tpbus.ctl.p), stop, `sheet did not reach detent ${stop}`);
    await page.waitForTimeout(400);
    await shot(`4-p${stop}`);
  };
  for (const stop of [0, -1, 1, 0]) await settleTo(stop);

  // 4. Tabs switch the visible list.
  const tabs = page.locator('#tabs button');
  const ntabs = await tabs.count();
  assert.equal(ntabs, placeInfo.ids.length, 'one tab per boarding side');
  // One side is no choice: no tab bar, its heading is the subtitle under the name.
  assert.equal(await page.locator('#tabs').isVisible(), ntabs > 1, 'the side tabs show only when there is a side to choose');
  if (ntabs === 1) assert.match(await page.locator('#direction').innerText(), /\S/, 'a single side names its heading under the stop name');
  const listState = () => page.evaluate(() => ({ selLoc: window.__tpbus.selLoc, html: document.getElementById('card-content').innerHTML }));
  const before = await listState();
  if (ntabs > 1) {
    const other = placeInfo.ids.find(id => id !== before.selLoc);
    await page.locator(`#tabs button[data-id="${other}"]`).click();
    await page.waitForFunction(id => window.__tpbus.selLoc === id, other, { timeout: 5000 });
    await page.waitForFunction(h => document.getElementById('card-content').innerHTML !== h, before.html, { timeout: 5000 });
    assert.equal(await page.locator(`#tabs button[data-id="${other}"]`).getAttribute('aria-pressed'), 'true', 'clicked tab is pressed');
    // Every time carries its source's mark (docs/product-north-star.md), a side tab's too: drawn, not an empty box.
    const marks = await page.locator('#tabs .tab .t .tier svg').evaluateAll(els => els.map(el => el.getBoundingClientRect().width));
    assert.ok(marks.length > 0 && marks.every(w => w > 7), `the side tabs draw their signal marks (${marks})`);
    assert.equal(await page.locator(`#tabs button[data-id="${before.selLoc}"]`).getAttribute('aria-pressed'), 'false', 'old tab released');
    console.log('tab2 cards', await page.locator('#card-content .bus:not(.ph)').count());
    await shot('5-tab2');
  } else console.log('single-sided place: tab switch not exercised');

  // 5. Route search opens the hosted route sheet on the tapped row's route.
  await page.evaluate(() => window.__tpbus.closePlace());
  await page.waitForFunction(() => !window.__tpbus.place, null, { timeout: 5000 });
  await page.fill('#q', '信義幹線');
  const routeHit = page.locator('#results .search-hit.r').first();
  await routeHit.waitFor({ timeout: 10000 });
  const rowLabel = await routeHit.locator('.search-hit-text').evaluate(el => el.firstChild.textContent);
  // The row carries its route id in data-focus-key (search:<routeId>:<i>).
  const expectedRouteId = (await routeHit.getAttribute('data-focus-key')).split(':').slice(1, -1).join(':');
  assert.ok(expectedRouteId, 'route row has an id');
  await routeHit.click();
  await page.locator('#route-sheet .rd-panel').waitFor({ timeout: 10000 });
  await shot('6-route');
  const routeId = await page.locator('#route-sheet .rd-panel').getAttribute('data-route-id');
  const title = await page.locator('#route-sheet #rd-title').innerText();
  console.log('route', routeId, title);
  assert.ok(rowLabel.includes('信義幹線'), `route row label ${rowLabel}`);
  assert.ok(routeId, 'route sheet has a data-route-id');
  assert.equal(await page.evaluate(() => window.__tpbus.route?.routeId), routeId, 'state route matches the sheet');
  assert.equal(routeId, expectedRouteId, 'route sheet opened on a different route than the tapped row');
  assert.ok(title.trim(), 'route sheet has a title');
  const routeName = await page.evaluate(id => window.__tpbus.index.routes[id]?.name, routeId);
  assert.ok(rowLabel.includes(routeName), `tapped row ${rowLabel} is not route ${routeName}`);
  assert.deepEqual(
    await page.evaluate(() => ({ mounted: window.__tpbus.diagnostics.mounted(), id: window.__tpbus.diagnostics.route()?.routeId })),
    { mounted: 'route', id: routeId },
    'diagnostics: the route screen is mounted on the sheet’s route',
  );
  // 6. Back to the bare map through the typed actions.
  await page.evaluate(() => window.__tpbus.diagnostics.actions.closeToMap());
  await page.waitForFunction(() => window.__tpbus.diagnostics.mounted() === 'map', null, { timeout: 5000 });
  assert.equal(await page.evaluate(() => window.__tpbus.diagnostics.route()), null, 'diagnostics: no route after closeToMap');
  assert.equal(await page.evaluate(() => window.__tpbus.diagnostics.stop()), null, 'diagnostics: no stop after closeToMap');
  console.log('errors', JSON.stringify(errs.slice(0, 6)));
  assert.deepEqual([...new Set(offHost)], [], '?fixture asks no host but the dev server');
  if (errs.length) process.exitCode = 1;
} finally {
  await b.close();
}
