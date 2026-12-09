// A base map tile whose download failed must come back by itself once the network does, without panning it away. MapLibre keeps a
// failed tile as `errored` and never asks for it again while it stays in view, so before the fix a launch with no network kept a blank
// (bare background) map for good. Three launches, each with tile downloads failing from the start (a fresh browser profile each, so no
// tile is kept in IndexedDB):
//   1. downloads come back with no `online` event (the device thought it was online all along): the capped backoff brings the tiles;
//   2. the device goes offline, downloads come back, then the `online` event: the tiles come at once, and offline retries stay rare;
//   3. a retry that fails slowly: panning away and back while the retry runs still brings the tiles;
//   4. a launch whose every tile answers 503 keeps the base source and recovers once tiles are served; a second launch on the same
//      profile then draws the launch tiles from the kept copy (IndexedDB) with no tile request (launch-grid's checks, retired in step 3.7).
// Each check is reported; the flow fails if any did.
// Network responses for the tile index and tiles are controlled by the test.
//   npm run dev -- --host 127.0.0.1 --port 5197 --strictPort
//   node e2e/failed-tile-retry.mjs http://127.0.0.1:5197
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
const TILES = /tiles\.openfreemap\.org\/planet\/.+\.pbf/;
/** Longest wait for the backoff to retry (its cap is 60 s; a slow launch can reach it), plus time to download and draw. */
const BACKOFF_MS = 130_000;
/** How long a slowly failing tile request hangs before it fails. */
const SLOW_MS = 6000;
/** After the `online` event the retry is immediate: this only allows for downloading and drawing on a slow software renderer. */
const ONLINE_MS = 20_000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const errors = [];
const failures = [];
/** A check that is reported and recorded, so one failing check does not hide the others. */
const check = (ok, msg) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};

/** The base source's tiles in view by state (MapLibre internals: TileManager._inViewTiles; test only). GL-specific, as the whole flow:
 *  `view.gl` is the raw GL JS map. */
const tileStates = page =>
  page.evaluate(() => {
    const out = {};
    for (const t of window.__tpbus.view.gl.style.tileManagers.openmaptiles._inViewTiles.getAllTiles())
      out[t.state] = (out[t.state] || 0) + 1;
    return out;
  });
/** Every tile in view has loaded. */
const recovered = page =>
  page.evaluate(() => {
    const tiles = window.__tpbus.view.gl.style.tileManagers.openmaptiles._inViewTiles.getAllTiles();
    return tiles.length > 0 && tiles.every(t => t.state === 'loaded');
  });
async function poll(f, ms, every = 250) {
  const t0 = Date.now();
  for (;;) {
    if (await f()) return Date.now() - t0;
    if (Date.now() - t0 > ms) return null;
    await sleep(every);
  }
}

/** A fresh launch with every base tile download failing; returns the page once tiles in view have failed. */
async function blockedLaunch() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.route('https://tiles.openfreemap.org/planet', route =>
    route.fulfill({ json: { tiles: ['https://tiles.openfreemap.org/planet/retry-fixture/{z}/{x}/{y}.pbf'] } }),
  );
  // mode: 'fail' (at once), 'slow' (fail after SLOW_MS), 'ok' (a valid empty tile).
  const net = { mode: 'fail', requests: 0, inFlight: 0 };
  await ctx.route(TILES, async route => {
    net.requests++;
    if (net.mode === 'ok') return route.fulfill({ status: 204 });
    if (net.mode === 'slow') {
      net.inFlight++;
      await sleep(SLOW_MS);
      net.inFlight--;
    }
    return route.abort('internetdisconnected').catch(() => {}); // the page may have cancelled it meanwhile
  });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(
    () => window.__tpbus?.view?.gl?.style?.tileManagers?.openmaptiles && !document.getElementById('loading'),
    null,
    {
      timeout: 90000,
    },
  );
  const allFailed = async () => {
    const state = await tileStates(page);
    return state.errored > 0 && Object.keys(state).length === 1;
  };
  assert.ok(await poll(allFailed, 30_000, 100), 'tile downloads were blocked, yet the viewport did not settle with failed tiles');
  return { ctx, page, net };
}

