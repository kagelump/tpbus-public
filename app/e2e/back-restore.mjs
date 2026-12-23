// #52 Back restores what was left (restored from issue43-route-mode): the camera, the detent, the scroll and the
// focus of the destination Back returns to. Stop at mid: card scroll survives a route round trip (restored only once arrivals render,
// not clamped to 0), the mid detent and stop camera come back, and focus lands on the selected side when no card opened the route.
// Route left at peek: Back lands at peek and the list scroll comes back when the sheet is raised (restore at expand), with focus
// inside the sheet. Asserts through window.__tpbus state and the DOM only.
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/back-restore.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import {
  ROUTE,
  STOP_BUSY,
  frame,
  launch,
  near,
  open,
  openStop,
  sameCamera,
  stack,
  waitCards,
  waitSettled,
  offHostRequests,
} from './stop-journey-lib.mjs';

const browser = await launch();
const errors = [];

async function stopMidScrollRoundTrip() {
  const { context, page } = await open(browser, errors);
  try {
    // A busy stop overflows at mid, so its card list has a real scroll to lose.
    await openStop(page, '市民敦化路口');
    await waitCards(page, 8);
    await waitSettled(page, 0);
    const before = await page.evaluate(() => {
      const cards = document.getElementById('cards');
      cards.scrollTop = 70;
      return {
        scroll: cards.scrollTop,
        max: cards.scrollHeight - cards.clientHeight,
        frame: window.__tpbus.navigation.current,
        loc: window.__tpbus.selLoc,
      };
    });
    assert.ok(before.max > 40, `the fixture stop must overflow at mid: ${JSON.stringify(before.max)}`);
    assert.ok(before.scroll > 0);
    // A programmatic click keeps Playwright from scrolling the card into view.
    const cardKey = await page.evaluate(() => {
      // A card fully inside the scrolled list (focusing a half-hidden one would rightly scroll it into view).
      const box = document.getElementById('cards').getBoundingClientRect();
      const card = [...document.querySelectorAll('#card-content .bus:not(.ph)')].find(c => {
        const r = c.getBoundingClientRect();
        return r.top >= box.top && r.bottom <= box.bottom;
      });
      card.focus({ preventScroll: true });
      card.click();
      return card.dataset.focusKey;
    });
    await page.waitForFunction(() => window.__tpbus.screen === 'route');
    const saved = await page.evaluate(() => window.__tpbus.navigation.stack.at(-1));
    assert.equal(saved.kind, 'stop');
    assert.ok(
      near(saved.cardsScrollTop, before.scroll, 2),
      `route entry did not capture the card scroll: ${saved.cardsScrollTop}/${before.scroll}`,
    );
    assert.equal(saved.detent, 'half');
    assert.equal(saved.focusKey, cardKey, 'the stop remembers the card that opened the route');
    await page.evaluate(() => window.__tpbus.back());
    await page.waitForFunction(() => window.__tpbus.screen === 'stop');
    await page.waitForFunction(
      top =>
        document.querySelectorAll('#card-content .bus:not(.ph)').length > 0 &&
        Math.abs(document.getElementById('cards').scrollTop - top) <= 2,
      before.scroll,
      { timeout: 15000 },
    );
    await waitSettled(page, 0);
    const after = await page.evaluate(() => ({
      scroll: document.getElementById('cards').scrollTop,
      frame: window.__tpbus.navigation.current,
      loc: window.__tpbus.selLoc,
    }));
    assert.ok(after.scroll > 0, 'the card scroll was clamped to 0');
    assert.equal(after.loc, before.loc);
    assert.equal(after.frame.detent, 'half', 'mid detent restored');
    assert.ok(sameCamera(after.frame.camera, before.frame.camera), 'stop camera restored');
    // The route came from a card, so focus returns to that card (by its logical key).
    await page.waitForFunction(k => document.activeElement?.getAttribute('data-focus-key') === k, saved.focusKey, { timeout: 15000 });
  } finally {
    await context.close();
  }
}

/**
 * Back opens the stop on times it already has, and the side tabs can be shorter with those than with the first poll's answer: the cards
 * then have more room, and the saved scroll is cut short. It comes back with the answer, but not over a scroll of the person's own.
 */
