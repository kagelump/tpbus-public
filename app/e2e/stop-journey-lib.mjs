// Shared setup for the stop-view journeys: the #52 Back/Close flows (stop-route-back, back-vs-close, back-restore, route-entry-exit; restored from the removed
// issue43-route-mode) and stop-bus-feed-recovery.
// Everything here reads window.__tpbus app state (navigation frames, screen, sheet detent) and the DOM, never the map renderer,
// so the flows hold on every map backend.
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';

export const STOP_A = '信義敦化路口';
export const STOP_BUSY = '頂好市場'; // a busy stop with several boarding sides (so it keeps its side tabs): overflows its card list even at full
export const ROUTE = 'tpe:R11411'; // a route through STOP_A in the fixture index
/**
 * The search status after results (ui/search.ts searchResultsStatus): bus hits alone, or bus hits and places once the place results
 * (loaded in the background) are in. Either may be showing when a flow reads it, so a flow accepts both.
 */
export const RESULTS_STATUS = {
  en: /^\d+ (?:results? found|bus results? and \d+ places? found)$/,
  zh: /^找到 \d+ 個(?:結果|公車結果、\d+ 個地點)$/,
};

export async function launch() {
  const exe = process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome`;
  return chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--use-angle=swiftshader'] });
}
export function baseUrl() {
  const base = new URL(process.argv[2] || 'http://127.0.0.1:5199/');
  if (!base.searchParams.has('fixture')) base.searchParams.set('fixture', '');
  return base.href;
}
const EMPTY_BUS_FEED = gzipSync(JSON.stringify({ EssentialInfo: { UpdateTime: '' }, BusInfo: [] }));
/** Requests the flows made to any host but the dev server and the map tiles (fixture flows must not depend on live data). */
export const offHostRequests = [];
/**
 * Fixture flows must not read live data. The ETA and static feeds are fixtures, but opening a route from an arrival card primes the city's
 * live bus position feed (GetBusData.gz, both cities), and the route camera follows the buses it reports: serve it empty so every run
 * sees the same (no) buses. Any other off-host request is recorded in `offHostRequests` for the flow to assert on.
 */
export async function stubLiveFeeds(context) {
  const local = new URL(baseUrl()).host;
  await context.route(/\/GetBusData\.gz(\?|$)/, route =>
    route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' },
      body: EMPTY_BUS_FEED,
    }),
  );
  context.on('request', r => {
    const u = new URL(r.url());
    if (!/^https?:$/.test(u.protocol) || u.host === local || u.host === 'tiles.openfreemap.org' || /\/GetBusData\.gz$/.test(u.pathname))
      return;
    offHostRequests.push(r.url());
  });
}
export async function open(browser, errors, viewport = { width: 390, height: 780 }, options = {}) {
  const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, locale: 'zh-TW', ...options });
  await stubLiveFeeds(context);
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(baseUrl());
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60000 });
  return { context, page };
}
export const frame = page => page.evaluate(() => window.__tpbus.navigation.current);
export const stack = page => page.evaluate(() => window.__tpbus.navigation.stack.map(f => f.kind));
export const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
export const sameCamera = (a, b) =>
  !!a &&
  !!b &&
  near(a.center[0], b.center[0]) &&
  near(a.center[1], b.center[1]) &&
  near(a.zoom, b.zoom, 1e-5) &&
  near(a.pitch, b.pitch, 1e-5) &&
  near(a.bearing, b.bearing, 1e-5);
/** Wait for the sheet to rest at a detent (p: 1 peek, 0 mid, -1 full) with its own and the camera's motion over. */
export const waitSettled = (page, target) =>
  page.waitForFunction(
    t => {
      const c = window.__tpbus.ctl;
      return Math.abs(c.p - t) < 0.002 && !c.isSettling() && !c.isCameraMoving();
    },
    target,
    { timeout: 10000 },
  );
export async function openStop(page, name = STOP_A) {
  const id = await page.evaluate(
    n => window.__tpbus.places.filter(p => p.name === n).sort((a, b) => b.locations.length - a.locations.length)[0]?.id,
    name,
  );
  if (!id)
    throw new Error(`fixture has no stop named ${name} (${await page.evaluate(() => [location.href, window.__tpbus.places.length])})`);
  await page.evaluate(i => window.__tpbus.selectPlace(i), id);
  await page.waitForFunction(i => window.__tpbus.screen === 'stop' && window.__tpbus.place?.id === i, id, { timeout: 15000 });
  return id;
}
export const waitCards = (page, min = 1) =>
  page.waitForFunction(n => window.__tpbus.result && document.querySelectorAll('#card-content .bus:not(.ph)').length >= n, min, {
    timeout: 30000,
  });
export const waitFocusKey = (page, key, timeout = 15000) =>
  page.waitForFunction(k => document.activeElement?.getAttribute('data-focus-key') === k, key, { timeout });
/** The control at the centre of a box is that element (nothing covers it). */
export const hittable = (page, selector) =>
  page.evaluate(sel => {
    const el = document.querySelector(sel);
    if (!el || !el.getClientRects().length) return false;
    const b = el.getBoundingClientRect();
    const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    return !!hit && (hit === el || el.contains(hit));
  }, selector);
