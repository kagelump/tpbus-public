// Build step: road-following shapes for every bus route pattern -> public/geo/route-shapes.json
//   npx vite-node scripts/build-route-shapes.mjs [-- --sources tpe,ntpc] [--only tpe:R10142:0]
// Writes one bundle per city (public/geo/route-shapes.json = Taipei, route-shapes-ntpc.json = New Taipei) so a user only downloads what the app shows.
// Input: data/street-raw.json (OSM roads from scripts/extract-street-geofabrik.mjs) + public/seed-static.json.gz (stop sequences).
// Each pattern is routed stop to stop over the road graph (src/core/routeshape.ts); pairs with no sensible road path keep their chord.
// © OpenStreetMap contributors, ODbL. Geometry is derived from OSM and the stop sequences, not surveyed.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { RoadRouter } from '../src/core/routeshape.ts';
import { geometryFingerprint, laneConstraints, staleLaneKeys } from './route-lane-tags.mjs';
import { encodePattern, hashIds, staleOverlayKeys } from '../src/core/geometry/roadshapes.ts';
/** Remove top-level pattern entries `"key":{...}` from compact JSON text without re-serialising the rest. */
function dropKeys(text, keys) {
  for (const k of keys) {
    const head = `"${k}":{`,
      at = text.indexOf(head);
    if (at < 0) throw new Error(`overlay key not found: ${k}`);
    let depth = 0,
      i = at + head.length - 1,
      inStr = false;
    for (; i < text.length; i++) {
      const c = text[i];
      if (inStr) {
        if (c === '\\') i++;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) break;
    }
    // also take one adjoining comma
    let from = at,
      to = i + 1;
    if (text[to] === ',') to++;
    else if (text[from - 1] === ',') from--;
    text = text.slice(0, from) + text.slice(to);
  }
  return text;
}
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const sources = new Set(arg('--sources', 'tpe,ntpc').split(',')),
  only = arg('--only', ''),
  pruneLearned = !process.argv.includes('--no-prune-learned');
const raw = JSON.parse(readFileSync(new URL('../data/street-raw.json', import.meta.url), 'utf8'));
const idx = JSON.parse(gunzipSync(readFileSync(new URL('../public/seed-static.json.gz', import.meta.url))));
const info = JSON.parse(readFileSync(new URL('../public/geo/bus-platforms.json', import.meta.url), 'utf8'));
const hintsUrl = new URL('../data/route-shape-hints.json', import.meta.url);
const hints = existsSync(hintsUrl) ? JSON.parse(readFileSync(hintsUrl, 'utf8')).patterns : {};
const t0 = Date.now();
const router = new RoadRouter(raw.roads, raw.serviceRoads ?? []);
const laneTags = laneConstraints(raw.roads);
console.log(`graph: ${router.edgeCount} edges in ${Date.now() - t0} ms`);
const lanesUrl = new URL('../data/route-shape-lanes.json', import.meta.url);
const oldLanes = existsSync(lanesUrl) ? JSON.parse(readFileSync(lanesUrl, 'utf8')).patterns : {};
const lanes = only ? { ...oldLanes } : {};
const bySource = Object.fromEntries([...sources].map(x => [x, {}])),
  tot = { patterns: 0, skipped: 0, pairs: 0, routed: 0, contra: 0, chord: 0, long: 0, allChord: 0 },
  worst = [];
