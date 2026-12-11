// The base map draws from the fallback tile host when the primary (OpenFreeMap) stops answering (data/tile-hosts.ts, TileIndex in
// data/tile-cache.ts). The fallback is added with the debug builds' `?tileFallback=` and served by the test: a tile with one `water`
// polygon over the whole tile, so the map visibly draws from it. Each launch is a fresh browser profile (nothing kept in IndexedDB):
//   1. the primary host is unreachable (index and tiles): the map draws water from the fallback, the fallback's index is asked once,
//      and no tile is asked of the primary more than twice;
//   2. a relaunch on the same profile starts on the fallback (the move is remembered) and asks the primary for no tile or index;
//   3. the primary's index answers but its tiles fail with 503: after a few failed tiles the map moves and draws from the fallback;
//   4. both hosts are unreachable (offline): the fallback's index is asked once in the cooldown, however many tiles fail.
// Each check is reported; the flow fails if any did.
//   npm run dev -- --host 127.0.0.1 --port 5197 --strictPort
//   node e2e/tile-fallback.mjs http://127.0.0.1:5197
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const FALLBACK_INDEX = 'https://tile-fallback.test/planet';
const FALLBACK_TILES = /^https:\/\/tile-fallback\.test\/tiles\/\d+\/\d+\/\d+\.pbf$/;
const PRIMARY = /^https:\/\/tiles\.openfreemap\.org\//;
const PRIMARY_INDEX = 'https://tiles.openfreemap.org/planet';
const PRIMARY_TILES = /^https:\/\/tiles\.openfreemap\.org\/planet\/.+\.pbf$/;

const url = new URL(process.argv[2] || 'http://127.0.0.1:5197/');
url.searchParams.set('fixture', '');
url.searchParams.set('tiles', ''); // the live base map
url.searchParams.set('tileFallback', FALLBACK_INDEX);
const cached = path.join(os.homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const errors = [];
const failures = [];
const check = (ok, msg) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};
async function poll(f, ms, every = 250) {
  const t0 = Date.now();
  for (;;) {
    if (await f()) return Date.now() - t0;
    if (Date.now() - t0 > ms) return null;
    await sleep(every);
  }
}

/** A Mapbox Vector Tile (protobuf) with one layer, `water`, holding one polygon a little larger than the tile. */
function waterTile() {
  const varint = n => {
    const out = [];
    while (n > 0x7f) {
      out.push((n & 0x7f) | 0x80);
      n >>>= 7;
    }
    out.push(n);
    return out;
  };
  const zz = n => (n << 1) ^ (n >> 31);
  const field = (num, wire) => varint((num << 3) | wire);
  const bytes = (num, payload) => [...field(num, 2), ...varint(payload.length), ...payload];
  const packed = (num, xs) => bytes(num, xs.flatMap(varint));
  const lo = -64,
    hi = 4096 + 64;
  // MoveTo(lo,lo) LineTo×3 (→hi,lo →hi,hi →lo,hi) ClosePath: clockwise in tile coordinates, an outer ring.
  const geometry = [9, zz(lo), zz(lo), 26, zz(hi - lo), 0, 0, zz(hi - lo), zz(lo - hi), 0, 15];
  const feature = [...field(1, 0), ...varint(1), ...field(3, 0), ...varint(3), ...packed(4, geometry)];
  const name = [...Buffer.from('water')];
  const layer = [...field(15, 0), ...varint(2), ...bytes(1, name), ...bytes(2, feature), ...field(5, 0), ...varint(4096)];
  return Buffer.from(bytes(3, layer));
}
const WATER = waterTile();

