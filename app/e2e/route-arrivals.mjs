// CHROME=/usr/bin/google-chrome node e2e/route-arrivals.mjs http://127.0.0.1:5358/
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5358/');
url.searchParams.set('fixture', '');
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 390, height: 780 }, locale: 'en', reducedMotion: 'reduce' });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
const routeId = 'tpe:R11411'; // 299, 59 outbound and 61 inbound rows in the checked-in fixture
const sheet = page.locator('#route-sheet');
const eta = sheet.locator('.rd-eta:not(.status)'); // the rows with a time
const noData = sheet.locator('.rd-eta.status', { hasText: 'No data' });

try {
  await page.clock.install();
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60_000 });
  await page.evaluate(id => {
    const t = window.__tpbus;
    const arrivals = t.data.arrivals.bind(t.data);
    window.arrivalCalls = [];
    t.data.arrivals = (ids, scope) => {
      window.arrivalCalls.push({ ids, scope });
      return arrivals(ids, scope);
    };
    t.openRouteDetail(id, 0);
  }, routeId);
  await eta.first().waitFor();
  assert.equal(await eta.count(), 59);
  assert.equal(await sheet.locator('.rd-arrival-caption').textContent(), 'Simulated arrivals');
  const fixtureCalls = await page.evaluate(() => window.arrivalCalls);
  assert.equal(fixtureCalls.length, 1);
  assert.equal(new Set(fixtureCalls[0].ids).size, 59);
  assert.deepEqual(fixtureCalls[0].scope, { routeId, direction: 0 });
  console.log('#48 fixture populated all 59 arrivals with one request of 59 unique boarding locations');

  await page.evaluate(() => {
    const t = window.__tpbus;
    window.arrivalCalls = [];
    t.data.arrivals = (ids, scope) => new Promise(resolve => window.arrivalCalls.push({ ids, scope, resolve }));
    window.completePoll = (i, age, etaSeconds) => {
      const { scope, resolve } = window.arrivalCalls[i],
        now = Date.now();
      const stops = t.buildRouteDetail(scope.routeId).directions[scope.direction].stops;
      resolve({
        provider: 'test',
        simulated: true,
        sourceUpdatedAt: now - age,
        fetchedAt: now,
        arrivals: stops.slice(0, 2).map(({ locationId, stopId }) => ({
          ...scope,
          locationId,
          stopId,
          status: 'eta',
          etaSeconds,
          key: stopId,
          routeName: '299',
          destination: '',
          nextStop: null,
        })),
      });
    };
    t.switchRouteDirection(1);
    t.switchRouteDirection(0);
  });
  assert.equal(await eta.count(), 0); // no old direction mislabeled while the new request is pending
  const calls = () => page.evaluate(() => window.arrivalCalls.map(({ ids, scope }) => ({ count: ids.length, ...scope })));
  assert.deepEqual(await calls(), [
    { routeId, direction: 1, count: 61 },
    { routeId, direction: 0, count: 59 },
  ]);
  await page.evaluate(() => window.completePoll(1, 129_000, 600));
  await eta.first().waitFor();
  assert.deepEqual(await eta.allTextContents(), ['7 min', '7 min']);
  assert.equal(await noData.count(), 57); // every stop the answer left out says so
  assert.equal(await eta.first().evaluate(el => getComputedStyle(el).opacity), '0.6');
  await page.evaluate(() => window.completePoll(0, 0, 60));
  assert.deepEqual(await eta.allTextContents(), ['7 min', '7 min']); // late inbound response was ignored

  const before = await page.evaluate(() => {
    const info = document.querySelector('[data-route-info]');
    info.open = true;
    info.scrollIntoView({ block: 'start' });
    const summary = info.querySelector('summary');
    summary.focus({ preventScroll: true });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.fakeHidden });
    window.fakeHidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    return { top: document.querySelector('.rd-stops').scrollTop, focus: summary.dataset.focusKey };
  });
  assert.ok(before.top > 0);
  await page.waitForTimeout(300); // let the programmatic scroll event reach the list handler
  await page.clock.fastForward(400); // settle its scroll-idle window before judging repaints
  await page.clock.fastForward(300_000);
  assert.equal((await calls()).length, 2);
  await page.evaluate(() => {
    window.fakeHidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  // Old times never show again: every row holds a placeholder while new ones are on their way.
  await sheet.locator('.rd-eta-skeleton').first().waitFor();
  assert.equal(await sheet.locator('.rd-eta-skeleton').count(), 59);
  assert.equal(await eta.count(), 0);
  assert.equal(await noData.count(), 0);
  assert.equal((await calls()).length, 3); // the current direction resumes once
  const after = await page.evaluate(() => ({
    top: document.querySelector('.rd-stops').scrollTop,
    focus: document.activeElement.dataset.focusKey,
    open: document.querySelector('[data-route-info]').open,
  }));
  assert.equal(after.open, true);
  assert.equal(after.focus, before.focus);
  assert.ok(Math.abs(before.top - after.top) <= 1, JSON.stringify({ before, after }));

  // ---- PR 91 review P2: while the native list is scrolling, neither the 10 s age tick nor a successful
  // poll may replace the scroll DOM (momentum/position loss). The repaint must land on scroll idle.
  await page.waitForTimeout(300); // settle any stray scroll event before trusting the idle window
  await page.clock.fastForward(400);
  await page.evaluate(() => window.completePoll(2, 0, 600));
  await eta.first().waitFor();
  assert.deepEqual(await eta.allTextContents(), ['10 min', '10 min']);
  const startFlick = () =>
    page.evaluate(() => {
      const list = document.querySelector('.rd-stops');
      list.scrollTop = 120;
      window.__flick = { list, row: list.querySelector('.rd-li'), top: 120, pending: window.arrivalCalls.length - 1, resolved: false };
    });
  const flickState = () =>
    page.evaluate(() => {
      const live = document.querySelector('.rd-stops');
      return {
        connected: window.__flick.list.isConnected && window.__flick.row.isConnected,
        top: live.scrollTop,
        eta: [...live.querySelectorAll('.rd-eta:not(.status)')].map(el => el.textContent),
      };
    });
  const afterScrollIdle = async want => {
    await page.clock.fastForward(500);
    // The browser can deliver the last native scroll event after the fake clock jumps.
    // Wait for the deferred repaint from the actual end of scrolling before reading the list.
    await page.waitForFunction(
      want => [...document.querySelectorAll('.rd-stops .rd-eta:not(.status)')].map(el => el.textContent).join('|') === want.join('|'),
      want,
      { timeout: 5000 },
    );
    return flickState();
  };
  // Each step moves the list and dispatches its own scroll/wheel/touch events, then advances the fake
  // clock by less than the app's scroll-idle window (350 ms): the list reads as "still scrolling"
  // across every display tick inside the loop.
  const flick = async (steps, resolveAt = -1) => {
    for (let i = 0; i < steps; i++) {
      await page.evaluate(
        ({ i, resolve }) => {
          const f = window.__flick,
            list = f.list;
          list.scrollTop = f.top + i * 3;
          for (const type of ['scroll', 'wheel', 'touchstart']) list.dispatchEvent(new Event(type));
          if (resolve && !f.resolved) {
            f.resolved = true;
            window.completePoll(f.pending, 0, 1259);
          } // poll result lands mid-flick
        },
        { i, resolve: resolveAt === i },
      );
      await page.clock.fastForward(250);
    }
  };
  // (i) age tick: 11 s of scrolling guarantees a display tick crosses the flick, yet the list element,
  // its rows, its scrollTop and the rendered text all stay put.
  await startFlick();
  await flick(44);
  const midTick = await flickState();
  assert.equal(midTick.connected, true, JSON.stringify(midTick));
  assert.equal(midTick.top, 249, JSON.stringify(midTick));
  assert.deepEqual(midTick.eta, ['10 min', '10 min']); // 11 s of aging never reached the moving list
  const aged = await afterScrollIdle(['9 min', '9 min']); // only now is the sheet repainted
  assert.equal(aged.connected, true, JSON.stringify(aged)); // the same rows, their times patched in place (ui/patch-html)
  assert.deepEqual(aged.eta, ['9 min', '9 min']);
  assert.equal(aged.top, 249, JSON.stringify(aged)); // scroll offset carried over

  // (ii) successful network refresh: the pending poll resolves mid-flick and still must not rebuild.
  await page.evaluate(() => {
    window.__tpbus.refreshRoutePoll();
  });
  await startFlick();
  await flick(44, 22);
  const midPoll = await flickState();
  assert.equal(midPoll.connected, true, JSON.stringify(midPoll));
  assert.equal(midPoll.top, 249, JSON.stringify(midPoll));
  assert.deepEqual(midPoll.eta, ['9 min', '9 min']); // the fresh poll waits for scroll idle
  const updated = await afterScrollIdle(['20 min', '20 min']);
  assert.equal(updated.connected, true, JSON.stringify(updated));
  assert.deepEqual(updated.eta, ['20 min', '20 min']); // and is applied once scrolling stops
  assert.equal(updated.top, 249, JSON.stringify(updated));

  await page.evaluate(() => {
    window.__tpbus.refreshRoutePoll();
  }); // one request still in flight when the route closes
  const pendingIdx = (await calls()).length - 1;
  await page.evaluate(() => window.__tpbus.closeRouteToMap());
  await page.evaluate(i => window.completePoll(i, 0, 60), pendingIdx);
  await page.clock.fastForward(300_000);
  assert.equal((await calls()).length, pendingIdx + 1);
  assert.equal(await page.evaluate(() => window.__tpbus.screen), 'map');
  assert.equal(await sheet.isVisible(), false);
  assert.deepEqual(errors, []);
  console.log(
    '#48 direction switches discard late responses; background and close stop polling; the repaint after an unlock preserves focus, disclosure and scroll',
  );
  console.log('#48 an active list scroll defers the age tick and poll repaints to scroll idle; DOM and scroll stay put meanwhile');
} finally {
  await browser.close();
}
