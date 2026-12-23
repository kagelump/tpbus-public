// Retry after a bad signal, on the route and the stop page: the phone stays "online" while every download of the arrivals fails, so the
// waits grow. Once the line is good again a press on 重試 or ↻ asks at once, whatever wait was left, and new times come within seconds;
// while it is asking, the page says so. Ten quick presses on a dead line start one or two requests. The downloads themselves are blocked
// (the fixture's GetEstimateTime.json, asked by the data worker), so the worker's own wait (data/eta-gate) is under test, not only the page's.
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/retry-asks-now.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import { baseUrl, launch, stubLiveFeeds } from './stop-journey-lib.mjs';

const browser = await launch();
const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'zh-TW' });
await stubLiveFeeds(context);
const errors = [];
let line = 'good',
  asked = 0,
  release = () => {};
await context.route('**/GetEstimateTime.json*', async route => {
  asked++;
  if (line === 'dead') return route.abort('connectionfailed');
  if (line === 'slow') await new Promise(r => (release = r));
  return route.continue();
});
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : undefined);
try {
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(baseUrl());
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60000 });
  const text = (sel, re, want = true, timeout = 5000) =>
    page.waitForFunction(
      ([sel, re, want]) => new RegExp(re).test(document.querySelector(sel)?.textContent ?? '') === want,
      [sel, re.source, want],
      {
        timeout,
      },
    );
  const wait = async sel => Number(/約 (\d+) 秒後/.exec(await page.locator(sel).textContent())?.[1] ?? NaN);

  // 1. Route page: two polls in a row fail, so the next one is 40 s away.
  await page.evaluate(() => window.__tpbus.openRouteDetail('tpe:R11411', 0));
  await page.locator('#route-sheet .rd-eta').first().waitFor({ timeout: 20000 });
  assert.ok(asked >= 1, 'the flow sees the data worker’s downloads');
  line = 'dead';
  const NOTE = '#route-sheet .rd-fallback';
  await text(NOTE, /更新失敗.*約 (?:3|4)\d 秒後自動重試/, true, 80000);
  assert.ok((await wait(NOTE)) > 25);
  await shot(page, 'route-failed');

  // 2. The line is good again, but slow at first: 重試 asks at once and the note says it is asking; then the note goes.
  line = 'slow';
  let n = asked;
  await page.locator('#route-sheet .rd-arrival-retry').click();
  await text(NOTE, /更新失敗，顯示 \d+ (?:秒|分鐘)前取得的資料 · 更新中… · 重試$/, true, 2000);
  assert.equal(asked, n + 1, 'a press on 重試 downloads at once');
  assert.ok((await page.locator('#route-sheet .rd-eta').count()) > 0, 'the rows stay while it asks');
  await shot(page, 'route-asking');
  line = 'good';
  release();
  await text('#route-sheet', /更新失敗|更新中|自動重試/, false);
  console.log('1. route page: 重試 asks at once, says so, and brings new times: passed');

  // 3. Stop page, the same feed: ten quick presses on a dead line.
  await page.evaluate(() => {
    window.__tpbus.closeRouteToMap();
    const t = window.__tpbus;
    t.selectPlace(t.places.find(p => p.name === '信義敦化路口').id);
  });
  await page.locator('#card-content .bus:not(.ph)').first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(12500); // past the reuse window of the last download
  line = 'dead';
  const press = () => page.evaluate(() => document.getElementById('stoprefresh').click());
  n = asked;
  for (let i = 0; i < 10; i++) {
    await press();
    await page.waitForTimeout(100);
  }
  assert.ok(asked > n && asked - n <= 2, `ten quick presses started ${asked - n} downloads`);
  await text('#refreshstatus', /剛剛試過，約 \d+ 秒後自動重試/);
  await shot(page, 'stop-just-tried');

  // 4. The line is back: one press, new times, well before the wait ends.
  await page.waitForTimeout(3000);
  assert.ok((await wait('#refreshstatus')) > 8);
  line = 'good';
  n = asked;
  await press();
  await text('#banner', /更新失敗/, false);
  await text('#refreshstatus', /更新失敗|剛剛試過/, false);
  assert.equal(asked, n + 1);
  console.log('2. stop page: ten presses, few downloads; once the line is back ↻ brings new times: passed');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
