// #52 Back journey (restored from issue43-route-mode): Stop A → Route R (an arrival card) → Stop B (a route row)
// → Back → Route R → Back → Stop A → Back → map. Each Back reverses exactly one destination and restores it as it was left:
// route direction, selected row, row focus and list scroll; Stop A's boarding side, full detent, card scroll, camera and card focus.
// Back is taken three ways: system/browser Back (history.back), the visible ‹ chips and Escape. Asserts through window.__tpbus
// state and the DOM only.
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/stop-route-back.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import {
  STOP_BUSY,
  frame,
  hittable,
  launch,
  near,
  open,
  openStop,
  sameCamera,
  stack,
  waitCards,
  waitFocusKey,
  waitSettled,
  offHostRequests,
} from './stop-journey-lib.mjs';

const browser = await launch();
const errors = [];
try {
  const { context, page } = await open(browser, errors, { width: 390, height: 530 }); // short enough that the busy stop overflows at full
  try {
    // A busy stop with several boarding sides, so its side tabs stay and its card list overflows even at full: the saved card scroll is
    // a real, nonzero offset. (A one-side stop has no tab bar, and its cards fit at full.)
    const placeA = await openStop(page, STOP_BUSY);
    await waitCards(page, 8);
    await waitSettled(page, 0);
    assert.equal(await page.locator('#stopback').isHidden(), true, 'a stop opened from the map has no ‹ (✕ is its exit)');
    // Stop A at full with a nonzero card scroll and a focused card: all three must come back.
    await page.evaluate(() => window.__tpbus.ctl.settle(-1));
    await waitSettled(page, -1);
    await page.evaluate(() => {
      const c = document.getElementById('cards');
      c.scrollTop = Math.min(60, Math.max(0, c.scrollHeight - c.clientHeight));
    });
    // Focus a card fully inside the scrolled list (focusing a half-hidden one would rightly scroll it into view).
    const card = await page.evaluate(() => {
      const box = document.getElementById('cards').getBoundingClientRect();
      const el = [...document.querySelectorAll('#card-content .bus:not(.ph)')].find(c => {
        const r = c.getBoundingClientRect();
        return r.top >= box.top && r.bottom <= box.bottom;
      });
      el.focus({ preventScroll: true });
      return { key: el.dataset.focusKey, route: el.dataset.routeId, dir: Number(el.dataset.direction) };
    });
    const cardKey = card.key,
      cardRoute = card.route,
      cardDir = card.dir;
    const stopA = await page.evaluate(() => {
      const t = window.__tpbus;
      return { locationId: t.selLoc, cardsScrollTop: document.getElementById('cards').scrollTop, fullPx: t.ctl.fullPx };
    });
    assert.ok(stopA.cardsScrollTop > 0, `Stop A's cards must overflow at full for the scroll check: ${stopA.cardsScrollTop}`);
    // Programmatic activation keeps Playwright from scrolling the card into view (the saved scroll is under test).
    await page.evaluate(k => document.querySelector(`#card-content .bus:not(.ph)[data-focus-key="${CSS.escape(k)}"]`).click(), cardKey);
    await page.locator('#route-sheet').waitFor({ state: 'visible' });
    await page.waitForFunction(() => window.__tpbus.screen === 'route');
    const entered = await frame(page);
    assert.deepEqual([entered.kind, entered.routeId, entered.direction], ['route', cardRoute, cardDir], 'the card opened its route');
    assert.equal(entered.origin.kind, 'stop');
    assert.equal(entered.contextLocationId, stopA.locationId, 'the route knows which side opened it');
    assert.ok(near(entered.origin.cardsScrollTop, stopA.cardsScrollTop, 2), 'route entry captured the card scroll');
    assert.deepEqual(await stack(page), ['map', 'stop'], 'Stop A is suspended under the route');
    assert.ok(await page.evaluate(() => window.__tpbus.routeOverlayInput()), 'route mode asks for its overlay');
    const stopAFrame = await page.evaluate(() => window.__tpbus.navigation.stack.at(-1));
    assert.equal(stopAFrame.detent, 'full', 'Stop A was suspended at full');
    assert.equal(stopAFrame.focusKey, cardKey, 'Stop A remembers the card that opened the route');
    // The route's ‹ names Stop A and is a real, uncovered 44 px target.
    assert.match(await page.locator('#routeback').getAttribute('aria-label'), new RegExp(STOP_BUSY));
    await page.locator('#routeback').waitFor({ state: 'visible' });
    await page.waitForFunction(() => !window.__tpbus.ctl.isSettling() && !window.__tpbus.ctl.isCameraMoving(), null, { timeout: 10000 });
    // Read the box in the page: the route sheet re-renders as its arrivals land, which can replace the ‹ between two Playwright calls.
    const rb = await page.evaluate(() => document.getElementById('routeback').getBoundingClientRect().toJSON());
    assert.ok(rb.width >= 44 && rb.height >= 44, `route ‹ is ${rb.width}×${rb.height}`);
    assert.equal(await hittable(page, '#routeback'), true, 'route ‹ is covered');

    // Route at mid with a scrolled list; then a row selects and expands, and its open action goes to Stop B.
    await page.evaluate(() => window.__tpbus.ctl.settle(0));
    await waitSettled(page, 0);
    await page.waitForFunction(() => {
      const l = document.querySelector('#route-sheet .rd-stops');
      return l && l.scrollHeight > l.clientHeight + 40;
    });
    const stopB = await page.evaluate(loc => {
      const rows = [...document.querySelectorAll('#route-sheet .rd-stop:not([disabled])')];
      const row = rows.find(r => r.dataset.locationId && r.dataset.locationId !== loc);
      return { occurrence: row.dataset.occurrence, focusKey: row.dataset.focusKey, locationId: row.dataset.locationId };
    }, stopA.locationId);
    await page.evaluate(occ => document.querySelector(`#route-sheet .rd-stop[data-occurrence="${occ}"]`).click(), stopB.occurrence);
    await page.waitForFunction(o => window.__tpbus.navigation.current.selectedOccurrence === Number(o), stopB.occurrence);
    const open = page
      .locator(`#route-sheet .rd-stop[data-occurrence="${stopB.occurrence}"]`)
      .locator('xpath=ancestor::li[1]')
      .locator('.rd-open');
    await open.waitFor({ state: 'visible' });
    const routeBefore = await page.evaluate(() => ({
      frame: window.__tpbus.navigation.current,
      listScrollTop: document.querySelector('#route-sheet .rd-stops').scrollTop,
    }));
    await page.evaluate(() => document.querySelector('#route-sheet .rd-li.sel .rd-open, #route-sheet .rd-expand .rd-open').click());
    // Stop B never shows Stop A's arrivals while its own first poll is pending (a synchronous result from the shared feed is Stop B's own).
    const atClick = await page.evaluate(() => {
      const t = window.__tpbus;
      const mine = new Set(t.place?.locations.map(l => l.id) ?? []);
      return {
        foreign: (t.result?.arrivals ?? []).filter(a => !mine.has(a.locationId)).map(a => a.locationId),
        refresh: t.stopState.refresh,
        result: !!t.result,
        placeLocs: [...mine],
      };
    });
    assert.ok(atClick.placeLocs.includes(stopB.locationId), 'the open action switched to Stop B synchronously');
    assert.deepEqual(atClick.foreign, [], 'Stop B shows arrivals of another stop');
    assert.ok(atClick.result || !atClick.refresh || atClick.refresh.phase === 'loading', 'Stop B with no result yet is loading');
    await page.waitForFunction(id => window.__tpbus.screen === 'stop' && window.__tpbus.selLoc === id, stopB.locationId);
    assert.deepEqual(await stack(page), ['map', 'stop', 'route']);
    assert.equal(await page.evaluate(() => window.__tpbus.routeOverlayInput()), null, 'stop view clears the route overlay');
    assert.equal(await page.locator('#stopback').isVisible(), true, 'Stop B reached from a route shows ‹');
    assert.match(await page.locator('#stopback').getAttribute('aria-label'), /^返回 /);
    assert.equal(await hittable(page, '#stopback'), true, 'stop ‹ is covered');

    // 1st Back: the system/browser Back is the same transition as ‹/Escape, and restores the route as it was left.
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => window.__tpbus.screen === 'route', null, { timeout: 10000 });
    await waitFocusKey(page, stopB.focusKey);
    const routeAfter = await page.evaluate(() => ({
      frame: window.__tpbus.navigation.current,
      listScrollTop: document.querySelector('#route-sheet .rd-stops').scrollTop,
    }));
    assert.deepEqual(
      [routeAfter.frame.routeId, routeAfter.frame.direction, routeAfter.frame.selectedOccurrence],
      [routeBefore.frame.routeId, routeBefore.frame.direction, Number(stopB.occurrence)],
      'Back restored the same route, direction and selected row',
    );
    assert.equal(routeAfter.frame.detent, routeBefore.frame.detent, 'route detent restored');
    assert.ok(sameCamera(routeAfter.frame.camera, routeBefore.frame.camera), 'route camera restored');
    assert.ok(
      near(routeAfter.listScrollTop, routeBefore.listScrollTop, 2),
      `route list scroll ${routeAfter.listScrollTop}/${routeBefore.listScrollTop}`,
    );
    assert.ok(await page.evaluate(() => window.__tpbus.routeOverlayInput()), 'the route overlay is asked for again');
    assert.deepEqual(await stack(page), ['map', 'stop']);

    // 2nd Back: the visible ‹ (not the hook) returns to Stop A as it was left.
    await page.locator('#routeback').click();
    await page.waitForFunction(id => window.__tpbus.screen === 'stop' && window.__tpbus.place?.id === id, placeA);
    await waitCards(page);
    await waitFocusKey(page, cardKey);
    await waitSettled(page, -1);
    // The stop opens on times it already has; the scroll is whole again once its first poll answers.
    await page.waitForFunction(() => window.__tpbus.stopState.refresh?.phase !== 'loading');
    const restored = await page.evaluate(() => ({
      locationId: window.__tpbus.selLoc,
      frame: window.__tpbus.navigation.current,
      fullPx: window.__tpbus.ctl.fullPx,
      cardsScrollTop: document.getElementById('cards').scrollTop,
      label: document.getElementById('sheet').getAttribute('aria-label'),
    }));
    assert.equal(restored.locationId, stopA.locationId, 'same boarding side');
    assert.equal(restored.frame.detent, 'full', 'full detent');
    assert.equal(restored.fullPx, stopA.fullPx, 'stop full height (not the route’s)');
    assert.ok(sameCamera(restored.frame.camera, stopAFrame.camera), 'Stop A camera');
    assert.ok(near(restored.cardsScrollTop, stopA.cardsScrollTop, 2), `card scroll ${restored.cardsScrollTop}/${stopA.cardsScrollTop}`);
    assert.equal(restored.label, '站位到站資訊', 'the restored sheet is labelled as a stop, not a route');
    assert.equal(await page.locator('#stopback').isHidden(), true, 'Stop A (from the map) has no ‹ again');
    assert.equal(await page.locator('#route-sheet').isHidden(), true);

    // 3rd Back: Escape from the stop sheet is Back to the map, and the history is empty.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__tpbus.screen === 'map' && document.getElementById('sheet').hidden, null, { timeout: 5000 });
    assert.deepEqual(await stack(page), []);
    assert.equal(await page.evaluate(() => window.__tpbus.place), null);
    // Focus must not fall to <body> with the hidden sheet.
    assert.equal(await page.evaluate(() => document.activeElement === document.body), false, 'focus fell to <body>');
  } finally {
    await context.close();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(offHostRequests, [], 'a fixture flow requested a live data host');
  console.log('Stop → Route → Stop → Back → Back → Back: passed');
} finally {
  await browser.close();
}