async function scrollCutShortByHandedOnTimes(scrollsMeanwhile) {
  const { context, page } = await open(browser, errors);
  try {
    await openStop(page, STOP_BUSY); // several sides, so it has tabs
    await waitCards(page, 8);
    await waitSettled(page, 0);
    const saved = await page.evaluate(() => {
      const cards = document.getElementById('cards');
      cards.scrollTop = cards.scrollHeight;
      return cards.scrollTop;
    });
    assert.ok(saved > 40, `the fixture stop must overflow at mid: ${saved}`);
    await page.evaluate(() => document.querySelector('#card-content .bus:not(.ph)').click());
    await page.waitForFunction(() => window.__tpbus.screen === 'route');
    // More room for the cards while the stop's poll runs, and that poll held until released: so much that they do not scroll at all (a
    // partial cut also came back without the app's help here), or, for the person's own scroll, only 30 px.
    const room = scrollsMeanwhile ? 30 : 160;
    await page.addStyleTag({ content: `#sheet:has(#stoprefresh[aria-busy="true"]) #tabs { margin-top: -${room}px; }` });
    let release;
    const held = new Promise(r => (release = r));
    let asked = false;
    await context.route('**/fixtures/GetEstimateTime.json', async r => {
      asked = true;
      await held;
      await r.continue();
    });
    await page.waitForTimeout(13_000); // past the feed's 12 s reuse window (data/eta-gate), so Back's poll waits for a download
    await page.evaluate(() => window.__tpbus.back());
    await page.waitForFunction(() => window.__tpbus.screen === 'stop');
    await waitCards(page, 8);
    await waitSettled(page, 0);
    const scroll = () => page.evaluate(() => document.getElementById('cards').scrollTop);
    assert.ok(asked, "the stop's first poll is the one held");
    assert.equal(await page.evaluate(() => window.__tpbus.stopState.refresh?.phase), 'loading');
    if (scrollsMeanwhile) {
      assert.ok((await scroll()) <= saved - 20, `not cut short while the poll runs: ${await scroll()}/${saved}`);
      await page.evaluate(() => (document.getElementById('cards').scrollTop = 5));
    } else assert.equal(await scroll(), 0, 'cut to the top while the poll runs');
    release();
    await page.waitForFunction(() => window.__tpbus.stopState.refresh?.phase !== 'loading');
    // As far as the cards scroll with this answer's tabs, which can be a few pixels off the first visit's.
    const max = await page.evaluate(() => (c => c.scrollHeight - c.clientHeight)(document.getElementById('cards')));
    assert.ok(max > saved - 10, `the answer brings the tabs back: ${max}/${saved}`);
    const want = scrollsMeanwhile ? 5 : Math.min(saved, max);
    assert.ok(near(await scroll(), want, 2), `card scroll after the poll: ${await scroll()}/${want}`);
  } finally {
    await context.close();
  }
}

/**
 * A quick Back: closing a scrolled stop makes the browser send its cards a scroll event, and the stop Back opens can have its first answer
 * within the time a touch holds the order (features/stop/tiles HOLD_MS). Nobody touched the cards, so they come back in the order they
 * had, not first in route number order, which moved the saved card and lost the scroll.
 */
async function quickBackKeepsTheOrder() {
  const { context, page } = await open(browser, errors, { width: 390, height: 530 });
  try {
    await openStop(page, STOP_BUSY);
    await waitCards(page, 8);
    await page.evaluate(() => window.__tpbus.ctl.settle(-1));
    await waitSettled(page, -1);
    await page.waitForTimeout(400); // past any hold of the first order
    const before = await page.evaluate(() => {
      const cards = document.getElementById('cards');
      cards.scrollTop = cards.scrollHeight;
      const box = cards.getBoundingClientRect();
      const buses = [...document.querySelectorAll('#card-content .bus:not(.ph)')];
      const card = buses.find(b => b.getBoundingClientRect().top >= box.top);
      const { left, top, width } = card.getBoundingClientRect();
      return { scroll: cards.scrollTop, order: buses.map(b => b.dataset.focusKey), x: left + width / 2, y: top + 20 };
    });
    assert.ok(before.scroll > 0, 'the busy stop must overflow at full');
    // A real press, not click(): the touch on the way out must hold nothing either.
    await page.mouse.click(before.x, before.y);
    await page.waitForFunction(() => window.__tpbus.screen === 'route');
    // Every order the cards are painted in from here on, not only the last.
    await page.evaluate(() => {
      window.__orders = [];
      new MutationObserver(() => {
        const keys = [...document.querySelectorAll('#card-content .bus:not(.ph)')].map(b => b.dataset.focusKey);
        if (keys.length) window.__orders.push(keys.join());
      }).observe(document.getElementById('card-content'), { childList: true, subtree: true });
      window.__tpbus.back();
      document.getElementById('cards').dispatchEvent(new Event('scroll')); // the browser's own, as late as it can come
    });
    await page.waitForFunction(() => window.__tpbus.screen === 'stop');
    await waitCards(page, 8);
    await waitSettled(page, -1);
    await page.waitForTimeout(500); // a held sort would have painted by now
    const after = await page.evaluate(() => ({
      scroll: document.getElementById('cards').scrollTop,
      orders: [...new Set(window.__orders)],
    }));
    assert.deepEqual(after.orders, [before.order.join()], 'the cards came back in another order');
    assert.ok(near(after.scroll, before.scroll, 2), `card scroll after a quick Back: ${after.scroll}/${before.scroll}`);
  } finally {
    await context.close();
  }
}

