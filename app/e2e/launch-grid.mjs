// The native background grid is a launch-only cue. Hold tile responses explicitly so the tests work without OpenFreeMap.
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
const expectGrid = page =>
  page.waitForFunction(() => {
    const map = window.__tpbus?.adapter.map;
    return map?.getLayer('launch-grid') && !document.getElementById('loading');
  });
const expectNoGrid = page =>
  page.waitForFunction(() => {
    const map = window.__tpbus?.adapter.map;
    return map?.getSource('openmaptiles') && !map.getLayer('launch-grid') && !map.hasImage('launch-grid');
  });
const expectLoadedWater = page =>
  page.waitForFunction(() => {
    const map = window.__tpbus?.adapter.map;
    return (
      map?.getSource('openmaptiles') &&
      map.isSourceLoaded('openmaptiles') &&
      map.querySourceFeatures('openmaptiles', { sourceLayer: 'water' }).length > 0
    );
  });

// Downloaded tiles are written to the app's IndexedDB store without being waited for, so a relaunch straight after the map settles can
// come before the last write and download that tile again. Wait until these tiles (z/x/y) are kept. The app has opened the store by now.
const expectKept = (page, keys) =>
  page.waitForFunction(
    keys =>
      new Promise(resolve => {
        const open = indexedDB.open('tpbus-tiles');
        open.onerror = () => resolve(false);
        open.onsuccess = () => {
          const db = open.result;
          try {
            const all = db.transaction('tiles').objectStore('tiles').getAllKeys();
            all.onsuccess = () => resolve(keys.every(k => all.result.includes(k)));
            all.onerror = () => resolve(false);
          } catch {
            resolve(false);
          } finally {
            db.close();
          }
        };
      }),
    keys,
  );

async function withHeldTiles(test, { moveDuringFade = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  let unblock, failed, firstTile;
  const held = new Promise(resolve => (unblock = resolve));
  let requests = 0;
  const tiles = new Set();
  await context.route('https://tiles.openfreemap.org/styles/liberty', route => route.abort());
  await context.route('https://tiles.openfreemap.org/planet', route => route.fulfill({ json: { tiles: [tileTemplate] } }));
  await context.route('https://tiles.openfreemap.org/planet/launch-fixture/**', async route => {
    requests++;
    const address = route.request().url();
    firstTile ??= address;
    await held;
    if (failed === 'all' || (failed === 'partial' && address === firstTile)) {
      await route.fulfill({ status: 503 }).catch(() => {});
      return;
    }
    // A pan can abort a request; only a tile actually served reaches the app's store, so only those are waited for (expectKept).
    const served = await route.fulfill({ contentType: 'application/x-protobuf', body: tile }).then(
      () => true,
      () => false,
    );
    if (served) tiles.add(address.split('/launch-fixture/')[1].replace(/\.pbf$/, ''));
  });
  await context.addInitScript(moveDuringFade => {
    let app;
    window.launchGridInstalls = [];
    Object.defineProperty(window, '__tpbus', {
      configurable: true,
      get: () => app,
      set(value) {
        app = value;
        const a = app.adapter;
        if (new URLSearchParams(location.search).has('ready-warm-launch')) {
          // Control the ordering for a cached launch whose tiles settle before reveal; this is not a host-speed benchmark.
          const whenBaseShown = a.whenBaseShown.bind(a);
          a.whenBaseShown = () => whenBaseShown(15_000);
        }
        const showGrid = a.showLaunchGrid.bind(a);
        a.showLaunchGrid = (...args) => {
          const m = a.map;
          window.launchSettledAtReveal = m.isSourceLoaded('openmaptiles');
          const addLayer = m.addLayer;
          m.addLayer = function (layer, before) {
            if (layer.id === 'launch-grid') {
              const splash = document.getElementById('loading');
              window.launchGridInstalls.push(splash ? Number(getComputedStyle(splash).opacity) : 0);
            }
            return addLayer.call(this, layer, before);
          };
          showGrid(...args);
          if (moveDuringFade) m.jumpTo({ zoom: m.getZoom() + 1 });
        };
      },
    });
  }, moveDuringFade);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => errors.push(String(error)));
  try {
    const tileRequested = page.waitForRequest(r => r.url().startsWith('https://tiles.openfreemap.org/planet/launch-fixture/'));
    await Promise.all([page.goto(url.href), tileRequested]); // wait for the intercepted request independently of the grid
    if (!moveDuringFade) {
      await expectGrid(page);
      assert.deepEqual(await page.evaluate(() => window.launchGridInstalls), [0], 'never install a launch grid during the splash fade');
    }
    await test(page, {
      release: mode => {
        failed = mode;
        unblock();
      },
      recover: async () => {
        failed = undefined;
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
      },
      requests: () => requests,
      servedTiles: () => [...tiles],
    });
  } finally {
    unblock();
    await context.close();
  }
}

