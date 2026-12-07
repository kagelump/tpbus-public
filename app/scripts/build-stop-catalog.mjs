// Writes the iOS native map's stop catalog (ios/App/App/stop-catalog.json) from the seed index: every boarding side, grouped into places as
// the app groups them (src/core/stop-catalog.ts, renderer contract §17). build-seed.mjs runs it after writing a new seed.
//   npx vite-node scripts/build-stop-catalog.mjs
import { gunzipSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';
import { buildStopCatalog } from '../src/core/stop-catalog.ts';

const index = JSON.parse(gunzipSync(readFileSync(new URL('../public/seed-static.json.gz', import.meta.url))));
const catalog = buildStopCatalog(index);
writeFileSync(new URL('../ios/App/App/stop-catalog.json', import.meta.url), JSON.stringify(catalog));
console.log('stop catalog', catalog.version, catalog.sides.length, 'sides', new Set(catalog.sides.map(s => s[0])).size, 'places');
