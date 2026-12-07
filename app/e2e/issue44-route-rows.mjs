// #136 route rows (restored from the removed issue44-route-sheet-ui and issue5-flow against the current sheet; the UX advisor's decision
// of 2026-12-07 is in docs/architecture/migration-plan.md, row 2.5). The route is entered by a real tap on an arrival card, so the
// staged card entry runs: the route opens on the card's direction with the card's exact stop as your stop, selected. A row tap selects
// and expands it inline, a second tap collapses it, one row is expanded at a time, and none of it adds history. A row whose stop is on
// the map selects without moving the map; one off the map brings its stop into view. A focused row survives full → half (scrolled back
// into the list); lowered to peek, focus moves to a visible control and comes back to the row when the sheet is raised. A fresh entry
// parked at peek waits for the raise to reveal its row (no per-frame retry); a re-render at peek keeps the list offset for the raise;
// closing clears what was pending; closing and reopening the same route starts fresh. Asserts through window.__tpbus (diagnostics, the
// frame, the route-list bookkeeping counters) and the DOM; the map only through __tpbus.diagnostics.view().
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/issue44-route-rows.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import { launch, open, openStop, waitCards } from './stop-journey-lib.mjs';
import {
  LIST,
  openRoute,
  routeFrame,
  row,
  rowInList,
  settleRoute,
  waitRouteSettled,
  nextPaint,
  scrollList,
  touchDrag,
  ROUTE,
} from './route-sheet-lib.mjs';

const browser = await launch();
const errors = [];
const CONTEXT = 10;

const camera = page => page.evaluate(() => window.__tpbus.diagnostics.view().camera());
const sameCamera = (a, b) =>
  [...a.center, a.zoom, a.pitch, a.bearing].every((v, i) => Math.abs(v - [...b.center, b.zoom, b.pitch, b.bearing][i]) < 1e-7);
const stackKinds = page => page.evaluate(() => window.__tpbus.diagnostics.nav().stack.map(f => f.kind));
const activeKey = page => page.evaluate(() => document.activeElement?.getAttribute('data-focus-key') ?? document.activeElement?.id ?? null);
const waitRowInside = (page, occurrence) =>
  page.waitForFunction(
    o => {
      const list = document.querySelector('#route-sheet .rd-stops');
      const el = list?.querySelector(`.rd-stop[data-occurrence="${o}"]`);
      if (!list || !el || list.clientHeight <= 0) return false;
      const a = list.getBoundingClientRect(),
        b = el.getBoundingClientRect();
      return b.height > 0 && b.top >= a.top - 1 && b.bottom <= a.bottom + 1;
    },
    occurrence,
    { timeout: 5000 },
  );
/** A DOM click: Playwright's own click would scroll the list to the row first. */
const tapRow = (page, occurrence) => page.locator(row(occurrence)).evaluate(el => el.click());

