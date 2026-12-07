import { describe, expect, it } from 'vitest';
import { buildStopCatalog, placeVisitWeight } from '../src/core/stop-catalog';
import type { StaticIndex, StopLocation } from '../src/core/types';

const loc = (id: string, name: string, lon: number, lat: number, nameEn?: string): StopLocation => ({
  id,
  name,
  address: '',
  lat,
  lon,
  bearing: 'E',
  ...(nameEn ? { nameEn } : {}),
});

function index(locations: StopLocation[], visits: Record<string, number>): StaticIndex {
  return {
    version: 1,
    builtAt: 1_700_000_000_000,
    sourceUpdatedAt: '',
    locations: Object.fromEntries(locations.map(l => [l.id, l])),
    routes: {},
    visitsByLocation: Object.fromEntries(Object.entries(visits).map(([id, n]) => [id, Array.from({ length: n }, () => ({}) as never)])),
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
    sequences: {},
  };
}

describe('buildStopCatalog', () => {
  const idx = index(
    [
      loc('tpe:1', '市政府', 121.5650001234, 25.041, 'City Hall'),
      loc('tpe:2', '市政府', 121.5652, 25.0411, 'City Hall'),
      loc('ntpc:9', '板橋', 121.46, 25.01),
    ],
    { 'tpe:1': 3, 'tpe:2': 2, 'ntpc:9': 1 },
  );

  it('lists every side under the place the app groups it into, with the place weight and both names', () => {
    const cat = buildStopCatalog(idx);
    expect(cat.builtAt).toBe(idx.builtAt);
    expect(cat.sides).toHaveLength(3);
    const byLoc = new Map(cat.sides.map(s => [s[1], s]));
    expect(byLoc.get('tpe:1')![0]).toBe(byLoc.get('tpe:2')![0]); // one place, two sides
    expect(byLoc.get('tpe:1')).toEqual([byLoc.get('tpe:1')![0], 'tpe:1', 121.565, 25.041, '市政府', 'City Hall', 5]);
    expect(byLoc.get('ntpc:9')!.slice(4)).toEqual(['板橋', '', 1]);
  });

  it('versions by content: the same sides give the same version, a moved side a new one', () => {
    const a = buildStopCatalog(idx).version;
    expect(a).toMatch(/^[0-9a-f]{8}$/);
    expect(buildStopCatalog(idx).version).toBe(a);
    const moved = index([...Object.values(idx.locations).slice(0, 2), loc('ntpc:9', '板橋', 121.461, 25.01)], {});
    expect(buildStopCatalog(moved).version).not.toBe(a);
  });

  it('weighs a place by the route visits across its sides', () => {
    const place = { id: 'p', name: 'x', lat: 0, lon: 0, locations: [loc('tpe:1', 'x', 0, 0), loc('tpe:3', 'x', 0, 0)] };
    expect(placeVisitWeight(idx, place)).toBe(3);
  });
});
