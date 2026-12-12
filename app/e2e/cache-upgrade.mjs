// Issue #9: the old-cache upgrade end to end, with the real data worker (no ?fixture). An English UI starts from an old
// Chinese-only, Taipei-only IndexedDB cache while the feed host is offline. Then the feeds come back, the index is refreshed to the
// bilingual two-city generation, and that index persists for a later offline launch. Restored from mvp/evidence/cache-upgrade.mjs
// (removed in 5aaa13a2) onto today's entry points, and made deterministic: no request leaves the machine.
//   - The feeds are served by context.route (Chromium routes the dedicated worker's fetches too). Taipei's static feeds
//     (blobbus/GetStopLocation, GetStop, GetRoute) are rebuilt in memory from the Taipei part of the committed seed, so the refresh
//     passes validation (≥1000 locations, ≥5000 visits) with known English names. New Taipei's (ntpcbus/GetRoute, GetStop) are
//     the fixed rows in tests/fixtures/two-city. Every other outside request (ETA feeds, map tiles, fonts) is aborted.
//   - The old cache is the same Taipei part with every English field and the i18n marker removed: what a pre-#9 build wrote.
// Steps:
//   1. old cache + feeds down: served as cache-migrated, Chinese names kept, no English invented, the refresh fails and says so;
//   2. feeds back, reload: the (now marked, still English-less, Taipei-only) cache is served as cache and refreshed at once; English
//      names and New Taipei arrive; the place id, boarding sides and exact route id are unchanged;
//   3. feeds down again, reload: the bilingual two-city index comes from the cache, with no migration and no refresh.
//   npm run dev -- --host 127.0.0.1 --port 5216 --strictPort
//   node e2e/cache-upgrade.mjs http://127.0.0.1:5216/
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const base = new URL(process.argv[2] || 'http://127.0.0.1:5216/');
base.searchParams.delete('fixture'); // the real cache → seed → live path
const FEED = 'https://tcgbusfs.blob.core.windows.net';
const cached = `${process.env.HOME}/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome`;

const seed = JSON.parse(gunzipSync(fs.readFileSync(new URL('../public/seed-static.json.gz', import.meta.url))).toString('utf8'));
const tpe = o => Object.fromEntries(Object.entries(o).filter(([k]) => k.startsWith('tpe:')));
const num = id => Number(id.replace(/^tpe:[A-Z]+/, ''));

/** A pre-#9, pre-New Taipei cache: the seed's Taipei part, with no i18n marker and no English anywhere. Same ids and coordinates. */
function chineseOnlyCache() {
  const index = structuredClone({
    ...seed,
    sources: ['tpe'],
    locations: tpe(seed.locations),
    routes: tpe(seed.routes),
    sequences: tpe(seed.sequences),
    routeIdByPath: tpe(seed.routeIdByPath ?? {}),
    visitsByLocation: Object.fromEntries(
      Object.entries(tpe(seed.locations)).map(([id]) => [id, (seed.visitsByLocation[id] ?? []).filter(v => v.routeId.startsWith('tpe:'))]),
    ),
  });
  delete index.i18nVersion;
  index.stats = { visits: Object.values(index.sequences).flat().length, droppedVisits: 0, syntheticLocations: 0 };
  for (const l of Object.values(index.locations)) delete l.nameEn;
  for (const r of Object.values(index.routes)) {
    delete r.nameEn;
    delete r.departureEn;
    delete r.destinationEn;
    delete r.variantsEn;
  }
  for (const seq of Object.values(index.sequences)) for (const v of seq) delete v.nameEn;
  for (const visits of Object.values(index.visitsByLocation)) for (const v of visits) delete v.nameEn;
  return index;
}

