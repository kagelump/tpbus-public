// The importable part of build-street.mjs: OSM crossings and roads (data/street-raw.json), the seed index and the bus-platforms bundle in;
// public/geo/crossings.json, the bus-platforms bundle with inferred BRT medians, data/lanes.json and the build report out. The rules are in
// src/core/street.ts; the CLI keeps the file I/O, so tests/street-build.test.ts can pin the output on a small fixture.
// © OpenStreetMap contributors, ODbL. Zebra extents come from OSM crossing geometry; BRT islands are an ASSUMPTION (see About), not surveyed.
import { buildCrossings, inferBrtMedians, buildLanes, buildRouteLanesTwoPass, splitAtStop, BRT } from '../src/core/street.ts';
import { boardingPoints } from './bus-islands-build.mjs';

const R = Math.PI / 180,
  mxy = l => [(l.lon - 121.55) * 111195 * Math.cos(25.04 * R), (l.lat - 25.04) * 111195],
  far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) >= 60;

/**
 * For each boarding location, where its routes go: up to 6 `nexts` (the first of the next 3 stops at least 60 m away, per visit) and 6
 * `prevs` (the same backwards), as [lon, lat], dropping a point within 50 m of one already kept. Lanes follow the road toward them.
 */
export function routeNeighbours(index, locs) {
  const nb = new Map();
  for (const l of locs) {
    const nexts = [],
      prevs = [],
      P = mxy(l);
    for (const v of index.visitsByLocation[l.id] ?? []) {
      const seq = index.sequences[`${v.routeId}:${v.direction}`];
      if (!seq) continue;
      const i = seq.findIndex(x => x.seq === v.seq && x.locationId === l.id);
      if (i < 0) continue;
      const pick = range => {
        for (const k of range) {
          const o = index.locations[seq[k].locationId];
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
  return nb;
}

/**
 * The street bundles for `raw` ({crossings, roads, serviceRoads?}), the seed `index` and the current bus-platforms bundle `platforms`
 * (build-bus-islands.mjs's output; it is not changed). Returns `crossings` (public/geo/crossings.json), `platforms` (bus-platforms.json with
 * earlier inferred BRT islands replaced by fresh ones), `lanes` (data/lanes.json, before sharding) and `report` (data/street-report.json).
 */
export function buildStreet(raw, index, platforms) {
  const locs = boardingPoints(index);
  const cr = buildCrossings(raw.crossings, raw.roads, locs);
  const crossings = {
    license: 'ODbL © OpenStreetMap contributors',
    snapshot: platforms.snapshot,
    source: platforms.source,
    stripeWidthM: 3.6,
    stripeM: 0.9,
    assumption:
      'zebra stripes are drawn along OSM crossing ways (or perpendicular to the road at zebra-tagged nodes); stripe width is a drawing assumption',
    features: cr.features,
  };
  const kept = platforms.features.filter(f => f.kind !== 'brt'),
    skip = new Set(kept.flatMap(f => f.locs));
  const brt = inferBrtMedians(raw.roads, locs, skip);
  // Spread, then override: keys keep their order in the file (a new brtAssumption goes last).
  const withBrt = {
    ...platforms,
    features: [...kept, ...brt.features],
    brtAssumption: {
      rule: 'stop within 10 m of a busway / bus-lane carriageway and flanked by carriageways on both sides, or within 4 m of the centreline of a >=4-lane two-way road with a bus lane',
      footprintM: [BRT.widthM, BRT.lenM],
      surveyed: false,
    },
  };
  // Lanes: follow the road graph toward the next stops (out) / back toward the previous stops (in) of each stop's routes; compass-only
  // fallback otherwise. Normal pass, then a second pass (service roads / links, features carry `w`) for stops it could not place; see
  // buildRouteLanesTwoPass. Legacy raw files without `serviceRoads` skip it.
  const rl = buildRouteLanesTwoPass(raw.roads, raw.serviceRoads, locs, routeNeighbours(index, locs));
  const have = new Set(rl.features.map(f => f.lid));
  const fb = buildLanes(raw.roads, locs),
    byLoc = new Map(locs.map(l => [l.id, l]));
  const fallback = fb.features
    .filter(f => !have.has(f.lid))
    .flatMap(f => {
      const l = byLoc.get(f.lid);
      return splitAtStop(f, [l.lon, l.lat]);
    });
  const laneStats = { ...rl.stats, fallbackStops: new Set(fallback.map(f => f.lid)).size, fallbackFeatures: fallback.length };
  const lanes = {
    license: 'ODbL © OpenStreetMap contributors',
    snapshot: platforms.snapshot,
    assumption:
      'lanes follow the OSM road graph from the stop toward the next stops of its routes (out) and back toward the previous stops (in); stops without route evidence use the nearest road along the compass bearing. Stylised kerb-side offset, not a surveyed lane.',
    features: [...rl.features, ...fallback].map(f => ({
      lid: f.lid,
      k: f.k ?? 'out',
      ...(f.w ? { w: f.w } : {}),
      coords: f.coords.map(c => [+c[0].toFixed(5), +c[1].toFixed(5)]),
    })),
  };
  const report = { lanes: laneStats, crossings: { ...cr.stats, total: cr.features.length }, brt: brt.stats };
  return { crossings, platforms: withBrt, lanes, report };
}
