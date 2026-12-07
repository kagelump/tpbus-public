// Reproducible extraction of OSM bus-platform ways from a Geofabrik Taiwan extract (no Overpass, no rate limits).
//   node scripts/extract-platforms-geofabrik.mjs data/geofabrik/taiwan-261114.osm.pbf
// Writes data/platforms-raw.json {snapshot, source, sha256, license, ways:[{id,tags,geometry}]} for scripts/build-bus-islands.mjs.
// Data © OpenStreetMap contributors, ODbL. Requires `osmium` (osmium-tool).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
const pbf = process.argv[2];
if (!pbf) throw new Error('usage: extract-platforms-geofabrik.mjs <taiwan.osm.pbf>');
const BBOX = '121.21,24.82,122.02,25.32'; // Taipei City + New Taipei City: extent of all stop locations + 0.02 deg margin (lon,lat order for osmium; same as extract-street-geofabrik.mjs)
const work = mkdtempSync(join(tmpdir(), 'tpbus-osm-')),
  run = (...a) => execFileSync('osmium', a, { encoding: 'utf8', maxBuffer: 1 << 28 });
const sha256 = createHash('sha256').update(readFileSync(pbf)).digest('hex');
const ts = run('fileinfo', '-g', 'header.option.osmosis_replication_timestamp', pbf).trim() || basename(pbf);
run('extract', '-b', BBOX, '-s', 'complete_ways', '-O', '-o', join(work, 'taipei.pbf'), pbf);
run('tags-filter', '-O', '-o', join(work, 'plat.pbf'), join(work, 'taipei.pbf'), 'w/highway=platform', 'w/public_transport=platform');
run(
  'export',
  '-O',
  '--add-unique-id=type_id',
  '-f',
  'geojson',
  '--geometry-types=linestring,polygon',
  '-o',
  join(work, 'plat.geojson'),
  join(work, 'plat.pbf'),
);
run('tags-filter', '-O', '-o', join(work, 'isl.pbf'), join(work, 'taipei.pbf'), 'w/area:highway=traffic_island');
run(
  'export',
  '-O',
  '--add-unique-id=type_id',
  '-f',
  'geojson',
  '--geometry-types=polygon',
  '-o',
  join(work, 'isl.geojson'),
  join(work, 'isl.pbf'),
);
/** Bus platforms only: highway=platform, or public_transport=platform with bus=yes; never indoor/underground or rail-ish modes. */
const isBusPlatform = t =>
  (t.highway === 'platform' || (t.public_transport === 'platform' && t.bus === 'yes')) &&
  !t.railway &&
  t.indoor !== 'yes' &&
  !(Number(t.layer) < 0) &&
  !(Number(t.level) < 0) &&
  !['light_rail', 'subway', 'train', 'tram', 'monorail'].some(m => t[m] === 'yes');
const gj = JSON.parse(readFileSync(join(work, 'plat.geojson'), 'utf8'));
const ways = [];
for (const f of gj.features) {
  const id = Number(String(f.id ?? '').replace(/^w/, ''));
  const g = f.geometry;
  if (!g) continue;
  const ring = g.type === 'Polygon' ? g.coordinates[0] : g.type === 'LineString' ? g.coordinates : null;
  if (!ring || ring.length < 2) continue;
  const tags = { ...f.properties };
  for (const k of Object.keys(tags)) if (k.startsWith('@')) delete tags[k];
  if (!isBusPlatform(tags)) continue;
  ways.push({ id, tags, geometry: ring.map(c => [c[0], c[1]]) });
}
// Mapped traffic islands (area:highway=traffic_island): outer rings only. Sparse in OSM Taipei, but real mapped geometry.
/** osmium area ids: `a<N>`, N even = way N/2, odd = relation (N-1)/2. The filter below is w/ only, so relations should not occur. */
const osmId = id => {
  const m = /^a(\d+)$/.exec(String(id ?? ''));
  if (m) {
    const n = Number(m[1]);
    return n % 2 === 0 ? `w${n / 2}` : `r${(n - 1) / 2}`;
  }
  return String(id ?? 'unknown');
};
const islands = [];
for (const f of JSON.parse(readFileSync(join(work, 'isl.geojson'), 'utf8')).features) {
  const g = f.geometry;
  const polys = g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : [];
  polys.forEach((p, k) => islands.push({ id: osmId(f.id) + (polys.length > 1 ? `#${k}` : ''), geometry: p[0].map(c => [c[0], c[1]]) }));
}
writeFileSync(
  new URL('../data/platforms-raw.json', import.meta.url),
  JSON.stringify({
    islands,
    snapshot: ts,
    fetched: `geofabrik ${basename(pbf)}`,
    sha256,
    license: 'ODbL © OpenStreetMap contributors',
    ways,
  }),
);
console.log({ islands: islands.length, ways: ways.length, snapshot: ts, sha256: sha256.slice(0, 16) + '…' });
