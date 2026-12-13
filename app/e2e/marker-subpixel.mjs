// A sheet drag in the stop view holds the map still (its framing changes at the release, to the detent's), and the stop view's DOM side
// label pills stay on their map positions to the sub-pixel while the drawer moves. GL-specific: the GL backend's side label layer
// (backends/gl-js/labels.ts) through the diagnostics' `gl().labels`, and its MapLibre map through `view.gl`.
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
/** A stop in the fixture's launch view with four boarding sides, so four pills. */
const PLACE = 'place:tpe:L2286';

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });
  const settle = () =>
    page.evaluate(async () => {
      const v = window.__tpbus.view;
      await v.whenBaseShown(15000);
      await v.whenIdle(8000);
    });
  await settle();
  await page.evaluate(id => window.__tpbus.selectPlace(id), PLACE);
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.ctl.p < 0.05, null, { timeout: 15000 });
  await settle();
  await page.waitForFunction(() => window.__tpbus.diagnostics.gl().labels.items.some(it => !it.wrap.classList.contains('pending')), null, {
    timeout: 15000,
  });

  // Drag across the midpoint without releasing. The sheet moves but its map framing stays at the settled detent.
  const r = await page.evaluate(async () => {
    const t = window.__tpbus,
      v = t.view,
      m = v.gl,
      ctl = t.ctl;
    const markers = t.diagnostics.gl().labels.items.map(it => it.marker);
    const p0 = ctl.p;
    const frame = () => JSON.stringify({ camera: v.camera(), padding: v.padding() });
    const original = frame();
    let mapChanges = 0;
    let worst = 0,
      steps = 0;
    ctl.setDragging(true);
    for (let i = 1; i <= 40; i++) {
      ctl.setP(p0 + i * 0.02);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (frame() !== original) mapChanges++;
      for (const mk of markers) {
        const mt = /translate\(([-\d.e]+)px, ([-\d.e]+)px\)/.exec(mk.getElement().style.transform),
          p = m.project(mk.getLngLat()),
          o = mk.getOffset();
        worst = Math.max(worst, Math.abs(+mt[1] - (p.x + o.x)), Math.abs(+mt[2] - (p.y + o.y)));
        steps++;
      }
    }
    ctl.setDragging(false);
    ctl.settle(1);
    // Wait for the sheet spring (about 380 ms) to come to rest, not a fixed time.
    for (let i = 0; i < 120 && ctl.isSettling(); i++) await new Promise(r => setTimeout(r, 25));
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return {
      markers: markers.length,
      steps,
      worst,
      mapChanges,
      reachedPeek: ctl.p === 1,
      settledFrameChanged: frame() !== original,
    };
  });
  console.log(`${r.markers} markers over ${r.steps} marker-frames of a slow drag: worst gap to the map ${r.worst.toFixed(3)} CSS px`);
  assert.equal(r.mapChanges, 0, 'sheet progress changed the map before release');
  assert.ok(r.reachedPeek && r.settledFrameChanged, 'release did not apply the peek framing');
  assert.ok(r.markers >= 2, 'the stop view shows no pills to check');
  assert.ok(r.worst < 0.01, `a marker sat ${r.worst.toFixed(3)} CSS px off its map position while the drawer moved`);
  assert.deepEqual(errors, []);
  console.log('ok: stop-view map remains fixed through a sheet drag and reframes at the detent');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
