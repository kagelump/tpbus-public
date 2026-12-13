import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script, no types
import { boardingPoints, busPlatforms } from '../scripts/bus-islands-build.mjs';
import { ll, twoCityIndex } from './fixtures/street-city';

/** data/platforms-raw.json's shape: a platform line beside the first Taipei stop and one beside the first New Taipei stop. */
const raw = () => ({
  snapshot: '2026-11-14T21:20:41Z',
  fetched: 'test.osm.pbf',
  sha256: 'abc',
  ways: [
    { id: 11, tags: { highway: 'platform' }, geometry: [ll(-10, 9), ll(10, 9)] },
    { id: 12, tags: { highway: 'platform', public_transport: 'platform' }, geometry: [ll(2003, -410), ll(2003, -390)] },
    { id: 13, tags: { highway: 'platform' }, geometry: [ll(5000, 5000), ll(5020, 5000)] }, // nowhere near a stop
  ],
});

describe('boardingPoints', () => {
  it('keeps every location of both cities with its id, position and bearing only', () => {
    const pts = boardingPoints(twoCityIndex());
    expect(pts).toHaveLength(10);
    expect(pts.filter((p: { id: string }) => p.id.startsWith('tpe:'))).toHaveLength(5);
    expect(pts.filter((p: { id: string }) => p.id.startsWith('ntpc:'))).toHaveLength(5);
    expect(Object.keys(pts[0]).sort()).toEqual(['bearing', 'id', 'lat', 'lon']);
  });
});

describe('busPlatforms', () => {
  const { bundle, report } = busPlatforms(raw(), twoCityIndex());
  it('writes the licence and snapshot header, in file order', () => {
    expect(Object.keys(bundle)).toEqual(['license', 'snapshot', 'source', 'sha256', 'drawWidthM', 'assumption', 'features', 'stats']);
    expect(bundle).toMatchObject({
      license: 'ODbL © OpenStreetMap contributors',
      snapshot: '2026-11-14T21:20:41Z',
      source: 'test.osm.pbf',
    });
  });
  it('matches the platforms beside stops in both cities, keeping their stop ids', () => {
    const locs = bundle.features.flatMap((f: { locs: string[] }) => f.locs);
    expect(locs).toEqual(['tpe:0', 'ntpc:0']);
    expect(bundle.stats).toEqual({ matchedLocations: 2, boardingLocations: 10, matchedPct: 20 });
  });
  it('reports the counts behind the bundle', () => {
    expect(report).toMatchObject({
      platformWays: 3,
      boardingLocations: 10,
      matchedLocations: 2,
      matchedPct: 20,
      emittedPlatforms: 2,
      trafficIslandAreas: 0,
      trafficIslandsNearStops: 0,
    });
    expect(report.usablePlatforms).toBe(3);
  });
  it('is deterministic', () => {
    expect(JSON.stringify(busPlatforms(raw(), twoCityIndex()))).toBe(JSON.stringify({ bundle, report }));
  });
});
