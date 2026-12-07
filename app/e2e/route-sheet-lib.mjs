// Shared setup for the route-sheet and route-map flows (#136, #137): open a route with or without a context stop, move the sheet between
// its detents and wait for it to rest, and read the list. Built on stop-journey-lib (the fixture, the stubbed live bus feed). Everything
// here reads window.__tpbus state (the navigation frame, the sheet's p), `__tpbus.diagnostics` and the DOM; the map is read only through
// the renderer-neutral `__tpbus.view` (ui/view-hook.ts), so the flows stay valid when AppMap is replaced (#241).
import { ROUTE } from './stop-journey-lib.mjs';

export { ROUTE };
export const LIST = '#route-sheet .rd-stops';
export const row = occurrence => `${LIST} .rd-stop[data-occurrence="${occurrence}"]`;
export const P = { peek: 1, half: 0, full: -1 };

/** The current route frame (`navigation.current` while a route is shown). */
export const routeFrame = page => page.evaluate(() => window.__tpbus.diagnostics.nav().current);

/**
 * Open `routeId` (direction 0 by default) as a card would, with `occurrence` of that direction as the context stop (null: no context,
 * as from search or the map). Returns the context stop's ids.
 */
export async function openRoute(page, { routeId = ROUTE, direction = 0, occurrence = null } = {}) {
  const ctx = await page.evaluate(
    ({ routeId, direction, occurrence }) => {
      const t = window.__tpbus;
      const stop = occurrence === null ? null : t.buildRouteDetail(routeId).directions[direction].stops[occurrence];
      t.openRouteDetail(routeId, direction, stop ? { contextLocationId: stop.locationId, contextStopId: stop.stopId } : {});
      return stop && { occurrence: stop.occurrence, locationId: stop.locationId, stopId: stop.stopId, name: stop.name };
    },
    { routeId, direction, occurrence },
  );
  await page.waitForFunction(
    () => window.__tpbus.diagnostics.mounted() === 'route' && document.querySelector('#route-sheet .rd-stop'),
    null,
    {
      timeout: 15000,
    },
  );
  return ctx;
}

/** Two frames: what a settled sheet schedules for its next frame (the detent's camera fit) has started. */
export const nextPaint = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

/** Wait for the sheet to rest at `detent` with the frame's detent written and no sheet or camera motion left. */
export async function waitRouteSettled(page, detent, timeout = 10000) {
  await page.waitForFunction(
    ({ p, detent }) => {
      const { ctl } = window.__tpbus;
      const f = window.__tpbus.diagnostics.nav().current;
      const view = window.__tpbus.diagnostics.view();
      return ctl.p === p && f.kind === 'route' && f.detent === detent && !ctl.isSettling() && !ctl.isCameraMoving() && !view?.moving();
    },
    { p: P[detent], detent },
    { timeout },
  );
  await nextPaint(page);
  // A detent change can start its camera fit on the frame after the sheet rests: wait for that too.
  await page.waitForFunction(() => !window.__tpbus.ctl.isCameraMoving() && !window.__tpbus.diagnostics.view()?.moving(), null, { timeout });
}

/** Move the sheet to `detent` the way the sheet's own settle does (a release, a detent action) and wait for it to rest. */
export async function settleRoute(page, detent) {
  await page.evaluate(p => window.__tpbus.ctl.settle(p), P[detent]);
  await waitRouteSettled(page, detent);
}

/** The list's box and scroll, and where a row sits in it. */
export const listState = page =>
  page.evaluate(() => {
    const list = document.querySelector('#route-sheet .rd-stops');
    if (!list) return null;
    const r = list.getBoundingClientRect();
    return {
      top: r.top,
      height: list.clientHeight,
      scrollTop: list.scrollTop,
      max: list.scrollHeight - list.clientHeight,
      shown: list.getClientRects().length > 0 && list.clientHeight > 0,
    };
  });
export const rowInList = (page, occurrence) =>
  page.evaluate(occ => {
    const list = document.querySelector('#route-sheet .rd-stops');
    const el = list?.querySelector(`.rd-stop[data-occurrence="${occ}"]`);
    if (!list || !el) return null;
    const a = list.getBoundingClientRect(),
      b = el.getBoundingClientRect();
    return {
      inside: b.height > 0 && b.top >= a.top - 1 && b.bottom <= a.bottom + 1,
      topThird: b.top >= a.top - 1 && b.top - a.top <= a.height / 3 + 2 && b.bottom <= a.bottom + 1,
      visible: b.bottom > a.top + 1 && b.top < a.bottom - 1,
    };
  }, occurrence);

/** Set the list's scroll and wait for its scroll event to reach the frame (the app saves the offset from the scroll event). */
export async function scrollList(page, top) {
  const target = await page.evaluate(top => {
    const list = document.querySelector('#route-sheet .rd-stops');
    const t = Math.max(0, Math.min(top, list.scrollHeight - list.clientHeight));
    list.scrollTop = t;
    return list.scrollTop;
  }, top);
  await page.waitForFunction(t => Math.abs(window.__tpbus.diagnostics.nav().current.listScrollTop - t) <= 1, target, { timeout: 5000 });
  return target;
}

/** The control at the centre of the element's box is that element (nothing covers it). */
export const hitAtCentre = (page, selector) =>
  page.evaluate(sel => {
    const el = document.querySelector(sel);
    if (!el || !el.getClientRects().length) return false;
    const b = el.getBoundingClientRect();
    const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    return !!hit && (hit === el || el.contains(hit));
  }, selector);

/** A finger drag (CDP touch events: unlike a mouse press it moves no focus), `dy` px down from `start`, in `steps` moves. */
export async function touchDrag(page, start, dy, steps = 10) {
  const client = await page.context().newCDPSession(page);
  try {
    const at = y => [{ x: start.x, y, id: 0 }];
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(start.y) });
    for (let i = 1; i <= steps; i++)
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(start.y + (dy * i) / steps) });
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await client.detach();
  }
}
