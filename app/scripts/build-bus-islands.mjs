// Build step: bus-platform lines (OSM) → association with boarding locations → public/geo/bus-platforms.json (+ report).
// Rules live in src/core/islands.ts (tested); the bundle is assembled in bus-islands-build.mjs (tested). Draw width (4.5 m) is exaggerated for
// legibility, not data. © OpenStreetMap contributors, ODbL: publish this script with its output.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { busPlatforms } from './bus-islands-build.mjs';
const raw = JSON.parse(readFileSync(new URL('../data/platforms-raw.json', import.meta.url), 'utf8'));
const idx = JSON.parse(gunzipSync(readFileSync(new URL('../public/seed-static.json.gz', import.meta.url))));
const { bundle, report } = busPlatforms(raw, idx);
mkdirSync(new URL('../public/geo/', import.meta.url), { recursive: true });
writeFileSync(new URL('../public/geo/bus-platforms.json', import.meta.url), JSON.stringify(bundle));
writeFileSync(new URL('../data/bus-platforms-report.json', import.meta.url), JSON.stringify(report, null, 1));
console.log(report);