/** Taipei's raw static feeds (the blobbus row shapes), rebuilt from the seed's Taipei part, gzipped like the real blob. */
function taipeiFeeds() {
  const feed = rows => gzipSync(JSON.stringify({ EssentialInfo: { UpdateTime: '2026/11/18 17:00:00' }, BusInfo: rows }));
  const locs = Object.values(tpe(seed.locations));
  const paths = new Map();
  for (const [p, r] of Object.entries(tpe(seed.routeIdByPath ?? {}))) (paths.get(r) ?? paths.set(r, []).get(r)).push(num(p));
  const routes = Object.values(tpe(seed.routes)).flatMap(r => {
    const row = {
      Id: num(r.id),
      providerName: r.operator,
      nameZh: r.name,
      nameEn: r.nameEn,
      departureZh: r.departure,
      departureEn: r.departureEn,
      destinationZh: r.destination,
      destinationEn: r.destinationEn,
    };
    const ps = paths.get(r.id) ?? [];
    return ps.length ? ps.map(pathAttributeId => ({ ...row, pathAttributeId })) : [row];
  });
  const stops = Object.values(tpe(seed.sequences))
    .flat()
    .map(v => {
      const l = seed.locations[v.locationId];
      return {
        Id: num(v.stopId),
        routeId: num(v.routeId),
        nameZh: v.name,
        nameEn: v.nameEn,
        seqNo: v.seq,
        goBack: String(v.direction),
        stopLocationId: /^tpe:L\d+$/.test(v.locationId) ? num(v.locationId) : 0,
        latitude: String(l.lat),
        longitude: String(l.lon),
        address: l.address,
      };
    });
  return {
    GetStopLocation: feed(
      locs
        .filter(l => !l.synthetic)
        .map(l => ({ id: num(l.id), name: l.name, address: l.address, lat: String(l.lat), lon: String(l.lon), bearing: l.bearing })),
    ),
    GetStop: feed(stops),
    GetRoute: feed(routes),
  };
}
const ntpcFile = n => fs.readFileSync(new URL(`../tests/fixtures/two-city/ntpc-${n}.json`, import.meta.url));
const served = new Map([
  ...Object.entries(taipeiFeeds()).map(([n, body]) => [`${FEED}/blobbus/${n}.gz`, body]),
  [`${FEED}/ntpcbus/GetRoute.gz`, ntpcFile('GetRoute')],
  [`${FEED}/ntpcbus/GetStop.gz`, ntpcFile('GetStop')],
]);

const browser = await chromium.launch({
  executablePath: process.env.CHROME || (fs.existsSync(cached) ? cached : undefined),
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader'],
});
const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'en-US' });
let feedsDown = true,
  blockedStatic = 0,
  servedStatic = 0;
const outside = new Set();
await context.route(/./, route => {
  const url = route.request().url(),
    u = new URL(url);
  if (u.origin === base.origin) return route.continue();
  const body = served.get(url.split('?')[0]);
  if (body && !feedsDown) {
    servedStatic++;
    return route.fulfill({ status: 200, body, headers: { 'access-control-allow-origin': '*' } });
  }
  if (body) blockedStatic++;
  else outside.add(u.hostname);
  return route.abort('internetdisconnected'); // nothing leaves the machine
});
const page = await context.newPage();
const errors = [],
  logs = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => logs.push(m.text()));
const waitReady = () =>
  page.waitForFunction(() => window.__tpbus && !document.getElementById('loading') && window.__tpbus.places.length > 0, null, {
    timeout: 60000,
  });
/** The app's `[tpbus] static index from <source>` line since `from`, as the source word (cache, cache-migrated, seed, ...). */
const sourcesLogged = from =>
  logs
    .slice(from)
    .map(l => l.match(/static index from (\S+)/)?.[1])
    .filter(Boolean);
const logged = (from, text) => logs.slice(from).some(l => l.includes(text));
async function waitLog(from, text, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 100))) if (logged(from, text)) return;
  throw new Error(`no "${text}" in the console within ${ms} ms`);
}
/**
 * The app's state after a launch: the stored index (IndexedDB `static-v1`) for its sources and English names, and the posted index
 * (`__tpbus.index`) for search and names on screen. The two differ in a build with the scheduled layer (geo/intercity.json.gz, the
 * Keelung coaches `kl`): the data core lays it over every index it posts, with its own English and copies of shared kerbs from cities
 * the index lacks, but never over the one it stores (core/intercity.ts). `stored` is null until the store holds an index that passes
 * `ready` (the migration and the refresh write it back after posting).
 */
