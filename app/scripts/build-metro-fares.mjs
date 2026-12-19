// Builds public/geo/metro-fares.json, the MRT and light-rail fares the journey planner prices train rides with (core/fares/metro.ts
// reads it): one station-to-station fare table per operator, adult fares paid by stored-value card (EasyCard, iPASS, …), which is the
// planner's default rider. The inputs are not in this repo: pass the directory of saved TDX metro responses, as for build-metro.mjs
// (`<dir>/ODFare/<operator>.json[.gz]`, from `GET https://tdx.transportdata.tw/api/basic/v2/Rail/Metro/ODFare/<Operator>?$format=JSON`).
//
// Run: node scripts/build-metro-fares.mjs --snapshot 2026-12-10 <dir of saved v2/Rail/Metro responses>
//
// Rules, so a rebuild from the same responses writes the same bytes:
// - Operators: the ones metro.json holds (Taipei Metro TRTC, New Taipei Metro NTMC, Danhai and Ankeng light rail, Taoyuan Airport MRT).
// - Price: FareClass 1 (adult). TicketType 3 (electronic ticket) where the pair lists it; else TicketType 1 (single-journey ticket).
//   Taipei Metro and the Circular line list only single-journey fares: an adult pays the same by card there (the per-ride card discount
//   was replaced by a monthly frequent-rider rebate, which depends on the month's rides and is not a per-ride price).
// - Each operator's table covers only its own stations, and New Taipei Metro's only pairs on one line (no Circular ↔ Sanying pairs). A
//   ride that stays inside the fare gates from one operator's line to another's (板橋 BL07 → Y16, 頂埔 BL01 → LB01) has one through fare
//   that no table holds: the app leaves it unknown.
// - Fares are the same both ways (the build fails if one is not), so each table keeps one triangle: for stations i < j in the listed
//   order, row by row, the fare from i to j; 0 where the operator lists none. A ride back to the station one entered is not stored.
// - Duplicate rows in the feed (TRTC lists some pairs twice with the same price) are kept once; a pair listed at two prices fails.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const OUT = new URL('../public/geo/metro-fares.json', import.meta.url);
const OPERATORS = ['TRTC', 'NTMC', 'NTDLRT', 'NTALRT', 'TYMC'];

const args = process.argv.slice(2);
const at = args.indexOf('--snapshot');
const snapshot = at >= 0 ? args.splice(at, 2)[1] : undefined;
if (!snapshot || !/^\d{4}-\d{2}-\d{2}$/.test(snapshot) || args.length !== 1) {
  console.error('usage: node scripts/build-metro-fares.mjs --snapshot YYYY-MM-DD <dir of saved TDX v2/Rail/Metro responses>');
  process.exit(2);
}
const DIR = args[0];

function load(op) {
  for (const f of [`${op}.json.gz`, `${op}.json`]) {
    const p = join(DIR, 'ODFare', f);
    if (!existsSync(p)) continue;
    const buf = readFileSync(p);
    return JSON.parse((f.endsWith('.gz') ? gunzipSync(buf) : buf).toString('utf8'));
  }
  throw new Error(`missing ODFare/${op}.json[.gz] in ${DIR}`);
}

function fail(msg) {
  console.error(`build-metro-fares: ${msg}`);
  process.exit(1);
}

const operators = [];
for (const op of OPERATORS) {
  const rows = load(op);
  const tickets = new Set();
  const price = new Map();
  const stations = new Set();
  let updatedAt = '';
  for (const r of rows) {
    const o = r.OriginStationID,
      d = r.DestinationStationID;
    if (!o || !d) continue;
    stations.add(o).add(d);
    if (r.SrcUpdateTime && r.SrcUpdateTime > updatedAt) updatedAt = r.SrcUpdateTime;
    if (o === d) continue;
    const adult = (r.Fares ?? []).filter(f => f.FareClass === 1);
    const ticket = adult.some(f => f.TicketType === 3) ? 3 : 1;
    const ps = new Set(adult.filter(f => f.TicketType === ticket).map(f => f.Price));
    if (ps.size > 1) fail(`${op} ${o}→${d}: adult fares ${[...ps].join(', ')}`);
    const p = [...ps][0];
    if (!(Number.isInteger(p) && p > 0)) continue;
    const k = `${o}>${d}`;
    if (price.has(k) && price.get(k) !== p) fail(`${op} ${o}→${d}: listed at ${price.get(k)} and ${p}`);
    price.set(k, p);
    tickets.add(ticket === 3 ? 'card' : 'single');
  }
  const ids = [...stations].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const fares = [];
  let priced = 0;
  for (let i = 0; i < ids.length; i++)
    for (let j = i + 1; j < ids.length; j++) {
      const ab = price.get(`${ids[i]}>${ids[j]}`),
        ba = price.get(`${ids[j]}>${ids[i]}`);
      if (ab !== undefined && ba !== undefined && ab !== ba) fail(`${op} ${ids[i]}↔${ids[j]}: ${ab} one way, ${ba} the other`);
      const p = ab ?? ba ?? 0;
      if (p) priced++;
      fares.push(p);
    }
  operators.push([op, updatedAt.slice(0, 10), ids, fares]);
  const vals = fares.filter(Boolean);
  console.log(
    `${op}: ${ids.length} stations, ${priced}/${fares.length} pairs priced (${[...tickets].sort().join(' + ')} fares), ` +
      `NT$${Math.min(...vals)}–${Math.max(...vals)}, source ${updatedAt.slice(0, 10)}`,
  );
}

const out = {
  version: 1,
  license: 'Open Government Data License, version 1.0 (Taiwan)',
  source: 'MOTC Transport Data eXchange (TDX): Rail/Metro/ODFare, adult fares (FareClass 1)',
  snapshot,
  fields: { operators: ['id', 'updatedAt', 'stations', 'fares'] },
  operators,
};
const text = JSON.stringify(out) + '\n';
writeFileSync(OUT, text);
console.log(`wrote ${OUT.pathname}: ${text.length} bytes`);
