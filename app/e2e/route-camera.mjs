// Route camera (restored from the removed issue45-route-map-layers and issue43-route-mode, renderer-neutral; the UX advisor's
// decision of 2026-12-07 is in docs/architecture/migration-plan.md, row 2.5). Settled states only, read through
// `__tpbus.diagnostics.view()`:
// - the map's padding follows the sheet at every detent (below it on a phone, beside it in landscape) and a rotation re-pads it, and
//   while the route has the camera your stop sits in the band the padding leaves, at peek and at half;
// - a pan gives the camera to the person: detents, a list scroll, a refresh, a language switch and a search typed over the route then
//   leave it where it is, and 回到下一班公車 gives it back;
// - a route too long to frame even at the minimum zoom (`?fixture=long`, about 1,550 km): the first stops are framed and the frame
//   says it is cut short (truncated) or at the minimum zoom (partial, and announced); 回到下一班公車 with no stop chosen frames the
//   whole route; a pan drops the partial note; a frame that cannot be computed keeps the way to retry and says so. A route that fits
//   says it was framed whole, and a city route's whole-route frame is not at the minimum zoom.
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/route-camera.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import { baseUrl, launch, open as openPage, sameCamera } from './stop-journey-lib.mjs';
import { openRoute, routeFrame, settleRoute, scrollList, waitRouteSettled, nextPaint } from './route-sheet-lib.mjs';

const browser = await launch();
const errors = [];
const CONTEXT = 10;
const PHONE = { width: 390, height: 780 },
  COMPACT = { width: 320, height: 568 },
  LANDSCAPE = { width: 844, height: 390 };
const PARTIAL = /已達最小縮放，部分站點在畫面外/;

async function open(viewport = PHONE, fixture = '') {
  const opened = await openPage(browser, errors, viewport, { reducedMotion: 'reduce' });
  if (fixture) {
    const url = new URL(baseUrl());
    url.searchParams.set('fixture', fixture);
    await opened.page.goto(url.href);
    await opened.page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 60000 });
  }
  return opened;
}
const camera = page => page.evaluate(() => window.__tpbus.diagnostics.view().camera());
const still = page =>
  page.waitForFunction(() => !window.__tpbus.ctl.isCameraMoving() && !window.__tpbus.diagnostics.view().moving(), null, { timeout: 5000 });
/** The padding, the sheet's box, and where your stop is on screen. */
const layout = page =>
  page.evaluate(() => {
    const view = window.__tpbus.diagnostics.view();
    const s = view.routeScene();
    const sheet = document.getElementById('sheet').getBoundingClientRect();
    const ctx = s.stops.find(f => f.ctx === 1);
    return {
      w: innerWidth,
      h: innerHeight,
      pad: view.padding(),
      sheet: { left: sheet.left, top: sheet.top },
      ctx: ctx ? view.project(s.stopAt[ctx.loc]) : null,
      viewportKey: window.__tpbus.diagnostics.nav().current.viewportKey,
    };
  });
const inBand = ({ pad, w, h, ctx }) => ctx.x >= pad.left && ctx.x <= w - pad.right && ctx.y >= pad.top && ctx.y <= h - pad.bottom;
const state = page =>
  page.evaluate(() => {
    const d = window.__tpbus.diagnostics,
      f = d.nav().current,
      r = d.route();
    return {
      truncated: r.truncated,
      partial: r.partial,
      follow: f.follow,
      whole: f.wholeRouteFrame === true,
      recenter: !document.getElementById('route-recenter').hidden,
      said: document.getElementById('a11ystatus').textContent,
    };
  });
/** A finger-like mouse drag across the middle of the map above (or beside) the sheet. */
async function pan(page) {
  const at = await page.evaluate(() => {
    const r = document.getElementById('sheet').getBoundingClientRect();
    return r.left > 0 ? { x: r.left / 2, y: innerHeight / 2 } : { x: innerWidth / 2 - 40, y: Math.max(140, r.top / 2) };
  });
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 70, at.y + 50, { steps: 12 });
  await page.mouse.up();
  await page.waitForFunction(() => window.__tpbus.diagnostics.nav().current.follow === 'user', null, { timeout: 5000 });
  await still(page);
}

