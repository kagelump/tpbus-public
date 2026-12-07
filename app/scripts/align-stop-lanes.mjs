// Build step: centre each stop's lane band (data/lanes.json) on the drawn route lines serving the stop, then re-shard it.
//   npx vite-node scripts/align-stop-lanes.mjs   (after build-street, build-route-shapes and observatory/obs/route_geometry.py)
// The rule and its limits are in scripts/stop-lane-align.mjs.
import { laneShift, shiftVector, translate } from './stop-lane-align.mjs';

const { readFileSync, writeFileSync, existsSync } = await import('node:fs');
const { gunzipSync } = await import('node:zlib');
const { decodePattern } = await import('../src/core/geometry/roadshapes.ts');
const J = u => JSON.parse(readFileSync(new URL(u, import.meta.url), 'utf8'));
const lanesUrl = new URL('../data/lanes.json', import.meta.url);
const lanes = JSON.parse(readFileSync(lanesUrl, 'utf8'));
const idx = JSON.parse(gunzipSync(readFileSync(new URL('../public/seed-static.json.gz', import.meta.url))));
const drawn = {};
for (const [base, learned] of [
  ['../public/geo/route-shapes.json', '../public/geo/route-shapes-learned.json'],
  ['../public/geo/route-shapes-ntpc.json', '../public/geo/route-shapes-learned-ntpc.json'],
]) {
  const b = J(base).patterns,
    o = existsSync(new URL(learned, import.meta.url)) ? J(learned).patterns : {};
  for (const [k, e] of Object.entries(b)) drawn[k] = o[k]?.h === e.h ? o[k] : e;
}
// per stop location: the drawn line leaving it (out) and arriving at it, reversed (in), for every pattern that serves it
const at = new Map();
for (const [k, seq] of Object.entries(idx.sequences)) {
  const e = drawn[k];
  if (!e) continue;
  const { pts, stopIdx } = decodePattern(e);
  const ll = pts.map(p => [p.lon, p.lat]);
  seq.forEach((v, i) => {
    const s = stopIdx[i];
    if (s === undefined) return;
    const r = at.get(v.locationId) ?? { out: [], in: [] };
    if (s < ll.length - 1) r.out.push(ll.slice(s));
    if (s > 0) r.in.push(ll.slice(0, s + 1).reverse());
    at.set(v.locationId, r);
  });
}
let shifted = 0,
  total = 0;
const sizes = [];
const round5 = c => [+c[0].toFixed(5), +c[1].toFixed(5)];
for (const f of lanes.features) {
  // Undo an earlier alignment with the exact vector it applied, so re-running the step is safe.
  if (f.d) f.coords = translate(f.coords, [-f.d[0], -f.d[1]]).map(round5);
  delete f.a;
  delete f.d;
  const r = at.get(f.lid);
  total++;
  if (!r) continue;
  const off = laneShift(f.coords, r[f.k === 'in' ? 'in' : 'out'], f.w);
  if (!off) continue;
  f.d = shiftVector(f.coords, off);
  f.coords = translate(f.coords, f.d).map(round5);
  f.a = +off.toFixed(1);
  shifted++;
  sizes.push(Math.abs(off));
}
lanes.assumption =
  'lanes follow the OSM road graph from the stop toward the next stops of its routes (out) and back toward the previous stops (in); stops without route evidence use the nearest road along the compass bearing. Stylised kerb-side offset, then moved, where the drawn route lines serving the stop agree, just enough to hold them inside the band (`a`: the shift, metres left of travel; `d`: the exact translation applied, metres east and north). Not a surveyed lane.';
writeFileSync(lanesUrl, JSON.stringify(lanes));
sizes.sort((a, b) => a - b);
console.log(
  JSON.stringify({
    lanes: total,
    shifted,
    medianShiftM: sizes[Math.floor(sizes.length / 2)] ?? 0,
    over10m: sizes.filter(s => s > 10).length,
  }),
);
await import('./build-lane-shards.mjs');
