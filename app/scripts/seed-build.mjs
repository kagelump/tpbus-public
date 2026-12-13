// The importable part of build-seed.mjs / build-stop-catalog.mjs: which sources a seed carries, how it is gzipped, and how the stop catalog is
// made from it. The CLIs keep the I/O (fetching feeds, reading and writing files) and call these, so tests/seed-build.test.ts can pin the
// output without the network or the committed bundles.
import { gunzipSync, gzipSync } from 'node:zlib';
import { mergeSources } from '../src/data/static-index.ts';
import { buildStopCatalog } from '../src/core/stop-catalog.ts';
import { seedGuard } from './seed-guard.mjs';

/**
 * The public app repo ships a Taipei-only seed (New Taipei's terms are not confirmed for redistribution): a seed that has only Taipei
 * stays so, unless `withNtpc`.
 */
export function isTaipeiOnly(prev, withNtpc = false) {
  return prev?.sources?.join() === 'tpe' && !withNtpc;
}

/**
 * The seed index for freshly built `taipei`, and the guard verdict against the committed `prev`. `loadNtpc` (async, returns the New Taipei
 * index) is only called when the seed carries both cities, so a Taipei-only build never touches the New Taipei feed. A two-city seed needs
 * New Taipei: a failing `loadNtpc` propagates rather than drop a source.
 */
export async function assembleSeed({ taipei, loadNtpc, prev, withNtpc = false, force = false }) {
  const index = isTaipeiOnly(prev, withNtpc) ? taipei : mergeSources(taipei, await loadNtpc());
  return { index, guard: seedGuard(index, prev, { force }) };
}

/** The bytes written to public/seed-static.json.gz. */
export const encodeSeed = index => gzipSync(JSON.stringify(index), { level: 9 }); // level 9, as the committed seed and the other bundles

/** The index in a seed file's bytes. */
export const decodeSeed = bytes => JSON.parse(gunzipSync(bytes).toString('utf8'));

/** The iOS stop catalog's JSON text for a seed file's bytes, plus the numbers the build logs. */
export function stopCatalogFromSeed(bytes) {
  const catalog = buildStopCatalog(decodeSeed(bytes));
  return { catalog, json: JSON.stringify(catalog), places: new Set(catalog.sides.map(s => s[0])).size };
}
