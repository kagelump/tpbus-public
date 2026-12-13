import { describe, expect, it } from 'vitest';
import { foldSameKerbLocations, SAME_KERB_RADIUS_M } from '../src/data/same-kerb';
import { mergeSources } from '../src/data/static-index';
import { groupPlaces } from '../src/core/group';
import { buildSearchIndex, search } from '../src/core/search';
import type { RouteVisit, StaticIndex } from '../src/core/types';

// A straight east-west road: stops every ~100 m along latitude 25.05. `k` is a stop's position from the west, `dLat` a nudge north
// (0.0001 deg is about 11 m).
const LAT = 25.05;
type Loc = { id: string; name: string; k: number; dLat?: number; bearing?: string; nameEn?: string };
/** An index with the given locations and one route per run (location ids in travel order); route r is `<ns>:R<r+1>`. */
function index(locs: Loc[], runs: string[][], ns = 'ntpc'): StaticIndex {
  const ix: StaticIndex = {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: 'x',
    sources: [ns],
    locations: {},
    routes: {},
    visitsByLocation: {},
    sequences: {},
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
  for (const l of locs)
    ix.locations[l.id] = {
      id: l.id,
      name: l.name,
      address: '',
      lat: LAT + (l.dLat ?? 0),
      lon: 121.55 + 0.001 * l.k,
      bearing: l.bearing ?? '',
      ...(l.nameEn ? { nameEn: l.nameEn } : {}),
    };
  runs.forEach((run, r) => {
    const routeId = `${run[0]!.slice(0, run[0]!.indexOf(':'))}:R${r + 1}`;
    ix.routes[routeId] = { id: routeId, name: String(r + 1), departure: 'a', destination: 'b', operator: 'p' };
    ix.sequences[`${routeId}:0`] = run.map((locationId, seq): RouteVisit => {
      const v: RouteVisit = { routeId, stopId: `${routeId}S${seq}`, direction: 0, seq, locationId, name: ix.locations[locationId]!.name };
      (ix.visitsByLocation[locationId] ??= []).push(v);
      return v;
    });
  });
  return ix;
}
const W = { id: 'ntpc:L1', name: '西站', k: 0 },
  E = { id: 'ntpc:L9', name: '東站', k: 2 };
/** Two records at the middle stop: 林厝 with two eastbound routes, and `other` (橫溪橋 by default) with one, run as given. */
const kerb = (other: Partial<Loc> = {}, otherRun?: string[]) => {
  const a = { id: 'ntpc:L18041', name: '林厝', k: 1 },
    b = { id: 'ntpc:L73124', name: '橫溪橋', k: 1, dLat: 0.00003, ...other };
  return index([W, a, b, E], [[W.id, a.id, E.id], [W.id, a.id, E.id], otherRun ?? [W.id, b.id, E.id]]);
};
const routesAt = (ix: StaticIndex, id: string) => (ix.visitsByLocation[id] ?? []).map(v => v.routeId).sort();

describe('foldSameKerbLocations', () => {
  it("folds one city's second record of a kerb, under another name, into the busier one: one stop with every route", () => {
    const ix = kerb();
    expect(foldSameKerbLocations(ix)).toBe(1);
    expect(ix.locations['ntpc:L73124']).toBeUndefined();
    expect(routesAt(ix, 'ntpc:L18041')).toEqual(['ntpc:R1', 'ntpc:R2', 'ntpc:R3']);
    expect(ix.locations['ntpc:L18041']!.name).toBe('林厝');
    expect(ix.locationAliases).toEqual({ 'ntpc:L73124': 'ntpc:L18041' });
    // The moved visit points at its new location in its route's sequence too, and keeps its own stop id and name.
    const moved = ix.sequences['ntpc:R3:0']![1]!;
    expect(moved).toMatchObject({ locationId: 'ntpc:L18041', stopId: 'ntpc:R3S1', name: '橫溪橋' });
    expect(groupPlaces(Object.values(ix.locations)).filter(p => p.name === '林厝' || p.name === '橫溪橋')).toHaveLength(1);
  });
  it('keeps the name that has another side nearby, so folding never takes a side off a stop', () => {
    // 林厝 has more routes, but only 橫溪橋 also stands across the road (westbound, ~33 m south): 橫溪橋 is kept.
    const a = { id: 'ntpc:L18041', name: '林厝', k: 1 },
      b = { id: 'ntpc:L73124', name: '橫溪橋', k: 1, dLat: 0.00003 },
      across = { id: 'ntpc:L73125', name: '橫溪橋', k: 1, dLat: -0.0003 };
    const ix = index(
      [W, a, b, across, E],
      [
        [W.id, a.id, E.id],
        [W.id, a.id, E.id],
        [W.id, b.id, E.id],
        [E.id, across.id, W.id],
      ],
    );
    expect(foldSameKerbLocations(ix)).toBe(1);
    expect(ix.locationAliases).toEqual({ 'ntpc:L18041': 'ntpc:L73124' });
    const stop = groupPlaces(Object.values(ix.locations)).find(p => p.name === '橫溪橋')!;
    expect(stop.locations.map(l => l.id).sort()).toEqual(['ntpc:L73124', 'ntpc:L73125']);
  });
  it('keeps the first name on a tie, and takes a missing side or English name from the folded record', () => {
    const a = { id: 'ntpc:L2', name: '甲', k: 1, bearing: 'E', nameEn: 'Jia' },
      b = { id: 'ntpc:L3', name: '乙', k: 1 }; // 乙 sorts before 甲
    const ix = index(
      [W, a, b, E],
      [
        [W.id, a.id, E.id],
        [W.id, b.id, E.id],
      ],
    );
    foldSameKerbLocations(ix);
    expect(ix.locations['ntpc:L2']).toBeUndefined();
    expect(ix.locations['ntpc:L3']).toMatchObject({ name: '乙', bearing: 'E', nameEn: 'Jia' });
  });
  it('never folds the far kerb, the other way, a terminus, a platform, a same-named side or another city', () => {
    expect(foldSameKerbLocations(kerb({ dLat: 0.0002 }))).toBe(0); // ~22 m
    expect(SAME_KERB_RADIUS_M).toBe(20);
    expect(foldSameKerbLocations(kerb({}, [E.id, 'ntpc:L73124', W.id]))).toBe(0); // westbound: the other side of the road
    expect(foldSameKerbLocations(kerb({}, ['ntpc:L73124', E.id]))).toBe(0); // buses only start here: no way to tell
    expect(foldSameKerbLocations(kerb({ name: '板橋公車站第二月台' }))).toBe(0);
    expect(foldSameKerbLocations(kerb({ name: '林厝' }))).toBe(0); // grouped into one stop already (core/group.ts)
    const two = kerb();
    two.locations['tpe:L73124'] = { ...two.locations['ntpc:L73124']!, id: 'tpe:L73124' };
    two.visitsByLocation['tpe:L73124'] = two.visitsByLocation['ntpc:L73124']!;
    delete two.locations['ntpc:L73124'];
    delete two.visitsByLocation['ntpc:L73124'];
    expect(foldSameKerbLocations(two)).toBe(0); // the two-city fold (data/ntpc.ts) decides those
  });
  it('folds each location at most once, the nearest pair first', () => {
    const a = { id: 'ntpc:L2', name: '甲', k: 1 },
      b = { id: 'ntpc:L3', name: '乙', k: 1, dLat: 0.00005 },
      c = { id: 'ntpc:L4', name: '丙', k: 1, dLat: 0.00015 };
    const ix = index(
      [W, a, b, c, E],
      [
        [W.id, a.id, E.id],
        [W.id, b.id, E.id],
        [W.id, c.id, E.id],
      ],
    );
    expect(foldSameKerbLocations(ix)).toBe(1);
    expect(ix.locationAliases).toEqual({ 'ntpc:L2': 'ntpc:L3' });
    expect(ix.locations['ntpc:L4']).toBeDefined();
  });
  it('repoints an alias of the two-city fold at the location its target folded into', () => {
    const ix = kerb();
    ix.locationAliases = { 'x:L1': 'ntpc:L73124' };
    foldSameKerbLocations(ix);
    expect(ix.locationAliases).toEqual({ 'x:L1': 'ntpc:L18041', 'ntpc:L73124': 'ntpc:L18041' });
  });
});

describe('mergeSources folds same-kerb records', () => {
  it('with or without the second city, and leaves its inputs as they were', () => {
    const t = kerb();
    const before = structuredClone(t);
    const alone = mergeSources(t, null);
    expect(alone.locations['ntpc:L73124']).toBeUndefined();
    expect(t).toEqual(before);
  });
});

describe('search finds a folded record by its own name', () => {
  it('through the stop names its routes give the kept stop', () => {
    const ix = kerb();
    foldSameKerbLocations(ix);
    const places = groupPlaces(Object.values(ix.locations));
    const hit = search(buildSearchIndex(ix, places), '橫溪橋', 5)[0];
    expect(hit).toMatchObject({ kind: 'place', label: '林厝' });
  });
});