/** The padding follows the sheet at every detent; your stop is in the band at peek and at half. */
async function paddingFollowsSheet(viewport) {
  const { context, page } = await open(viewport);
  try {
    await openRoute(page, { occurrence: CONTEXT });
    await waitRouteSettled(page, 'half');
    const side = viewport === LANDSCAPE;
    const margins = [],
      far = [];
    for (const detent of ['half', 'peek', 'full', 'half']) {
      await settleRoute(page, detent);
      await nextPaint(page);
      await still(page);
      const l = await layout(page);
      assert.ok(
        l.pad.top > 0 && l.pad.left > 0 && l.pad.right > 0 && l.pad.bottom > 0,
        `no padding at ${detent}: ${JSON.stringify(l.pad)}`,
      );
      // The sheet's edge plus the same margin at every detent: the band never reaches under the sheet.
      margins.push(side ? l.pad.right - (l.w - l.sheet.left) : l.pad.bottom - (l.h - l.sheet.top));
      far.push(side ? l.pad.bottom : l.pad.left);
      if (!side) assert.equal(l.pad.left, l.pad.right, `the band is off-centre at ${detent}`);
      if (detent !== 'full') assert.ok(inBand(l), `your stop is outside the band at ${detent}: ${JSON.stringify(l)}`);
      assert.equal(l.viewportKey.includes(':side:'), side, `the frame's viewport is not ${side ? 'beside' : 'below'} the sheet`);
    }
    const [first] = margins;
    assert.ok(first >= 0 && first <= 48, `the band's margin from the sheet is ${first}px`);
    assert.ok(
      margins.every(m => Math.abs(m - first) <= 1),
      `the padding did not follow the sheet: ${margins}`,
    );
    assert.ok(
      far.every(m => m === far[0]),
      `the padding away from the sheet changed with the detent: ${far}`,
    );
  } finally {
    await context.close();
  }
}

/** Turning the phone re-pads the map beside the sheet, keeps your stop in the band, and turning back puts the sheet below again. */
async function rotationRepads() {
  const { context, page } = await open({ width: 390, height: 844 });
  try {
    await openRoute(page, { occurrence: CONTEXT });
    await waitRouteSettled(page, 'half');
    const portrait = await layout(page);
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForFunction(k => window.__tpbus.diagnostics.nav().current.viewportKey !== k, portrait.viewportKey, { timeout: 5000 });
    await nextPaint(page);
    await still(page);
    const turned = await layout(page);
    assert.ok(turned.viewportKey.includes(':side:'), turned.viewportKey);
    assert.ok(Math.abs(turned.pad.right - (turned.w - turned.sheet.left) - (portrait.pad.bottom - (portrait.h - portrait.sheet.top))) <= 1);
    assert.ok(inBand(turned), `your stop is outside the band after turning: ${JSON.stringify(turned)}`);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(k => window.__tpbus.diagnostics.nav().current.viewportKey === k, portrait.viewportKey, { timeout: 5000 });
    await nextPaint(page);
    await still(page);
    const back = await layout(page);
    assert.deepEqual(back.pad, portrait.pad, 'turning back did not restore the padding');
    assert.ok(inBand(back));
  } finally {
    await context.close();
  }
}

/** After a pan the camera is the person's until 回到下一班公車. */
async function panHoldsCamera() {
  const { context, page } = await open();
  try {
    await openRoute(page, { occurrence: CONTEXT });
    await waitRouteSettled(page, 'half');
    assert.equal((await routeFrame(page)).follow, 'auto');
    await pan(page);
    const panned = await camera(page);
    assert.equal((await state(page)).recenter, true, 'no way back after a pan');
    const unmoved = async why => {
      await nextPaint(page);
      await still(page);
      assert.ok(sameCamera(await camera(page), panned), `${why} moved a camera the person had moved`);
      assert.equal((await routeFrame(page)).follow, 'user', `${why} took the camera back`);
    };
    for (const detent of ['peek', 'full', 'half']) {
      await settleRoute(page, detent);
      await unmoved(`a detent change to ${detent}`);
    }
    await scrollList(page, 240);
    await unmoved('a list scroll');
    await page.evaluate(() => window.__tpbus.refreshOpenRoute());
    await page.waitForFunction(() => document.querySelector('#route-sheet .rd-stop'));
    await unmoved('a refresh');
    await page.evaluate(() => window.__tpbus.diagnostics.actions.setLanguage('en'));
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    await unmoved('a language switch');
    // A search typed over the route: the route stays underneath, and neither the camera nor the padding moves.
    await settleRoute(page, 'peek');
    const pad = await page.evaluate(() => window.__tpbus.diagnostics.view().padding());
    await page.locator('#q').tap();
    await page.keyboard.type('33', { delay: 40 });
    await page.waitForFunction(() => document.body.classList.contains('search-text'), null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__tpbus.diagnostics.mounted()), 'route');
    await unmoved('typing a search');
    assert.deepEqual(await page.evaluate(() => window.__tpbus.diagnostics.view().padding()), pad, 'typing a search re-padded the map');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.body.classList.contains('search-text'), null, { timeout: 5000 });
    await unmoved('closing the search');
    // 回到下一班公車 gives the camera back to the route, to frame your stop's next bus.
    await settleRoute(page, 'half');
    await page.locator('#route-recenter').click();
    await page.waitForFunction(() => window.__tpbus.diagnostics.nav().current.follow === 'auto', null, { timeout: 5000 });
    await still(page);
    assert.ok(!sameCamera(await camera(page), panned), 'recentering did not move the map');
    // The fixture serves no buses: the route says so instead of pretending to frame one, and frames the whole route until buses are
    // known; the frame's zoom comes from the route's own extent, so route 299 fits at half and is not reported partial. (The language
    // switch above left it in English.)
    assert.equal(await page.evaluate(() => document.getElementById('a11ystatus').textContent), 'No next bus to show right now');
    assert.equal((await routeFrame(page)).cameraIntent, 'arrival');
    const minZoom = await page.evaluate(() => window.__tpbus.routeMap.ROUTE_FIT_MIN_ZOOM);
    assert.ok((await camera(page)).zoom > minZoom + 1e-6, 'a city route was framed at the minimum zoom');
    assert.equal((await state(page)).partial, false, 'a city route that fits was reported partial');
    assert.equal((await state(page)).recenter, false, 'the recenter button outlived the recenter');
  } finally {
    await context.close();
  }
}

