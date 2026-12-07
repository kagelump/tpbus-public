// Extract marked-crossing objects and surface roads from a Geofabrik Taiwan extract (osmium-tool required).
//   node scripts/extract-street-geofabrik.mjs data/geofabrik/taiwan-261114.osm.pbf   -> data/street-raw.json (git-ignored; rebuilt from the pbf)
// Data © OpenStreetMap contributors, ODbL.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const pbf = process.argv[2];
if (!pbf) throw new Error('usage: extract-street-geofabrik.mjs <taiwan.osm.pbf>');
const work = mkdtempSync(join(tmpdir(), 'tpbus-street-')),
  run = (...a) => execFileSync('osmium', a, { encoding: 'utf8', maxBuffer: 1 << 28 });
// Taipei City + New Taipei City: the extent of every stop location in the index (121.23-122.00 E, 24.84-25.30 N) plus a 0.02 deg margin.
const BBOX = '121.21,24.82,122.02,25.32';
run('extract', '-b', BBOX, '-s', 'complete_ways', '-O', '-o', join(work, 'taipei.pbf'), pbf);
run(
  'tags-filter',
  '-O',
  '-o',
  join(work, 'cross.pbf'),
  join(work, 'taipei.pbf'),
  'n/highway=crossing',
  'w/highway=crossing',
  'w/footway=crossing',
);
run(
  'export',
  '-O',
  '--add-unique-id=type_id',
  '-f',
  'geojson',
  '--geometry-types=point,linestring',
  '-o',
  join(work, 'cross.geojson'),
  join(work, 'cross.pbf'),
);
run(
  'tags-filter',
  '-O',
  '-o',
  join(work, 'roads.pbf'),
  join(work, 'taipei.pbf'),
  'w/highway=motorway,trunk,primary,secondary,tertiary,unclassified,residential,living_street,busway',
);
run(
  'export',
  '-O',
  '--add-unique-id=type_id',
  '-f',
  'geojson',
  '--geometry-types=linestring',
  '-o',
  join(work, 'roads.geojson'),
  join(work, 'roads.pbf'),
);
// Second-pass roads: service roads and slip/link ramps. NOT used for the first lane pass (they are not drawn as visible roads); build-street.mjs only
// falls back to them for stops the first pass could not place (e.g. a bus-only turnaround mapped as highway=service). Parking aisles, driveways etc. are dropped.
run(
  'tags-filter',
  '-O',
  '-o',
  join(work, 'svc.pbf'),
  join(work, 'taipei.pbf'),
  'w/highway=service,motorway_link,trunk_link,primary_link,secondary_link,tertiary_link',
);
run(
  'export',
  '-O',
  '--add-unique-id=type_id',
  '-f',
  'geojson',
  '--geometry-types=linestring',
  '-o',
  join(work, 'svc.geojson'),
  join(work, 'svc.pbf'),
);
const tags = p => {
  const t = {};
  for (const [k, v] of Object.entries(p)) if (!k.startsWith('@')) t[k] = String(v);
  return t;
};
const feats = f => JSON.parse(readFileSync(join(work, f), 'utf8')).features;
const crossings = feats('cross.geojson')
  .filter(f => f.geometry)
  .map(f => ({
    id: String(f.id),
    tags: tags(f.properties),
    geometry: f.geometry.type === 'Point' ? [f.geometry.coordinates] : f.geometry.coordinates,
  }));
const roads = feats('roads.geojson').map(f => ({
  id: Number(String(f.id).replace(/^w/, '')),
  tags: tags(f.properties),
  geometry: f.geometry.coordinates,
}));
const NOT_FOR_BUSES = new Set(['parking_aisle', 'driveway', 'drive-through', 'emergency_access', 'alley']);
const serviceRoads = feats('svc.geojson')
  .filter(f => !NOT_FOR_BUSES.has(f.properties.service))
  .map(f => ({ id: Number(String(f.id).replace(/^w/, '')), tags: tags(f.properties), geometry: f.geometry.coordinates }));
writeFileSync(new URL('../data/street-raw.json', import.meta.url), JSON.stringify({ crossings, roads, serviceRoads }));
console.log({ crossings: crossings.length, roads: roads.length, serviceRoads: serviceRoads.length });
