// core/catalog-beside.ts: a region's index laid around the open stop, which keeps what its sheet reads.
import { describe, expect, it } from 'vitest';
import { buildCatalog } from '../src/core/catalog';
import { besideStop } from '../src/core/catalog-beside';
import { groupPlaces } from '../src/core/group';
import { withScheduled, type IntercityBundle } from '../src/core/intercity';
import type { RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const loc = (id: string, name: string, lat: number, lon: number): StopLocation => ({ id, name, address: '', lat, lon, bearing: '' });
const LOCS = {
  city: loc('tpe:L1', '市政府', 25.041, 121.565),
  coach: loc('kl:L1', '臺中車站', 24.136, 120.683),
  coachFar: loc('kl:L2', '朝馬', 24.17, 120.64),
  acrossRoad: loc('txg:L1', '臺中車站', 24.1361, 120.6831),
  neighbour: loc('txg:L2', '第一廣場', 24.138, 120.682),
};
/** A bundle with these routes, each `[route, locations in order]`, one direction. */
function bundle(region: string | undefined, routes: [string, StopLocation[]][]): IntercityBundle {
  const b = { format: 'intercity/1', ...(region ? { region } : {}), builtAt: '', timetableUpdatedAt: null } as IntercityBundle;
  Object.assign(b, { locations: {}, routes: {}, sequences: {}, live: {}, timetable: {} });
  for (const [routeId, stops] of routes) {
    b.routes[routeId] = { id: routeId, name: routeId } as never;
    b.sequences[`${routeId}:0`] = stops.map((l, seq) => {
      b.locations[l.id] = l;
      return { routeId, stopId: `${routeId}.${seq}`, direction: 0, seq, locationId: l.id, name: l.name } as RouteVisit;
    });
  }
  return b;
}
const bare = (builtAt = 1): StaticIndex =>
  ({
    builtAt,
    locations: { 'tpe:L1': LOCS.city },
    routes: {},
    sequences: {},
    visitsByLocation: { 'tpe:L1': [] },
  }) as unknown as StaticIndex;
const boot = bundle(undefined, [['kl:R1', [LOCS.coach, LOCS.coachFar]]]);
const taichung = bundle('txg', [
  ['txg:R1', [LOCS.coach, LOCS.neighbour, LOCS.coachFar]],
  ['txg:R2', [LOCS.acrossRoad, LOCS.neighbour, LOCS.coachFar]],
  ['txg:R3', [LOCS.neighbour, LOCS.coachFar]],
]);
const inUse = () => buildCatalog(withScheduled(bare(), [boot]));
const OPEN = 'place:kl:L1';

describe('besideStop', () => {
  it("adds the region's stops and keeps the open stop's place, sides and departures", () => {
    const c = inUse(),
      open = c.placeById.get(OPEN)!;
    const next = withScheduled(bare(), [boot, taichung]);
    // laid as it is, the region would change the open stop: another side across the road and another route at its own
    expect(buildCatalog(next).locToPlace.get('kl:L1')!.locations).toHaveLength(2);
    expect(next.visitsByLocation['kl:L1']).toHaveLength(2);

    const got = besideStop(c, { index: next }, OPEN)!;
    const after = buildCatalog(got.index, undefined, got.places);
    expect(after.placeById.get(OPEN)).toBe(open);
    expect(after.index.visitsByLocation['kl:L1']).toBe(c.index.visitsByLocation['kl:L1']);
    expect(after.index.locations['kl:L1']).toBe(c.index.locations['kl:L1']);
    // the new kerb across the road is a place of its own until the stop closes
    expect(after.places.map(p => p.id).sort()).toEqual(['place:kl:L1', 'place:kl:L2', 'place:tpe:L1', 'place:txg:L1', 'place:txg:L2']);
    expect(after.index.intercity!.regions).toEqual(['kl', 'txg']);
    // the index the worker sent is not changed: it is adopted whole later
    expect(next.visitsByLocation['kl:L1']).toHaveLength(2);
  });

  it('keeps a stop the region would join to the open one', () => {
    const south = loc('kl:L3', '臺中車站', 24.1342, 120.683); // 200 m from the open stop: a place of its own
    const between = loc('txg:L9', '臺中車站', 24.1351, 120.683);
    const two = bundle(undefined, [['kl:R1', [LOCS.coach, south, LOCS.coachFar]]]);
    const c = buildCatalog(withScheduled(bare(), [two]));
    expect(c.placeById.has('place:kl:L3')).toBe(true);
    const next = withScheduled(bare(), [two, bundle('txg', [['txg:R1', [between, LOCS.coachFar]]])]);
    expect(buildCatalog(next).locToPlace.get('kl:L3')!.id).toBe(OPEN); // one place once taken whole
    const got = besideStop(c, { index: next }, OPEN)!;
    const after = buildCatalog(got.index, undefined, got.places);
    expect(after.locToPlace.get('kl:L1')!.locations.map(l => l.id)).toEqual(['kl:L1']);
    for (const id of ['kl:L3', 'txg:L9']) expect(after.locToPlace.get(id)?.id, id).toBe('place:kl:L3');
  });

  it("uses the worker's grouped places when they came with the index", () => {
    const index = withScheduled(bare(), [boot, taichung]);
    const places = groupPlaces(Object.values(index.locations));
    const got = besideStop(inUse(), { index, places }, OPEN)!;
    const neighbour = got.places.find(p => p.name === '第一廣場');
    expect(neighbour && places.includes(neighbour)).toBe(true);
  });

  it('keeps an alight-only open stop as it was, though the region has a boarding there', () => {
    const only = buildCatalog(withScheduled(bare(), [bundle(undefined, [['kl:R1', [LOCS.coachFar, LOCS.coach]]])]));
    expect(only.index.locations['kl:L1']!.dropOffOnly).toBe(true);
    const next = withScheduled(bare(), [bundle(undefined, [['kl:R1', [LOCS.coachFar, LOCS.coach]]]), taichung]);
    const got = besideStop(only, { index: next }, OPEN)!;
    expect(got.index.locations['kl:L1']!.dropOffOnly).toBe(true);
    expect(got.index.visitsByLocation['kl:L1']).toBeUndefined();
  });

  it('waits for an index that brings no new region', () => {
    expect(besideStop(inUse(), { index: withScheduled(bare(2), [boot]) }, OPEN)).toBeNull();
  });

  it('waits under a city stop, and under a coach stop a city route shares', () => {
    const next = withScheduled(bare(), [boot, taichung]);
    expect(besideStop(inUse(), { index: next }, 'place:tpe:L1')).toBeNull();
    const c = inUse();
    c.index.visitsByLocation['kl:L1']!.push({ routeId: 'tpe:R9', direction: 0, locationId: 'kl:L1' } as RouteVisit);
    expect(besideStop(c, { index: next }, OPEN)).toBeNull();
  });

  it('waits when a side, a route or a stop list of the open stop is gone or differs', () => {
    const c = inUse();
    expect(besideStop(c, { index: withScheduled(bare(), [taichung]) }, OPEN)).toBeNull(); // its route is gone
    const rerouted = bundle(undefined, [['kl:R1', [LOCS.coach, LOCS.neighbour, LOCS.coachFar]]]);
    expect(besideStop(c, { index: withScheduled(bare(), [rerouted, taichung]) }, OPEN)).toBeNull();
    const elsewhere = bundle('hsz', [['hsz:R1', [LOCS.neighbour, LOCS.coachFar]]]);
    expect(besideStop(c, { index: withScheduled(bare(), [elsewhere]) }, OPEN)).toBeNull(); // its side is gone
    expect(besideStop(c, { index: withScheduled(bare(), [boot, taichung]) }, 'place:unknown')).toBeNull();
  });
});
