// core/catalog.ts: the frozen stop catalog bootstrap.ts's catalog store holds (refactor Phase 1 step 1.1).
import { describe, it, expect } from 'vitest';
import { adoptRouteIdByPath, buildCatalog } from '../src/core/catalog';
import { groupPlaces } from '../src/core/group';
import type { StaticIndex, StopLocation } from '../src/core/types';

const loc = (id: string, name: string, lat: number, lon: number): StopLocation => ({ id, name, address: '', lat, lon, bearing: '' });
const index = (extra: Partial<StaticIndex> = {}): StaticIndex =>
  ({
    locations: {
      a1: loc('a1', '市政府', 25.041, 121.565),
      a2: loc('a2', '市政府', 25.0412, 121.5652),
      b1: loc('b1', '台北車站', 25.047, 121.517),
    },
    routes: {},
    sequences: {},
    ...extra,
  }) as unknown as StaticIndex;

describe('buildCatalog', () => {
  it('groups the places and indexes them by place and by boarding location', () => {
    const i = index();
    const c = buildCatalog(i);
    expect(c.index).toBe(i);
    expect(c.places).toEqual(groupPlaces(Object.values(i.locations)));
    for (const p of c.places) {
      expect(c.placeById.get(p.id)).toBe(p);
      for (const l of p.locations) expect(c.locToPlace.get(l.id)).toBe(p);
    }
    expect(c.locToPlace.size).toBe(3);
  });

  it('is frozen: a new index makes a new state, never a patched one', () => {
    const c = buildCatalog(index());
    expect(Object.isFrozen(c)).toBe(true);
    expect(Object.isFrozen(c.places)).toBe(true);
    expect(() => ((c as { index: unknown }).index = null)).toThrow();
    const next = buildCatalog(index());
    expect(next).not.toBe(c);
    expect(next.places).not.toBe(c.places);
  });

  it('holds nothing of the previous state (a refreshed index must not pin the old one)', () => {
    const first = buildCatalog(index());
    const next = buildCatalog(index());
    for (const p of next.places) expect(first.places).not.toContain(p);
    expect([...next.locToPlace.values()].some(p => first.places.includes(p))).toBe(false);
  });

  it("weighs a place by its own index's visits, one weight function per catalog (#637 item 11)", () => {
    const busy = index({ visitsByLocation: { a1: [{}, {}], a2: [{}], b1: [{}] } } as unknown as Partial<StaticIndex>);
    const c = buildCatalog(busy);
    const weights = new Map(c.places.map(p => [p.id, c.weightOf(p)]));
    expect([...weights.values()].sort()).toEqual([1, 3]); // 市政府's two sides add up
    expect(c.weightOf).toBe(c.weightOf);
    // New visits come with a new index, so a new catalog and a new function: a map that keeps a list while its list and weight
    // function are the same (renderer-map-host.ts writePlaces) is handed the new weights.
    const next = buildCatalog(index({ visitsByLocation: { a1: [{}], a2: [], b1: [{}, {}, {}, {}] } } as unknown as Partial<StaticIndex>));
    expect(next.weightOf).not.toBe(c.weightOf);
    expect(next.places.map(p => next.weightOf(p)).sort()).toEqual([1, 4]);
    // The weights read the index they were built from, not whichever is current.
    expect(c.places.map(p => c.weightOf(p)).sort()).toEqual([1, 3]);
  });

  it('times each phase through the hook it is given', () => {
    const labels: string[] = [];
    buildCatalog(index(), (label, fn) => (labels.push(label), fn()));
    expect(labels).toEqual(['groupPlaces', 'maps']);
  });
});

describe('adoptRouteIdByPath', () => {
  it('adds branch ids into the same index, keeping its identity and the places', () => {
    const i = index({ routeIdByPath: { 'tpe:P1': 'r1' } });
    const c = buildCatalog(i);
    const places = c.places;
    adoptRouteIdByPath(c, { 'tpe:P2': 'r2', 'tpe:P1': 'r1' });
    expect(c.index).toBe(i);
    expect(c.places).toBe(places);
    expect(i.routeIdByPath).toEqual({ 'tpe:P1': 'r1', 'tpe:P2': 'r2' });
  });

  it('works on an index cached before it had the map', () => {
    const c = buildCatalog(index());
    adoptRouteIdByPath(c, { 'ntpc:P9': 'ntpc:r9' });
    expect(c.index.routeIdByPath).toEqual({ 'ntpc:P9': 'ntpc:r9' });
  });

  it("takes the worker's grouped places as given, without grouping again", () => {
    const i = index();
    const grouped = groupPlaces(Object.values(i.locations));
    const labels: string[] = [];
    const c = buildCatalog(
      i,
      (label, fn) => {
        labels.push(label);
        fn();
      },
      grouped,
    );
    expect(labels).not.toContain('groupPlaces');
    expect(c.places).toEqual(grouped);
    for (const p of grouped) expect(c.placeById.get(p.id)).toBe(p);
  });
});
