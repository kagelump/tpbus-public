// The launch grid (gl; backends/gl-js/launch-grid.ts): while the first view's base tiles are still loading after the splash, a faint grid
// lies just above the style's background, below every base layer, and it goes when the base source settles. It is never laid while the
// splash fades, the first camera move takes it away for good, and a stalled launch loses it at the launch's tile cap. Each launch is a
// fresh browser profile (no kept tiles) whose tile responses the flow holds, so it runs without OpenFreeMap.
// GL-specific throughout: it reads the raw GL JS map through `__tpbus.diagnostics.gl()` (the iOS renderer draws its own grid).
// Ported in step 3.7's follow-ups from the flow retired with MapAdapter; the kept-tile launch checks live in failed-tile-retry.
//   npm run dev -- --host 127.0.0.1 --port 5197 --strictPort
//   node e2e/launch-grid.mjs http://127.0.0.1:5197
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const url = new URL(process.argv[2] || 'http://127.0.0.1:5197/');
url.searchParams.set('fixture', '');
url.searchParams.set('tiles', ''); // the live base map: this flow checks it
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
// The layer the grid goes under: the bundled base style's first layer after its background (the full style's or the public repo's
// stand-in's), read from the style itself.
const firstBaseLayer = (() => {
  const layers = JSON.parse(fs.readFileSync(new URL('../public/style-liberty.json', import.meta.url), 'utf8')).layers;
  assert.equal(layers[0]?.type, 'background', 'the bundled style starts with its background layer');
  return layers[1].id;
})();
const tileTemplate = 'https://tiles.openfreemap.org/planet/launch-fixture/{z}/{x}/{y}.pbf';
// A vector tile with one water polygon covering its left half. The other half exposes the style background.
const tile = Buffer.from('GiJ4AQoFd2F0ZXIogCASFBIAGAMiDgkAABqAIAAAgED/HwAP', 'base64');
const errors = [];
const glMap = () => window.__tpbus?.diagnostics?.gl()?.map;
const expectGrid = page =>
  page.waitForFunction(() => window.__tpbus?.diagnostics?.gl()?.map?.getLayer('launch-grid') && !document.getElementById('loading'));
const expectNoGrid = page =>
  page.waitForFunction(() => {
    const map = window.__tpbus?.diagnostics?.gl()?.map;
    return map?.getSource('openmaptiles') && !map.getLayer('launch-grid') && !map.hasImage('launch-grid');
  });
const expectLoadedWater = page =>
  page.waitForFunction(() => {
    const map = window.__tpbus?.diagnostics?.gl()?.map;
    return (
      map?.getSource('openmaptiles') &&
      map.isSourceLoaded('openmaptiles') &&
      map.querySourceFeatures('openmaptiles', { sourceLayer: 'water' }).length > 0
    );
  });

