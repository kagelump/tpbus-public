// Build step: bus-platform lines (OSM) → association with boarding locations → public/geo/bus-platforms.json (+ report).
// Rules live in src/core/islands.ts (tested). Draw width (4.5 m) is exaggerated for legibility, not data. © OpenStreetMap contributors, ODbL: publish this script with its output.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { associatePlatforms, associateIslands } from '../src/core/islands.ts';
const raw = JSON.parse(readFileSync(new URL('../data/platforms-raw.json', import.meta.url), 'utf8'));
const idx = JSON.parse(gunzipSync(readFileSync(new URL('../public/seed-static.json.gz', import.meta.url))));
const locs = Object.values(idx.locations).map(l => ({ id: l.id, lon: l.lon, lat: l.lat, bearing: l.bearing }));
const r = associatePlatforms(raw.ways, locs);
const isl = associateIslands(raw.islands ?? [], locs);
r.features.push(...isl);
mkdirSync(new URL('../public/geo/', import.meta.url), { recursive: true });
writeFileSync(
  new URL('../public/geo/bus-platforms.json', import.meta.url),
  JSON.stringify({
    license: 'ODbL © OpenStreetMap contributors',
    snapshot: raw.snapshot,
    source: raw.fetched,
    sha256: raw.sha256,
    drawWidthM: 4.5,
    assumption: 'draw width is exaggerated for legibility (real platforms are narrower); geometry is the unmodified OSM line',
    features: r.features,
    stats: {
      matchedLocations: r.matchedLocations,
      boardingLocations: locs.length,
      matchedPct: +((100 * r.matchedLocations) / locs.length).toFixed(1),
    },
  }),
);
const stats = {
  snapshot: raw.snapshot,
  source: raw.fetched,
  platformWays: raw.ways.length,
  usablePlatforms: r.usable,
  boardingLocations: locs.length,
  matchedLocations: r.matchedLocations,
  matchedPct: +((100 * r.matchedLocations) / locs.length).toFixed(1),
  emittedPlatforms: r.features.length - isl.length,
  trafficIslandAreas: (raw.islands ?? []).length,
  trafficIslandsNearStops: isl.length,
  distP50: r.distP50,
  distP95: r.distP95,
  rejected: r.rejected,
};
writeFileSync(new URL('../data/bus-platforms-report.json', import.meta.url), JSON.stringify(stats, null, 1));
console.log(stats);
