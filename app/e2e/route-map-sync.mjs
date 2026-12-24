// Route map ↔ list (restored from the removed issue45-route-map-layers and issue46-route-sync, renderer-neutral; the UX advisor's
// decision of 2026-12-07 is in docs/architecture/migration-plan.md, row 2.5). The overlay the app asked for
// (`__tpbus.diagnostics.view().routeScene()`) has one marker per stop of the list, your stop marked once, and the links of the shown
// direction with the stretch before your stop set apart. A marker tap selects its occurrence and brings its row into the top third of the
// list without moving the map or adding history; at full it lowers the sheet to half; at peek it changes only the pinned card and the row
// is revealed when the sheet is raised, unless the list is touched first. A tap on a stop that is not on the route offers to open it, and
// opening it keeps the route for Back. Taps are real mouse clicks at the point `view.project` gives for a marker, never a layer id.
// A location visited twice (the next visit is chosen) is route-branches' and route-sync.test's: the fixture has no such route.
//   npm run dev -- --host 127.0.0.1 --port 5199
//   node e2e/route-map-sync.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import { launch, open as openPage } from './stop-journey-lib.mjs';
import { LIST, openRoute, routeFrame, row, settleRoute, waitRouteSettled, nextPaint, scrollList } from './route-sheet-lib.mjs';

const browser = await launch();
const errors = [];
const CONTEXT = 10;
const PHONE = { width: 390, height: 780 },
  LANDSCAPE = { width: 844, height: 390 };
/** Every page runs with reduced motion (from boot: some parts read the preference once): the settled states are the same, and nothing
 *  waits on an animation. */
const open = (browser, errors, viewport = PHONE) => openPage(browser, errors, viewport, { reducedMotion: 'reduce' });

const scene = page => page.evaluate(() => window.__tpbus.diagnostics.view().routeScene());
const camera = page => page.evaluate(() => window.__tpbus.diagnostics.view().camera());
const sameCamera = (a, b) =>
  [...a.center, a.zoom, a.pitch, a.bearing].every((v, i) => Math.abs(v - [...b.center, b.zoom, b.pitch, b.bearing][i]) < 1e-7);
const selected = page => page.evaluate(() => window.__tpbus.diagnostics.nav().current.selectedOccurrence);
const inTopThird = (page, occurrence) =>
  page.waitForFunction(
    o => {
      const list = document.querySelector('#route-sheet .rd-stops');
      const el = list?.querySelector(`.rd-stop[data-occurrence="${o}"]`);
      if (!list || !el || list.clientHeight <= 0) return false;
      const a = list.getBoundingClientRect(),
        b = el.getBoundingClientRect();
      return b.top >= a.top - 1 && b.top - a.top <= a.height / 3 + 2 && b.bottom <= a.bottom + 1;
    },
    occurrence,
    { timeout: 5000 },
  );
const rowVisible = (page, occurrence) =>
  page.evaluate(o => {
    const list = document.querySelector('#route-sheet .rd-stops');
    const el = list?.querySelector(`.rd-stop[data-occurrence="${o}"]`);
    if (!list || !el) return false;
    const a = list.getBoundingClientRect(),
      b = el.getBoundingClientRect();
    return b.bottom > a.top + 1 && b.top < a.bottom - 1;
  }, occurrence);

/**
 * Markers on the map where nothing covers them (the sheet, the search box, the buttons), with a finger's reach of map around them,
 * of stops visited once, with no other marker within 44 px so the tap is unambiguous, not your stop or the selected one, and not in
 * `exclude`. Highest occurrence first.
 */
const markerTargets = (page, exclude = []) =>
  page.evaluate(exclude => {
    const view = window.__tpbus.diagnostics.view();
    const s = view.routeScene();
    const visits = new Map();
    for (const f of s.stops) visits.set(f.loc, (visits.get(f.loc) ?? 0) + 1);
    const onMap = (x, y) => x > 0 && y > 0 && x < innerWidth && y < innerHeight && !!document.elementFromPoint(x, y)?.closest('#map');
    const clear = p =>
      [
        [0, 0],
        [-22, 0],
        [22, 0],
        [0, -22],
        [0, 22],
      ].every(([dx, dy]) => onMap(p.x + dx, p.y + dy));
    const all = s.stops.map(f => view.project(s.stopAt[f.loc]));
    return s.stops
      .filter(f => visits.get(f.loc) === 1 && !exclude.includes(f.occ) && f.ctx !== 1 && f.sel !== 1 && f.ldir === undefined)
      .map(f => ({ occ: f.occ, loc: f.loc, ...view.project(s.stopAt[f.loc]) }))
      .filter(clear)
      .filter(p => all.filter(q => Math.hypot(q.x - p.x, q.y - p.y) < 44).length === 1)
      .sort((a, b) => b.occ - a.occ);
  }, exclude);

