// Builds public/geo/youbike.json, the YouBike 2.0 stations the map draws (core/bike-stations.ts reads it), from TDX's bike station lists
// for Taipei and New Taipei (`GET https://tdx.transportdata.tw/api/basic/v2/Bike/Station/City/{Taipei,NewTaipei}?$format=JSON`).
// The inputs are not in this repo: pass the saved responses, as JSON or gzipped JSON, and the date they were pulled.
//
// Run: node scripts/build-youbike.mjs --snapshot 2026-12-10 Taipei.json.gz NewTaipei.json.gz
//
// Each station becomes one row, [id, lon, lat, name, nameEn, docks, address, addressEn]: the "YouBike2.0_" prefix every name carries is
// dropped (the map's icon and the card say it once), coordinates are rounded to 1e-5° (about 1 m), rows are sorted by id so a rebuild
// from the same data writes the same bytes. Stations TDX lists twice keep the first.
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const OUT = new URL('../public/geo/youbike.json', import.meta.url);
const PREFIX = /^YouBike\s*2\.0[_\s]*/i;

const args = process.argv.slice(2);
const at = args.indexOf('--snapshot');
const snapshot = at >= 0 ? args.splice(at, 2)[1] : undefined;
if (!snapshot || !/^\d{4}-\d{2}-\d{2}$/.test(snapshot) || args.length === 0) {
  console.error('usage: node scripts/build-youbike.mjs --snapshot YYYY-MM-DD <tdx-station-list.json[.gz]>...');
  process.exit(2);
}

const clean = s => (s ?? '').replace(PREFIX, '').replace(/，/g, ', ').replace(/\s+/g, ' ').trim();
const round = x => Math.round(x * 1e5) / 1e5;

const seen = new Set();
const rows = [];
for (const file of args) {
  const raw = readFileSync(file);
  const list = JSON.parse((file.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8'));
  if (!Array.isArray(list)) throw new Error(`${file}: not a TDX station list`);
  for (const s of list) {
    const id = s.StationUID,
      p = s.StationPosition;
    if (!id || seen.has(id) || !p || !Number.isFinite(p.PositionLon) || !Number.isFinite(p.PositionLat)) continue;
    seen.add(id);
    const name = clean(s.StationName?.Zh_tw),
      nameEn = clean(s.StationName?.En);
    rows.push([
      id,
      round(p.PositionLon),
      round(p.PositionLat),
      name,
      nameEn === name ? '' : nameEn,
      Number.isInteger(s.BikesCapacity) ? s.BikesCapacity : 0,
      clean(s.StationAddress?.Zh_tw),
      clean(s.StationAddress?.En),
    ]);
  }
}
rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

const out = {
  license: 'Open Government Data License, version 1.0 (Taiwan)',
  source: 'MOTC Transport Data eXchange (TDX), YouBike 2.0 stations of Taipei City and New Taipei City',
  snapshot,
  fields: ['id', 'lon', 'lat', 'name', 'nameEn', 'docks', 'address', 'addressEn'],
  stations: rows,
};
// One station per line: a refresh's diff shows which stations changed.
const body = rows.map(r => JSON.stringify(r)).join(',\n');
const head = JSON.stringify({ ...out, stations: [] }).replace(/"stations":\[\]\}$/, '');
writeFileSync(OUT, `${head}"stations":[\n${body}\n]}\n`);
console.log(`wrote ${rows.length} stations to ${OUT.pathname}`);
