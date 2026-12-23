// The home sheet without a signal: after a failed poll its times stay, under the stop page's own words for how old they are; back online
// it asks at once, and a signal that comes and goes while the times are good asks for nothing more. A finger resting on the sheet after a
// scroll holds it: new times are painted once it lifts. A refresh changes the cards in place, for a screen reader on one. Real touches (CDP), the fixture's own feed (worker-fixture).
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/home-offline.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import { baseUrl, launch, stubLiveFeeds } from './stop-journey-lib.mjs';
import { installWorkerFixture } from './worker-fixture.mjs';

const YOU = { latitude: 25.03328, longitude: 121.54821 };
const browser = await launch();
const errors = [];
const context = await browser.newContext({
  viewport: { width: 390, height: 780 },
  hasTouch: true,
  isMobile: true,
  locale: 'zh-TW',
  geolocation: YOU,
  permissions: ['geolocation'],
});
await stubLiveFeeds(context);
try {
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(installWorkerFixture);
  await page.goto(baseUrl());
  await page.waitForFunction(() => window.__tpbus?.homeState.origin?.source === 'you' && document.querySelector('#home .hc .he'), null, {
    timeout: 90000,
  });
  const set = patch => page.evaluate(p => Object.assign(window.__workerControl, p), patch);
  const requests = () => page.evaluate(() => window.__workerControl.requests.length);
  const OLD = /更新失敗，顯示 \d+ (?:秒|分鐘)前取得的資料/;
  const noted = (sel, want, timeout) =>
    page.waitForFunction(
      ([sel, re, want]) => new RegExp(re).test(document.querySelector(sel).textContent) === want,
      [sel, OLD.source, want],
      {
        timeout,
      },
    );

  // 1. No signal: the next poll fails, the times stay and the sheet says how old they are, on the cards and on the full sheet's tabs.
  const times = await page.locator('#home .hc .he').count();
  await set({ failAll: true });
  await context.setOffline(true);
  await noted('#home-glance', true, 40000);
  await noted('#home-panel', true, 1000);
  assert.equal(await page.locator('#home .hc .he').count(), times, 'the last times stay on the cards');
  console.log('1. no signal: the times stay, and the sheet says how old they are: passed');

  // 2. Back online: one request at once, well before the backoff (20 s) ends, and the note goes.
  let n = await requests();
  await set({ failAll: false });
  await context.setOffline(false);
  await page.waitForFunction(k => window.__workerControl.requests.length > k, n, { timeout: 2500 });
  await noted('#home-glance', false, 5000);
  assert.equal(await requests(), n + 1, 'reconnecting makes exactly one request');
  console.log('2. back online: asked at once: passed');

  // 3. A signal that comes and goes while the times are good: at most the poll that was due anyway.
  n = await requests();
  for (let i = 0; i < 6; i++) {
    await context.setOffline(true);
    await page.waitForTimeout(100);
    await context.setOffline(false);
    await page.waitForTimeout(100);
  }
  assert.ok((await requests()) - n <= 1, `a flapping signal asked ${(await requests()) - n} times`);
  console.log('3. a signal that comes and goes: no extra requests: passed');

  // 4. Fewer times on a card, then a note above the cards: the cards are the same elements, so a screen reader keeps its place.
  await page.evaluate(() => {
    window.__card = document.querySelector('#home .hc');
    window.__card.focus();
  });
  const chips = await page.locator('#home .hc').first().locator('.he').count();
  assert.ok(chips > 0);
  await set({ removeAll: await page.evaluate(() => window.__card.dataset.loc) });
  await page.waitForFunction(() => !document.querySelector('#home .hc').querySelector('.he'), null, { timeout: 40000 });
  const place = () => page.evaluate(() => [window.__card.isConnected, document.activeElement === window.__card]);
  assert.deepEqual(await place(), [true, true], 'the card was replaced when its times changed');
  await set({ removeAll: null });
  console.log('4. a refresh keeps each card in the page: passed');

  // 5. A finger that scrolled the cards and rests there: a failed poll's note waits until it lifts.
  const at = await page.evaluate(() => {
    const b = document.querySelector('#home .hc').getBoundingClientRect();
    return { x: b.left + b.width * 0.7, y: b.top + b.height / 2 };
  });
  const cdp = await context.newCDPSession(page);
  const touch = (type, x) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: at.y, id: 1 }] });
  await touch('touchStart', at.x);
  for (let i = 1; i <= 8; i++) {
    await touch('touchMove', at.x - i * 12);
    await page.waitForTimeout(16);
  }
  await page.waitForFunction(() => document.querySelector('#home .hc-track').scrollLeft > 0, null, { timeout: 3000 });
  await set({ failAll: true });
  const failed = await page.evaluate(() => window.__workerControl.errors.length);
  await page.waitForFunction(k => window.__workerControl.errors.length > k, failed, { timeout: 40000 });
  await page.waitForTimeout(1200); // past the hold after a scroll
  assert.doesNotMatch(await page.locator('#home-glance').textContent(), OLD, 'the sheet was repainted under the finger');
  await touch('touchEnd');
  await noted('#home-glance', true, 3000);
  assert.equal((await place())[0], true, 'the card was replaced when the note came');
  console.log('5. a finger resting after a scroll holds the sheet; it repaints once the finger lifts: passed');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