async function cardEntryAndRows() {
  const { context, page } = await open(browser, errors);
  try {
    await openStop(page);
    await waitCards(page, 1);
    const card = page.locator('#card-content button.bus[data-route-id]').first();
    const want = {
      routeId: await card.getAttribute('data-route-id'),
      direction: Number(await card.getAttribute('data-direction')),
      stopId: await card.getAttribute('data-stop-id'),
    };
    await card.click();
    await page.waitForFunction(
      () => window.__tpbus.diagnostics.mounted() === 'route' && document.querySelector('#route-sheet .rd-stop'),
      null,
      {
        timeout: 15000,
      },
    );
    await waitRouteSettled(page, 'half');
    // The staged entry has finished once the route's own arrivals are painted (it holds the repaint until then).
    await page.waitForFunction(() => document.querySelector('#route-sheet .rd-stop .rd-eta'), null, { timeout: 15000 });
    let f = await routeFrame(page);
    assert.deepEqual([f.routeId, f.direction, f.contextStopId], [want.routeId, want.direction, want.stopId], 'the route is not the card’s');
    assert.notEqual(f.selectedOccurrence, null, 'the card’s stop is not selected');
    assert.equal(f.selectedStopId, want.stopId);
    assert.deepEqual(await stackKinds(page), ['map', 'stop']);
    const ctxOcc = f.selectedOccurrence;
    await waitRowInside(page, ctxOcc);
    assert.equal(await page.locator(row(ctxOcc)).getAttribute('aria-current'), 'true');

    // Select a visible row: it expands inline; tapping it again collapses it and keeps the selection.
    const visible = await page.evaluate(ctx => {
      const list = document.querySelector('#route-sheet .rd-stops').getBoundingClientRect();
      return [...document.querySelectorAll('#route-sheet .rd-stop:not(.rd-loop-stop)')]
        .filter(el => Number(el.dataset.occurrence) !== ctx)
        .filter(el => {
          const b = el.getBoundingClientRect();
          return b.top >= list.top && b.bottom <= list.bottom;
        })
        .map(el => Number(el.dataset.occurrence));
    }, ctxOcc);
    assert.ok(visible.length >= 2, `fewer than two other rows in view: ${visible}`);
    const [a, b] = visible;
    await tapRow(page, a);
    await page.waitForFunction(o => {
      const f = window.__tpbus.diagnostics.nav().current;
      return f.selectedOccurrence === o && f.selectedExpanded === true;
    }, a);
    assert.equal(await page.locator('#route-sheet .rd-expand').count(), 1);
    assert.equal(await page.locator(row(a)).getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator(row(a)).getAttribute('aria-current'), 'true');
    assert.equal(await page.locator(row(ctxOcc)).getAttribute('aria-current'), null, 'two rows are current');
    assert.ok(await page.locator('#route-sheet .rd-li.sel .rd-tag.sel-tag').isVisible(), 'the selection is not said in text');
    assert.ok(await page.locator('#route-sheet .rd-expand .rd-open').isVisible(), 'the expanded row has no open action');
    assert.ok(await page.locator('#route-sheet .rd-expand .rd-home').isVisible(), 'the expanded row has no favourite toggle');
    await tapRow(page, a);
    await page.waitForFunction(() => window.__tpbus.diagnostics.nav().current.selectedExpanded === false);
    assert.equal(await page.locator('#route-sheet .rd-expand').count(), 0, 'a second tap did not collapse the row');
    assert.equal(await page.locator(row(a)).getAttribute('aria-current'), 'true', 'collapsing lost the selection');
    await tapRow(page, b);
    await page.waitForFunction(o => window.__tpbus.diagnostics.nav().current.selectedOccurrence === o, b);
    assert.equal(await page.locator('#route-sheet .rd-expand').count(), 1, 'more than one row expanded');
    assert.equal(await page.locator(row(a)).getAttribute('aria-expanded'), null);
    assert.deepEqual(await stackKinds(page), ['map', 'stop'], 'a row tap added history');
    // Peek pins the selection.
    await settleRoute(page, 'peek');
    assert.equal(Number(await page.locator('#route-sheet .rd-pin').getAttribute('data-occurrence')), b);
    assert.match(await page.locator('#route-sheet .rd-pin').innerText(), /已選取/);
    f = await routeFrame(page);
    assert.equal(f.selectedExpanded, true);
  } finally {
    await context.close();
  }
}