async function overlayMatchesList() {
  const { context, page } = await open(browser, errors);
  try {
    const ctx = await openRoute(page, { occurrence: CONTEXT });
    await waitRouteSettled(page, 'half');
    const s = await scene(page);
    assert.ok(s, 'no route overlay');
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll('#route-sheet .rd-stop:not(.rd-loop-stop)')].map(r => ({
        occ: Number(r.dataset.occurrence),
        loc: r.dataset.locationId,
      })),
    );
    // One marker per location; each marker is an occurrence the list shows at that location, and every row's location has one.
    const own = s.stops.filter(f => f.ldir === undefined);
    for (const f of own)
      assert.ok(
        rows.some(r => r.occ === f.occ && r.loc === f.loc),
        `marker ${f.occ}@${f.loc} has no row`,
      );
    assert.equal(new Set(own.map(f => f.loc)).size, own.length, 'a location has two markers');
    assert.deepEqual(new Set(rows.map(r => r.loc).filter(Boolean)), new Set(own.map(f => f.loc)), 'a row location has no marker');
    const ctxMarkers = own.filter(f => f.ctx === 1);
    assert.equal(ctxMarkers.length, 1, 'your stop is marked once');
    assert.equal(ctxMarkers[0].loc, ctx.locationId);
    // The links are this direction's; the stretch before your stop is set apart, the rest is not.
    const links = [...s.line, ...s.approx];
    assert.ok(links.length > 1);
    assert.ok(
      links.every(f => f.dir === 0),
      'a link of the other direction is drawn',
    );
    assert.ok(links.some(f => f.before === 1) && links.some(f => f.before === 0), 'no split at your stop');
    assert.equal(s.casing.length, links.length, 'a link has no casing');
    // A link with no road shape is drawn apart (dashed) from road-snapped ones, and the sheet says so. The fixture serves no road shapes.
    assert.ok(s.approx.length > 0 && s.approx.every(f => f.approx === 1), 'no approximate stretch apart');
    assert.ok(
      s.line.every(f => f.approx === 0),
      'an approximate stretch drawn as road-snapped',
    );
    assert.match(await page.locator('#route-sheet .rd-truth').innerText(), /示意/);
    assert.ok(JSON.stringify(s.labels).includes(ctx.name), 'no pill for your stop');
  } finally {
    await context.close();
  }
}

