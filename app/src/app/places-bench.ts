// Place-search bench builds only (`VITE_PLACES_BENCH=1`, data from scripts/places-bench-data.mjs): after launch, loads the all-Taiwan
// tpbus-geodata bundle the way journey-mode search would (core/places), times each step and a set of queries, and logs one
// `[tpbus:places] <event> key=value ...` line per result on the device console. It then holds the data for a while so the host can
// sample the WebContent process's memory with it loaded. main.ts imports this only in such a build, so every other build drops it.

import { indexAddrPack, parseStreets } from '../core/places/addrpack';
import { parseGazetteer, regionAt } from '../core/places/gazetteer';
import { buildPlaceIndex, searchPlaces } from '../core/places/place-search';
import { parsePois } from '../core/places/pois';
import { buildRegionIndex, resolveRegion } from '../core/places/region';
import { readTar } from '../core/places/tar';
import { unpackPlaces, type Places, type WirePlaces } from '../core/places/transfer';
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

async function fetchBytes(name: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; ms: number }> {
  const t = performance.now();
  const res = await fetch(BASE + name);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { bytes, ms: performance.now() - t };
}

/** Brotli in the WebView, if DecompressionStream has it (the release ships `.br`); null when it doesn't. */
async function tryBrotli(name: string): Promise<{ bytes: number; ms: number } | string> {
  try {
    const { bytes } = await fetchBytes(name);
    const t = performance.now();
    const ds = new DecompressionStream('brotli' as CompressionFormat);
    const out = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer());
    return { bytes: out.length, ms: performance.now() - t };
  } catch (e) {
    return String((e as Error)?.message ?? e).slice(0, 80);
  }
}

function time<T>(f: () => T): [T, number] {
  const t = performance.now();
  const r = f();
  return [r, performance.now() - t];
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1]!;
}

const held: unknown[] = [];

async function runWorkerBench(): Promise<void> {
  await sleep(15_000);
  log('baseline', { t: performance.now(), mode: 'worker' });
  await sleep(10_000);
  log('start', { t: performance.now(), ua: navigator.userAgent.replace(/\s+/g, '_').slice(0, 120) });
  try {
    let places: Places;
    try {
      places = await loadInWorker(true);
    } catch (e) {
      log('brotli', {
        supported: 'no',
        error: String((e as Error)?.message ?? e)
          .replace(/\s+/g, '_')
          .slice(0, 80),
      });
      places = await loadInWorker(false);
    }
    held.push(places);
    log('loaded', { t: performance.now() });
    queries(places.index, places.region);
    for (let t = 0; t < HOLD_MS; t += 5_000) {
      log('holding', { t: performance.now() });
      await sleep(5_000);
    }
  } catch (e) {
    log('error', { message: String((e as Error)?.message ?? e).replace(/\s+/g, '_') });
  }
  held.length = 0;
  log('done', { t: performance.now() });
}

function queries(ix: Places['index'], rix: Places['region']): void {
  const near = { lat: 2504700, lon: 12151700 };
  for (const q of QUERIES) {
    const ms: number[] = [];
    let hits = searchPlaces(ix, q, { near, limit: 10 });
    for (let i = 0; i < 5; i++) ms.push(time(() => (hits = searchPlaces(ix, q, { near, limit: 10 })))[1]);
    log('search', {
      q: q.replace(/\s+/g, '_'),
      medianMs: median(ms),
      maxMs: Math.max(...ms),
      hits: hits.length,
      first: hits[0]?.kind ?? '-',
    });
  }
  for (const q of REGION_QUERIES) {
    const ms: number[] = [];
    let c = resolveRegion(rix, q);
    for (let i = 0; i < 5; i++) ms.push(time(() => (c = resolveRegion(rix, q)))[1]);
    log('region', { q: q.replace(/\s+/g, '_'), medianMs: median(ms), top: c[0] ? `${c[0].region}:${c[0].confidence.toFixed(2)}` : '-' });
  }
}

/** Builds the data in a throwaway worker (the way the app will) and unpacks it on the page. */
async function loadInWorker(brotli: boolean): Promise<Places> {
  const t0 = performance.now();
  const worker = new Worker(new URL('./places-worker.ts', import.meta.url), { type: 'module' });
  const msg = await new Promise<{ wire?: WirePlaces; timings?: PlacesWorkerTimings; error?: string }>((res, rej) => {
    worker.onmessage = e => res(e.data);
    worker.onerror = e => rej(new Error(e.message));
    worker.postMessage({ base: new URL(BASE, location.href).href, brotli });
  });
  worker.terminate();
  if (!msg.wire) throw new Error(msg.error ?? 'no data');
  const t1 = performance.now();
  const places = unpackPlaces(msg.wire);
  log('worker', { brotli: brotli ? 'yes' : 'no', ...msg.timings!, unpackMs: performance.now() - t1, totalMs: performance.now() - t0 });
  return places;
}

