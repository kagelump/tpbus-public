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
  await backFocusWithoutCard();
  console.log('Back to a stop with no card key focuses the selected side: passed');
  await routePeekRestoreAtExpand();
  console.log('route left at peek: Back at peek, list scroll restored on raise: passed');
  assert.deepEqual(errors, []);
  assert.deepEqual(offHostRequests, [], 'a fixture flow requested a live data host');
} finally {
  await browser.close();
}