async function markerSelectsRow(viewport) {
  const { context, page } = await open(browser, errors, viewport);
  try {
    await openRoute(page, { occurrence: CONTEXT });
    await waitRouteSettled(page, 'half');
    const depth = await page.evaluate(() => window.__tpbus.diagnostics.nav().stack.length);
    const [target] = await markerTargets(page);
    assert.ok(target, 'no lone route marker on screen at half');
    const before = await camera(page);
    await page.mouse.click(target.x, target.y);
    await page.waitForFunction(o => window.__tpbus.diagnostics.nav().current.selectedOccurrence === o, target.occ, { timeout: 5000 });
    // Its row comes into the top third of the list; the sheet stays at half and the map does not move.
    await inTopThird(page, target.occ);
    await waitRouteSettled(page, 'half');
    assert.ok(sameCamera(await camera(page), before), 'a marker tap moved the map');
    assert.equal(await page.locator(row(target.occ)).getAttribute('aria-current'), 'true');
    assert.deepEqual(
      (await scene(page)).stops.filter(f => f.sel === 1).map(f => f.loc),
      [target.loc],
      'the selected marker is not the tapped one',
    );
    assert.equal(await page.evaluate(() => window.__tpbus.diagnostics.nav().stack.length), depth, 'a marker tap added history');
    const f = await routeFrame(page);
    assert.ok(
      Math.abs(f.listScrollTop - (await page.locator(LIST).evaluate(el => el.scrollTop))) <= 1,
      'the frame did not keep the revealed offset',
    );

    if (viewport === LANDSCAPE) return;
    // At full, a marker in the strip of map above the sheet lowers the sheet to half.
    await settleRoute(page, 'full');
    let [other] = await markerTargets(page, [target.occ]);
    if (!other) {
      // The strip is narrow: pan the map (as a finger would) so a stop's marker sits in the middle of it.
      await page.evaluate(
        exclude => {
          const view = window.__tpbus.diagnostics.view();
          const s = view.routeScene();
          const pick = s.stops.find(f => f.ldir === undefined && !exclude.includes(f.occ) && f.ctx !== 1 && f.sel !== 1);
          const at = view.project(s.stopAt[pick.loc]);
          const mid = view.project(view.camera().center);
          const sheetTop = document.getElementById('sheet').getBoundingClientRect().top;
          view.jumpTo({ center: view.unproject([mid.x + at.x - innerWidth / 2, mid.y + at.y - sheetTop / 2]) }, { user: true });
        },
        [target.occ],
      );
      await page.waitForFunction(() => !window.__tpbus.diagnostics.view().moving());
      await nextPaint(page);
      [other] = await markerTargets(page, [target.occ]);
    }
    assert.ok(other, 'no route marker in the map strip at full');
    await page.mouse.click(other.x, other.y);
    await page.waitForFunction(o => window.__tpbus.diagnostics.nav().current.selectedOccurrence === o, other.occ, { timeout: 5000 });
    await waitRouteSettled(page, 'half');
    await inTopThird(page, other.occ);
  } finally {
    await context.close();
  }
}

async function peekMarker() {
  const { context, page } = await open(browser, errors);
  try {
    await openRoute(page, { occurrence: CONTEXT });
    await waitRouteSettled(page, 'half');
    await scrollList(page, 0);
    await settleRoute(page, 'peek');
    const parked = await page.locator(LIST).evaluate(el => el.scrollTop);
    // Markers whose rows are below what the list shows at its parked offset, so revealing them has to scroll it.
    const far = (await markerTargets(page)).filter(t => t.occ > 12);
    assert.ok(far.length >= 2, `fewer than two far markers on screen at peek: ${JSON.stringify(far.map(t => t.occ))}`);
    const [first, second] = far;
    await page.mouse.click(first.x, first.y);
    await page.waitForFunction(o => window.__tpbus.diagnostics.nav().current.selectedOccurrence === o, first.occ, { timeout: 5000 });
    await nextPaint(page);
    assert.equal((await routeFrame(page)).detent, 'peek', 'a marker tap at peek raised the sheet');
    assert.equal(
      Number(await page.locator('#route-sheet .rd-pin').getAttribute('data-occurrence')),
      first.occ,
      'the pinned card did not follow the tap',
    );
    assert.equal(await page.locator(LIST).evaluate(el => el.scrollTop), parked, 'the hidden list moved at peek');
    // Raised, the list reveals the tapped row.
    await settleRoute(page, 'half');
    await inTopThird(page, first.occ);

    // A touch on the list before the sheet is up cancels the reveal: the list stays where the person left it.
    await scrollList(page, 0);
    await settleRoute(page, 'peek');
    await page.mouse.click(second.x, second.y);
    await page.waitForFunction(o => window.__tpbus.diagnostics.nav().current.selectedOccurrence === o, second.occ, { timeout: 5000 });
    await nextPaint(page);
    await page.evaluate(() => {
      window.__tpbus.ctl.settle(0);
      document.querySelector('#route-sheet .rd-stops').dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 0 }));
    });
    await waitRouteSettled(page, 'half');
    await nextPaint(page);
    assert.equal(await rowVisible(page, second.occ), false, 'a touched list was still scrolled to the tapped marker’s row');
    assert.equal(await page.locator(LIST).evaluate(el => el.scrollTop), 0);
    assert.equal(await selected(page), second.occ, 'cancelling the reveal dropped the selection');
  } finally {
    await context.close();
  }
}

