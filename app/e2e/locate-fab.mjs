// The locate button (◎) with a fake device fix and compass: the cycle free → centred (2D, north-up on
// you) → 3D (tilted, facing the compass, following each fix and turn) → back to 2D, a drag handing the map back (free), and the 3D
// choice remembered for the next ◎. In a route, ◎ (locateInRoute) moves the map to you and stays in the route; a failure there is a toast,
// not the nearby card. Compass readings are dispatched as deviceorientation events, with no permission prompt (as on Android).
// With only an approximate location allowed (a fake of the Android app's location plugin), ◎ shows the area and says what is off.
// Assertions read window.__tpbus (location, screen, route) and the DOM, not the map implementation.
//   npm run dev -- --host 127.0.0.1 --port 5199 --strictPort
//   node e2e/locate-fab.mjs http://127.0.0.1:5199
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
const W = 390,
  H = 780;

/** A fake device (as in nearby-journey): the permission state, one-shots the flow answers, and watches it pushes fixes into. */
const fakeDevice = perm => {
  const st = { perm, calls: 0, onces: [], watches: new Map(), nextId: 1 };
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
        st.watches.set(st.nextId, { ok, err });
        return st.nextId++;
      },
      clearWatch(id) {
        st.watches.delete(id);
      },
    },
  });
  // No iOS motion prompt: the compass listens at once, as on Android.
  Object.defineProperty(DeviceOrientationEvent, 'requestPermission', { value: undefined });
  const pos = ({ ageMs = 0, ...c }) => ({ coords: { accuracy: 10, ...c }, timestamp: Date.now() - ageMs });
  window.__geo = {
    st,
    resolve: c => st.onces.shift().ok(pos(c)),
    reject: code => st.onces.shift().err({ code, message: 'fake' }),
    push: c => [...st.watches.values()].forEach(w => w.ok(pos(c))),
    heading: h => {
      const abs = 'ondeviceorientationabsolute' in window,
        ev = new Event(abs ? 'deviceorientationabsolute' : 'deviceorientation');
      Object.assign(ev, abs ? { alpha: (360 - h) % 360, absolute: true } : { webkitCompassHeading: h });
      dispatchEvent(ev);
    },
  };
};

/** The Android app's TPBusLocation plugin, for a person who allows only an approximate location: one area, measured minutes ago. */
const fakeApproximateApp = at => {
  const listeners = {},
    fix = more => ({ ...at, accuracy: 2000, takenAt: Date.now() - 240_000, approximate: true, ...more });
  const answers = {
    checkPermissions: async () => ({ location: 'granted' }),
    getCurrentPosition: async () => fix(),
    startWatch: async () => {},
    stopWatch: async () => {},
  };
  const promises = Object.keys(answers).map(name => ({ name, rtype: 'promise' }));
  window.CapacitorCustomPlatform = { name: 'android' };
  window.Capacitor = {
    PluginHeaders: [{ name: 'TPBusLocation', methods: [...promises, { name: 'addListener', rtype: 'callback' }] }],
    nativePromise: (plugin, name) => (plugin === 'TPBusLocation' ? answers[name]() : Promise.reject(new Error('not faked'))),
    nativeCallback: (plugin, name, { eventName }, fn) => ((listeners[eventName] ??= []).push(fn), eventName),
  };
  window.__pushFix = more => listeners.fix.forEach(fn => fn(fix(more)));
};

async function makePage(perm) {
  const page = await browser.newPage({ viewport: { width: W, height: H }, hasTouch: false });
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(fakeDevice, perm);
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus?.index && !document.getElementById('loading'), null, { timeout: 60000 });
  return page;
}
const geo = (page, fn, arg) => page.evaluate(([f, a]) => window.__geo[f](a), [fn, arg]);
const loc = page => page.evaluate(() => window.__tpbus.location);
const metres = (a, b) => Math.hypot((a.lon - b.lon) * 111320 * Math.cos((25 * Math.PI) / 180), (a.lat - b.lat) * 110574);
const at = c => ({ lon: c.center[0], lat: c.center[1] });
const bearingOff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
/** The app's camera once it has come to rest: nothing is moving it (view.moving(), AppCamera) and three readings 150 ms apart agree. Two
 *  readings were not enough: a busy headless main thread can hold a flight still for a frame or two, mid-way. */