async function rowsAndTheMap() {
  const { context, page } = await open(browser, errors);
  try {
    await openRoute(page, { occurrence: CONTEXT });
    await waitRouteSettled(page, 'half');
    const onMap = await page.evaluate(() => {
      const view = window.__tpbus.diagnostics.view();
      const s = view.routeScene();
      const sheetTop = document.getElementById('sheet').getBoundingClientRect().top;
      const top = document.getElementById('searchbox')?.getBoundingClientRect().bottom ?? 80;
      const where = f => view.project(s.stopAt[f.loc]);
      const inside = f => {
        const p = where(f);
        return p.x > 60 && p.x < innerWidth - 60 && p.y > top + 60 && p.y < sheetTop - 60;
      };
      const outside = f => {
        const p = where(f);
        return p.x < 0 || p.x > innerWidth || p.y < 0 || p.y > sheetTop;
      };
      const own = s.stops.filter(f => f.ldir === undefined && f.ctx !== 1);
      return { in: own.find(inside)?.occ ?? null, out: own.find(outside) ?? null };
    });
    assert.notEqual(onMap.in, null, 'no route stop well inside the map at half');
    // A row whose stop is on the map: selected without moving the map.
    await page
      .locator(LIST)
      .evaluate((el, o) => el.querySelector(`.rd-stop[data-occurrence="${o}"]`).scrollIntoView({ block: 'center' }), onMap.in);
    const before = await camera(page);
    await tapRow(page, onMap.in);
    await page.waitForFunction(o => window.__tpbus.diagnostics.nav().current.selectedOccurrence === o, onMap.in);
    await nextPaint(page);
    await page.waitForFunction(() => !window.__tpbus.ctl.isCameraMoving());
    assert.ok(sameCamera(await camera(page), before), 'selecting a row whose stop is on the map moved the map');
    // A row whose stop is off the map: the map brings it into view.
    if (!onMap.out) {
      // Everything fits at half: zoom in on the context stop (as a pinch would) so some stops are off the map.
      await page.evaluate(() => {
        const view = window.__tpbus.diagnostics.view();
        const c = view.camera();
        view.jumpTo({ ...c, zoom: c.zoom + 2.5 }, { user: true });
      });
      await page.waitForFunction(() => !window.__tpbus.diagnostics.view().moving());
    }
    const out = await page.evaluate(() => {
      const view = window.__tpbus.diagnostics.view();
      const s = view.routeScene();
      const sheetTop = document.getElementById('sheet').getBoundingClientRect().top;
      const f = s.stops.find(f => {
        const p = view.project(s.stopAt[f.loc]);
        return f.ldir === undefined && (p.x < 0 || p.x > innerWidth || p.y < 0 || p.y > sheetTop);
      });
      return f ? { occ: f.occ, loc: f.loc } : null;
    });
    assert.ok(out, 'no route stop off the map to select');
    await page
      .locator(LIST)
      .evaluate((el, o) => el.querySelector(`.rd-stop[data-occurrence="${o}"]`).scrollIntoView({ block: 'center' }), out.occ);
    await tapRow(page, out.occ);
    await page.waitForFunction(o => window.__tpbus.diagnostics.nav().current.selectedOccurrence === o, out.occ);
    await page.waitForFunction(() => !window.__tpbus.ctl.isCameraMoving() && !window.__tpbus.diagnostics.view().moving(), null, {
      timeout: 5000,
    });
    const shown = await page.evaluate(loc => {
      const view = window.__tpbus.diagnostics.view();
      const p = view.project(view.routeScene().stopAt[loc]);
      return { x: p.x, y: p.y, w: innerWidth, sheetTop: document.getElementById('sheet').getBoundingClientRect().top };
    }, out.loc);
    assert.ok(
      shown.x > 0 && shown.x < shown.w && shown.y > 0 && shown.y < shown.sheetTop,
      `the selected stop is still off the map: ${JSON.stringify(shown)}`,
    );
    assert.equal((await routeFrame(page)).selectedCamera, true);
  } finally {
    await context.close();
  }
}