for (const [key, seq] of Object.entries(idx.sequences)) {
  if (!sources.has(key.split(':')[0]) || (only && key !== only)) continue;
  const stops = seq.map(v => idx.locations[v.locationId]);
  if (stops.some(l => !l || !Number.isFinite(l.lat) || !Number.isFinite(l.lon))) {
    tot.skipped++;
    continue;
  }
  const hint = hints[key];
  const observations = hint?.h === hashIds(seq.map(v => v.locationId)) ? hint.pairs : undefined;
  const r = router.routePattern(
    stops.map(l => ({ id: l.id, lat: l.lat, lon: l.lon, bearing: l.bearing })),
    observations,
  );
  if (!r) {
    tot.skipped++;
    continue;
  }
  tot.patterns++;
  tot.pairs += r.stats.pairs;
  tot.routed += r.stats.routed;
  tot.contra += r.stats.contra;
  tot.chord += r.stats.chord;
  tot.long += r.stats.long;
  if (r.stats.routed === 0) tot.allChord++;
  if (r.stats.chord / r.stats.pairs > 0.3) worst.push([key, r.stats.chord, r.stats.pairs]);
  const encoded = encodePattern(
    r.pts,
    r.stopIdx,
    seq.map(v => v.locationId),
    [r.stats.routed, r.stats.pairs],
  );
  // Lane layouts and busway runs (base vertex indices) are offline inputs to the learner, kept out of the shipped bundle.
  lanes[key] = { h: encoded.h, g: geometryFingerprint(encoded.p), ...laneTags(r.pts) };
  bySource[key.split(':')[0]][key] = encoded;
}
const note =
  'Route shapes are the shortest legal path over the OSM road graph between consecutive stops (contraflow only when no legal path exists; straight chord where no sensible road path exists). Stop pairs at least 3 km apart in a straight line are routed by approximate travel time instead (motorway and trunk roads preferred, tunnels allowed). Derived, not surveyed.';
for (const [src, patterns] of Object.entries(bySource)) {
  const file = src === 'tpe' ? 'route-shapes.json' : `route-shapes-${src}.json`,
    fileUrl = new URL(`../public/geo/${file}`, import.meta.url);
  const readJson = u => (existsSync(u) ? JSON.parse(readFileSync(u, 'utf8')) : null);
  const oldBase = only ? null : readJson(fileUrl); // a --only run rewrites a partial bundle: never prune from it
  const assumption = src === 'tpe' ? note + ' Where GPS hints exist, trip-backed observations select among legal carriageways.' : note;
  const newBase = { v: 1, license: 'ODbL © OpenStreetMap contributors', snapshot: info.snapshot, assumption, patterns };
  writeFileSync(fileUrl, JSON.stringify(newBase));
  // GPS-learned overlay patterns were learned against the old base geometry; mergeLearned would put it back on a stop-hash match. Drop them so they get re-learned.
  const ovUrl = new URL(
      `../public/geo/${src === 'tpe' ? 'route-shapes-learned.json' : `route-shapes-learned-${src}.json`}`,
      import.meta.url,
    ),
    overlay = pruneLearned ? readJson(ovUrl) : null;
  if (oldBase && overlay) {
    const stale = [...new Set([...staleOverlayKeys(oldBase, newBase, overlay), ...staleLaneKeys(oldLanes, lanes, overlay)])];
    const text = readFileSync(ovUrl, 'utf8');
    if (stale.length) {
      writeFileSync(ovUrl, dropKeys(text, stale)); // textual removal keeps every other byte as route_geometry.py wrote it
      console.log(`pruned ${stale.length} stale learned patterns from ${ovUrl.pathname.split('/').pop()}: ${stale.join(' ')}`);
    }
  }
  console.log(file, Object.keys(patterns).length, 'patterns');
}
writeFileSync(
  lanesUrl,
  JSON.stringify({
    snapshot: info.snapshot,
    note: 'Offline learner input (observatory/obs/route_geometry.py), not shipped: per pattern, h = stop hash, g = fingerprint of the base geometry the lanes were matched against, b = separate busway runs and l = [first, last, signed carriageway chain id, bus lane index or -1, ...lane centres in metres left of travel], in base vertex indices.',
    patterns: lanes,
  }),
);
const rep = {
  ...tot,
  chordPct: +((100 * tot.chord) / tot.pairs).toFixed(1),
  contraPct: +((100 * tot.contra) / tot.pairs).toFixed(1),
  ms: Date.now() - t0,
  mostlyChord: worst.length,
};
writeFileSync(
  new URL('../data/route-shapes-report.json', import.meta.url),
  JSON.stringify({ ...rep, worst: worst.sort((a, b) => b[1] / b[2] - a[1] / a[2]).slice(0, 40) }, null, 1),
);
console.log(JSON.stringify(rep));