async function backFocusWithoutCard() {
  const { context, page } = await open(browser, errors);
  try {
    await openStop(page);
    await waitSettled(page, 0);
    // A route opened without a card (a map/route hook) leaves no card key: Back focuses the selected side, not <body> or a gone ‹.
    await page.evaluate(r => window.__tpbus.openRouteDetail(r), ROUTE);
    await page.waitForFunction(() => window.__tpbus.screen === 'route');
    await page.locator('#routeback').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__tpbus.screen === 'stop');
    await page.waitForFunction(
      () => {
        const a = document.activeElement;
        return !!a?.closest('#tabs') && a.getAttribute('aria-pressed') === 'true';
      },
      null,
      { timeout: 10000 },
    );
  } finally {
    await context.close();
  }
}

async function routePeekRestoreAtExpand() {
  const { context, page } = await open(browser, errors);
  try {
    await openStop(page);
    await waitCards(page);
    await page.evaluate(() => document.querySelector('#card-content .bus:not(.ph)').click());
    await page.waitForFunction(() => window.__tpbus.screen === 'route');
    await page.evaluate(() => window.__tpbus.ctl.settle(0));
    await waitSettled(page, 0);
    await page.waitForFunction(() => {
      const l = document.querySelector('#route-sheet .rd-stops');
      return l && l.scrollHeight - l.clientHeight > 240;
    });
    await page.evaluate(() => {
      document.querySelector('#route-sheet .rd-stops').scrollTop = 200;
    });
    await page.waitForFunction(() => window.__tpbus.navigation.current.listScrollTop === 200);
    // Leave the route at peek (its list has no layout box there) for another stop, then come Back.
    await page.evaluate(() => window.__tpbus.ctl.settle(1));
    await waitSettled(page, 1);
    const left = await frame(page);
    assert.equal(left.detent, 'peek');
    assert.equal(left.listScrollTop, 200, 'peek keeps the frame’s list offset');
    await openStop(page, '捷運忠孝敦化站');
    assert.deepEqual(await stack(page), ['map', 'stop', 'route']);
    // What Back must restore is the route frame as it was suspended (a card-opened route follows its buses, so the camera can move
    // between reading it above and leaving).
    const suspended = await page.evaluate(() => window.__tpbus.navigation.stack.at(-1));
    await page.evaluate(() => window.__tpbus.back());
    await page.waitForFunction(() => window.__tpbus.screen === 'route');
    const restoredCamera = await page.evaluate(() => window.__tpbus.navigation.current.camera);
    await waitSettled(page, 1);
    const back = await page.evaluate(() => ({
      frame: window.__tpbus.navigation.current,
      pending: window.__tpbus.pendingRouteRestoreAtExpand,
      ticks: window.__tpbus.routeRestoreTicks,
    }));
    assert.equal(back.frame.detent, 'peek', 'Back lands at the detent the route was left at');
    assert.ok(sameCamera(restoredCamera, suspended.camera), 'route camera restored');
    assert.equal(back.pending, true, 'the list restore waits for the sheet to be raised');
    // Raising the sheet restores the list offset once, with focus inside the sheet.
    await page.evaluate(() => window.__tpbus.ctl.settle(0));
    await waitSettled(page, 0);
    await page.waitForFunction(() => !window.__tpbus.pendingRouteRestoreAtExpand, null, { timeout: 5000 });
    const raised = await page.evaluate(() => ({
      scroll: document.querySelector('#route-sheet .rd-stops').scrollTop,
      ticks: window.__tpbus.routeRestoreTicks,
      focusInSheet: !!document.activeElement?.closest('#sheet'),
    }));
    assert.ok(near(raised.scroll, 200, 2), `route list scroll after raising: ${raised.scroll}`);
    assert.ok(raised.ticks > back.ticks, 'restore at expand ran');
    assert.equal(raised.focusInSheet, true, 'focus is inside the raised sheet');
  } finally {
    await context.close();
  }
}

try {
  await stopMidScrollRoundTrip();
  console.log('stop at mid: card scroll, detent, camera and card focus survive a route round trip: passed');
  await scrollCutShortByHandedOnTimes(false);
  await scrollCutShortByHandedOnTimes(true);
  console.log('a scroll cut short by the times a stop opens on comes back with its first poll, not over a newer scroll: passed');
  await quickBackKeepsTheOrder();
  console.log('a quick Back to a scrolled stop keeps its cards in order and its scroll: passed');
  await backFocusWithoutCard();
  console.log('Back to a stop with no card key focuses the selected side: passed');
  await routePeekRestoreAtExpand();
  console.log('route left at peek: Back at peek, list scroll restored on raise: passed');
  assert.deepEqual(errors, []);
  assert.deepEqual(offHostRequests, [], 'a fixture flow requested a live data host');
} finally {
  await browser.close();
}
