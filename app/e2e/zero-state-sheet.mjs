// Zero-state sheet on the fixture: launch with a location lands on the map with the sheet at peek, ranked from you; swiping the
// carousel to a card whose stop is in view leaves the map alone, and to one under the sheet or off-screen brings that stop into the open
// band; the map is the sheet's context: a pan of your own (150 m or more) ranks it from the map centre, the carousel's own pans never
// do, and ◎ ranks from you again; the sheet's heights and tabs work, Back lowers a raised sheet, and a drag past peek puts the sheet away
// until the Nearby FAB or Back brings it back (#465).
//   node e2e/zero-state-sheet.mjs http://127.0.0.1:5199
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5199/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const YOU = { latitude: 25.03328, longitude: 121.54821 };
try {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 780 },
    geolocation: YOU,
    permissions: ['geolocation'],
    locale: 'en-US',
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  const state = () => page.evaluate(() => window.__tpbus.homeState);

  // Launch: the map, not a stop; the sheet at peek, ranked from you, with live times.
  await page.waitForFunction(
    () => window.__tpbus.homeState.origin?.source === 'you' && window.__tpbus.homeState.carousel.length >= 2,
    null,
    {
      timeout: 30000,
    },
  );
  let s = await state();
  assert.equal(await page.evaluate(() => window.__tpbus.place ?? null), null, 'launch never opens a stop by itself');
  assert.equal(s.shown, true);
  assert.equal(s.detent, 1);
  assert.equal(await page.locator('#home .hc').first().getAttribute('data-loc'), s.carousel[0]);
  await page.waitForFunction(() => document.querySelector('#home .hc .he'), null, { timeout: 30000 }); // fixture times arrived
  const fabBottom = await page.evaluate(() => document.getElementById('fabs').getBoundingClientRect().bottom);
  const sheetTop = await page.evaluate(() => document.getElementById('home').getBoundingClientRect().top);
  assert.ok(fabBottom <= sheetTop, `◎ sits above the sheet (${fabBottom} vs ${sheetTop})`);

  // Where each carousel stop is on screen, and whether it is in the open band between the search bar and the sheet.
  const placesOnScreen = () =>
    page.evaluate(() => {
      const t = window.__tpbus,
        v = t.view,
        top = document.getElementById('top').getBoundingClientRect().bottom,
        bottom = document.getElementById('home').getBoundingClientRect().top;
      return t.homeState.carousel.map(id => {
        const l = t.index.locations[id],
          p = v.project([l.lon, l.lat]);
        return { id, x: p.x, y: p.y, open: p.y > top + 24 && p.y < bottom - 24 && p.x > 24 && p.x < innerWidth - 24 };
      });
    });
  const centre = () => page.evaluate(() => window.__tpbus.view.camera().center);
  const swipeTo = i =>
    page.evaluate(i => {
      const track = document.querySelector('#home .hc-track'),
        slot = track.querySelectorAll('.hc-slot')[i];
      track.scrollTo({ left: slot.offsetLeft - track.firstElementChild.offsetLeft, behavior: 'instant' });
    }, i);
  const settled = () => page.waitForFunction(() => !window.__tpbus.view.moving(), null, { timeout: 10000 });

  // Zoom in on you until some carousel stops are in view and others are not (under the sheet or off-screen).
  let where = [],
    inView = -1,
    hidden = -1;
  // The carousel holds only a few cards, all close by, so also try centring on each card's stop zoomed right in.
  const views = [17.2, 17.6, 16.8, 18].map(zoom => ({ center: [YOU.longitude, YOU.latitude], zoom }));
  for (const id of s.carousel) {
    const l = await page.evaluate(id => window.__tpbus.index.locations[id], id);
    for (const zoom of [18.5, 19.2]) views.push({ center: [l.lon, l.lat], zoom });
  }
  for (const view of views) {
    await page.evaluate(view => window.__tpbus.view.jumpTo(view), view);
    await settled();
    where = await placesOnScreen();
    inView = where.findIndex((p, i) => i > 0 && p.open);
    hidden = where.findIndex((p, i) => i > 0 && !p.open);
    if (inView > 0 && hidden > 0) break;
  }
  assert.ok(inView > 0 && hidden > 0, `needs a card in view and one hidden: ${JSON.stringify(where)}`);

  let c0 = await centre();
  await swipeTo(inView);
  await page.waitForTimeout(900);
  assert.deepEqual(await centre(), c0, 'a card whose stop is in view leaves the map alone');

  await swipeTo(hidden);
  await page.waitForFunction(c0 => window.__tpbus.view.camera().center.join() !== c0.join(), c0, { timeout: 5000 });
  await settled();
  where = await placesOnScreen();
  assert.ok(where[hidden].open, `the swiped-to stop is brought into the open band: ${JSON.stringify(where[hidden])}`);

  // The map highlights the card in view (and the starred sides). Starring the stop of the card in view and closing it brings the sheet
  // back with that card in view, now first: the carousel keeps a card by identity, not by its old offset.
  s = await state();
  assert.equal(s.marks.active, s.carousel[hidden], 'the card in view is the highlighted stop');
  const starId = s.carousel[hidden];
  await page.locator(`#home .hc[data-loc="${starId}"]`).click();
  await page.waitForFunction(id => window.__tpbus.selLoc === id, starId, { timeout: 15000 });
  assert.deepEqual((await state()).marks, { active: null, starred: [] }, 'no sheet highlights over an open stop');
  await page.locator('#savestop').click();
  await page.locator('#closeplace').click();
  // The sheet rises while the stop sheet leaves; the map's highlights follow once the stop is left.
  await page.waitForFunction(
    () => window.__tpbus.homeState.shown && !window.__tpbus.place && document.getElementById('sheet').hidden,
    null,
    {
      timeout: 10000,
    },
  );
  s = await state();
  assert.equal(s.carousel[s.active], starId, `the starred card is the one in view: ${JSON.stringify(s)}`);
  assert.deepEqual(s.marks, { active: starId, starred: [starId] });
  // GL-specific: the highlight as GL JS holds it, in the stops source's feature state (`view.gl` is the raw GL JS map).
  assert.equal(await page.evaluate(id => window.__tpbus.view.gl.getFeatureState({ source: 'stops', id }).ctx, starId), 8);

  // The map is the context: the carousel's own pans and the app's camera moves leave the ranking alone; a pan of your own re-ranks from
  // the map centre (no 搜尋這個區域 to press, and no note: the map is the context); ◎ ranks from you again.
  assert.equal(s.origin.source, 'you', 'the carousel’s own pans leave the ranking alone');
  await page.evaluate(() => window.__tpbus.view.jumpTo({ zoom: 15.5 }));
  await settled();
  assert.equal((await state()).origin.source, 'you', 'a camera move of the app’s own leaves it alone');
  assert.equal(await page.locator('#home-area').count(), 0, 'no 搜尋這個區域 button');
  // The sheet's top edge as each new ranking is made: the cards it brings may be a line taller, and raise the sheet.
  await page.evaluate(() => {
    let top = 0,
      lat;
    const frame = () => {
      const now = window.__tpbus.homeState.origin?.lat;
      if (now !== lat) window.__rankedAtTop = top;
      lat = now;
      top = document.getElementById('home').getBoundingClientRect().top;
      requestAnimationFrame(frame);
    };
    frame();
  });
  for (let k = 0; k < 2; k++) {
    await page.mouse.move(195, 420);
    await page.mouse.down();
    await page.mouse.move(195, 150, { steps: 12 });
    await page.mouse.up();
    await settled();
  }
  await page.waitForFunction(() => window.__tpbus.homeState.origin?.source === 'area', null, { timeout: 5000 });
  s = await state();
  // The middle of the map you see, between the search bar (the top padding) and the sheet's top edge.
  const [cLon, cLat] = await page.evaluate(() => {
    const v = window.__tpbus.view,
      top = v.padding().top,
      sheetTop = window.__rankedAtTop;
    return v.unproject([innerWidth / 2, (top + sheetTop) / 2]);
  });
  assert.ok(
    Math.abs(s.origin.lat - cLat) < 5e-5 && Math.abs(s.origin.lon - cLon) < 5e-5,
    `ranked from the middle of the visible map (${cLat}, ${cLon}): ${JSON.stringify(s.origin)}`,
  );
  assert.equal(await page.locator('#home-glance [data-home-action="you"]').count(), 0, 'no Back-to-you button: ◎ does it');
  assert.equal(await page.locator('#home-glance .home-note').count(), 0, 'no note for a map-centre origin');
  await page.locator('#locate').click();
  await page.waitForFunction(() => window.__tpbus.homeState.origin?.source === 'you', null, { timeout: 15000 });

  // Heights and tabs: the handle steps peek → mid → full; full shows the tab bar; Back lowers the sheet to peek.
  await page.locator('#home-handle').click();
  await page.waitForFunction(() => window.__tpbus.homeState.detent === 0);
  await page.locator('#home-handle').click();
  await page.waitForFunction(() => window.__tpbus.homeState.detent === -1);
  await page.locator('#home-tabbar').waitFor({ state: 'visible', timeout: 5000 }); // shown once the settle passes halfway to full
  await page.locator('#home-tab-recent').click();
  // 最近: the stop opened above, with a way to clear it.
  assert.equal(await page.locator(`#home-panel .hr[data-loc="${starId}"]`).count(), 1, 'the opened stop is in 最近');
  await page.locator('#home-panel [data-home-action="clear-recents"]').click();
  assert.match(await page.locator('#home-panel').innerText(), /Stops and routes you open appear here/);
  await page.locator('#home-tab-nearby').click();
  assert.ok((await page.locator('#home-panel .hr').count()) > 3, 'the 附近 tab lists the nearby sides');
  await page.goBack(); // browser Back: the raised sheet is a consumable Back target
  await page.waitForFunction(() => window.__tpbus.homeState.detent === 1, null, { timeout: 5000 });
  assert.equal(await page.evaluate(() => window.__tpbus.screen), 'map');

  // Put away (#465): a drag down from peek past half its height puts the sheet below the screen's edge; the Nearby FAB brings it back at
  // peek without moving the map or ranking from a new fix, and Back does the same. The FAB shows only while the sheet is away.
  const putAway = async () => {
    await page.waitForTimeout(400); // the sheet at rest at peek
    const hb = await page.locator('#home-handle').boundingBox();
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    for (let k = 1; k <= 12; k++) await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 + k * 20, { steps: 2 });
    await page.mouse.up();
    await page.waitForFunction(() => window.__tpbus.homeState.detent === 2, null, { timeout: 5000 });
    await page.locator('#home-fab').waitFor({ state: 'visible', timeout: 5000 });
  };
  const mapNow = () =>
    page.evaluate(() => {
      const c = window.__tpbus.view.camera();
      return { center: c.center.map(v => v.toFixed(6)), zoom: c.zoom.toFixed(3), origin: JSON.stringify(window.__tpbus.homeState.origin) };
    });
  assert.equal(await page.locator('#home-fab').isVisible(), false, 'no Nearby FAB while the sheet shows');
  const before = await mapNow();
  await putAway();
  s = await state();
  assert.equal(s.polling, '', 'no live times for a sheet off the screen');
  assert.equal(s.marks.active, null, 'the card in view is not marked once the carousel is gone');
  assert.equal(await page.locator('#home').isVisible(), false);
  assert.equal(await page.evaluate(() => document.getElementById('home').inert), true);
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--home-h').trim()), '0px');
  assert.equal(await page.locator('#home-fab').getAttribute('aria-label'), 'Bring back the stops panel');
  assert.notEqual(
    await page.locator('#home-fab').getAttribute('aria-label'),
    await page.locator('#locate').getAttribute('aria-label'),
    'the Nearby FAB is not ◎',
  );
  const boxes = await page.evaluate(() =>
    ['home-fab', 'locate']
      .map(id => document.getElementById(id).getBoundingClientRect().toJSON())
      .concat(
        [...document.querySelectorAll('.maplibregl-ctrl-attrib, .maplibregl-ctrl-bottom-right, .maplibregl-ctrl-bottom-left')]
          .map(e => e.getBoundingClientRect().toJSON())
          .filter(r => r.width && r.height),
      ),
  );
  const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  for (const r of boxes.slice(0, 2)) assert.ok(r.width >= 44 && r.height >= 44, `a 44 px target: ${JSON.stringify(r)}`);
  // Each FAB against the other and the map's attribution (whose own boxes nest inside one another).
  for (const [i, r] of boxes.slice(0, 2).entries())
    for (const o of boxes.slice(i + 1)) assert.ok(!overlap(r, o), `the FABs and attribution keep clear: ${JSON.stringify([r, o])}`);
  assert.ok(boxes[0].bottom <= 780 && boxes[0].top >= 0, 'the Nearby FAB is on screen');
  await page.goBack(); // Back brings a put-away sheet back to peek before it would leave the app
  await page.waitForFunction(() => window.__tpbus.homeState.detent === 1, null, { timeout: 5000 });
  await page.locator('#home-fab').waitFor({ state: 'hidden', timeout: 5000 });
  assert.equal(await page.evaluate(() => window.__tpbus.screen), 'map');
  await putAway();
  await page.locator('#home-fab').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__tpbus.homeState.detent === 1 && window.__tpbus.homeState.polling !== '', null, {
    timeout: 5000,
  });
  await page.locator('#home-fab').waitFor({ state: 'hidden', timeout: 5000 });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'home-handle', 'focus follows the sheet back');
  assert.equal(await page.evaluate(() => document.getElementById('home').inert), false);
  await page.waitForTimeout(400); // the settle
  assert.deepEqual(await mapNow(), before, 'putting the sheet away and back never moves the map or re-ranks it');

  // Stop view has no peek (docs/stop-sheet-peek-design.md): dragging a stop below mid closes it, flat over the stop, and the sheet ranks
  // around the side left, pinned as card 0, until ◎. A stop ~2 km away, not a card here.
  const farId = await page.evaluate(
    ([lat, lon]) => {
      const t = window.__tpbus,
        shown = new Set(t.homeState.carousel);
      const d = l => Math.hypot((l.lat - lat) * 111_000, (l.lon - lon) * 101_000);
      return Object.values(t.index.locations).find(l => l.id.startsWith('tpe:') && !shown.has(l.id) && d(l) > 1500 && d(l) < 2500)?.id;
    },
    [YOU.latitude, YOU.longitude],
  );
  assert.ok(farId, 'a stop about 2 km away');
  await page.evaluate(id => window.__tpbus.openFavorite(id), farId);
  await page.waitForFunction(id => window.__tpbus.selLoc === id && window.__tpbus.place, farId, { timeout: 15000 });
  await page.waitForTimeout(800); // the open settle
  await page.evaluate(() => {
    const ctl = window.__tpbus.ctl;
    ctl.setDragging(true);
    ctl.setP(0.6);
    ctl.setDragging(false);
    ctl.release(900); // a fling down from mid
  });
  await page.waitForFunction(() => window.__tpbus.screen === 'map' && document.getElementById('sheet').hidden, null, { timeout: 5000 });
  s = await state();
  assert.equal(s.origin.source, 'stop', JSON.stringify(s.origin));
  assert.equal(s.carousel[0], farId, 'the side left is card 0');
  assert.equal(s.active, 0, 'and it is the card in view');
  assert.equal(s.marks.active, farId);
  const cam = await page.evaluate(() => {
    const c = window.__tpbus.view.camera();
    return { pitch: c.pitch, bearing: c.bearing, center: c.center };
  });
  const far = await page.evaluate(id => window.__tpbus.index.locations[id], farId);
  assert.ok(cam.pitch < 0.5 && Math.abs(cam.bearing) < 0.5, `flat and north up: ${JSON.stringify(cam)}`);
  assert.ok(Math.hypot(cam.center[0] - far.lon, cam.center[1] - far.lat) < 0.001, 'flattened in place over the stop');
  assert.match(await page.locator('#home-glance .home-note').innerText(), /^Near /);
  await page.locator('#locate').click();
  await page.waitForFunction(() => window.__tpbus.homeState.origin?.source === 'you', null, { timeout: 15000 });

  // Launch with no stop at hand: past 800 m the sheet says how far the nearest is and lists it; far from all of them it says so. Neither
  // stays on "Loading stop data…", nor stops the launch.
  const south = await page.evaluate(() =>
    Object.values(window.__tpbus.index.locations)
      .filter(l => l.lat > 24 && l.lon > 121)
      .reduce((a, b) => (b.lat < a.lat ? b : a)),
  );
  for (const [latitude, longitude, said] of [
    [south.lat - 0.012, south.lon, /No stops in our data within 800.*The nearest is about 1\.\d.*Nearest stops/s],
    [37.77, -122.42, /No stops near you in our data/],
  ]) {
    const c = await browser.newContext({ geolocation: { latitude, longitude }, permissions: ['geolocation'], locale: 'en-US' });
    const p = await c.newPage();
    p.on('pageerror', e => errors.push(String(e)));
    await p.goto(url.href);
    await p.waitForFunction(re => new RegExp(re, 's').test(document.getElementById('home-glance')?.textContent ?? ''), said.source, {
      timeout: 30000,
    });
    await c.close();
  }

  assert.deepEqual(errors, []);
  console.log(
    'zero-state sheet: launch ranking, carousel pans only when hidden, search-this-area offer, heights, tabs, Back, put away and back, and a stop closing into card 0',
  );
} finally {
  await browser.close();
}
