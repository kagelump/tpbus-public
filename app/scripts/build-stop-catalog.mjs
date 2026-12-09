// Writes the iOS native map's stop catalog (ios/App/App/stop-catalog.json) from the seed index: every boarding side, grouped into places as
// the app groups them (src/core/stop-catalog.ts, renderer contract §17). build-seed.mjs runs it after writing a new seed.
//   npx vite-node scripts/build-stop-catalog.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { stopCatalogFromSeed } from './seed-build.mjs';

const { catalog, json, places } = stopCatalogFromSeed(readFileSync(new URL('../public/seed-static.json.gz', import.meta.url)));
writeFileSync(new URL('../ios/App/App/stop-catalog.json', import.meta.url), json);
console.log('stop catalog', catalog.version, catalog.sides.length, 'sides', places, 'places');
