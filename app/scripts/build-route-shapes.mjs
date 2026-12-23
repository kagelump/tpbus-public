// Build step: road-following shapes for every bus route pattern -> public/geo/route-shapes.json
//   npx vite-node scripts/build-route-shapes.mjs [-- --sources tpe,ntpc] [--only tpe:R10142:0] [--changed [--also key,key]]
// --changed routes only the patterns whose stop list no longer fits the shipped shape (after a new seed), and keeps every other pattern,
// its lanes and its learned overlay byte for byte. --also routes these patterns too (after a routing fix that concerns only them).
// Writes one bundle per city (public/geo/route-shapes.json = Taipei, route-shapes-ntpc.json = New Taipei) so a user only downloads what the app shows.
// Input: data/street-raw.json (OSM roads from scripts/extract-street-geofabrik.mjs) + public/seed-static.json.gz (stop sequences).
// Each pattern is routed stop to stop over the road graph (src/core/routeshape.ts); pairs with no sensible road path keep their chord. The
// bundles are assembled in route-shapes-build.mjs (tested).
// © OpenStreetMap contributors, ODbL. Geometry is derived from OSM and the stop sequences, not surveyed.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { RoadRouter } from '../src/core/routeshape.ts';
import { laneConstraints } from './route-lane-tags.mjs';
import {
  dropKeys,
  joinPatterns,
  keptPatterns,
  lanesBundle,
  learnedFile,
  routePatterns,
  shapesBundle,
  shapesFile,
  shapesReport,
  staleLearnedKeys,
  unkeptLearnedKeys,
} from './route-shapes-build.mjs';
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const sources = new Set(arg('--sources', 'tpe,ntpc').split(',')),
  only = arg('--only', ''),
  changed = process.argv.includes('--changed'),
  also = arg('--also', '').split(','),
  pruneLearned = !process.argv.includes('--no-prune-learned');
if (changed && only) throw new Error('--changed and --only do not go together');
const raw = JSON.parse(readFileSync(new URL('../data/street-raw.json', import.meta.url), 'utf8'));
const idx = JSON.parse(gunzipSync(readFileSync(new URL('../public/seed-static.json.gz', import.meta.url))));
const info = JSON.parse(readFileSync(new URL('../public/geo/bus-platforms.json', import.meta.url), 'utf8'));
const hintsUrl = new URL('../data/route-shape-hints.json', import.meta.url);
const hints = existsSync(hintsUrl) ? JSON.parse(readFileSync(hintsUrl, 'utf8')).patterns : {};
const t0 = Date.now();
const router = new RoadRouter(raw.roads, raw.serviceRoads ?? [], raw.terminalRoads ?? []);
const laneTags = laneConstraints(raw.roads);
console.log(`graph: ${router.edgeCount} edges in ${Date.now() - t0} ms`);
const lanesUrl = new URL('../data/route-shape-lanes.json', import.meta.url);
const oldLanes = existsSync(lanesUrl) ? JSON.parse(readFileSync(lanesUrl, 'utf8')).patterns : {};
const readJson = u => (existsSync(u) ? JSON.parse(readFileSync(u, 'utf8')) : null);
const geoUrl = file => new URL(`../public/geo/${file}`, import.meta.url);
const kept = Object.fromEntries([...sources].map(src => [src, changed ? keptPatterns(readJson(geoUrl(shapesFile(src))), idx, also) : {}]));
const skip = Object.assign({}, ...Object.values(kept));
const { bySource, lanes, tot, worst } = routePatterns({
  router,
  laneTags,
  index: idx,
  hints,
  sources,
  only,
  lanes: only ? { ...oldLanes } : {},
  skip,
});
for (const [src, patterns] of Object.entries(bySource)) {
  const fileUrl = geoUrl(shapesFile(src));
  const oldBase = only ? null : readJson(fileUrl); // a --only run rewrites a partial bundle: never prune from it
  const newBase = shapesBundle(src, joinPatterns(idx, kept[src], patterns), info.snapshot);
  writeFileSync(fileUrl, JSON.stringify(newBase));
  // GPS-learned overlay patterns were learned against the old base geometry; mergeLearned would put it back on a stop-hash match. Drop them so they get re-learned.
  const ovUrl = geoUrl(learnedFile(src)),
    overlay = pruneLearned ? readJson(ovUrl) : null;
  if (oldBase && overlay) {
    const stale = changed ? unkeptLearnedKeys(overlay, kept[src]) : staleLearnedKeys(oldBase, newBase, overlay, oldLanes, lanes);
    if (stale.length) {
      writeFileSync(ovUrl, dropKeys(readFileSync(ovUrl, 'utf8'), stale)); // textual removal keeps every other byte as route_geometry.py wrote it
      console.log(`pruned ${stale.length} stale learned patterns from ${learnedFile(src)}: ${stale.join(' ')}`);
    }
  }
  const n = Object.keys(kept[src]).length;
  console.log(shapesFile(src), Object.keys(patterns).length, 'patterns routed' + (n ? `, ${n} kept` : ''));
}
// a kept pattern keeps its lanes; one of a city outside --sources too (the file holds every city)
const allLanes = changed
  ? joinPatterns(idx, Object.fromEntries(Object.entries(oldLanes).filter(([k]) => skip[k] || !sources.has(k.split(':')[0]))), lanes)
  : lanes;
writeFileSync(lanesUrl, JSON.stringify(lanesBundle(info.snapshot, allLanes)));
const { summary, report } = shapesReport(tot, worst, Date.now() - t0);
if (!changed)
  // the report counts a whole build
  writeFileSync(new URL('../data/route-shapes-report.json', import.meta.url), JSON.stringify(report, null, 1));
console.log(JSON.stringify(summary));
