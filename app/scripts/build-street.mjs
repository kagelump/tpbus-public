// Build step: crossings (zebra) + inferred BRT median platforms near boarding points + stop lanes (data/lanes.json, sharded into
// public/geo/lanes/ for the app). Rules: src/core/street.ts (tested); the bundles are assembled in street-build.mjs (tested).
//   run AFTER build-bus-islands.mjs (it appends BRT islands to public/geo/bus-platforms.json, replacing earlier inferred ones).
// © OpenStreetMap contributors, ODbL. Zebra extents come from OSM crossing geometry; BRT islands are an ASSUMPTION (see About), not surveyed.
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildStreet } from './street-build.mjs';
const raw = JSON.parse(readFileSync(new URL('../data/street-raw.json', import.meta.url), 'utf8'));
const idx = JSON.parse(gunzipSync(readFileSync(new URL('../public/seed-static.json.gz', import.meta.url))));
const platformsUrl = new URL('../public/geo/bus-platforms.json', import.meta.url);
const { crossings, platforms, lanes, report } = buildStreet(raw, idx, JSON.parse(readFileSync(platformsUrl, 'utf8')));
writeFileSync(new URL('../public/geo/crossings.json', import.meta.url), JSON.stringify(crossings));
writeFileSync(platformsUrl, JSON.stringify(platforms));
// The whole lanes bundle goes to data/lanes.json, outside public/ so the app does not ship it twice (the site publishes it as the ODbL
// download); the app gets it split into public/geo/lanes/<n>.json shards by build-lane-shards.mjs, run below.
writeFileSync(new URL('../data/lanes.json', import.meta.url), JSON.stringify(lanes));
writeFileSync(new URL('../data/street-report.json', import.meta.url), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report));
await import('./build-lane-shards.mjs');