const snapshot = () =>
  page.evaluate(async () => {
    const t = window.__tpbus,
      idx = t.index;
    const stored = await new Promise((resolve, reject) => {
      const req = indexedDB.open('tpbus', 1);
      req.onsuccess = () => {
        const get = req.result.transaction('kv').objectStore('kv').get('static-v1');
        get.onsuccess = () => resolve(get.result ?? null);
        get.onerror = () => reject(get.error);
      };
      req.onerror = () => reject(req.error);
    });
    const place = q => t.search(q).find(h => h.kind === 'place')?.placeId ?? null;
    const route = q => t.search(q).find(h => h.kind === 'route')?.routeId ?? null;
    return {
      lang: t.lang,
      i18nVersion: idx.i18nVersion,
      stored: stored && {
        i18nVersion: stored.i18nVersion,
        sources: stored.sources ?? ['tpe'],
        layered: 'intercity' in stored,
        english: {
          locations: Object.values(stored.locations).filter(l => !!l.nameEn?.trim()).length,
          routes: Object.values(stored.routes).filter(r => !!r.nameEn?.trim()).length,
          visits: Object.values(stored.sequences)
            .flat()
            .filter(v => !!v.nameEn?.trim()).length,
        },
      },
      /** The posted index's city sources (a build with the scheduled layer adds its own, e.g. `kl`). */
      citySources: (idx.sources ?? ['tpe']).filter(s => s === 'tpe' || s === 'ntpc'),
      place: { zh: place('信義敦化'), en: place('Xinyi & Dunhua') },
      route: { zh: route('信義幹線'), en: route('Xinyi Metro Bus') },
      l2286: idx.locations['tpe:L2286'] ?? null,
      r15708: idx.routes['tpe:R15708'] ? { name: idx.routes['tpe:R15708'].name, nameEn: idx.routes['tpe:R15708'].nameEn ?? null } : null,
      ntpcBlue50: idx.routes['ntpc:R99001'] ? { name: idx.routes['ntpc:R99001'].name, nameEn: idx.routes['ntpc:R99001'].nameEn } : null,
    };
  });
/** A snapshot once the stored index passes `ready` (polled: the write-back follows the post). */
async function settled(ready, what, ms = 30000) {
  for (const end = Date.now() + ms; ; await new Promise(r => setTimeout(r, 200))) {
    const s = await snapshot();
    if (s.stored && ready(s.stored)) return s;
    if (Date.now() > end)
      throw new Error(`the stored index never ${what}: ${JSON.stringify(s.stored && { ...s.stored, english: undefined })}`);
  }
}
const openPlace = async placeId => {
  await page.evaluate(id => window.__tpbus.selectPlace(id), placeId);
  await page.waitForFunction(id => window.__tpbus.place?.id === id && window.__tpbus.selLoc, placeId, { timeout: 30000 });
  return page.evaluate(() => ({
    name: document.getElementById('pname')?.textContent ?? '',
    locationIds: window.__tpbus.place.locations.map(l => l.id),
  }));
};

