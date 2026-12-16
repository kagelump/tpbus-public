import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script, no types
import { buildStreet, routeNeighbours } from '../scripts/street-build.mjs';
// @ts-expect-error plain .mjs script, no types
import { boardingPoints } from '../scripts/bus-islands-build.mjs';
import { ll, streetRaw, twoCityIndex } from './fixtures/street-city';

type Feature = { lid: string; k: string; w?: number; coords: [number, number][] };

/** build-bus-islands.mjs's output: one surveyed platform and one BRT island inferred by an earlier street build. */
const platforms = () => ({
  license: 'ODbL © OpenStreetMap contributors',
  snapshot: '2026-11-14T21:20:41Z',
  source: 'test.osm.pbf',
  sha256: 'abc',
  drawWidthM: 4.5,
  assumption: 'x',
  features: [
    { id: 11, coords: [ll(-10, 9), ll(10, 9)], locs: ['tpe:0'] },
    { kind: 'brt', coords: [ll(600, 0), ll(620, 0)], locs: ['tpe:2'] },
  ],
  stats: { matchedLocations: 1, boardingLocations: 10, matchedPct: 10 },
});

describe('routeNeighbours', () => {
  const index = twoCityIndex();
  const nb = routeNeighbours(index, boardingPoints(index));
  it('points a mid-route stop at the next and previous stops of each direction, deduplicated', () => {
    const mid = nb.get('tpe:2');
    // direction 0 goes east (next = tpe:3, prev = tpe:1); direction 1 goes west, so its next and previous are the same two places
    expect(mid.nexts).toEqual([
      [index.locations['tpe:3']!.lon, index.locations['tpe:3']!.lat],
      [index.locations['tpe:1']!.lon, index.locations['tpe:1']!.lat],
    ]);
    expect(mid.prevs).toEqual(mid.nexts.slice().reverse());
  });
  it('gives a terminus only the side its route goes', () => {
    expect(nb.get('ntpc:0').prevs).toEqual([]);
    expect(nb.get('ntpc:0').nexts).toHaveLength(1);
    expect(nb.get('ntpc:4').nexts).toEqual([]);
  });
  it('skips a next stop closer than 60 m', () => {
    const near = twoCityIndex();
    near.locations['tpe:1']!.lon = near.locations['tpe:0']!.lon + 0.0003; // ~30 m east of tpe:0
    const n = routeNeighbours(near, boardingPoints(near)).get('tpe:0');
    expect(n.nexts).toEqual([[near.locations['tpe:2']!.lon, near.locations['tpe:2']!.lat]]);
  });
  it('has an entry for every stop of both cities', () => {
    expect([...nb.keys()].sort()).toEqual(Object.keys(index.locations).sort());
  });
});

describe('buildStreet', () => {
  const out = buildStreet(streetRaw(), twoCityIndex(), platforms());
  it('writes the crossings bundle with the platforms snapshot and source', () => {
    expect(Object.keys(out.crossings)).toEqual(['license', 'snapshot', 'source', 'stripeWidthM', 'stripeM', 'assumption', 'features']);
    expect(out.crossings).toMatchObject({ snapshot: '2026-11-14T21:20:41Z', source: 'test.osm.pbf' });
    expect(out.crossings.features.length).toBe(out.report.crossings.total);
    expect(out.crossings.features.length).toBeGreaterThan(0);
  });
  it('replaces earlier BRT islands, keeps surveyed platforms and the file key order, and does not change its input', () => {
    const input = platforms(),
      before = JSON.stringify(input),
      { platforms: p } = buildStreet(streetRaw(), twoCityIndex(), input);
    expect(JSON.stringify(input)).toBe(before);
    expect(p.features[0]).toEqual(input.features[0]);
    expect(p.features.slice(1).every((f: { kind?: string }) => f.kind === 'brt')).toBe(true);
    expect(p.features).not.toContainEqual(input.features[1]);
    expect(Object.keys(p)).toEqual([...Object.keys(input), 'brtAssumption']);
    expect(p.brtAssumption.surveyed).toBe(false);
    // a second build keeps brtAssumption where it already is
    const again = buildStreet(streetRaw(), twoCityIndex(), p).platforms;
    expect(Object.keys(again)).toEqual(Object.keys(p));
    expect(JSON.stringify(again)).toBe(JSON.stringify(p));
  });
  it('lays lanes for stops of both cities, ids kept, coordinates at 5 decimals', () => {
    const lanes = out.lanes.features as Feature[];
    expect(Object.keys(out.lanes)).toEqual(['license', 'snapshot', 'assumption', 'features']);
    const lids = new Set(lanes.map(f => f.lid));
    expect([...lids].filter(l => l.startsWith('tpe:')).length).toBeGreaterThanOrEqual(4);
    expect([...lids].filter(l => l.startsWith('ntpc:')).length).toBeGreaterThanOrEqual(4);
    for (const f of lanes) {
      expect(['in', 'out']).toContain(f.k);
      for (const c of f.coords) for (const v of c) expect(v).toBe(+v.toFixed(5));
    }
    expect(lanes.length).toBeLessThan(10 * 6 * 2); // each stop at most 6 branches out and 6 in
  });
  it('reports lanes, crossings and BRT, with fallback counts', () => {
    expect(Object.keys(out.report)).toEqual(['lanes', 'crossings', 'brt']);
    expect(out.report.lanes).toHaveProperty('fallbackStops');
    expect(out.report.lanes).toHaveProperty('fallbackFeatures');
  });
  it('is deterministic', () => {
    expect(JSON.stringify(buildStreet(streetRaw(), twoCityIndex(), platforms()))).toBe(JSON.stringify(out));
  });
});