/** `VITE_PLACES_BENCH_MODE`: `worker` (default) builds in a throwaway worker; `page` builds on the page, as the first bench did. */
const MODE = import.meta.env.VITE_PLACES_BENCH_MODE === 'page' ? 'page' : 'worker';

export async function runPlacesBench(): Promise<void> {
  if (MODE === 'worker') return runWorkerBench();
  // let launch settle, so the baseline sample is the app alone
  await sleep(15_000);
  log('baseline', { t: performance.now() });
  await sleep(10_000);
  log('start', { t: performance.now(), ua: navigator.userAgent.replace(/\s+/g, '_').slice(0, 120) });
  try {
    const utf8 = new TextDecoder();
    const br = await tryBrotli('osm.TW.addresses.tar.br');
    if (typeof br === 'string') log('brotli', { supported: 'no', error: br.replace(/\s+/g, '_') });
    else log('brotli', { supported: 'yes', ms: br.ms, bytes: br.bytes });

    const a = await fetchBytes('osm.TW.addresses.tar');
    const [aFiles, tarMs] = time(() => readTar(a.bytes));
    const [streets, streetsMs] = time(() => parseStreets(utf8.decode(aFiles.get('streets.tsv'))));
    // copy the file out of the tar, so the tar's buffer can go
    const [pack, indexMs] = time(() => indexAddrPack(aFiles.get('addresses.bin')!.slice(), streets));
    log('addresses', {
      fetchMs: a.ms,
      bytes: a.bytes.length,
      tarMs,
      streetsMs,
      indexMs,
      doors: pack.header.doors,
      streets: pack.header.streets,
    });

    const p = await fetchBytes('osm.TW.pois.tar');
    const pFiles = readTar(p.bytes);
    const [pois, poisMs] = time(() => parsePois(utf8.decode(pFiles.get('pois.tsv')), utf8.decode(pFiles.get('cats.tsv'))));
    log('pois', { fetchMs: p.ms, bytes: p.bytes.length, parseMs: poisMs, count: pois.count });

    const g = await fetchBytes('osm.TW.admin.tar');
    const gFiles = readTar(g.bytes);
    const [gaz, gazMs] = time(() => parseGazetteer(utf8.decode(gFiles.get('gazetteer.tsv')), utf8.decode(gFiles.get('polygons-100m.txt'))));
    log('gazetteer', { fetchMs: g.ms, parseMs: gazMs, areas: gaz.areas.length });

    const [ix, keysMs] = time(() => buildPlaceIndex(pois, pack));
    const [rix, regionMs] = time(() => buildRegionIndex(gaz, streets));
    log('indexes', { placeKeysMs: keysMs, regionIndexMs: regionMs });
    held.push(pack, pois, gaz, ix, rix);
    log('loaded', { t: performance.now() });

    const near = { lat: 2504700, lon: 12151700 };
    for (const q of QUERIES) {
      const ms: number[] = [];
      let hits = searchPlaces(ix, q, { near, limit: 10 });
      for (let i = 0; i < 5; i++) ms.push(time(() => (hits = searchPlaces(ix, q, { near, limit: 10 })))[1]);
      log('search', {
        q: q.replace(/\s+/g, '_'),
        medianMs: median(ms),
        maxMs: Math.max(...ms),
        hits: hits.length,
        first: hits[0]?.kind ?? '-',
      });
    }
    for (const q of REGION_QUERIES) {
      const ms: number[] = [];
      let c = resolveRegion(rix, q);
      for (let i = 0; i < 5; i++) ms.push(time(() => (c = resolveRegion(rix, q)))[1]);
      log('region', { q: q.replace(/\s+/g, '_'), medianMs: median(ms), top: c[0] ? `${c[0].region}:${c[0].confidence.toFixed(2)}` : '-' });
    }
    const [, regionAtMs] = time(() => {
      for (let i = 0; i < pois.count; i += 119) regionAt(gaz, pois.lat[i]!, pois.lon[i]!);
    });
    log('regionAt', { perCallMs: regionAtMs / Math.ceil(pois.count / 119) });

    for (let held = 0; held < HOLD_MS; held += 5_000) {
      log('holding', { t: performance.now() });
      await sleep(5_000);
    }
  } catch (e) {
    log('error', { message: String((e as Error)?.message ?? e).replace(/\s+/g, '_') });
  }
  held.length = 0;
  log('done', { t: performance.now() });
}