try {
  // Write the old cache on the app's origin from a static asset page (does not boot the app).
  const oldCache = chineseOnlyCache();
  await page.goto(new URL('/style-liberty.json', base).href);
  await page.evaluate(async index => {
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('tpbus', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => {
        const tx = req.result.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(index, 'static-v1');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
    localStorage.setItem('tpbus.locale.v1', 'en');
  }, oldCache);

  // 1. English UI, old Chinese-only cache, feeds offline.
  let from = logs.length;
  await page.goto(base.href);
  await waitReady();
  await waitLog(from, 'stop data refresh-failed'); // the upgrade refresh starts with init, fails, and will be retried
  assert.deepEqual(sourcesLogged(from), ['cache-migrated'], 'the old cache is migrated in place');
  assert.ok(blockedStatic >= 3, `expected the upgrade refresh to ask for the static feeds, saw ${blockedStatic}`);
  const before = await settled(i => i.i18nVersion === 1, 'took the bilingual marker');
  assert.equal(before.lang, 'en');
  assert.equal(before.i18nVersion, 1);
  assert.deepEqual(before.stored.sources, ['tpe'], 'the migrated cache stays Taipei-only');
  assert.equal(before.stored.layered, false, 'the scheduled layer is never stored');
  assert.deepEqual(before.citySources, ['tpe']);
  assert.deepEqual(before.stored.english, { locations: 0, routes: 0, visits: 0 }, 'no English invented locally');
  assert.equal(before.place.en, null, 'a Chinese-only cache must not invent an English place hit');
  assert.equal(before.route.en, null, 'a Chinese-only cache must not invent an English route hit');
  assert.ok(before.place.zh, 'Chinese search still finds the physical place');
  assert.equal(before.route.zh, 'tpe:R15708');
  assert.equal(before.l2286?.name, '信義敦化路口');
  const offlinePlace = await openPlace(before.place.zh);
  assert.equal(offlinePlace.name, '信義敦化路口', 'English UI shows the source Chinese name when there is no English');
  assert.ok(offlinePlace.locationIds.includes('tpe:L2286'));
  console.log(`1. cache-migrated with the feeds down (${blockedStatic} static requests blocked); Chinese names kept`);

  // 2. Feeds back: reload. The cache now carries the marker but no English and no New Taipei, so it is served as cache and refreshed.
  feedsDown = false;
  from = logs.length;
  await page.goto(base.href);
  await waitReady();
  assert.equal(sourcesLogged(from)[0], 'cache', 'the persisted (marked) cache is the starting point, not migrated again');
  await page.waitForFunction(() => window.__tpbus.index.locations['tpe:L2286']?.nameEn, null, { timeout: 60000 });
  const after = await settled(i => i.sources.includes('ntpc'), 'took the refresh');
  assert.equal(servedStatic, 5, 'one download of each static feed (3 Taipei, 2 New Taipei)');
  assert.ok(!logged(from, 'refresh-rejected') && !logged(from, 'refresh-failed'), 'the refresh was accepted');
  assert.deepEqual(after.stored.sources, ['tpe', 'ntpc'], 'the refresh added New Taipei');
  assert.equal(after.stored.layered, false, 'the scheduled layer is never stored');
  assert.deepEqual(after.citySources, ['tpe', 'ntpc']);
  assert.ok(
    after.stored.english.locations > 5000 && after.stored.english.routes > 400 && after.stored.english.visits > 25000,
    `bilingual refresh looks incomplete: ${JSON.stringify(after.stored.english)}`,
  );
  assert.equal(after.place.en, before.place.zh, 'English search finds the same physical place');
  assert.equal(after.place.zh, before.place.zh);
  assert.equal(after.route.en, 'tpe:R15708', 'English route search returns the exact source id');
  assert.equal(after.route.zh, 'tpe:R15708');
  assert.equal(after.l2286.name, '信義敦化路口');
  assert.equal(after.l2286.nameEn, 'Xinyi & Dunhua Intersection');
  assert.deepEqual(after.r15708, { name: '信義幹線', nameEn: 'Xinyi Metro Bus' });
  assert.deepEqual(after.ntpcBlue50, { name: '藍50', nameEn: 'Blue 50' });
  const onlinePlace = await openPlace(after.place.en);
  assert.equal(onlinePlace.name, 'Xinyi & Dunhua Intersection');
  assert.deepEqual(onlinePlace.locationIds, offlinePlace.locationIds, 'the boarding sides survive the upgrade');
  console.log(
    `2. refreshed from ${servedStatic} static downloads: ${JSON.stringify(after.stored.english)} English names, sources tpe+ntpc`,
  );

  // 3. Feeds down again: the refreshed bilingual index was persisted and serves the next launch; it is fresh, so no refresh.
  feedsDown = true;
  const blockedBefore = blockedStatic;
  from = logs.length;
  await page.goto(base.href);
  await waitReady();
  await page.waitForFunction(() => window.__tpbus.index.locations['tpe:L2286']?.nameEn, null, { timeout: 30000 });
  assert.deepEqual(sourcesLogged(from), ['cache'], 'an offline relaunch starts from the cache, unmigrated');
  const offlineAgain = await snapshot();
  assert.deepEqual(offlineAgain.stored.sources, ['tpe', 'ntpc']);
  assert.equal(offlineAgain.stored.layered, false, 'the scheduled layer is never stored');
  assert.deepEqual(offlineAgain.citySources, ['tpe', 'ntpc']);
  assert.equal(offlineAgain.l2286?.nameEn, 'Xinyi & Dunhua Intersection');
  assert.equal(offlineAgain.place.en, before.place.zh);
  assert.equal(offlineAgain.route.en, 'tpe:R15708');
  assert.equal(blockedStatic, blockedBefore, 'a fresh complete cache asks for no static refresh');
  console.log('3. offline relaunch: bilingual two-city index from the cache');

  assert.deepEqual(errors, [], 'no uncaught page errors');
  console.log(`PASS cache-upgrade (outside hosts aborted: ${[...outside].sort().join(', ') || 'none'})`);
} catch (e) {
  // The runner shows only the last lines of a failure: keep the app's console (which path the worker and boot took) for diagnosis.
  const out = new URL('out/issue9-upgrade-console.txt', import.meta.url);
  fs.mkdirSync(new URL('.', out), { recursive: true });
  fs.writeFileSync(out, `static feeds served ${servedStatic}, blocked ${blockedStatic}\n${logs.join('\n')}\n`);
  console.log(`console log: ${out.pathname}`);
  throw e;
} finally {
  await browser.close();
}
