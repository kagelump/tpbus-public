// Nearby journey (#6, restored from the removed issue6-flow): the map is the nearby surface.
// With a fake device location: launch asks nothing until ◎; ◎ asks once, ranks the nearby stops locally (the zero-state sheet),
// centres on you with the "you" dot and announces it, then follows the watch. A label tap opens the boarding side nearest you
// (bestSideForUser); a dot tap opens its own side. Denied, unavailable and timed-out fixes show one dismissible hint card with
// a search or retry path (failNearby); an invalid fix shows the "invalid" card at once (#423). A ◎ superseded by opening a stop paints nothing. With permission already granted, launch takes a
// fix on its own (#118) and ◎ reuses it without asking again.
// Assertions read window.__tpbus (location, nearbyOrigin, homeState, selLoc) and the DOM, not the map implementation.
//   npm run dev -- --host 127.0.0.1 --port 5199 --strictPort
//   node e2e/nearby-journey.mjs http://127.0.0.1:5199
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
const errors = [];

/** A fake device: the permission state the page reads, one-shot requests the flow answers in order, and watches it pushes fixes into. */
const fakeDevice = perm => {
  const st = { perm, calls: 0, onces: [], watches: new Map(), nextId: 1, watchedAt: 0 };
  const query = navigator.permissions?.query?.bind(navigator.permissions);
  Object.defineProperty(navigator, 'permissions', {
    configurable: true,
    value: { query: async d => (d?.name === 'geolocation' ? { state: st.perm } : query(d)) },
  });
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: {
      getCurrentPosition(ok, err, opts) {
        st.calls++;
        st.onces.push({ ok, err, opts });
      },
      watchPosition(ok, err) {
        st.watchedAt ||= Date.now();
        st.watches.set(st.nextId, { ok, err });
        return st.nextId++;
      },
      clearWatch(id) {
        st.watches.delete(id);
      },
    },
  });
  const pos = c => ({ coords: { accuracy: 20, ...c }, timestamp: Date.now() });
  window.__geo = {
    st,
    resolve: c => st.onces.shift().ok(pos(c)),
    reject: code => st.onces.shift().err({ code, message: 'fake' }),
    push: c => [...st.watches.values()].forEach(w => w.ok(pos(c))),
  };
};

async function makePage(perm = 'prompt') {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(fakeDevice, perm);
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus?.index && !document.getElementById('loading'), null, { timeout: 60000 });
  return page;
}
const geo = (page, fn, arg) => page.evaluate(([f, a]) => window.__geo[f](a), [fn, arg]);
const loc = page => page.evaluate(() => window.__tpbus.location);
const calls = page => page.evaluate(() => window.__geo.st.calls);
const metres = (a, b) => Math.hypot((a.lon - b.lon) * 111320 * Math.cos((25 * Math.PI) / 180), (a.lat - b.lat) * 110574);
/** Wait until the app's camera has come to rest: nothing is moving it (view.moving(), AppCamera) and three readings 150 ms apart agree.
 *  Two readings were not enough: a busy headless main thread can hold a flight still for a frame or two, mid-way (as in locate-fab). */
async function settled(page) {
  let last = null,
    same = 0;
  for (let i = 0; i < 120; i++) {
    const { c, moving } = await page.evaluate(() => ({
      c: window.__tpbus.location.camera,
      moving: window.__tpbus.view.moving() || window.__tpbus.diagnostics.cameraAnimating(),
    }));
    same = !moving && last && JSON.stringify(last) === JSON.stringify(c) ? same + 1 : 0;
    if (same >= 2) return c;
    last = c;
    await page.waitForTimeout(150);
  }
  throw new Error('the camera never came to rest');
}

