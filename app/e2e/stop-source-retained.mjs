// Stop selection, GPS, language, close and a style rebuild leave the stop catalog where it is: no stop or route data is sent again.
// Renderer-neutral (#391) except where marked: it reaches the map through window.__tpbus.view (ui/view-hook.ts), not AppMap. The source
// writes, paint state and the lost WebGL context are counted on the GL JS map (`view.gl`, its `stops` and `route*` sources): a GL JS
// backend keeps those ids, or #241 ports these checks.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5299/');
url.searchParams.delete('fixture'); // use the full bundled seed, with live requests blocked below
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('http**://**/*', r => (new URL(r.request().url()).origin === url.origin ? r.continue() : r.abort()));
  await page.goto(url.href);
  await page.waitForFunction(
    () =>
      window.__tpbus?.view &&
      window.__tpbus.index?.visitsByLocation &&
      window.__tpbus.places.length > 0 &&
      !document.getElementById('loading'),
    null,
    { timeout: 90000 },
  );
  const sides = await page.evaluate(async () => {
    const v = window.__tpbus.view,
      m = v.gl;
    m.jumpTo({ center: [121.517, 25.046], zoom: 17 });
    await v.whenIdle(8000);
    const s = m.getSource('stops');
    window.__stopWrites = [];
    window.__retainedStopSource = s;
    // Patch the prototype because worker/WebGL recovery creates a fresh source instance.
    const proto = Object.getPrototypeOf(s);
    for (const method of ['setData', 'updateData']) {
      const orig = proto[method];
      proto[method] = function (...args) {
        if (this.id === 'stops' || /^(route|route-approx|route-casing|route-stops)$/.test(this.id)) {
          window.__stopWrites.push(this.id + ':' + method);
        }
        return orig.apply(this, args);
      };
    }
    return (await s.getData()).features.length;
  });
  // Taipei alone has about 5,400 sides (the public repo's Taipei-only seed, #543); both cities about 12,000
  assert.ok(sides > 5000, `the browser loads the city catalog (${sides} sides)`);

  const dot = await page.evaluate(() => {
    const { view: v, index } = window.__tpbus,
      m = v.gl;
    for (const f of m.queryRenderedFeatures({ layers: ['stop-dot'] })) {
      const lid = f.properties.lid;
      if (!index.visitsByLocation[lid]?.length) continue;
      const p = v.project(f.geometry.coordinates);
      if (p.x < 65 || p.x > 325 || p.y < 180 || p.y > 515) continue;
      // isolated: no other stop drawn within 20 px
      const near = m.queryRenderedFeatures(
        [
          [p.x - 20, p.y - 20],
          [p.x + 20, p.y + 20],
        ],
        { layers: ['stop-dot'] },
      );
      if (near.every(n => n.properties.lid === lid)) return { x: p.x, y: p.y, lid };
    }
    return null;
  });
  assert.ok(dot, 'an isolated, rendered stop dot can be tapped');
  await page.touchscreen.tap(dot.x, dot.y);
  await page.waitForFunction(lid => window.__tpbus.selLoc === lid, dot.lid);
  await page.evaluate(() => window.__tpbus.view.whenIdle(8000));

  // A GPS fix and a language change send the same selection again (the stop's sides, in the new language).
  const paint = await page.evaluate(() => {
    const t = window.__tpbus,
      v = t.view,
      m = v.gl,
      writes = [],
      orig = m.setFeatureState;
    m.setFeatureState = function (target, state) {
      if (target.source === 'stops') writes.push(target.id);
      return orig.call(this, target, state);
    };
    try {
      v.setYou([121.518, 25.047], { accuracyM: 12 });
      t.toggleLanguage();
    } finally {
      m.setFeatureState = orig;
    }
    return writes;
  });
  assert.deepEqual(paint, [], 'an unchanged selection writes no stop paint state');
  await page.evaluate(() => window.__tpbus.closePlace());
  await page.waitForFunction(() => !window.__tpbus.place);
  await page.evaluate(() => window.__tpbus.view.whenIdle(8000));
  assert.deepEqual(
    await page.evaluate(() => window.__stopWrites.splice(0)),
    [],
    'tap, GPS, language and close leave stop and route data alone',
  );

  // A style rebuild uses MapLibre's source snapshot; the app must not immediately send the city again.
  await page.evaluate(() => {
    const m = window.__tpbus.view.gl,
      ext = m.getCanvas().getContext('webgl2').getExtension('WEBGL_lose_context');
    if (!ext) throw new Error('WebGL context loss extension unavailable');
    m.once('webglcontextlost', () => setTimeout(() => ext.restoreContext(), 100));
    ext.loseContext();
  });
  await page.waitForFunction(() => {
    const m = window.__tpbus.view.gl;
    const source = m.getSource('stops');
    return m.style?._loaded && source && source !== window.__retainedStopSource;
  });
  const after = await page.evaluate(async () => {
    const v = window.__tpbus.view;
    await v.whenIdle(8000);
    return { sides: (await v.gl.getSource('stops').getData()).features.length, writes: window.__stopWrites };
  });
  assert.deepEqual(after, { sides, writes: [] }, 'recover with the retained data and no duplicate replay');
  assert.deepEqual(errors, []);
  console.log(`ok: ${sides} stop sides; no stop or route source writes for tap, GPS, language, close or WebGL restoration`);
} finally {
  await browser.close();
}
