// Place-search bench builds only (`VITE_PLACES_BENCH=1`, data from scripts/places-bench-data.mjs): after launch, loads the tpbus-geodata
// release the way journey-mode search will (core/places: built in a throwaway worker, house numbers per county on demand), times each
// step and a set of queries, and logs one `[tpbus:places] <event> key=value ...` line per result on the device console. It then holds
// the data for a while so the host can sample the WebContent process's memory with it loaded. main.ts imports this only in such a
// build, so every other build drops it.

import { addPack, readSource, type AddressLayer } from '../core/places/address-book';
import { regionAt } from '../core/places/gazetteer';
import { addressSources, searchPlaces } from '../core/places/place-search';
import { resolveRegion } from '../core/places/region';
import { unpackPlaces, type Places, type WirePlaces } from '../core/places/transfer';
import { fetchPlaceFile } from './places-fetch';
import type { PlacesWorkerTimings } from './places-worker';

const BASE = 'places-bench/';
const QUERIES = [
  '台北車站',
  '北車',
  '台大',
  '松菸',
  '台南火車站',
  '中正路',
  '中山',
  '7-11',
  '羅東夜市',
  '重慶南路一段122號',
  '台北市大安區羅斯福路四段1號',
  '台南市永康區中正路100號',
  '台',
  'taipei 101',
  '鼎泰豐',
];
const ADDRESS_QUERIES = ['重慶南路一段122號', '台北市大安區羅斯福路四段1號', '台南市永康區中正路100號', '新北市板橋區文化路一段188號'];
const REGION_QUERIES = ['台南市永康區中正路100號', '礁溪德陽路', '桃園中壢中正路', '中山', '新竹', '墾丁大街', '逢甲大學附近'];
/** How long to hold the loaded data, logging a heartbeat, so a memory sample can catch it. */
const HOLD_MS = 60_000;

const log = (event: string, fields: Record<string, string | number> = {}) =>
  console.log(
    [
      '[tpbus:places]',
      event,
      ...Object.entries(fields).map(([k, v]) => `${k}=${typeof v === 'number' ? Math.round(v * 100) / 100 : v}`),
    ].join(' '),
  );
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const clean = (s: string) => s.replace(/\s+/g, '_');

function time<T>(f: () => T): [T, number] {
  const t = performance.now();
  const r = f();
  return [r, performance.now() - t];
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1]!;
}

/**
 * Place search v1 covers the counties with bus data, Taipei and New Taipei (both layers); `?places=all` loads all of Taiwan, the v2
 * scope.
 */
const V1_REGIONS = ['TPE', 'NWT'];
const allTaiwan = () => new URLSearchParams(location.search).get('places') === 'all';

/** The address files to load, from the release manifest. */
async function addressSourcesOf(base: string): Promise<{ layer: AddressLayer; region: string }[]> {
  const m = (await (await fetch(base + 'manifest.json')).json()) as {
    files: Record<string, { layer: AddressLayer; region: string; kind: string; encoding: string }>;
  };
  return Object.values(m.files)
    .filter(f => f.kind === 'addresses' && f.encoding === 'none' && f.region !== 'TW')
    .filter(f => allTaiwan() || V1_REGIONS.includes(f.region))
    .map(f => ({ layer: f.layer, region: f.region }));
}

/** Builds the data in a throwaway worker (the way the app will) and unpacks it on the page. */
async function loadInWorker(base: string, brotli: boolean): Promise<Places> {
  const t0 = performance.now();
  const sources = await addressSourcesOf(base);
  const worker = new Worker(new URL('./places-worker.ts', import.meta.url), { type: 'module' });
  const msg = await new Promise<{ wire?: WirePlaces; timings?: PlacesWorkerTimings; error?: string }>((res, rej) => {
    worker.onmessage = e => res(e.data);
    worker.onerror = e => rej(new Error(e.message));
    worker.postMessage({ base, brotli, sources, poiRegions: allTaiwan() ? ['TW'] : V1_REGIONS });
  });
  worker.terminate();
  if (!msg.wire) throw new Error(msg.error ?? 'no data');
  const t1 = performance.now();
  const places = unpackPlaces(msg.wire);
  log('worker', {
    scope: allTaiwan() ? 'TW' : V1_REGIONS.join('+'),
    brotli: brotli ? 'yes' : 'no',
    sources: sources.length,
    streets: places.index.addresses.streetSource.length,
    ...msg.timings!,
    unpackMs: performance.now() - t1,
    totalMs: performance.now() - t0,
  });
  return places;
}