/** A route too long to frame says so; the whole route can be asked for; a frame that cannot be computed keeps the retry. */
async function longRoute(viewport) {
  const { context, page } = await open(viewport, 'long');
  try {
    await openRoute(page, { routeId: 'tpe:R45LONG' });
    await waitRouteSettled(page, 'half');
    await nextPaint(page);
    let s = await state(page);
    assert.equal(s.truncated, true, 'a long route with no stop of yours did not frame only its first stops');
    assert.equal(s.partial, true);
    assert.match(s.said, /^已開啟 45LONG .+ · 已達最小縮放/);
    assert.equal(s.recenter, true, 'no way to the whole route');
    // 回到下一班公車 with no stop chosen frames the whole route.
    await page.locator('#route-recenter').click();
    await page.waitForFunction(() => window.__tpbus.diagnostics.nav().current.wholeRouteFrame === true, null, { timeout: 5000 });
    await still(page);
    s = await state(page);
    assert.equal(s.truncated, false);
    assert.equal(s.partial, true, 'the whole route at the minimum zoom is not reported partial');
    assert.match(s.said, PARTIAL);
    // A pan: the camera is the person's, so the frame's partial note goes.
    await pan(page);
    s = await state(page);
    assert.equal(s.partial, false);
    assert.doesNotMatch(s.said, PARTIAL);
    assert.equal(s.recenter, true);
    // A whole-route frame that cannot be computed: the map stays, and the retry stays with a message.
    const before = await camera(page);
    await page.evaluate(() => {
      const m = window.__tpbus.routeMap;
      m.realFit = m.fitRouteFrame;
      m.fitRouteFrame = () => {
        throw new Error('e2e: no frame');
      };
      window.__tpbus.frameWholeRoute();
    });
    await nextPaint(page);
    s = await state(page);
    await page.evaluate(() => {
      const m = window.__tpbus.routeMap;
      m.fitRouteFrame = m.realFit;
      delete m.realFit;
    });
    assert.equal(s.truncated, true, 'a failed whole-route frame claimed the route was framed');
    assert.equal(s.partial, false);
    assert.equal(s.said, '無法框住整條路線，請重試');
    assert.equal(s.recenter, true, 'a failed whole-route frame hid the retry');
    assert.ok(sameCamera(await camera(page), before), 'a failed whole-route frame moved the map');
    // The retry works.
    await page.locator('#route-recenter').click();
    await page.waitForFunction(() => window.__tpbus.diagnostics.nav().current.follow === 'auto', null, { timeout: 5000 });
    await still(page);
    s = await state(page);
    assert.equal(s.truncated, false);
    assert.equal(s.whole, true);
  } finally {
    await context.close();
  }
}

/** A route that fits (tpe:R15708 at half on a phone): framing it whole says so, with no partial note. */
async function routeThatFits() {
  const { context, page } = await open();
  try {
    await openRoute(page, { routeId: 'tpe:R15708' });
    await waitRouteSettled(page, 'half');
    await page.evaluate(() => window.__tpbus.frameWholeRoute());
    await nextPaint(page);
    await still(page);
    const s = await state(page);
    assert.equal(s.whole, true);
    assert.equal(s.truncated, false);
    assert.equal(s.partial, false);
    assert.equal(s.said, '已框住整條路線');
  } finally {
    await context.close();
  }
}

try {
  for (const viewport of [PHONE, COMPACT, LANDSCAPE]) {
    await paddingFollowsSheet(viewport);
    console.log(`route camera ${viewport.width}×${viewport.height}: the padding follows the sheet; your stop is in the band: passed`);
  }
  await rotationRepads();
  console.log('route camera: turning the phone re-pads the map and keeps your stop in the band: passed');
  await panHoldsCamera();
  console.log('route camera: after a pan, detents, scroll, refresh, language and search leave the map; recenter gives it back: passed');
  for (const viewport of [PHONE, COMPACT]) {
    await longRoute(viewport);
    console.log(
      `route camera ${viewport.width}×${viewport.height}: a long route says it is cut short; whole route, pan and failed frame: passed`,
    );
  }
  await routeThatFits();
  console.log('route camera: a route that fits says it was framed whole: passed');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
