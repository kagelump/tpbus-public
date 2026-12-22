// The map card's stop chooser. A tap where two different stops overlap opens "Choose a stop" in #mapcard
// (bootstrap.ts's onStopChoose); ✕ closes it without opening a stop, and so do browser Back and Escape (#639); a tap on a map spot with
// nothing there closes it (onEmptyTap); it and a dropped pin's card replace each other; choosing an option opens that stop (onChoose) and closes the card. The map is only used to find the pixel to tap; everything asserted is the
// card's DOM and window.__tpbus state. (The countdown's expiry callback is unit-tested in tests/map-card-callbacks.test.ts.)
//   node e2e/map-card-chooser.mjs http://127.0.0.1:5199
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
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus?.view && !document.getElementById('loading'), null, { timeout: 90000 });

  // The two stops of different places that sit closest together, and the map pixel between them at a zoom where they overlap.
  const pair = await page.evaluate(() => {
    const ls = [];
    for (const p of window.__tpbus.places) for (const l of p.locations) ls.push({ pid: p.id, lat: l.lat, lon: l.lon });
    const k = Math.cos((25 * Math.PI) / 180) * 111320;
    let best = null;
    for (let i = 0; i < ls.length; i++)
      for (let j = i + 1; j < ls.length; j++) {
        if (ls[i].pid === ls[j].pid) continue;
        const d = Math.hypot((ls[i].lon - ls[j].lon) * k, (ls[i].lat - ls[j].lat) * 110540);
        if (!best || d < best.d) best = { d, a: ls[i], b: ls[j] };
      }
    return best;
  });
  assert.ok(pair.d < 40, `the fixture has two overlapping stops (${pair.d.toFixed(1)} m apart)`);
  const card = page.locator('#mapcard');
  const tapPair = async () => {
    // After a stop closes, the camera glides back for a moment and the dots fade in; tap again until the chooser opens.
    for (let attempt = 0; attempt < 6; attempt++) {
      await page.waitForFunction(() => !window.__tpbus.place && !window.__tpbus.ctl.isSettling());
      const at = await page.evaluate(p => {
        const v = window.__tpbus.view;
        v.jumpTo({ center: [(p.a.lon + p.b.lon) / 2, (p.a.lat + p.b.lat) / 2], zoom: 17, pitch: 0, bearing: 0 });
        // a frame drawn at the new camera first: right after a jump the map may still report itself loaded and still
        return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
          .then(() => v.whenIdle(10000))
          .then(() => {
            // whenIdle resolves silently on its cap: tapping before the stops are placed would fail as "chooser never opened"
            if (!v.loaded() || v.moving()) throw new Error('the map did not go idle within the 10 s cap');
          })
          .then(() => v.project(v.camera().center));
      }, pair);
      await page.waitForTimeout(700);
      await page.mouse.click(at.x, at.y);
      try {
        await page.waitForFunction(() => !document.getElementById('mapcard').hidden, null, { timeout: 2500 });
        return;
      } catch {
        // not yet
      }
    }
    assert.fail('the chooser did not open');
  };

  await tapPair();
  assert.match(await card.innerText(), /^Choose a stop/);
  const options = await page.locator('#mapcard .mc-opt').count();
  assert.ok(options >= 2 && options <= 4, `the chooser lists ${options} stops`);
  assert.equal(await page.evaluate(() => window.__tpbus.place ?? null), null, 'a chooser opens no stop by itself');
  assert.equal(await page.locator('#mapcard .mc-close').count(), 1);

  // ✕ closes it and opens nothing.
  await page.locator('#mapcard .mc-close').click();
  await card.waitFor({ state: 'hidden', timeout: 2000 }); // it sinks away first (docs/motion.md)
  assert.equal(await page.evaluate(() => window.__tpbus.place ?? null), null);

  // #639: browser Back and Escape close it too, as ✕ does, and open nothing. The first Back spends the spare history entry (at the root,
  // with the card gone, it is not re-armed); the tap that opens the card again must re-arm it, or the second Back would leave the page.
  for (const round of [1, 2]) {
    await tapPair();
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => document.getElementById('mapcard').hidden, null, { timeout: 5000 });
    await page.waitForTimeout(300);
    assert.equal(new URL(page.url()).origin, url.origin, `Back ${round} over the map card left the page`);
    assert.equal(await page.evaluate(() => window.__tpbus.place ?? null), null);
  }
  await tapPair();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('mapcard').hidden, null, { timeout: 5000 });
  assert.equal(await page.evaluate(() => window.__tpbus.place ?? null), null);

  // A tap on bare map closes it too (and is not also a map tap).
  await tapPair();
  // (a spot at least 60 px from every stop, found by projecting them all)
  const far = await page.evaluate(() => {
    const v = window.__tpbus.view,
      pts = window.__tpbus.places.flatMap(p => p.locations.map(l => v.project([l.lon, l.lat])));
    for (let y = 120; y < 330; y += 15)
      for (let x = 40; x < 350; x += 15) if (pts.every(q => Math.hypot(q.x - x, q.y - y) > 60)) return { x, y };
    return null;
  });
  assert.ok(far, 'the map has a spot clear of stops');
  await page.mouse.click(far.x, far.y);
  await page.waitForFunction(() => document.getElementById('mapcard').hidden, null, { timeout: 5000 });
  assert.equal(await page.evaluate(() => window.__tpbus.place ?? null), null);

  // One card at a time: a dropped pin's card takes the chooser's place, and the chooser takes the pin card's.
  await tapPair();
  await page.mouse.click(far.x, far.y, { button: 'right' });
  await page.locator('#pin-card').waitFor({ state: 'visible', timeout: 5000 });
  await card.waitFor({ state: 'hidden', timeout: 2000 });
  await page.waitForTimeout(900); // the release of a long press is not a tap: wait that guard out
  await tapPair();
  await page.locator('#pin-card').waitFor({ state: 'hidden', timeout: 2000 });

  // Choosing the second option opens that stop: the title is the option's name and the card is gone.
  await tapPair();
  const second = page.locator('#mapcard .mc-opt').nth(1);
  const name = (await second.locator('b').innerText()).trim();
  await second.click();
  await card.waitFor({ state: 'hidden', timeout: 2000 }); // choosing closes the card (it sinks away first)
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.selLoc, null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => window.__tpbus.screen), 'stop');
  const opened = await page.evaluate(() => ({
    name: window.__tpbus.place.nameEn ?? window.__tpbus.place.name,
    pid: window.__tpbus.place.id,
  }));
  assert.equal(opened.name, name, 'the chosen stop opened');
  assert.ok([pair.a.pid, pair.b.pid].includes(opened.pid), 'it is one of the two overlapping stops');
  await page.waitForFunction(() => !window.__tpbus.ctl.isSettling());
  assert.match(await page.locator('#pname').innerText(), new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  await page.locator('#closeplace').click();
  await page.waitForFunction(() => !window.__tpbus.place);

  assert.deepEqual(errors, [], 'page errors');
  console.log('map card chooser: opens on overlapping stops, closes by ✕ and by a tap on bare map, choosing opens that stop');
} finally {
  await browser.close();
}
