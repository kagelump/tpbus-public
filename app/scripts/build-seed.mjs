// Fetch the live Taipei feeds and the New Taipei blob (ntpcbus: GetRoute, GetStop) once and write a precomputed compact StaticIndex as a first-launch seed (public/seed-static.json.gz).
//   npx vite-node scripts/build-seed.mjs [-- --force] [--with-ntpc]
// The new index must pass the app's own refresh check against the committed seed (seed-guard.mjs: counts within ±20% per generation, no
// source lost); otherwise nothing is written. --force writes anyway (only after checking the feeds really changed that much).
import { gzipSync, gunzipSync } from 'node:zlib';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describeCounts, seedGuard } from './seed-guard.mjs';
import { mergeSources, sourceIndex } from '../src/data/static-index.ts';
import { liveFeeds } from '../src/data/transit-feeds.ts';
const B = 'https://tcgbusfs.blob.core.windows.net/blobbus';
const get = async n => {
  const r = await fetch(`${B}/${n}.gz`);
  const b = Buffer.from(await r.arrayBuffer());
  return JSON.parse((b[0] === 0x1f ? gunzipSync(b) : b).toString('utf8').replace(/^﻿/, ''));
};
const [loc, stop, route] = await Promise.all(['GetStopLocation', 'GetStop', 'GetRoute'].map(get));
const SEED = new URL('../public/seed-static.json.gz', import.meta.url);
const prev = existsSync(SEED) ? JSON.parse(gunzipSync(readFileSync(SEED)).toString('utf8')) : undefined;
// The public app repo ships a Taipei-only seed (New Taipei's terms are not confirmed for redistribution, #543): a seed that has only
// Taipei stays so, unless --with-ntpc. A two-city seed needs New Taipei, so a failed fetch fails loudly rather than drop a source.
const taipeiOnly = prev?.sources?.join() === 'tpe' && !process.argv.includes('--with-ntpc');
const taipei = sourceIndex('tpe', { loc, stop, route });
// New Taipei through the app's own feed and builder (blob-based; carries routeIdByPath and servicePaths).
const ntpc = async () => sourceIndex('ntpc', (await liveFeeds().get('ntpc').static.fetch()).body);
const idx = taipeiOnly ? taipei : mergeSources(taipei, await ntpc());
const guard = seedGuard(idx, prev, { force: process.argv.includes('--force') });
console.log(describeCounts(guard));
if (!guard.ok) {
  console.error(`seed NOT written: ${guard.reason}. Check the feeds (scripts/probe-feeds.mjs); --force overrides.`);
  process.exit(1);
}
if (guard.forced) console.warn(`seed written despite: ${guard.reason} (--force)`);
const out = gzipSync(JSON.stringify(idx));
writeFileSync(SEED, out);
console.log(
  'seed',
  idx.sources.join('+'),
  Object.keys(idx.locations).length,
  'locations',
  (out.length / 1e6).toFixed(2),
  'MB gz',
  idx.stats,
);
// The iOS native map's stop catalog is built from the seed, so the two ship the same places.
await import('./build-stop-catalog.mjs');