async function offRouteStop() {
  const { context, page } = await open(browser, errors);
  try {
    const ctx = await openRoute(page, { occurrence: CONTEXT });
    await waitRouteSettled(page, 'half');
    // The nearest stop that is not on this route, centred on the map (as a pan would), with nothing else within reach of a tap.
    const target = await page.evaluate(() => {
      const t = window.__tpbus,
        view = t.diagnostics.view();
      const s = view.routeScene();
      const onRoute = new Set(Object.keys(s.stopAt));
      const c = s.stopAt[s.stops.find(f => f.ctx === 1).loc];
      const m = p => Math.hypot((p.lon - c[0]) * 101000, (p.lat - c[1]) * 111000);
      const others = t.places.filter(p => !p.locations.some(l => onRoute.has(l.id))).sort((a, b) => m(a) - m(b));
      const p = others.find(p => !others.some(o => o !== p && Math.hypot((o.lon - p.lon) * 101000, (o.lat - p.lat) * 111000) < 120));
      // A stop is drawn at each of its sides: tap one side's icon.
      return p && { id: p.id, name: p.name, ll: [p.locations[0].lon, p.locations[0].lat] };
    });
    assert.ok(target, 'no off-route stop in the fixture');
    await page.evaluate(ll => window.__tpbus.diagnostics.view().jumpTo({ center: ll, zoom: 16.5 }, { user: true }), target.ll);
    await page.waitForFunction(() => !window.__tpbus.diagnostics.view().moving());
    await page.evaluate(() => window.__tpbus.diagnostics.view().whenIdle(2000));
    await nextPaint(page);
    const at = await page.evaluate(ll => {
      const view = window.__tpbus.diagnostics.view();
      const s = view.routeScene();
      const q = view.project(ll);
      const nearest = Math.min(...Object.values(s.stopAt).map(m => Math.hypot(view.project(m).x - q.x, view.project(m).y - q.y)));
      return { x: q.x, y: q.y, nearest, sheetTop: document.getElementById('sheet').getBoundingClientRect().top };
    }, target.ll);
    assert.ok(at.y > 60 && at.y < at.sheetTop - 30 && at.nearest > 60, `the off-route stop is not tappable alone: ${JSON.stringify(at)}`);
    const before = await camera(page);
    await page.mouse.click(at.x, at.y);
    await page.waitForFunction(() => !document.getElementById('route-place-toast').hidden, null, { timeout: 5000 });
    assert.ok(sameCamera(await camera(page), before), 'a tap off the route moved the map');
    assert.match(await page.locator('#route-place-text').innerText(), /這站不在 .+ 路線上/);
    assert.equal(await page.evaluate(() => window.__tpbus.diagnostics.mounted()), 'route', 'a tap off the route left the route');
    assert.equal(await selected(page), ctx.occurrence, 'a tap off the route changed the selection');
    await page.locator('#route-place-open').click();
    await page.waitForFunction(id => window.__tpbus.diagnostics.stop()?.placeId === id, target.id, { timeout: 10000 });
    assert.equal(await page.evaluate(() => window.__tpbus.diagnostics.nav().stack.at(-1)?.kind), 'route', 'the route is not kept for Back');
    await page.evaluate(() => window.__tpbus.diagnostics.actions.back());
    await page.waitForFunction(() => window.__tpbus.diagnostics.mounted() === 'route');
    // It fades out from the tap on (a quarter of a second), which a quick Back can beat; by itself it would stay for 6 s.
    await page
      .waitForFunction(() => document.getElementById('route-place-toast').hidden, null, { timeout: 2000 })
      .catch(() => assert.fail('the prompt outlived the stop'));
  } finally {
    await context.close();
  }
}

try {
  await overlayMatchesList();
  console.log('route overlay: one marker per stop of the list, your stop once, this direction, split at your stop: passed');
  await markerSelectsRow(PHONE);
  console.log('route sync: a marker selects and reveals its row without moving the map; at full it lowers to half: passed');
  await markerSelectsRow(LANDSCAPE);
  console.log('route sync, landscape: a marker selects and reveals its row without moving the map: passed');
  await peekMarker();
  console.log('route sync: at peek a marker changes the pinned card; the raise reveals its row unless the list was touched: passed');
  await offRouteStop();
  console.log('route sync: a stop off the route offers to open it, and Back returns to the route: passed');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