/** A launch with the hosts as given; `ctx` reuses a profile (a relaunch). */
async function launch({ primary, fallback = 'up', ctx }) {
  ctx ??= await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const net = { primaryTiles: 0, primaryIndex: 0, fallbackTiles: 0, fallbackIndex: 0 };
  await ctx.unrouteAll({ behavior: 'ignoreErrors' });
  await ctx.route(PRIMARY, route => {
    const u = route.request().url();
    if (u === PRIMARY_INDEX) net.primaryIndex++;
    if (PRIMARY_TILES.test(u)) net.primaryTiles++;
    if (primary === 'tiles-503') {
      if (u === PRIMARY_INDEX)
        return route.fulfill({ json: { tiles: ['https://tiles.openfreemap.org/planet/fallback-flow/{z}/{x}/{y}.pbf'] } });
      if (PRIMARY_TILES.test(u)) return route.fulfill({ status: 503 });
    }
    return route.abort('internetdisconnected').catch(() => {});
  });
  await ctx.route(/^https:\/\/tile-fallback\.test\//, route => {
    const u = route.request().url();
    if (u === FALLBACK_INDEX) net.fallbackIndex++;
    if (FALLBACK_TILES.test(u)) net.fallbackTiles++;
    if (fallback !== 'up') return route.abort('internetdisconnected').catch(() => {});
    if (u === FALLBACK_INDEX) {
      return route.fulfill({
        json: { tilejson: '3.0.0', tiles: ['https://tile-fallback.test/tiles/{z}/{x}/{y}.pbf'], minzoom: 0, maxzoom: 14 },
      });
    }
    if (FALLBACK_TILES.test(u)) {
      return route.fulfill({ status: 200, contentType: 'application/x-protobuf', body: WATER });
    }
    return route.fulfill({ status: 404 });
  });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url.href);
  await page.waitForFunction(
    () => window.__tpbus?.view?.gl?.style?.tileManagers?.openmaptiles && !document.getElementById('loading'),
    null,
    {
      timeout: 90000,
    },
  );
  return { ctx, page, net };
}
/** Base-map water drawn on screen (from the fallback's tiles: the primary's never answer). */
const drawsWater = page =>
  page.evaluate(() => {
    const gl = window.__tpbus.view.gl;
    return gl.queryRenderedFeatures().some(f => f.source === 'openmaptiles' && f.sourceLayer === 'water');
  });
const savedHost = page => page.evaluate(() => JSON.parse(localStorage.getItem('tpbus.tileHost.v1') ?? 'null')?.id ?? null);

try {
  // 1. Primary unreachable.
  const first = await launch({ primary: 'down' });
  {
    const { page, net } = first;
    const ms = await poll(() => drawsWater(page), 60_000);
    console.log(`primary down: ${JSON.stringify(net)}, water after ${ms} ms`);
    check(ms !== null, 'primary unreachable: the map draws the base map from the fallback host');
    check(net.fallbackIndex === 1, `the fallback's index is asked once (${net.fallbackIndex})`);
    check(
      net.fallbackTiles > 0 && net.primaryTiles <= 2 * net.fallbackTiles,
      `few tile requests reach the dead primary (${net.primaryTiles})`,
    );
    check((await savedHost(page)) === 'debug', 'the move to the fallback is remembered');
  }
  // 2. Relaunch on the same profile: straight to the fallback.
  {
    const { page, net } = await launch({ primary: 'down', ctx: first.ctx });
    const ms = await poll(() => drawsWater(page), 60_000);
    console.log(`relaunch: ${JSON.stringify(net)}, water after ${ms} ms`);
    check(ms !== null, 'relaunch: the map draws from the fallback');
    check(
      net.primaryTiles === 0 && net.primaryIndex === 0,
      `relaunch: no tile or index request to the primary (${net.primaryTiles}, ${net.primaryIndex})`,
    );
    await first.ctx.close();
  }
  // 3. Primary index answers, its tiles fail.
  {
    const { ctx, page, net } = await launch({ primary: 'tiles-503' });
    const ms = await poll(() => drawsWater(page), 60_000);
    console.log(`primary tiles 503: ${JSON.stringify(net)}, water after ${ms} ms`);
    check(ms !== null, 'primary tiles failing: the map moves to the fallback and draws from it');
    check(net.fallbackIndex === 1, `the fallback's index is asked once (${net.fallbackIndex})`);
    await ctx.close();
  }
  // 4. Offline: neither host answers.
  {
    const { ctx, page, net } = await launch({ primary: 'down', fallback: 'down' });
    await sleep(15_000); // the launch's tiles fail, and the failed-tile retries run a few times
    console.log(`offline: ${JSON.stringify(net)}`);
    check(net.fallbackIndex === 1, `offline: the fallback's index is asked once in the cooldown (${net.fallbackIndex})`);
    check((await savedHost(page)) === null, 'offline: no move is remembered');
    await ctx.close();
  }
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
} finally {
  await browser.close();
}
if (failures.length) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log('\ntile-fallback: all checks passed');