async function settled(page) {
  let last = null,
    same = 0;
  for (let i = 0; i < 120; i++) {
    const { c, moving } = await page.evaluate(() => ({
      c: window.__tpbus.location.camera,
      // view.moving() covers MapLibre eases and gestures; the app's own camera tweens jump once per frame, so ask AppCamera too.
      moving: window.__tpbus.view.moving() || window.__tpbus.diagnostics.cameraAnimating(),
    }));
    same = !moving && last && JSON.stringify(last) === JSON.stringify(c) ? same + 1 : 0;
    if (same >= 2) return c;
    last = c;
    await page.waitForTimeout(150);
  }
  throw new Error('the camera never came to rest');
}
const button = async page => ({
  cls: await page.locator('#locate').getAttribute('class'),
  label: await page.locator('#locate').getAttribute('aria-label'),
  compass: await page.locator('#locate svg:not(.icon)').count(), // the compass; the 2D locate glyph is an svg.icon too
});

try {
  // ---- Permission granted: launch follows the device and shows the dot; ◎ starts free.
  const page = await makePage('granted');
  const here = await page.evaluate(() => {
    const l = window.__tpbus.places.flatMap(p => p.locations).find(l => Number.isFinite(l.lat) && Number.isFinite(l.lon));
    return { lat: l.lat + 20 / 110574, lon: l.lon };
  });
  const F = { latitude: here.lat, longitude: here.lon };
  await page.waitForFunction(() => window.__geo.st.onces.length === 1 && window.__geo.st.watches.size === 1, null, { timeout: 15000 });
  await geo(page, 'resolve', F);
  await page.waitForFunction(() => window.__tpbus.location.fix !== null);
  let b = await button(page);
  assert.equal((await loc(page)).mode, 'free');
  assert.match(b.label, /顯示附近站牌|Show nearby stops/);
  assert.doesNotMatch(b.cls, /\bcentered\b|\bmode3d\b/);
  // A compass turn turns the dot's cone, not the free map.
  await settled(page);
  await geo(page, 'heading', 40);
  await page.waitForFunction(() => Math.abs(window.__tpbus.location.heading - 40) < 0.5);
  assert.ok(bearingOff((await settled(page)).bearing, 0) < 0.5, 'the free map does not turn with the compass');

  // The 3D view's pitch is the renderers' tilted level (52°, as on iOS: core/fit's TILTED_PITCH_DEG, locate-cycle's MAP3D_PITCH).
  const tilted = 52;
  // free → centred: north-up 2D on you, from the fix already in hand.
  await page.evaluate(() => localStorage.removeItem('tpbus.launchView.v1')); // so the check below sees ◎'s own write
  await page.locator('#locate').click();
  await page.waitForFunction(() => window.__tpbus.location.mode === 'centered', null, { timeout: 15000 });
  let cam = await settled(page);
  assert.ok(metres(at(cam), here) < 3, `centred on you (${cam.center})`);
  assert.equal(Math.round(cam.pitch), 0);
  assert.ok(bearingOff(cam.bearing, 0) < 0.5);
  assert.ok(cam.zoom >= 16);
  b = await button(page);
  assert.match(b.cls, /\bcentered\b/);
  assert.doesNotMatch(b.cls, /\bmode3d\b/);
  assert.match(b.label, /切換為 3D 視角|Switch to the 3D view/);
  assert.equal(await page.evaluate(() => window.__geo.st.calls), 1, 'the fresh launch fix answers ◎');
  // ◎'s move is remembered for the next launch (core/launch-view), as a gesture's is, once the map has rested.
  const saved = await page.waitForFunction(() => JSON.parse(localStorage.getItem('tpbus.launchView.v1') || 'null')?.camera, null, {
    timeout: 5000,
  });
  assert.ok(metres(at(await saved.jsonValue()), here) < 3, 'the launch view remembers the centred camera');

  // centred → 3D: tilted, closer, facing the compass, still on you.
  await page.locator('#locate').click();
  assert.equal((await loc(page)).mode, '3d');
  assert.match(await page.locator('#a11ystatus').innerText(), /3D 視角|3D view/);
  cam = await settled(page);
  assert.equal(Math.round(cam.pitch), tilted);
  assert.ok(cam.zoom >= 17, `3D zooms in (${cam.zoom})`);
  assert.ok(bearingOff(cam.bearing, 40) < 0.5, `3D faces the compass (${cam.bearing})`);
  assert.ok(metres(at(cam), here) < 3);
  b = await button(page);
  assert.match(b.cls, /\bmode3d\b/);
  assert.equal(b.compass, 1, 'the button shows the compass in 3D');
  assert.match(b.label, /回到 2D 視角|Back to the 2D view/);

  // In 3D the map turns with the compass (followHeading) and keeps you centred as you move (applyUserCamera).
  await geo(page, 'heading', 100);
  cam = await settled(page);
  assert.ok(bearingOff(cam.bearing, 100) < 0.5, `the 3D map turns with the compass (${cam.bearing})`);
  const here2 = { lat: here.lat + 40 / 110574, lon: here.lon };
  await geo(page, 'push', { latitude: here2.lat, longitude: here2.lon });
  await page.waitForFunction(lat => Math.abs(window.__tpbus.location.fix.lat - lat) < 1e-9, here2.lat);
  cam = await settled(page);
  assert.ok(metres(at(cam), here2) < 3, `3D follows the new fix (${metres(at(cam), here2).toFixed(1)} m off)`);
  assert.equal(Math.round(cam.pitch), tilted);

  // 3D → 2D: flat and north-up again, on you.
  await page.locator('#locate').click();
  assert.equal((await loc(page)).mode, 'centered');
  assert.match(await page.locator('#a11ystatus').innerText(), /已回到 2D 視角|Back to the 2D view/);
  cam = await settled(page);
  assert.equal(Math.round(cam.pitch), 0);
  assert.ok(bearingOff(cam.bearing, 0) < 0.5);
  assert.ok(metres(at(cam), here2) < 3);
  b = await button(page);
  assert.match(b.cls, /\bcentered\b/);
  assert.equal(b.compass, 0);
  // A compass turn no longer turns the 2D map.
  await geo(page, 'heading', 160);
  await page.waitForFunction(() => Math.abs(window.__tpbus.location.heading - 160) < 0.5);
  assert.ok(bearingOff((await settled(page)).bearing, 0) < 0.5);

  // A drag hands the map back: ◎ returns to free.
  const drag = async () => {
    await page.mouse.move(W / 2, 220);
    await page.mouse.down();
    for (let k = 1; k <= 10; k++) await page.mouse.move(W / 2 - k * 8, 220 + k * 4);
    await page.mouse.up();
    await page.waitForFunction(() => window.__tpbus.location.mode === 'free', null, { timeout: 5000 });
  };
  await drag();
  assert.doesNotMatch((await button(page)).cls, /\bcentered\b/);

  // The 3D choice is remembered: after a drag out of 3D, the next ◎ goes straight back to 3D.
  await page.locator('#locate').click();
  await page.waitForFunction(() => window.__tpbus.location.mode === 'centered', null, { timeout: 15000 });
  await page.locator('#locate').click();
  assert.equal((await loc(page)).mode, '3d');
  await settled(page);
  await drag();
  await page.locator('#locate').click();
  await page.waitForFunction(() => window.__tpbus.location.mode === '3d', null, { timeout: 15000 });
  cam = await settled(page);
  assert.equal(Math.round(cam.pitch), tilted, 'one ◎ resumes the remembered 3D view');
  assert.ok(bearingOff(cam.bearing, 160) < 0.5);
  // The route opens from 3D, with no drag first: ◎ on it still locates in the route (the other cases below run from a free map).
  await page.evaluate(() => window.__tpbus.openRouteDetail('tpe:R810', 0));
  await page.waitForFunction(() => window.__tpbus.screen === 'route' && window.__tpbus.route, null, { timeout: 15000 });
  await page.evaluate(() => window.__tpbus.ctl.settle(1));
  await page.locator('#locate').click();
  await page.waitForFunction(
    () => /地圖已移到你的位置|Map moved to your location/.test(document.getElementById('a11ystatus').innerText),
    null,
    { timeout: 15000 },
  );
  assert.equal((await loc(page)).mode, 'free', '◎ on a route left the 3D follow, not toggled 2D/3D');
  assert.equal(await page.evaluate(() => window.__tpbus.screen), 'route');
  await settled(page);

  // ---- ◎ while a route is open: the map moves to you; the route stays open and the recenter button brings it back.
  await page.evaluate(() => window.__tpbus.openRouteDetail('tpe:R810', 0));
  await page.waitForFunction(() => window.__tpbus.screen === 'route' && window.__tpbus.route, null, { timeout: 15000 });
  await page.evaluate(() => window.__tpbus.ctl.settle(1)); // the sheet at its peek: ◎ shows above it (it fades as the sheet rises)
  await page.locator('#locate').waitFor({ state: 'visible' });
  const routeCam = await settled(page);
  const far = { lat: here.lat + 600 / 110574, lon: here.lon + 600 / 100900 }; // somewhere the route frame does not centre on
  await geo(page, 'push', { latitude: far.lat, longitude: far.lon });
  await page.waitForFunction(lat => Math.abs(window.__tpbus.location.fix.lat - lat) < 1e-9, far.lat);
  assert.ok(metres(at(await settled(page)), far) > 50, 'a fix alone does not move the route view');
  const callsBefore = await page.evaluate(() => window.__geo.st.calls);
  await page.locator('#locate').click();
  await page.waitForFunction(
    () => /地圖已移到你的位置|Map moved to your location/.test(document.getElementById('a11ystatus').innerText),
    null,
    {
      timeout: 15000,
    },
  );
  cam = await settled(page);
  assert.ok(metres(at(cam), far) < 3, `◎ in a route centres on you (${metres(at(cam), far).toFixed(1)} m off)`);
  assert.ok(cam.zoom >= 15 && cam.zoom >= routeCam.zoom - 1e-6, `at least street zoom (${cam.zoom})`);
  const after = await page.evaluate(() => ({
    screen: window.__tpbus.screen,
    route: window.__tpbus.route?.routeId,
    origin: window.__tpbus.nearbyOrigin,
  }));
  assert.deepEqual(after, { screen: 'route', route: 'tpe:R810', origin: null }, 'the route stays open; no nearby search');
  assert.equal(await page.locator('#maphint').isHidden(), true);
  assert.equal(await page.evaluate(() => window.__geo.st.calls), callsBefore, 'the fresh watched fix answers ◎');
  assert.equal(await page.locator('#locate').getAttribute('aria-busy'), 'false');
  assert.equal(await page.locator('#route-recenter').isHidden(), false, 'the recenter button offers the route back');
  await page.close();

  // ---- No fix in time, then one after all: the card goes when it arrives. Fixes that stop then turn the dot grey by themselves.
  const late = await makePage('granted');
  await late.waitForFunction(() => window.__geo.st.watches.size === 1, null, { timeout: 15000 });
  await late.locator('#locate').click();
  await late.locator('#maphint').waitFor({ timeout: 20000 });
  assert.match(await late.locator('#maphinttext').innerText(), /定位逾時|Location timed out/);
  await geo(late, 'heading', 40);
  await geo(late, 'push', { ...F, ageMs: 26000 });
  await late.locator('#maphint').waitFor({ state: 'hidden', timeout: 5000 });
  assert.equal((await loc(late)).you.stale, false);
  assert.equal(await late.locator('.you.stale').count(), 0);
  await late.locator('.you.stale').waitFor({ state: 'attached', timeout: 10000 }); // no event: its age alone
  await geo(late, 'push', F);
  await late.waitForFunction(() => !document.querySelector('.you.stale'), null, { timeout: 5000 });
  await late.close();

  // ---- Only an approximate location allowed: ◎ answers at once with the area and its stops, says what is off, and does not send the
  // person into the open. The card stays while fixes are approximate, and goes with the first precise one.
  const area = await browser.newPage({ viewport: { width: W, height: H } });
  area.on('pageerror', e => errors.push(String(e)));
  await area.addInitScript(fakeApproximateApp, here);
  await area.goto(url.href);
  await area.waitForFunction(() => window.__tpbus?.index && !document.getElementById('loading'), null, { timeout: 60000 });
  await area.locator('#home .home-note.coarse').first().waitFor({ timeout: 15000 });
  assert.doesNotMatch((await area.locator('#home .home-note').allInnerTexts()).join(), /空曠|in the open/);
  await area.locator('#locate').click();
  await area.locator('#maphint').waitFor({ timeout: 5000 }); // not the 12 s a precise fix may take
  assert.match(await area.locator('#maphinttext').innerText(), /「精確位置」已關閉|Precise Location is off/);
  assert.match(await area.locator('#maphintaction').innerText(), /開啟設定|Open Settings/);
  const areaCam = await settled(area);
  assert.ok(metres(at(areaCam), here) < 50 && areaCam.zoom > 12 && areaCam.zoom < 13, `the whole area shows (zoom ${areaCam.zoom})`);
  await area.evaluate(() => window.__pushFix());
  assert.equal(await area.locator('#maphint').isVisible(), true);
  // An area is not "on you": ◎ again asks again, rather than going on to a street-level 3D view of its middle.
  await area.locator('#maphintclose').click();
  await area.locator('#locate').click();
  await area.locator('#maphint').waitFor({ timeout: 5000 });
  const again = await settled(area);
  assert.ok(Math.abs(again.zoom - areaCam.zoom) < 0.1 && again.pitch < 1, `◎ again keeps the area (zoom ${again.zoom})`);
  await area.evaluate(() => window.__pushFix({ accuracy: 10, takenAt: Date.now(), approximate: false }));
  await area.locator('#maphint').waitFor({ state: 'hidden', timeout: 5000 });
  assert.equal(await area.locator('#home .home-note.coarse').count(), 0);
  await area.locator('#locate').click(); // now precise: ◎ goes to the person
  assert.ok((await settled(area)).zoom >= 16);
  await area.close();

  // ---- Location not allowed yet: no "Location is off" note on the sheet; ◎ is slashed and says so, a fix on its way is
  // not shown as off, and the fix puts ◎ back.
  const off = await makePage('prompt');
  await off.waitForFunction(() => document.getElementById('locate').classList.contains('off'), null, { timeout: 15000 });
  assert.match(await off.locator('#locate').getAttribute('aria-label'), /定位未開啟|Location off/);
  assert.equal(await off.locator('#locate').getAttribute('data-icon'), 'locate-off');
  assert.equal(await off.locator('#home .home-note').count(), 0, 'no location-off note on the sheet');
  assert.equal(await off.locator('#home [data-home-action="locate"], #home [data-home-action="settings"]').count(), 0);
  await off.locator('#locate').click();
  await off.waitForFunction(() => window.__geo.st.onces.length === 1);
  assert.doesNotMatch(await off.locator('#locate').getAttribute('class'), /\boff\b/, 'a fix on its way is not location off');
  await off.evaluate(() => (window.__geo.st.perm = 'granted'));
  await geo(off, 'resolve', F);
  await off.waitForFunction(() => window.__tpbus.location.fix !== null);
  assert.equal(await off.locator('#locate').getAttribute('data-icon'), 'locate');
  assert.doesNotMatch(await off.locator('#locate').getAttribute('aria-label'), /定位未開啟|Location off/);
  await off.close();

  // ---- The first ◎ of a visitor in a city whose stops are not loaded (the fixture has Taipei's only): the map goes there at once.
  const visitor = await makePage('prompt');
  const zuoying = { lat: 22.6874, lon: 120.3075 };
  await visitor.locator('#locate').click();
  await visitor.waitForFunction(() => window.__geo.st.onces.length === 1);
  await visitor.evaluate(() => (window.__geo.st.perm = 'granted'));
  await geo(visitor, 'resolve', { latitude: zuoying.lat, longitude: zuoying.lon });
  await visitor.waitForFunction(() => window.__tpbus.location.mode === 'centered', null, { timeout: 15000 });
  assert.ok(metres(at(await settled(visitor)), zuoying) < 3, 'one ◎ takes the map to another city');
  assert.match(await visitor.locator('#a11ystatus').innerText(), /地圖已移到你的位置|Map moved to your location/);
  await visitor.close();

  // ---- ◎ in a route without permission: the OS prompt is asked; a refusal is a short toast and the route stays.
  const denied = await makePage('prompt');
  await denied.evaluate(() => window.__tpbus.openRouteDetail('tpe:R810', 0));
  await denied.waitForFunction(() => window.__tpbus.screen === 'route' && window.__tpbus.route, null, { timeout: 15000 });
  await denied.evaluate(() => window.__tpbus.ctl.settle(1));
  await denied.locator('#locate').waitFor({ state: 'visible' });
  await denied.locator('#locate').click();
  await denied.waitForFunction(() => window.__geo.st.onces.length === 1);
  assert.equal(await denied.locator('#locate').getAttribute('aria-busy'), 'true');
  await geo(denied, 'reject', 1);
  await denied.locator('#toast').waitFor();
  assert.match(await denied.locator('#toast').innerText(), /未允許定位|Location was not allowed/);
  assert.equal(await denied.locator('#maphint').isHidden(), true, 'no nearby card in a route');
  assert.equal(await denied.locator('#locate').getAttribute('aria-busy'), 'false');
  assert.equal(await denied.evaluate(() => window.__tpbus.screen), 'route');
  assert.equal((await loc(denied)).you, null);
  await denied.close();

  assert.deepEqual(errors, []);
  console.log(
    'ok: ◎ cycle free → centred → 3D → 2D, drag to free, remembered 3D, slashed ◎ without location, the first ◎ in another city, a late fix, a dot gone grey, an approximate location, ◎ in a route',
  );
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
