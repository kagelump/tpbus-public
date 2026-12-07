// Build step: crossings (zebra) + inferred BRT median platforms near boarding points + stop lanes (data/lanes.json, sharded into
// public/geo/lanes/ for the app). Rules: src/core/street.ts (tested).
//   run AFTER build-bus-islands.mjs (it appends BRT islands to public/geo/bus-platforms.json, replacing earlier inferred ones).
// © OpenStreetMap contributors, ODbL. Zebra extents come from OSM crossing geometry; BRT islands are an ASSUMPTION (see About), not surveyed.
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildCrossings, inferBrtMedians, buildLanes, buildRouteLanesTwoPass, splitAtStop, BRT } from '../src/core/street.ts';
const raw = JSON.parse(readFileSync(new URL('../data/street-raw.json', import.meta.url), 'utf8'));
const idx = JSON.parse(gunzipSync(readFileSync(new URL('../public/seed-static.json.gz', import.meta.url))));
const locs = Object.values(idx.locations).map(l => ({ id: l.id, lon: l.lon, lat: l.lat, bearing: l.bearing }));
const cr = buildCrossings(raw.crossings, raw.roads, locs);
const info = JSON.parse(readFileSync(new URL('../public/geo/bus-platforms.json', import.meta.url), 'utf8'));
writeFileSync(
  new URL('../public/geo/crossings.json', import.meta.url),
  JSON.stringify({
    license: 'ODbL © OpenStreetMap contributors',
    snapshot: info.snapshot,
    source: info.source,
    stripeWidthM: 3.6,
    stripeM: 0.9,
    assumption:
      'zebra stripes are drawn along OSM crossing ways (or perpendicular to the road at zebra-tagged nodes); stripe width is a drawing assumption',
    features: cr.features,
  }),
);
const kept = info.features.filter(f => f.kind !== 'brt'),
  skip = new Set(kept.flatMap(f => f.locs));
const brt = inferBrtMedians(raw.roads, locs, skip);
info.features = [...kept, ...brt.features];
info.brtAssumption = {
  rule: 'stop within 10 m of a busway / bus-lane carriageway and flanked by carriageways on both sides, or within 4 m of the centreline of a >=4-lane two-way road with a bus lane',
  footprintM: [BRT.widthM, BRT.lenM],
  surveyed: false,
};
writeFileSync(new URL('../public/geo/bus-platforms.json', import.meta.url), JSON.stringify(info));
// Lanes: follow the road graph toward the next stops (out) / back toward the previous stops (in) of each stop's routes; compass-only fallback otherwise.
const R = Math.PI / 180,
  mxy = l => [(l.lon - 121.55) * 111195 * Math.cos(25.04 * R), (l.lat - 25.04) * 111195],
  far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) >= 60;
const nb = new Map();
for (const l of locs) {
  const nexts = [],
    prevs = [],
    P = mxy(l);
  for (const v of idx.visitsByLocation[l.id] ?? []) {
    const seq = idx.sequences[`${v.routeId}:${v.direction}`];
    if (!seq) continue;
    const i = seq.findIndex(x => x.seq === v.seq && x.locationId === l.id);
    if (i < 0) continue;
    const pick = range => {
      for (const k of range) {
        const o = idx.locations[seq[k].locationId];
        if (o && far(mxy(o), P)) return [o.lon, o.lat];
      }
      return null;
    };
    const nx = pick(Array.from({ length: Math.max(0, Math.min(3, seq.length - i - 1)) }, (_, j) => i + 1 + j)),
      pv = pick(Array.from({ length: Math.max(0, Math.min(3, i)) }, (_, j) => i - 1 - j));
    const dedupe = (arr, t) => {
      if (
        t &&
        !arr.some(
          a =>
            Math.hypot(
              mxy({ lon: a[0], lat: a[1] })[0] - mxy({ lon: t[0], lat: t[1] })[0],
              mxy({ lon: a[0], lat: a[1] })[1] - mxy({ lon: t[0], lat: t[1] })[1],
            ) < 50,
        )
      )
        arr.push(t);
    };
    dedupe(nexts, nx);
    dedupe(prevs, pv);
  }
  nb.set(l.id, { nexts: nexts.slice(0, 6), prevs: prevs.slice(0, 6) });
}
// Normal pass, then a second pass (service roads / links, features carry `w`) for stops it could not place; see buildRouteLanesTwoPass. Legacy raw files without `serviceRoads` skip it.
const rl = buildRouteLanesTwoPass(raw.roads, raw.serviceRoads, locs, nb);
const have = new Set(rl.features.map(f => f.lid));
const fb = buildLanes(raw.roads, locs),
  byLoc = new Map(locs.map(l => [l.id, l]));
const fallback = fb.features
  .filter(f => !have.has(f.lid))
  .flatMap(f => {
    const l = byLoc.get(f.lid);
    return splitAtStop(f, [l.lon, l.lat]);
  });
const lanes = {
  features: [...rl.features, ...fallback],
  stats: { ...rl.stats, fallbackStops: new Set(fallback.map(f => f.lid)).size, fallbackFeatures: fallback.length },
};
// The whole bundle goes to data/lanes.json, outside public/ so the app does not ship it twice (the site publishes it as the ODbL download);
// the app gets it split into public/geo/lanes/<n>.json shards by build-lane-shards.mjs, run below.
writeFileSync(
  new URL('../data/lanes.json', import.meta.url),
  JSON.stringify({
    license: 'ODbL © OpenStreetMap contributors',
    snapshot: info.snapshot,
    assumption:
      'lanes follow the OSM road graph from the stop toward the next stops of its routes (out) and back toward the previous stops (in); stops without route evidence use the nearest road along the compass bearing. Stylised kerb-side offset, not a surveyed lane.',
    features: lanes.features.map(f => ({
      lid: f.lid,
      k: f.k ?? 'out',
      ...(f.w ? { w: f.w } : {}),
      coords: f.coords.map(c => [+c[0].toFixed(5), +c[1].toFixed(5)]),
    })),
  }),
);
const rep = { lanes: lanes.stats, crossings: { ...cr.stats, total: cr.features.length }, brt: brt.stats };
writeFileSync(new URL('../data/street-report.json', import.meta.url), JSON.stringify(rep, null, 1));
console.log(JSON.stringify(rep));
await import('./build-lane-shards.mjs');