async function focusAcrossDetents() {
  const { context, page } = await open(browser, errors);
  try {
    await openRoute(page, { occurrence: CONTEXT });
    await waitRouteSettled(page, 'half');
    // At full, focus a row that half will not show where it is.
    await settleRoute(page, 'full');
    const low = await page.evaluate(() => {
      const list = document.querySelector('#route-sheet .rd-stops'),
        lr = list.getBoundingClientRect();
      const rows = [...list.querySelectorAll('.rd-stop:not(.rd-loop-stop)')].filter(el => {
        const b = el.getBoundingClientRect();
        return b.top >= lr.top && b.bottom <= lr.bottom;
      });
      const el = rows.at(-2);
      el.focus({ preventScroll: true });
      return { occ: Number(el.dataset.occurrence), key: el.dataset.focusKey };
    });
    assert.equal(await activeKey(page), low.key);
    await settleRoute(page, 'half');
    // Still focused, and scrolled back inside the shorter list.
    await waitRowInside(page, low.occ);
    assert.equal(await activeKey(page), low.key, 'full → half lost the focused row');
    // Lowered to peek (a real drag on the header), the row is hidden: focus moves to a visible control.
    const head = await page.evaluate(() => {
      const b = document.querySelector('#route-sheet .rd-titles').getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
    await touchDrag(page, head, 260);
    await waitRouteSettled(page, 'peek');
    const atPeek = await page.evaluate(() => {
      const el = document.activeElement;
      return { key: el?.getAttribute('data-focus-key') ?? el?.id, shown: !!el && el !== document.body && el.getClientRects().length > 0 };
    });
    assert.ok(atPeek.shown && atPeek.key !== low.key, `focus stayed on a hidden row at peek: ${JSON.stringify(atPeek)}`);
    // Raised again, focus comes back to the row.
    await settleRoute(page, 'half');
    await page.waitForFunction(k => document.activeElement?.getAttribute('data-focus-key') === k, low.key, { timeout: 5000 });
    await waitRowInside(page, low.occ);
  } finally {
    await context.close();
  }
}

async function pendingRevealAndRestore() {
  const { context, page } = await open(browser, errors);
  try {
    // A fresh entry parked at peek before its list has a size: the reveal waits for the raise, without a retry every frame.
    await page.evaluate(occ => {
      const t = window.__tpbus;
      const stop = t.buildRouteDetail('tpe:R11411').directions[0].stops[occ];
      t.openRouteDetail('tpe:R11411', 0, { contextLocationId: stop.locationId, contextStopId: stop.stopId });
      t.ctl.cancelMotion();
      t.ctl.setP(1); // park at peek before the half settle
    }, CONTEXT);
    await page.waitForFunction(() => window.__tpbus.ctl.p > 0.999 && window.__tpbus.pendingRouteEntryReveal === true, null, {
      timeout: 5000,
    });
    const parked = await page.evaluate(() => window.__tpbus.routeRevealTicks);
    await page.evaluate(
      () =>
        new Promise(resolve => {
          let n = 0;
          const tick = () => (++n >= 12 ? resolve() : requestAnimationFrame(tick));
          requestAnimationFrame(tick);
        }),
    );
    assert.ok((await page.evaluate(() => window.__tpbus.routeRevealTicks)) - parked <= 1, 'the parked reveal was retried every frame');
    assert.equal(await page.evaluate(() => window.__tpbus.pendingRouteEntryReveal), true, 'the parked reveal was lost');
    await settleRoute(page, 'half');
    await waitRowInside(page, CONTEXT);
    assert.equal(await page.evaluate(() => window.__tpbus.pendingRouteEntryReveal), false, 'the reveal was not consumed by the raise');

    // A re-render at peek (a language change) keeps the list offset, and the raise puts it back.
    const top = await scrollList(page, 200);
    await settleRoute(page, 'peek');
    await page.evaluate(() => window.__tpbus.diagnostics.actions.setLanguage('en'));
    await page.waitForFunction(() => /Stop sequence/.test(document.querySelector('#route-sheet .rd-stops-head')?.textContent ?? ''));
    assert.equal((await routeFrame(page)).listScrollTop, top, 'a re-render at peek lost the frame’s offset');
    await settleRoute(page, 'half');
    await page.waitForFunction(t => Math.abs(document.querySelector('#route-sheet .rd-stops').scrollTop - t) <= 1, top, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__tpbus.pendingRouteRestoreAtExpand), false);

    // Something pending at peek is dropped by Close.
    await page.evaluate(occ => {
      const t = window.__tpbus;
      t.diagnostics.actions.closeToMap();
      const stop = t.buildRouteDetail('tpe:R11411').directions[0].stops[occ];
      t.openRouteDetail('tpe:R11411', 0, { contextLocationId: stop.locationId, contextStopId: stop.stopId });
      t.ctl.cancelMotion();
      t.ctl.setP(1);
    }, CONTEXT);
    await page.waitForFunction(() => window.__tpbus.pendingRouteEntryReveal === true, null, { timeout: 5000 });
    await page.evaluate(() => window.__tpbus.diagnostics.actions.closeToMap());
    await page.waitForFunction(() => window.__tpbus.diagnostics.mounted() === 'map');
    assert.deepEqual(await page.evaluate(() => [window.__tpbus.pendingRouteEntryReveal, window.__tpbus.pendingRouteRestoreAtExpand]), [
      false,
      false,
    ]);
  } finally {
    await context.close();
  }
}

async function reopenIsFresh() {
  const { context, page } = await open(browser, errors);
  try {
    const ctx = await openRoute(page, { occurrence: CONTEXT });
    await waitRouteSettled(page, 'half');
    await page.locator(LIST).evaluate(el => (el.scrollTop = el.scrollHeight));
    await page.waitForFunction(() => window.__tpbus.diagnostics.nav().current.listScrollTop > 0);
    await page.evaluate(() => window.__tpbus.diagnostics.actions.closeToMap());
    await page.waitForFunction(() => window.__tpbus.diagnostics.mounted() === 'map');
    // With a context stop: its row is revealed, not the hidden sheet's old offset.
    await openRoute(page, { occurrence: CONTEXT });
    await waitRouteSettled(page, 'half');
    await waitRowInside(page, ctx.occurrence);
    const withCtx = await page.evaluate(() => ({
      dom: document.querySelector('#route-sheet .rd-stops').scrollTop,
      frame: window.__tpbus.diagnostics.nav().current.listScrollTop,
    }));
    assert.ok(Math.abs(withCtx.dom - withCtx.frame) <= 1, `reopened list and frame disagree: ${JSON.stringify(withCtx)}`);
    // Without one: the top of the list.
    await page.locator(LIST).evaluate(el => (el.scrollTop = el.scrollHeight));
    await page.evaluate(() => window.__tpbus.diagnostics.actions.closeToMap());
    await page.waitForFunction(() => window.__tpbus.diagnostics.mounted() === 'map');
    await openRoute(page, { routeId: ROUTE });
    await waitRouteSettled(page, 'half');
    await page.waitForFunction(() => document.querySelector('#route-sheet .rd-stops')?.scrollTop === 0, null, { timeout: 5000 });
    const f = await routeFrame(page);
    assert.deepEqual([f.listScrollTop, f.selectedOccurrence], [0, null]);
    assert.equal((await rowInList(page, 0)).inside, true);
  } finally {
    await context.close();
  }
}

try {
  await cardEntryAndRows();
  console.log('route rows: card entry keeps the card’s stop; select, expand, collapse, one expanded row, no history: passed');
  await rowsAndTheMap();
  console.log('route rows: a row moves the map only for a stop off the map: passed');
  await focusAcrossDetents();
  console.log('route rows: a focused row survives full → half, and peek → raise: passed');
  await pendingRevealAndRestore();
  console.log('route rows: a parked reveal waits for the raise; a peek re-render keeps the offset; Close drops pending work: passed');
  await reopenIsFresh();
  console.log('route rows: closing and reopening a route starts fresh: passed');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