function queries(p: Places): void {
  const near = { lat: 2504700, lon: 12151700 };
  for (const q of QUERIES) {
    const ms: number[] = [];
    let hits = searchPlaces(p.index, q, { near, limit: 10 });
    for (let i = 0; i < 5; i++) ms.push(time(() => (hits = searchPlaces(p.index, q, { near, limit: 10 })))[1]);
    log('search', { q: clean(q), medianMs: median(ms), maxMs: Math.max(...ms), hits: hits.length, first: hits[0]?.kind ?? '-' });
  }
  for (const q of REGION_QUERIES) {
    const ms: number[] = [];
    let c = resolveRegion(p.region, q);
    for (let i = 0; i < 5; i++) ms.push(time(() => (c = resolveRegion(p.region, q)))[1]);
    log('region', { q: clean(q), medianMs: median(ms), top: c[0] ? `${c[0].region}:${c[0].confidence.toFixed(2)}` : '-' });
  }
  const pois = p.index.pois;
  const [, regionAtMs] = time(() => {
    for (let i = 0; i < pois.count; i += 119) regionAt(p.gazetteer, pois.lat[i]!, pois.lon[i]!);
  });
  log('regionAt', { perCallMs: regionAtMs / Math.ceil(pois.count / 119) });
}

/** For each address query: what it answers before its county's house numbers are loaded, the load, and the answer after. */
async function addressRefinement(p: Places, base: string, brotli: boolean): Promise<void> {
  const book = p.index.addresses;
  for (const q of ADDRESS_QUERIES) {
    const before = searchPlaces(p.index, q, { limit: 1 })[0];
    for (const src of addressSources(p.index, q)) {
      const s = book.sources[src]!;
      const t = performance.now();
      const tar = await fetchPlaceFile(base, `${s.layer}.${s.region}.addresses.tar`, brotli);
      const t1 = performance.now();
      addPack(book, src, readSource(tar));
      log('pack', { source: `${s.layer}.${s.region}`, fetchMs: t1 - t, readMs: performance.now() - t1, loaded: book.packs.size });
    }
    const after = searchPlaces(p.index, q, { limit: 1 })[0];
    const describe = (h: typeof before) =>
      h?.kind === 'address' ? `${h.layer}:${h.location.precision}${h.pending ? ':pending' : ''}` : (h?.kind ?? '-');
    log('address', { q: clean(q), before: describe(before), after: describe(after) });
  }
}

const held: unknown[] = [];

export async function runPlacesBench(): Promise<void> {
  // let launch settle, so the baseline sample is the app alone
  await sleep(15_000);
  log('baseline', { t: performance.now(), mode: 'worker-book' });
  await sleep(10_000);
  log('start', { t: performance.now(), ua: clean(navigator.userAgent).slice(0, 120) });
  const base = new URL(BASE, location.href).href;
  try {
    let brotli = true;
    let places: Places;
    try {
      places = await loadInWorker(base, true);
    } catch (e) {
      log('brotli', { supported: 'no', error: clean(String((e as Error)?.message ?? e)).slice(0, 80) });
      brotli = false;
      places = await loadInWorker(base, false);
    }
    held.push(places);
    log('loaded', { t: performance.now() });
    queries(places);
    await addressRefinement(places, base, brotli);
    log('refined', { t: performance.now(), packs: places.index.addresses.packs.size });
    for (let t = 0; t < HOLD_MS; t += 5_000) {
      log('holding', { t: performance.now() });
      await sleep(5_000);
    }
  } catch (e) {
    log('error', { message: clean(String((e as Error)?.message ?? e)) });
  }
  held.length = 0;
  log('done', { t: performance.now() });
}
