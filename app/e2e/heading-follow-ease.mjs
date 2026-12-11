// In the 3D follow mode the map turns with the compass, which reports many times a second. A movement ends only when an ease reaches
// a reading's bearing, never half way because the next compass reading interrupted it. On gl the turn is one continuous movement: each
// reading carries on the ease running (a continuing camera command, MapLibre's `easeId`; kagelump/tpbus#637 item 5); a renderer without
// `continuousCamera` (native) gets them one at a time from the host's camera driver (before, each reading ended the last ease short of its bearing with a
// full moveend: every moveend listener ran, and the launch view was written to storage, once per reading). The launch view records the
// view the turns leave once the map has rested. A drag still takes over.
// Compass readings are replayed at 30 per second; the browser has no permission prompt for them here, as on Android.
// Renderer-neutral: it reads the map through window.__tpbus.view (ui/view-hook.ts).
//   npm run dev -- --host 127.0.0.1 --port 5197 --strictPort
//   node e2e/heading-follow-ease.mjs http://127.0.0.1:5197
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5197/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const errors = [];
const W = 240,
  H = 420; // small: a cheaper frame keeps the replay's readings close to 30 per second under software rendering

try {
  const ctx = await browser.newContext({
    viewport: { width: W, height: H },
    geolocation: { latitude: 25.0418, longitude: 121.5437 },
    permissions: ['geolocation'],
  });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(() => Object.defineProperty(DeviceOrientationEvent, 'requestPermission', { value: undefined }));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus?.view && !document.getElementById('loading'), null, { timeout: 90000 });
  await page.evaluate(async () => {
    const v = window.__tpbus.view;
    await v.whenBaseShown(15000);
    await v.whenIdle(8000);
  });
  const mode = () => page.evaluate(() => document.getElementById('locate').className);
  // ◎ cycles free -> centred -> 3D once there is a fix
  for (let i = 0; i < 4 && !(await mode()).includes('mode3d'); i++) {
    await page.click('#locate');
    await page.waitForTimeout(1200);
  }
  assert.match(await mode(), /mode3d/, 'the locate button should reach the 3D follow mode');
  await page.evaluate(async () => await window.__tpbus.view.whenIdle(8000));

  /** Replays `n` compass readings at 30/s turning 1.5 degrees each; counts movements and the moveends that stopped short: at a bearing
   *  no camera command asked for. The renderer's camera driver chains them (one ease at a time, each to its own reading's bearing, the
   *  newest waiting), so a movement ends at a reading's bearing, not necessarily the last, and never stops an ease half way. */
  const replay = n =>
    page.evaluate(n => {
      const v = window.__tpbus.view,
        out = { movestart: 0, moveend: 0, short: 0, userEnd: 0 },
        since = v.lastCameraCommand()?.seq ?? 0;
      const asked = () => v.cameraCommands().filter(c => c.seq > since && !c.user && c.bearing !== undefined);
      const off = v.onMove(({ phase, user, camera }) => {
        if (phase === 'start') return void out.movestart++;
        out.moveend++;
        const w = asked();
        if (user) out.userEnd++;
        else if (w.length && !w.some(c => Math.abs(((camera.bearing - c.bearing + 540) % 360) - 180) <= 0.01)) out.short++;
      });
      const abs = 'ondeviceorientationabsolute' in window;
      return new Promise(resolve => {
        let i = 0;
        const t = setInterval(() => {
          const h = 10 + 1.5 * i;
          const ev = new Event(abs ? 'deviceorientationabsolute' : 'deviceorientation');
          Object.assign(ev, abs ? { alpha: 360 - h, absolute: true } : { webkitCompassHeading: h });
          dispatchEvent(ev);
          if (++i > n) {
            clearInterval(t);
            setTimeout(() => {
              off();
              resolve({ ...out, bearing: v.camera().bearing, moving: v.moving() });
            }, 800);
          }
        }, 1000 / 30);
      });
    }, n);

  // Count the launch view's writes (core/launch-view VIEW_KEY) from here.
  await page.evaluate(() => {
    window.launchViewWrites = 0;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k === 'tpbus.launchView.v1') window.launchViewWrites++;
      return setItem.call(this, k, v);
    };
  });
  const turn = await replay(60);
  console.log(`turn: ${JSON.stringify(turn)}`);
  assert.ok(turn.movestart >= 1, 'the compass should turn the map');
  assert.equal(turn.movestart, turn.moveend);
  if (await page.evaluate(() => window.__tpbus.view.backend === 'gl'))
    assert.equal(turn.movestart, 1, 'on gl the compass turn should be one continuous movement, not a chain of eases');
  assert.equal(turn.short, 0, 'a compass reading ended the running ease short of its bearing (one movement per reading)');
  assert.ok(Math.abs(turn.bearing - 100) < 0.5, `the map should face the last reading (100°), faces ${turn.bearing}`);
  // The launch view remembers where the compass left the map once it has rested (app/bootstrap.ts APP_MOVE_REST_MS), not each turn.
  await page.waitForFunction(
    () => {
      const saved = JSON.parse(localStorage.getItem('tpbus.launchView.v1') || 'null')?.camera?.bearing;
      return saved !== undefined && Math.abs(saved - window.__tpbus.view.camera().bearing) < 0.01;
    },
    null,
    { timeout: 5000 },
  );
  const writes = await page.evaluate(() => window.launchViewWrites);
  assert.ok(writes <= 2, `the compass's turns should be remembered once rested, not per turn (${writes} writes)`);

  // A drag in the middle of a turn takes the map out of follow mode, and its end is recorded as the user's camera.
  const during = replay(60);
  await page.waitForTimeout(700);
  // Up and to the left, over open map: ◎ rides above the zero-state sheet down and to the right of the centre here, and a mouse
  // released over it never ends MapLibre's drag.
  await page.mouse.move(W / 2, H / 2);
  await page.mouse.down();
  for (let k = 1; k <= 10; k++) await page.mouse.move(W / 2 - k * 6, H / 2 - k * 3);
  await page.mouse.up();
  const dragged = await during;
  console.log(`drag during a turn: ${JSON.stringify(dragged)}`);
  assert.doesNotMatch(await mode(), /mode3d/, 'a drag should leave the 3D follow mode');
  assert.ok(dragged.userEnd >= 1, 'the drag should end with a moveend of its own');
  const after = await page.evaluate(() => ({
    bearing: window.__tpbus.view.camera().bearing,
    saved: JSON.parse(localStorage.getItem('tpbus.launchView.v1') || 'null')?.camera?.bearing,
  }));
  assert.ok(
    Math.abs(after.saved - after.bearing) < 0.01,
    `the launch view should record the camera the drag left (${JSON.stringify(after)})`,
  );
  assert.deepEqual(errors, []);
  console.log('ok: no compass turn ends short of a reading; the rested view is remembered once; a drag still takes over');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
