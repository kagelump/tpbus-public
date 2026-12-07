// The bus canvas is drawn with the camera the map paints in the same display frame, through a mouse drag, a flick's inertia and a touch
// pan. A gesture changes the camera only inside the map's own render; a canvas drawn from the bus layer's own frame was one camera behind
// the map in most frames of a drag (MapLibre audit F4).
// Buses: `setFakeFleet` (dev builds) spreads synthetic buses over the view, so no live feed is needed. Base map tiles are not needed either.
//   npm run dev -- --host 127.0.0.1 --port 5224 --strictPort
//   CHROME=/opt/pw-browsers/chromium node e2e/bus-canvas-sync.mjs http://127.0.0.1:5224/?fixture
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5224/');
url.searchParams.set('fixture', '');
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const errors = [];

try {
  const context = await browser.newContext({ viewport: { width: 400, height: 800 }, hasTouch: true });
  // The flow finds MapLibre's module by its resource-timing entry; a dev build loads more than the default 250 resources before it.
  await context.addInitScript(() => performance.setResourceTimingBufferSize(10000));
  // Before the app registers anything: mark each display frame, and note where a fixed point is drawn on the bus canvas and on the map.
  await context.addInitScript(() => {
    const W = (window.__sync = { rec: false, ref: null, mapP: null, busP: null, frames: [] });
    const raf = window.requestAnimationFrame.bind(window);
    let lastTs = -1;
    const boundary = ts => {
      if (ts === lastTs) return;
      lastTs = ts;
      // what the previous frame put on screen
      if (W.rec && W.mapP && W.busP) W.frames.push({ map: [...W.mapP], bus: [...W.busP] });
    };
    window.requestAnimationFrame = cb => raf(ts => (boundary(ts), cb(ts)));
    const tick = ts => (boundary(ts), raf(tick));
    raf(tick);
    const clearRect = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (...a) {
      if (this.canvas.className === 'bus-overlay' && W.ref && window.__tpbus) {
        const p = window.__tpbus.adapter.map.project(W.ref);
        W.busP = [p.x, p.y];
      }
      return clearRect.apply(this, a);
    };
  });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  await page.evaluate(() => {
    const m = window.__tpbus.adapter.map,
      W = window.__sync;
    m.on('render', () => {
      if (!W.ref) return;
      const p = m.project(W.ref);
      W.mapP = [p.x, p.y];
    });
  });
  // the fleet map, close enough for display-rate dots, with synthetic buses on the canvas
  await page.evaluate(() => document.getElementById('busesbtn').click());
  await page.waitForFunction(() => window.__tpbus.adapter.buses.view, null, { timeout: 15000 });
  await page.evaluate(() => window.__tpbus.adapter.map.jumpTo({ zoom: 15.5 }));
  await page.evaluate(() => window.__tpbus.adapter.buses.setFakeFleet(80));
  await page.waitForFunction(() => window.__tpbus.adapter.buses.overlayOn && window.__tpbus.adapter.buses.counts.drawn > 0, null, {
    timeout: 15000,
  });

  /** Run a gesture and count the displayed frames whose canvas was drawn with a different camera than the map (by over 0.05 px). */
  const measure = async (name, gesture) => {
    await page.evaluate(() => {
      const W = window.__sync,
        m = window.__tpbus.adapter.map;
      W.ref = m.getCenter();
      const p = m.project(W.ref);
      W.mapP = [p.x, p.y];
      W.busP = null;
      W.frames = [];
      W.rec = true;
    });
    await gesture();
    const r = await page.evaluate(() => {
      const W = window.__sync;
      W.rec = false;
      const off = W.frames.map(f => Math.hypot(f.map[0] - f.bus[0], f.map[1] - f.bus[1])).filter(d => d > 0.05);
      const moved = W.frames.length
        ? Math.hypot(W.frames[0].map[0] - W.frames.at(-1).map[0], W.frames[0].map[1] - W.frames.at(-1).map[1])
        : 0;
      return { frames: W.frames.length, mismatched: off.length, maxPx: off.length ? Math.max(...off) : 0, moved };
    });
    console.log(
      `${name}: ${r.frames} frames, map moved ${r.moved.toFixed(0)} px, canvas off the map in ${r.mismatched} (max ${r.maxPx.toFixed(1)} px)`,
    );
    assert.ok(r.frames >= 10 && r.moved > 50, `${name}: the gesture moved the map (${JSON.stringify(r)})`);
    assert.equal(r.mismatched, 0, `${name}: the bus canvas was drawn with another camera than the map in ${r.mismatched} frames`);
  };
  const drag = async (dx, steps, holdMs) => {
    await page.mouse.move(300, 250);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(300 + (i * dx) / steps, 250 + (i * dx * 0.3) / steps);
      await page.waitForTimeout(16);
    }
    await page.waitForTimeout(holdMs);
    await page.mouse.up();
    await page.waitForTimeout(1200);
  };
  await measure('mouse drag', () => drag(-200, 25, 300));
  await measure('flick', async () => {
    // Drive MapLibre's own clock and let it render every input step. Real-time sleeps let a busy runner age the entire
    // gesture out of the inertia buffer before mouseup. Keep browser frames real so the compositor is still under test.
    const begin = await page.evaluate(async () => {
      const url = performance.getEntriesByType('resource').find(r => /\/deps\/maplibre-gl\.js/.test(r.name))?.name;
      if (!url) throw new Error('GL JS module has not loaded');
      const clock = (window.__mapClock = await import(url));
      const start = clock.now();
      clock.setNow(start);
      return start;
    });
    const frame = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    const time = offset => page.evaluate(t => window.__mapClock.setNow(t), begin + offset);
    try {
      await page.mouse.move(300, 250);
      await page.mouse.down();
      for (let i = 1; i <= 5; i++) {
        await time(i * 16);
        await page.mouse.move(300 - 40 * i, 250 - 12 * i);
        await frame();
      }
      await page.evaluate(() => {
        const m = window.__tpbus.adapter.map;
        window.__flickRelease = m.getCenter().toArray();
        window.__flickEnded = false;
        m.once('moveend', () => (window.__flickEnded = true));
      });
      await time(96);
      await page.mouse.up();
      await frame();
      for (let offset = 112; offset <= 1200; offset += 32) {
        if (await page.evaluate(() => window.__flickEnded)) break;
        await time(offset);
        await frame();
      }
      const result = await page.evaluate(() => {
        const m = window.__tpbus.adapter.map;
        return { ended: window.__flickEnded, coastPx: m.project(window.__flickRelease).dist(m.project(m.getCenter())) };
      });
      assert.ok(result.ended && result.coastPx > 50, `flick must exercise inertia after release (${JSON.stringify(result)})`);
    } finally {
      await page.evaluate(() => window.__mapClock.restoreNow());
    }
  });
  const cdp = await context.newCDPSession(page);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  await measure('touch pan', async () => {
    await touch('touchStart', [[300, 250]]);
    for (let i = 1; i <= 25; i++) {
      await touch('touchMove', [[300 - i * 7, 250 + i * 3]]);
      await page.waitForTimeout(16);
    }
    await page.waitForTimeout(300);
    await touch('touchEnd', []);
    await page.waitForTimeout(1200);
  });
  assert.deepEqual(errors, []);
  console.log('ok: the bus canvas moves with the map, frame for frame');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