/** A fresh launch whose base tiles wait until `release()`; `moveDuringFade` moves the map as soon as the splash starts to fade. */
async function withHeldTiles(test, { moveDuringFade = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  let unblock;
  const held = new Promise(resolve => (unblock = resolve));
  await context.route('https://tiles.openfreemap.org/styles/liberty', route => route.abort());
  await context.route('https://tiles.openfreemap.org/planet', route => route.fulfill({ json: { tiles: [tileTemplate] } }));
  await context.route('https://tiles.openfreemap.org/planet/launch-fixture/**', async route => {
    await held;
    await route.fulfill({ contentType: 'application/x-protobuf', body: tile }).catch(() => {}); // a pan can abort a request
  });
  // Each grid laid, with the splash's opacity on the frame it first shows (0: the splash had gone), watched every animation frame.
  await context.addInitScript(
    ({ moveDuringFade, glMapSrc }) => {
      const glMap = new Function(`return (${glMapSrc})()`);
      window.launchGridInstalls = [];
      let shown = false,
        moved = false;
      const tick = () => {
        const map = glMap();
        const splash = document.getElementById('loading');
        if (moveDuringFade && !moved && map && splash && splash.style.opacity === '0') {
          moved = true;
          map.jumpTo({ zoom: map.getZoom() + 1 });
        }
        const has = !!map?.getLayer('launch-grid');
        if (has && !shown) window.launchGridInstalls.push(splash ? Number(getComputedStyle(splash).opacity) : 0);
        shown = has;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    { moveDuringFade, glMapSrc: glMap.toString() },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => errors.push(String(error)));
  try {
    const tileRequested = page.waitForRequest(r => r.url().startsWith('https://tiles.openfreemap.org/planet/launch-fixture/'));
    await Promise.all([page.goto(url.href), tileRequested]);
    if (!moveDuringFade) {
      await expectGrid(page);
      assert.deepEqual(await page.evaluate(() => window.launchGridInstalls), [0], 'never lay a launch grid during the splash fade');
    }
    await test(page, { release: () => unblock() });
  } finally {
    unblock();
    await context.close();
  }
}

try {
  await withHeldTiles(async (page, { release }) => {
    const state = await page.evaluate(() => {
      const map = window.__tpbus.diagnostics.gl().map;
      const layers = map.getStyle().layers;
      const grid = layers.findIndex(layer => layer.id === 'launch-grid');
      return {
        settled: map.isSourceLoaded('openmaptiles'),
        layerType: layers[grid].type,
        below: layers[grid - 1].id,
        above: layers[grid + 1].id,
        pattern: map.getPaintProperty('launch-grid', 'background-pattern'),
      };
    });
    assert.deepEqual(state, {
      settled: false,
      layerType: 'background',
      below: 'background',
      above: firstBaseLayer,
      pattern: 'launch-grid',
    });
    release();
    await expectNoGrid(page);
    await expectLoadedWater(page);
    console.log('ok: a slow launch shows the grid below the base map, then removes it once tiles load');

    await page.waitForFunction(() => window.__tpbus?.index && window.__tpbus.places.length > 0);
    await page.evaluate(() => {
      const app = window.__tpbus,
        map = app.diagnostics.gl().map;
      const center = map.getCenter();
      const distance = place => Math.hypot(place.lon - center.lng, place.lat - center.lat);
      const stop = app.places
        .filter(place => app.index.visitsByLocation[place.locations[0].id])
        .reduce((best, place) => (distance(place) < distance(best) ? place : best));
      window.gridReturned = false;
      map.on('render', () => {
        if (map.getLayer('launch-grid')) window.gridReturned = true;
      });
      app.selectPlace(stop.id);
    });
    await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.view.camera().pitch > 30);
    await page.evaluate(() => window.__tpbus.closePlace());
    await page.waitForFunction(() => !window.__tpbus.place && window.__tpbus.view.camera().pitch < 0.5);
    assert.equal(await page.evaluate(() => window.gridReturned), false);
    assert.deepEqual(await page.evaluate(() => window.launchGridInstalls), [0], 'the grid is laid once per launch');
    console.log('ok: opening and closing a pitched stop does not bring back the grid');
  });

  await withHeldTiles(async page => {
    await page.evaluate(() => {
      const map = window.__tpbus.diagnostics.gl().map;
      map.jumpTo({ zoom: map.getZoom() + 1 });
    });
    await expectNoGrid(page);
    assert.equal(await page.evaluate(() => window.__tpbus.diagnostics.gl().map.isSourceLoaded('openmaptiles')), false);
    console.log('ok: the first camera move dismisses the grid even with pending tiles');
  });

  await withHeldTiles(
    async page => {
      await page.waitForFunction(() => !document.getElementById('loading'));
      await expectNoGrid(page);
      assert.deepEqual(await page.evaluate(() => window.launchGridInstalls), [], 'a camera move before reveal cancels the pending grid');
      console.log('ok: a move during the splash fade prevents the pending grid from appearing');
    },
    { moveDuringFade: true },
  );

  await withHeldTiles(async page => {
    await expectNoGrid(page); // the launch's tile cap (base-map.ts LAUNCH_TILE_CAP_MS) is well within the wait
    assert.equal(await page.evaluate(() => window.__tpbus.diagnostics.gl().map.isSourceLoaded('openmaptiles')), false);
    console.log('ok: a stalled launch loses its grid at the launch tile cap');
  });

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
