// The importable part of build-bus-islands.mjs: OSM bus-platform ways (data/platforms-raw.json) and the seed index in, the
// public/geo/bus-platforms.json document and its build report out. The rules are in src/core/islands.ts; the CLI keeps the file I/O, so
// tests/bus-islands-build.test.ts can pin the output on a small fixture.
// © OpenStreetMap contributors, ODbL.
import { associatePlatforms, associateIslands } from '../src/core/islands.ts';

/** Every boarding location of a seed index, as the street builders match them: id, position and compass bearing. */
export const boardingPoints = index => Object.values(index.locations).map(l => ({ id: l.id, lon: l.lon, lat: l.lat, bearing: l.bearing }));

/**
 * The bus-platforms bundle for `raw` ({snapshot, fetched, sha256, ways, islands?}) against the boarding locations of `index`: platform
 * lines matched to stops, then traffic islands near stops. `report` is data/bus-platforms-report.json.
 */
export function busPlatforms(raw, index) {
  const locs = boardingPoints(index);
  const r = associatePlatforms(raw.ways, locs);
  const isl = associateIslands(raw.islands ?? [], locs);
  r.features.push(...isl);
  const matchedPct = +((100 * r.matchedLocations) / locs.length).toFixed(1);
  const bundle = {
    license: 'ODbL © OpenStreetMap contributors',
    snapshot: raw.snapshot,
    source: raw.fetched,
    sha256: raw.sha256,
    drawWidthM: 4.5,
    assumption: 'draw width is exaggerated for legibility (real platforms are narrower); geometry is the unmodified OSM line',
    features: r.features,
    stats: { matchedLocations: r.matchedLocations, boardingLocations: locs.length, matchedPct },
  };
  const report = {
    snapshot: raw.snapshot,
    source: raw.fetched,
    platformWays: raw.ways.length,
    usablePlatforms: r.usable,
    boardingLocations: locs.length,
    matchedLocations: r.matchedLocations,
    matchedPct,
    emittedPlatforms: r.features.length - isl.length,
    trafficIslandAreas: (raw.islands ?? []).length,
    trafficIslandsNearStops: isl.length,
    distP50: r.distP50,
    distP95: r.distP95,
    rejected: r.rejected,
  };
  return { bundle, report };
}