try {
  // ---- A multi-side place whose nearest side (to a point 5 m from it) is not its first side, with every other side well away, so
  // the choice can only be the nearest side whatever the travel-direction penalty (60 m) does.
  const page = await makePage();
  const target = await page.evaluate(() => {
    const t = window.__tpbus,
      m = (a, b) => Math.hypot((a.lon - b.lon) * 111320 * Math.cos((25 * Math.PI) / 180), (a.lat - b.lat) * 110574);
    for (const p of t.places) {
      const ls = p.locations.filter(l => Number.isFinite(l.lat) && Number.isFinite(l.lon));
      if (ls.length < 2) continue;
      for (const l of ls.slice(1)) {
        const origin = { lat: l.lat + 5 / 110574, lon: l.lon };
        if (ls.every(o => o === l || m(o, origin) > 90)) return { place: p.id, side: l.id, first: ls[0].id, origin };
      }
    }
    return null;
  });
  assert.ok(target, 'the fixture has a multi-side place to test the nearest-side choice with');

  // Launch asks nothing while permission is not decided: no request, no dot, ◎ in its free mode.
  assert.equal(await page.locator('#nearby').count(), 0, 'no nearby modal exists');
  assert.equal(await calls(page), 0, 'launch does not ask for location');
  assert.equal((await loc(page)).you, null);
  assert.equal((await loc(page)).mode, 'free');

  // ◎ asks once, directly; the button pulses while it waits.
  await page.locator('#locate').click();
  assert.match(await page.locator('#a11ystatus').innerText(), /正在取得位置|Getting your location/);
  assert.equal(await calls(page), 1, '◎ requests location directly');
  assert.equal(await page.locator('#locate').getAttribute('aria-busy'), 'true');
  assert.equal((await loc(page)).pending, true);
  await geo(page, 'resolve', { latitude: target.origin.lat, longitude: target.origin.lon });
  await page.waitForFunction(() => window.__tpbus.nearbyOrigin !== null, null, { timeout: 15000 });

  // Success: no card; the sheet ranks the stops nearest you; announced with the short source label.
  assert.equal(await page.locator('#maphint').isHidden(), true, 'success needs no card');
  assert.equal(await page.locator('#locate').getAttribute('aria-busy'), 'false');
  const successText = await page.locator('#a11ystatus').innerText();
  assert.match(successText, /附近 \d+ 個站位，最近：|nearby boarding sides; nearest/i);
  assert.match(successText, /資料來源：|Source:/i, 'success carries the short source label');
  const home = await page.evaluate(() => window.__tpbus.homeState);
  assert.ok(metres(home.origin, target.origin) < 1, `the sheet ranks from the fix (${JSON.stringify(home.origin)})`);
  assert.ok(home.nearby.length >= 2, `the sheet lists the nearby stops (${home.nearby.length})`);
  const ranked = await page.evaluate(
    ([ids, o]) => {
      const t = window.__tpbus,
        side = new Map(t.places.flatMap(p => p.locations.map(l => [l.id, l])));
      return ids.map(id =>
        Math.hypot((side.get(id).lon - o.lon) * 111320 * Math.cos((25 * Math.PI) / 180), (side.get(id).lat - o.lat) * 110574),
      );
    },
    [home.nearby, target.origin],
  );
  assert.ok(ranked[0] < 10, `the nearest side is listed first (${ranked[0].toFixed(1)} m)`);
  assert.ok(
    ranked.every(d => d <= 800 + 1),
    `only stops within reach are listed (${ranked.map(d => d.toFixed(0))})`,
  );

  // Framing: ◎ centres the map on you, north-up and close enough for stop names; the "you" dot is where the fix is.
  const cam = await settled(page);
  assert.ok(metres({ lon: cam.center[0], lat: cam.center[1] }, target.origin) < 3, `the map centres on you (${cam.center})`);
  assert.ok(cam.zoom >= 16, `zoomed in to the nearby stops (${cam.zoom})`);
  assert.equal(Math.round(cam.pitch), 0);
  assert.equal(Math.round(cam.bearing), 0);
  let state = await loc(page);
  assert.equal(state.mode, 'centered');
  assert.match(await page.locator('#locate').getAttribute('class'), /\bcentered\b/);
  assert.ok(state.you && metres({ lon: state.you.lonLat[0], lat: state.you.lonLat[1] }, target.origin) < 1, 'the "you" dot is at the fix');
  assert.equal(state.you.accuracyM, 20);
  assert.equal(state.you.stale, false);
  // ◎ starts following after the answer: the watch moves the dot, not the nearby origin.
  assert.equal(await page.evaluate(() => window.__geo.st.watches.size), 1, 'the watch starts once location is allowed');
  const moved = { latitude: target.origin.lat + 30 / 110574, longitude: target.origin.lon };
  await geo(page, 'push', moved);
  await page.waitForFunction(o => Math.abs(window.__tpbus.location.you.lonLat[1] - o) < 1e-7, moved.latitude);
  assert.ok(
    metres(await page.evaluate(() => window.__tpbus.nearbyOrigin), target.origin) < 1,
    'the nearby origin stays where ◎ was pressed',
  );
  await geo(page, 'push', { latitude: target.origin.lat, longitude: target.origin.lon });
  await page.waitForFunction(o => Math.abs(window.__tpbus.location.you.lonLat[1] - o) < 1e-7, target.origin.lat);

  // A label tap opens the side nearest you, not the place's first side; opening a stop ends nearby mode.
  assert.notEqual(target.side, target.first);
  await page.evaluate(id => window.__tpbus.tapPlace(id), target.place);
  await page.waitForFunction(id => window.__tpbus.place && window.__tpbus.selLoc === id, target.side, { timeout: 15000 });
  assert.equal(await page.evaluate(() => window.__tpbus.nearbyOrigin), null, 'opening a stop ends nearby mode');
  assert.equal(await page.locator('#maphint').isHidden(), true);
  await page.locator('#closeplace').click();
  await page.waitForFunction(() => !window.__tpbus.place, null, { timeout: 10000 });
  // A dot tap opens its own side, however far it is from you.
  await page.evaluate(([id, lid]) => window.__tpbus.tapPlace(id, lid), [target.place, target.first]);
  await page.waitForFunction(id => window.__tpbus.place && window.__tpbus.selLoc === id, target.first, { timeout: 15000 });
  await page.locator('#closeplace').click();
  await page.close();

  // ---- Denied, unavailable and timeout keep a clear manual-search or retry path on one hint card.
  for (const [code, expected, action] of [
    [1, /未允許定位|Location was not allowed/, 'search'],
    [2, /無法取得位置|Could not get your location/, 'locate'],
    [3, /定位逾時|Location timed out/, 'locate'],
  ]) {
    const p = await makePage();
    await p.locator('#locate').click();
    await geo(p, 'reject', code);
    await p.locator('#maphint').waitFor();
    assert.match(await p.locator('#maphinttext').innerText(), expected);
    assert.equal(await p.locator('#maphintaction').isHidden(), false);
    assert.equal(await p.locator('#maphintaction').getAttribute('data-action'), action);
    const st = await loc(p);
    assert.equal(st.pending, false);
    assert.equal(st.you, null, 'no dot without a fix');
    assert.equal(await p.locator('#locate').getAttribute('aria-busy'), 'false');
    assert.deepEqual(await p.evaluate(() => window.__tpbus.hint), {
      kind: 'error',
      reason: ['denied', 'unavailable', 'timeout'][code - 1],
      repeat: 0,
      native: false,
    });
    await p.locator('#maphintaction').click();
    if (action === 'search') {
      assert.equal(await p.evaluate(() => document.activeElement?.id), 'q', 'manual search is focused after denial');
      assert.equal(await p.locator('#maphint').isHidden(), true);
    } else {
      assert.equal(await calls(p), 2, 'retry asks location again');
      assert.equal(await p.locator('#maphint').isHidden(), true, 'the card steps aside while ◎ retries');
      await geo(p, 'reject', code);
      await p.locator('#maphint').waitFor();
      // The card comes back with the same path, and a repeat of the same failure says so (the failure memory survives the retry).
      assert.match(await p.locator('#maphinttext').innerText(), expected);
      assert.match(
        await p.locator('#maphinttext').innerText(),
        /再試一次仍然失敗|The retry also failed/,
        'a repeat failure says the retry failed',
      );
      assert.equal(await p.evaluate(() => window.__tpbus.hint.repeat), 1);
      assert.equal(await p.evaluate(() => document.activeElement?.id), 'maphintaction', 'a retry from the card keeps focus on it');
      // ✕ dismisses the card and leaves the map as it was.
      await p.locator('#maphintclose').click();
      assert.equal(await p.locator('#maphint').isHidden(), true);
      assert.equal(await p.evaluate(() => window.__tpbus.nearbyOrigin), null);
    }
    await p.close();
  }

  // ---- An unusable coordinate from the platform never ranks or paints: the tracker drops it (core/fix-policy) and rejects ◎'s request
  // at once, so the "invalid" card shows with a retry instead of waiting out the 45 s watchdog as "timed out" (#423).
  const invalid = await makePage();
  await invalid.locator('#locate').click();
  await geo(invalid, 'resolve', { latitude: Number.NaN, longitude: 121.5 });
  await invalid.locator('#maphint').waitFor({ timeout: 2000 });
  assert.match(await invalid.locator('#maphinttext').innerText(), /取得的位置無效|The location received was invalid/);
  assert.equal(await invalid.locator('#maphintaction').getAttribute('data-action'), 'locate');
  state = await loc(invalid);
  assert.equal(state.fix, null);
  assert.equal(state.you, null);
  assert.equal(state.pending, false);
  assert.equal(await invalid.locator('#locate').getAttribute('aria-busy'), 'false');
  assert.deepEqual(await invalid.evaluate(() => window.__tpbus.hint), { kind: 'error', reason: 'invalid', repeat: 0, native: false });
  assert.equal(await invalid.evaluate(() => window.__tpbus.nearbyOrigin), null);
  await invalid.close();

  // ---- A superseded request cannot paint a stale result: opening a stop while ◎ waits clears nearby first.
  const stale = await makePage();
  await stale.locator('#locate').click();
  await stale.evaluate(id => window.__tpbus.selectPlace(id), target.place);
  await geo(stale, 'resolve', { latitude: target.origin.lat, longitude: target.origin.lon });
  await stale.waitForTimeout(300);
  assert.equal(await stale.evaluate(() => window.__tpbus.nearbyOrigin), null, 'a stale fix must not repaint nearby');
  assert.equal(await stale.locator('#maphint').isHidden(), true);
  assert.equal(await stale.locator('#locate').getAttribute('aria-busy'), 'false');
  await stale.close();

  // ---- Permission already granted: launch takes a fix on its own (a quick one-shot plus the watch) and shows the dot; ◎ then reuses
  // that fresh fix without asking the device again.
  const granted = await makePage('granted');
  await granted.waitForFunction(() => window.__geo.st.watches.size === 1 && window.__geo.st.onces.length === 1, null, { timeout: 15000 });
  assert.equal(await granted.evaluate(() => window.__geo.st.onces[0].opts.maximumAge), 60000, 'the launch one-shot takes a cached fix');
  await geo(granted, 'resolve', { latitude: target.origin.lat, longitude: target.origin.lon, accuracy: 15 });
  await granted.waitForFunction(() => window.__tpbus.location.you !== null);
  state = await loc(granted);
  assert.equal(state.fix.accuracy, 15);
  assert.equal(state.mode, 'free', 'launch centres the map but does not take the ◎ modes');
  await granted.locator('#locate').click();
  await granted.waitForFunction(() => window.__tpbus.nearbyOrigin !== null, null, { timeout: 15000 });
  assert.equal(await calls(granted), 1, '◎ reuses the fresh launch fix');
  assert.equal((await loc(granted)).mode, 'centered');
  await granted.close();

  // Permission granted but no fix comes: ◎ times out (12 s) while the launch's own wait (20 s) is still running. The card says so, and
  // the sheet no longer says it is getting your location; a retry says it again.
  const silent = await makePage('granted');
  const locating = () => silent.locator('#home-glance .home-note').filter({ hasText: /正在取得位置|Getting your location/ });
  await silent.waitForFunction(() => window.__geo.st.watchedAt > 0, null, { timeout: 15000 });
  // However long the page took to load, the launch wait has only just begun by its clock: ◎ always gives up inside it.
  await silent.evaluate(() => {
    const now = Date.now.bind(Date),
      late = now() - window.__geo.st.watchedAt;
    Date.now = () => now() - late;
  });
  await silent.locator('#locate').click();
  await locating().waitFor({ timeout: 2000 });
  await silent.locator('#maphint').waitFor({ timeout: 15000 });
  assert.match(await silent.locator('#maphinttext').innerText(), /定位逾時|Location timed out/);
  assert.ok(await silent.evaluate(() => Date.now() - window.__geo.st.watchedAt < 19000), 'still inside the launch wait');
  assert.equal(await locating().count(), 0, 'the sheet does not claim a fix is on its way after ◎ gave up');
  await silent.locator('#maphintaction').click();
  await locating().waitFor({ timeout: 2000 });
  await silent.close();

  assert.deepEqual(errors, []);
  console.log('ok: nearby journey (ranking, framing, dot, nearest side, failure hints, stale guard, launch fix)');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
