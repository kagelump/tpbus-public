// A finger resting on a stop's cards holds their order for as long as it stays down, also after a drag (the browser then takes the
// touch for a scroll and sends pointercancel, though the finger is still there). Once it lifts, the waiting answer sorts the cards, even
// when the card first touched is gone by then (its touchend no longer reaches the document). Real touches (CDP), the fixture's own feed
// with its times turned round (worker-fixture). With no finger down, a poll's new times leave the cards in place too, and ↻'s sort them.
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/stop-cards-held.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import { baseUrl, launch, openStop, STOP_BUSY, stubLiveFeeds, waitCards, waitSettled } from './stop-journey-lib.mjs';
import { installWorkerFixture } from './worker-fixture.mjs';

const browser = await launch();
const errors = [];
const order = page => page.evaluate(() => [...document.querySelectorAll('#card-content .bus:not(.ph)')].map(b => b.dataset.focusKey));

/** A busy stop at full height, its cards sorted, and a finger resting on a card, after dragging them when `drag`. */
async function resting(context, drag) {
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(installWorkerFixture);
  await page.goto(baseUrl());
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60000 });
  await openStop(page, STOP_BUSY);
  await waitCards(page, 8);
  await page.evaluate(() => window.__tpbus.ctl.settle(-1));
  await waitSettled(page, -1);
  await page.waitForTimeout(400); // past any hold of the first order
  const at = await page.evaluate(() => {
    const cards = document.getElementById('cards');
    const box = cards.getBoundingClientRect();
    window.__cancelled = 0;
    addEventListener('pointercancel', () => window.__cancelled++, true);
    return { x: box.left + box.width / 4, y: box.bottom - 40, room: cards.scrollHeight - cards.clientHeight };
  });
  assert.ok(at.room > 30, `the busy stop must overflow at full: ${at.room}`);
  const cdp = await context.newCDPSession(page);
  const touch = (type, y) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: at.x, y, id: 1 }] });
  await touch('touchStart', at.y);
  // The card under the finger as it came down: every event of this touch goes to it.
  const target = await page.evaluate(({ x, y }) => {
    const c = document.elementFromPoint(x, y).closest('.bus');
    return {
      routeId: c.dataset.routeId,
      direction: Number(c.dataset.direction),
      locationId: c.dataset.locationId,
      key: c.dataset.focusKey,
    };
  }, at);
  for (let i = 1; drag && i <= 8; i++) {
    await touch('touchMove', at.y - i * 8);
    await page.waitForTimeout(16);
  }
  if (drag) await page.waitForFunction(() => window.__cancelled > 0 && document.getElementById('cards').scrollTop > 0);
  return { page, target, lift: () => touch('touchEnd') };
}
/** Ask for new times (the ↻ button's own handler, so nothing but the finger touches the page) and wait until they are painted in place. */
async function refresh(page, control) {
  await page.waitForFunction(() => document.getElementById('stoprefresh').getAttribute('aria-busy') !== 'true');
  const n = await page.evaluate(c => {
    Object.assign(window.__workerControl, c);
    document.getElementById('stoprefresh').click();
    return window.__workerControl.delivered;
  }, control);
  await page.waitForFunction(d => window.__workerControl.delivered > d, n, { timeout: 15000 });
}

// Short enough that the cards overflow in any font (the CI machine's is smaller than a phone's).
async function held({ drag = true, removeTouched = false }) {
  const context = await browser.newContext({ viewport: { width: 390, height: 470 }, hasTouch: true, isMobile: true, locale: 'zh-TW' });
  await stubLiveFeeds(context);
  try {
    const { page, target, lift } = await resting(context, drag);
    const { key, ...row } = target;
    const before = (await order(page)).filter(k => !removeTouched || k !== key);
    await refresh(page, { turnRound: true, ...(removeTouched ? { remove: row } : {}) });
    await page.waitForTimeout(1200); // four times the hold after a touch
    assert.deepEqual(await order(page), before, 'the cards moved under the finger');
    // Without a drag the lift is also a tap, which opens the card there now: only the lift is looked at here.
    if (!drag) await page.evaluate(() => addEventListener('click', e => e.isTrusted && e.stopPropagation(), true));
    await lift();
    await page.waitForFunction(
      was => [...document.querySelectorAll('#card-content .bus:not(.ph)')].map(b => b.dataset.focusKey).join() !== was,
      before.join(),
      { timeout: 3000 },
    );
  } finally {
    await context.close();
  }
}

/** Times that have been up for a while: a poll of the app's own changes them in place; the rider's ↻ sorts the cards. */
async function read() {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'zh-TW' });
  await stubLiveFeeds(context);
  try {
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    await page.addInitScript(installWorkerFixture);
    await page.goto(baseUrl());
    await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60000 });
    await openStop(page, STOP_BUSY);
    await waitCards(page, 8);
    await page.waitForTimeout(2500); // READ_MS and some
    const text = () => page.evaluate(() => document.getElementById('card-content').textContent);
    const before = await order(page),
      words = await text();
    // Back online: the app polls by itself. Every time is another, and the first card's bus has not departed.
    const n = await page.evaluate(() => {
      const { routeId, direction, locationId } = document.querySelector('#card-content .bus').dataset;
      Object.assign(window.__workerControl, { turnRound: true, untimed: { routeId, direction: Number(direction), locationId } });
      dispatchEvent(new Event('online'));
      return window.__workerControl.delivered;
    });
    await page.waitForFunction(d => window.__workerControl.delivered > d, n, { timeout: 45000 });
    await page.waitForSelector('#card-content .bus:first-child.status');
    await page.waitForTimeout(500);
    assert.notEqual(await text(), words, 'the new times were painted');
    assert.deepEqual(await order(page), before, 'a poll moved cards whose times could be read');
    await refresh(page, {});
    await page.waitForTimeout(500);
    assert.notDeepEqual(await order(page), before, '↻ sorts the cards');
  } finally {
    await context.close();
  }
}

try {
  await read();
  console.log("a poll's new times leave cards that could be read in place, ↻ sorts them: passed");
  await held({});
  console.log('a finger resting after a drag holds the cards; they sort once it lifts: passed');
  await held({ removeTouched: true });
  console.log('the same when the touched card is gone before the finger lifts: passed');
  await held({ drag: false, removeTouched: true });
  console.log('the same for a finger that never dragged: passed');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
