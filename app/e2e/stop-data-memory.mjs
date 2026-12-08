// Issue #167 (web view memory): the wiring the unit tests cannot reach.
// 1. Opening a stop draws its lanes from the per-stop shard files (geo/lanes/<n>.json), never the whole lanes bundle.
// 2. A background stop-data refresh releases the replaced index, including after a route view created the bus predictor
//    (which used to keep it until buses next started), and search still works on the new index.
//   npm run dev -- --host 127.0.0.1 --port 5197 --strictPort
//   node e2e/stop-data-memory.mjs http://127.0.0.1:5197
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
  args: ['--no-sandbox', '--use-angle=swiftshader', '--js-flags=--expose-gc'],
});
// Hold weak references to the current index and some of its parts (structuredClone gives the refreshed index new ones), run `replace`,
// then collect garbage in separate tasks (a WeakRef target stays alive until the task that read it ends) until they are all gone.
async function released(page, replace) {
  await page.evaluate(() => {
    const t = window.__tpbus;
    window.__old = [t.index, t.index.locations, t.index.routes, t.index.visitsByLocation, t.places[0]].map(o => new WeakRef(o));
  });
  await replace();
  for (let i = 0; i < 30; i++) {
    await page.evaluate(() => window.gc());
    const alive = await page.evaluate(() => window.__old.map(r => r.deref() !== undefined));
    if (!alive.includes(true)) return [];
    await new Promise(r => setTimeout(r, 100));
  }
  return page.evaluate(() =>
    window.__old.flatMap((r, i) => (r.deref() ? [['index', 'locations', 'routes', 'visitsByLocation', 'places[0]'][i]] : [])),
  );
}

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  const errors = [],
    lanes = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('response', r => {
    const m = /\/geo\/(lanes[^?]*)/.exec(r.url());
    if (m) lanes.push({ file: m[1], status: r.status() });
  });
  await page.goto(url.href);
  await page.waitForFunction(() => window.__tpbus && !document.getElementById('loading'), null, { timeout: 90000 });

  // 1. lanes from shards
  const stop = await page.evaluate(() => {
    const t = window.__tpbus,
      p = t.places.find(x => /市政府/.test(x.name?.zh ?? x.name));
    t.selectPlace(p.id);
    return { id: p.id, sides: p.locations.length };
  });
  assert.ok(stop.sides >= 2, 'the test stop has sides in more than one shard'); // 市政府's two sides hash to different shards
  await page.waitForFunction(() => window.__tpbus.place && window.__tpbus.ctl.p < 0.05, null, { timeout: 20000 });
  // GL-specific: the lanes as GL JS holds them (`view.gl` is the raw GL JS map).
  await page.waitForFunction(() => window.__tpbus.view.gl.querySourceFeatures('lanes').length > 0, null, { timeout: 20000 });
  const shardFiles = () => {
    for (const l of lanes) {
      assert.match(l.file, /^lanes\/\d+\.json$/, 'only shard files are fetched, never the whole lanes bundle');
      assert.equal(l.status, 200, l.file);
    }
  };
  shardFiles();
  assert.ok(lanes.length >= 2 && lanes.length <= stop.sides, `one shard per side at most: ${JSON.stringify(lanes)}`);
  console.log(`lanes: ${stop.id} (${stop.sides} sides) drew from ${lanes.map(l => l.file).join(', ')}`);

  // 2a. a refresh that lands while a stop is open waits (StaticCatalog.latest) and is adopted when the stop closes
  let gone = await released(page, async () => {
    await page.evaluate(() => {
      const t = window.__tpbus;
      window.__held = t.index;
      t.data.onIndex(structuredClone(t.index));
    });
    assert.equal(await page.evaluate(() => window.__tpbus.index === window.__held), true, 'held while the stop is open');
    await page.evaluate(() => {
      delete window.__held;
      window.__tpbus.closePlace();
    });
    await page.waitForFunction(() => !window.__tpbus.place && window.__tpbus.screen === 'map', null, { timeout: 15000 });
  });
  assert.deepEqual(gone, [], 'nothing keeps the index replaced after the stop closed alive');

  // a route view creates the bus predictor, which holds the index it was given
  await page.evaluate(() => {
    const t = window.__tpbus;
    t.openRouteDetail(
      Object.keys(t.index.routes).find(id => id.startsWith('tpe:')),
      0,
    );
  });
  await page.waitForFunction(() => window.__tpbus.screen === 'route' && window.__tpbus.predictor, null, { timeout: 20000 });
  assert.equal(await page.evaluate(() => window.__tpbus.predictor.index === window.__tpbus.index), true, 'the predictor holds the index');
  await page.evaluate(() => window.__tpbus.closeRouteToMap());
  await page.waitForFunction(() => !window.__tpbus.route && !window.__tpbus.place, null, { timeout: 20000 });
  await page.evaluate(() => window.__tpbus.search('市政府')); // build the search cache from the current index

  // 2b. a background refresh while the map is showing
  gone = await released(page, () => page.evaluate(() => window.__tpbus.data.onIndex(structuredClone(window.__tpbus.index))));
  assert.deepEqual(gone, [], 'nothing keeps the index replaced on the map alive (search cache, bus predictor)');
  shardFiles();
  const hits = await page.evaluate(() => {
    const t = window.__tpbus,
      ids = new Set(t.places.map(p => p.id));
    const h = t.search('市政府').filter(x => x.kind === 'place');
    return { n: h.length, resolve: h.every(x => ids.has(x.placeId)) };
  });
  assert.ok(hits.n > 0, 'search still finds stops after the refresh');
  assert.ok(hits.resolve, 'every stop it finds is a stop of the current data');
  assert.deepEqual(errors, []);
  console.log(`refresh: old index released; search after refresh: ${hits.n} stop hits`);
} finally {
  await browser.close();
}