try {
  // 1. No `online` event: the backoff alone.
  {
    const { ctx, page, net } = await blockedLaunch();
    await sleep(5000); // a retry or two fail first
    const before = await tileStates(page);
    net.mode = 'ok';
    const ms = await poll(() => recovered(page), BACKOFF_MS);
    console.log(
      `backoff: ${JSON.stringify(before)} -> ${JSON.stringify(await tileStates(page))}, recovered after ${ms} ms (${net.requests} tile requests)`,
    );
    check(ms !== null, `backoff: failed tiles come back once downloads work again, with no online event (within ${BACKOFF_MS} ms)`);
    await ctx.close();
  }

  // 2. Offline, then online: retries slow down to once a minute while offline; everything at once when the network is back.
  {
    const { ctx, page, net } = await blockedLaunch();
    await sleep(8000); // the backoff has grown past the first short waits
    await ctx.setOffline(true);
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    await sleep(2000); // what was already under way when the device went offline fails first (and the map asks for those tiles' parents)
    const offlineFrom = net.requests,
      inView = Object.values(await tileStates(page)).reduce((a, b) => a + b, 0);
    await sleep(12000); // longer than the backoff's waits so far: a retry on the online backoff would show here
    const offlineRetries = net.requests - offlineFrom;
    net.mode = 'ok';
    await ctx.setOffline(false);
    const ms = await poll(() => recovered(page), ONLINE_MS);
    console.log(`online: ${offlineRetries} tile requests while offline; recovered ${ms} ms after the online event`);
    check(offlineRetries <= inView, `offline: at most one round of retries in 12 s (${offlineRetries} requests, ${inView} tiles in view)`);
    check(ms !== null, `online: failed tiles come back within ${ONLINE_MS} ms of the online event`);
    await ctx.close();
  }

  // 3. A retry that fails slowly: pan away during it and back once the network works.
  {
    const { ctx, page, net } = await blockedLaunch();
    net.mode = 'slow';
    // A retry round is under way once no tile in view is left failed and requests hang (the map's own first requests for new tiles
    // could hang too, so the failed tiles' state tells the retry apart).
    const started = await poll(async () => net.inFlight > 0 && !(await tileStates(page)).errored, BACKOFF_MS, 100);
    assert.ok(started !== null, 'no retry was sent');
    await sleep(1000); // the map has nothing to draw there yet
    const during = await tileStates(page);
    check(during.loading > 0, `slow retry: the tile stays loading during the retry (${JSON.stringify(during)})`);
    const c0 = await page.evaluate(() => window.__tpbus.view.camera().center);
    await page.evaluate(() => {
      const v = window.__tpbus.view,
        c = v.gl.getCanvas();
      v.jumpTo({ center: v.unproject([c.clientWidth / 2 + 1200, c.clientHeight / 2]) });
    });
    await poll(() => net.inFlight === 0, 4 * SLOW_MS, 200); // the retry fails while its tiles are out of view
    net.mode = 'ok';
    await page.evaluate(c => window.__tpbus.view.jumpTo({ center: c }), c0);
    const ms = await poll(() => recovered(page), ONLINE_MS);
    console.log(`slow retry: back in view -> ${JSON.stringify(await tileStates(page))} after ${ms} ms (${net.requests} tile requests)`);
    check(ms !== null, `slow retry: tiles whose retry failed out of view come back when panned back (within ${ONLINE_MS} ms)`);
    await ctx.close();
  }
  // 4. All 503, then served; then a warm relaunch on the same profile.
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.route('https://tiles.openfreemap.org/planet', route =>
      route.fulfill({ json: { tiles: ['https://tiles.openfreemap.org/planet/warm-fixture/{z}/{x}/{y}.pbf'] } }),
    );
    // A vector tile with one water polygon over its left half.
    const tile = Buffer.from('GiJ4AQoFd2F0ZXIogCASFBIAGAMiDgkAABqAIAAAgED/HwAP', 'base64');
    const net = { serve: false, requests: 0, served: new Set() };
    await ctx.route(TILES, async route => {
      net.requests++;
      if (!net.serve) return route.fulfill({ status: 503 }).catch(() => {});
      const address = route.request().url();
      const ok = await route.fulfill({ contentType: 'application/x-protobuf', body: tile }).then(
        () => true,
        () => false,
      );
      if (ok) net.served.add(address.split('/warm-fixture/')[1].replace(/\.pbf$/, ''));
    });
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    const ready = () =>
      page.waitForFunction(() => window.__tpbus?.view?.gl?.getSource('openmaptiles') && !document.getElementById('loading'), null, {
        timeout: 90000,
      });
    await page.goto(url.href);
    await ready();
    const failed = await poll(async () => (await tileStates(page)).errored > 0, 30_000, 100);
    check(
      failed !== null && (await page.evaluate(() => !!window.__tpbus.view.gl.getSource('openmaptiles'))),
      'all 503: the tiles fail and the base source stays',
    );
    net.serve = true;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    check((await poll(() => recovered(page), ONLINE_MS)) !== null, `all 503: the tiles come back once served (within ${ONLINE_MS} ms)`);
    // Downloaded tiles are written to IndexedDB without being waited for: wait until the tiles the map drew are kept. Not every tile
    // served: while the view's tiles failed, MapLibre also asked for their parents (lower zooms) to stand in, and cancelled those once the
    // view's own tiles arrived; a cancelled load is not kept (data/tile-cache.ts keeps what a load finished), whatever the test served.
    const drawn = await page.evaluate(() =>
      window.__tpbus.view.gl.style.tileManagers.openmaptiles._inViewTiles
        .getAllTiles()
        .map(t => `${t.tileID.canonical.z}/${t.tileID.canonical.x}/${t.tileID.canonical.y}`),
    );
    const kept = await poll(
      () =>
        page.evaluate(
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
          drawn,
        ),
      20_000,
    );
    check(
      kept !== null && drawn.length > 0 && drawn.every(k => net.served.has(k)),
      `the drawn tiles are kept (${drawn.length} drawn, ${net.served.size} served)`,
    );
    const before = net.requests;
    await page.goto(url.href); // the same profile: its IndexedDB tile copy stays
    await ready();
    const warm = await poll(() => recovered(page), 30_000);
    const water = await page.evaluate(() => window.__tpbus.view.gl.querySourceFeatures('openmaptiles', { sourceLayer: 'water' }).length);
    console.log(`warm relaunch: drawn after ${warm} ms, ${water} water features, ${net.requests - before} tile requests`);
    check(warm !== null && water > 0, 'warm relaunch: the launch tiles are drawn');
    check(net.requests === before, `warm relaunch: no tile request (${net.requests - before})`);
    await ctx.close();
  }
  check(!errors.length, `no page errors ${errors.length ? JSON.stringify(errors) : ''}`);
  assert.deepEqual(failures, []);
  console.log('ok: failed base map tiles come back once the network does');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