try {
  await withHeldTiles(async (page, { release, requests, servedTiles }) => {
    const state = await page.evaluate(() => {
      const map = window.__tpbus.adapter.map;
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
    console.log('ok: a slow launch shows the native pattern below the basemap, then removes it once tiles load');

    await expectKept(page, servedTiles());
    const coldRequests = requests();
    const warmUrl = new URL(url.href);
    warmUrl.searchParams.set('ready-warm-launch', '');
    await page.goto(warmUrl.href);
    await expectLoadedWater(page);
    await expectNoGrid(page);
    assert.deepEqual(
      await page.evaluate(() => ({ settled: window.launchSettledAtReveal, installs: window.launchGridInstalls })),
      { settled: true, installs: [] },
      'already drawn warm tiles never trigger the grid',
    );
    assert.equal(requests(), coldRequests, 'a warm relaunch should draw the launch tiles from IndexedDB');
    console.log('ok: a warm launch uses kept tiles and has no launch grid');

    await page.waitForFunction(() => window.__tpbus?.index && window.__tpbus.places.length > 0);
    await page.evaluate(() => {
      const app = window.__tpbus;
      const map = app.adapter.map;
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
    await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.adapter.map.getPitch() > 30);
    await page.evaluate(() => window.__tpbus.closePlace());
    await page.waitForFunction(() => !window.__tpbus.place && window.__tpbus.adapter.map.getPitch() < 0.5);
    assert.equal(await page.evaluate(() => window.gridReturned), false);
    console.log('ok: opening and closing a pitched stop does not bring back the grid');

    // Hold MapLibre 6.19's worker acknowledgements after the cached bytes have arrived and been parsed.
    // This creates a warm launch where data is cached but the map is unable to settle.
    // Count from here only once the pitched view's own tiles are in: a tile it asked for late (the far edge of the pitched view) must not
    // count as the next launch's.
    await page.evaluate(
      () =>
        new Promise(resolve => {
          const map = window.__tpbus.adapter.map;
          if (map.loaded() && !map.isMoving()) resolve();
          else map.once('idle', resolve);
        }),
    );
    const beforeSlowWarm = requests();
    await page.addInitScript(() => {
      const NativeWorker = Worker;
      const outstanding = new Set();
      const replies = [];
      let holding = true;
      window.releaseTileReplies = () => {
        holding = false;
        for (const reply of replies.splice(0)) reply();
      };
      window.Worker = class extends NativeWorker {
        constructor(...args) {
          super(...args);
          this.addEventListener('message', event => {
            if (event.data?.type !== '<response>' || !outstanding.delete(event.data.id) || !holding) return;
            event.stopImmediatePropagation();
            window.firstHeldTileReplyAt ??= performance.now();
            replies.push(() => this.dispatchEvent(new MessageEvent('message', { data: event.data })));
          });
        }
        postMessage(message, options) {
          if (holding && message?.type === 'LT' && message.data?.source === 'openmaptiles') outstanding.add(message.id);
          return super.postMessage(message, options);
        }
      };
    });
    await page.goto(url.href);
    await page.waitForFunction(() => performance.now() - window.firstHeldTileReplyAt >= 350);
    await expectGrid(page);
    await page.waitForFunction(() => window.__tpbus.adapter.tileSummary()?.kept > 0);
    assert.equal(requests(), beforeSlowWarm, 'the delayed warm launch should still use kept tiles');
    assert.equal(await page.evaluate(() => window.__tpbus.adapter.map.isSourceLoaded('openmaptiles')), false);
    await page.evaluate(() => window.releaseTileReplies());
    await expectLoadedWater(page);
    await expectNoGrid(page);
    assert.equal(requests(), beforeSlowWarm);
    const diagnostics = await page.evaluate(() => window.__tpbus.adapter.tileSummary());
    assert.ok(diagnostics.sourceReady > 0 && diagnostics.responseToSourceMaxMs >= 300, JSON.stringify(diagnostics));
    console.log('ok: cached tiles with delayed worker replies hold the grid only until settlement');
  });

  await withHeldTiles(async page => {
    await page.evaluate(() => {
      const map = window.__tpbus.adapter.map;
      map.jumpTo({ zoom: map.getZoom() + 1 });
    });
    await expectNoGrid(page);
    assert.equal(await page.evaluate(() => window.__tpbus.adapter.map.isSourceLoaded('openmaptiles')), false);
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
    await expectNoGrid(page);
    assert.equal(await page.evaluate(() => window.__tpbus.adapter.map.isSourceLoaded('openmaptiles')), false);
    console.log('ok: a stalled launch loses its grid at the startup deadline');
  });

  for (const mode of ['all', 'partial']) {
    await withHeldTiles(async (page, { release, recover }) => {
      await page.evaluate(() => {
        window.launchTileErrors = 0;
        window.__tpbus.adapter.map.on('error', event => {
          if (event.sourceId === 'openmaptiles' && /HTTP 503/.test(String(event.error))) window.launchTileErrors++;
        });
      });
      release(mode);
      await page.waitForFunction(() => window.launchTileErrors > 0 && window.__tpbus.adapter.map.isSourceLoaded('openmaptiles'));
      await expectNoGrid(page);
      const water = await page.evaluate(
        () => window.__tpbus.adapter.map.querySourceFeatures('openmaptiles', { sourceLayer: 'water' }).length,
      );
      assert.equal(water > 0, mode === 'partial', 'only a partially failed launch should have any loaded features');
      await recover();
      await expectLoadedWater(page);
      await expectNoGrid(page);
      console.log(`ok: ${mode} launch tile failures dismiss the grid at settlement and recover without bringing it back`);
    });
  }

  for (const lostMs of [1000, 5500]) {
    await withHeldTiles(async (page, { release }) => {
      await page.evaluate(async () => {
        const map = window.__tpbus.adapter.map;
        const extension = map.getCanvas().getContext('webgl2').getExtension('WEBGL_lose_context');
        window.restoreLaunchContext = () => extension.restoreContext();
        window.rebuiltGridSeen = false;
        map.once('webglcontextrestored', () => {
          map.on('render', () => {
            if (map.getLayer('launch-grid') || map.hasImage('launch-grid')) window.rebuiltGridSeen = true;
          });
          map.once('style.load', () => (window.launchContextRestored = true));
        });
        const lost = map.once('webglcontextlost');
        extension.loseContext();
        await lost;
      });
      await page.waitForTimeout(lostMs);
      assert.equal(await page.evaluate(() => Boolean(window.__tpbus.adapter.map.getSource('openmaptiles'))), false);
      await page.evaluate(() => window.restoreLaunchContext());
      await page.waitForFunction(() => window.launchContextRestored);
      await expectNoGrid(page);
      release();
      await expectLoadedWater(page);
      await expectNoGrid(page);
      assert.equal(await page.evaluate(() => window.rebuiltGridSeen), false);
      console.log(`ok: a context lost with an active grid restores without its layer or image (${lostMs} ms lost)`);
    });
  }

  assert.deepEqual(errors, []);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
