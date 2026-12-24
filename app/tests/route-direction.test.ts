import { describe, expect, it } from 'vitest';
import { groupPlaces } from '../src/core/group';
import { buildRouteDetail, type RouteDetail } from '../src/core/route-detail';
import {
  exactRouteContext,
  matchContextAcrossDirections,
  nearestDirection,
  nearestOccurrence,
  nearestShown,
  routeDirectionContext,
  selectionAcrossDirections,
} from '../src/core/route-direction';
import type { Direction, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const routeId = 'route';
const location = (id: string, northM: number, name = id): StopLocation => ({
  id,
  name,
  lat: 25 + (northM / 6371008.8) * (180 / Math.PI),
  lon: 121.54,
  address: '',
  bearing: '',
});
const origin = location('origin', 0, 'Crossing');
const opposite = location('opposite', 60, 'Crossing');
const near = location('near', 40);
const inside = location('inside', 299.99);
const outside = location('outside', 300.01);
const unlocated = { ...location('unlocated', 5), lat: Number.NaN };
const start = location('start', -800);
const end = location('end', 800);
const locations = [origin, opposite, near, inside, outside, unlocated, start, end];
const places = groupPlaces(locations);
function sequence(ids: string[], direction: Direction): RouteVisit[] {
  return ids.map((locationId, seq) => ({ routeId, direction, seq, locationId, stopId: `stop:${direction}:${seq}`, name: locationId }));
}
function index(out: RouteVisit[], back: RouteVisit[]): StaticIndex {
  return {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations: Object.fromEntries(locations.map(l => [l.id, l])),
    routes: { [routeId]: { id: routeId, name: 'Test route', departure: 'Start', destination: 'End', operator: '' } },
    sequences: { 'route:0': out, 'route:1': back },
    visitsByLocation: {},
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
}

describe('matchContextAcrossDirections', () => {
  it('on a straight road, the same physical stop outranks any other stop at the intersection', () => {
    const out = sequence(['start', 'origin', 'end'], 0);
    const back = sequence(['end', 'opposite', 'origin', 'near', 'start'], 1);
    const db = index(out, back);
    expect(matchContextAcrossDirections(db, places, origin.id, back)).toEqual({ occurrence: 2, kind: 'same', distanceM: 0 });
    const fromOpposite = matchContextAcrossDirections(db, places, opposite.id, out);
    expect(fromOpposite).toMatchObject({ occurrence: 1, kind: 'samePlace' });
    expect(fromOpposite.distanceM).toBeCloseTo(60);
  });

  it('a one-way pair prefers a same-Place stop over a nearer stop on another street', () => {
    const out = sequence(['start', 'origin', 'end'], 0);
    const back = sequence(['end', 'near', 'opposite', 'start'], 1);
    const match = matchContextAcrossDirections(index(out, back), places, origin.id, back);
    expect(match).toMatchObject({ occurrence: 2, kind: 'samePlace' });
    expect(match.distanceM).toBeCloseTo(60);
  });

  it('picks the closest located candidate within 300 m and ignores unknown or unlocated stops', () => {
    const out = sequence(['start', 'origin', 'end'], 0);
    const back = sequence(['end', 'missing', 'unlocated', 'outside', 'inside', 'near', 'start'], 1);
    const db = index(out, back);
    const nearby = matchContextAcrossDirections(db, places, origin.id, back);
    expect(nearby).toMatchObject({ occurrence: 5, kind: 'nearby' });
    expect(nearby.distanceM).toBeCloseTo(40);
    const edge = matchContextAcrossDirections(db, places, origin.id, back.slice(0, 5));
    expect(edge).toMatchObject({ occurrence: 4, kind: 'nearby' });
    expect(edge.distanceM).toBeCloseTo(299.99);
    expect(matchContextAcrossDirections(db, places, origin.id, back.slice(0, 4))).toEqual({
      occurrence: null,
      kind: 'none',
      distanceM: null,
    });
    expect(matchContextAcrossDirections(db, places, 'unknown origin', back).kind).toBe('none');
  });

  it('a loop picks the first exact target visit and returns to the original occurrence, even when it was a repeat', () => {
    const out = sequence(['start', 'origin', 'end', 'origin'], 0);
    const back = sequence(['end', 'origin', 'start', 'origin'], 1);
    const db = index(out, back);
    const detail = buildRouteDetail(db, routeId)!;
    const entry = { direction: 0 as const, locationId: 'origin', stopId: out[3]!.stopId };
    expect(routeDirectionContext(db, places, detail, 1, entry)).toEqual({ occurrence: 1, kind: 'same', distanceM: 0 });
    expect(routeDirectionContext(db, places, detail, 0, entry)).toEqual({ occurrence: 3, kind: 'same', distanceM: 0 });
  });

  it('rejects a stop id at a different location, a missing stop id and an unlocated exact id', () => {
    const out = sequence(['start', 'origin', 'unlocated'], 0);
    const back = sequence(['end', 'origin', 'opposite', 'start'], 1);
    const db = index(out, back);
    const detail = buildRouteDetail(db, routeId)!;
    for (const [locationId, stopId] of [
      ['origin', out[0]!.stopId],
      ['origin', 'stale'],
      ['unlocated', out[2]!.stopId],
    ]) {
      expect(exactRouteContext(db, detail.directions[0].stops, locationId!, stopId)).toBeNull();
      expect(routeDirectionContext(db, places, detail, 1, { direction: 0, locationId: locationId!, stopId }).kind).toBe('none');
    }
    expect(exactRouteContext(db, detail.directions[0].stops, origin.id)).toBe(1);
  });
});

describe('selectionAcrossDirections', () => {
  const out = sequence(['start', 'origin', 'inside', 'end'], 0);
  const back = sequence(['end', 'inside', 'opposite', 'start'], 1);
  const db = index(out, back),
    detail = buildRouteDetail(db, routeId, 'en')!;
  const entry = { direction: 0 as Direction, locationId: origin.id, stopId: 'stop:0:1' };
  const swap = (direction: Direction, occurrence: number | null, from = entry) =>
    selectionAcrossDirections(db, places, detail, { direction, occurrence }, direction === 0 ? 1 : 0, from);

  it('moves your selected stop across the road, and back again on a second reverse', () => {
    expect(swap(0, 1)).toBe(2); // origin → opposite
    expect(swap(1, 2)).toBe(1);
  });
  it('moves another selected stop to its own counterpart, not back to yours', () => {
    expect(swap(0, 2)).toBe(1); // inside → inside
    expect(swap(1, 1)).toBe(2);
  });
  it('restores your stop when nothing is selected, and selects nothing without one', () => {
    expect(swap(1, null)).toBe(1);
    expect(swap(0, null, { direction: 0, locationId: null as unknown as string, stopId: undefined as unknown as string })).toBeNull();
  });
  it('clears the selection when the other direction has no stop nearby', () => {
    expect(swap(0, 0, { ...entry, locationId: origin.id })).toBe(3); // start → start
    const far = index(out, sequence(['end'], 1));
    expect(
      selectionAcrossDirections(far, places, buildRouteDetail(far, routeId, 'en')!, { direction: 0, occurrence: 0 }, 1, entry),
    ).toBeNull();
  });
});

describe('the stop nearest to the rider', () => {
  const M = 1 / 111_195; // one metre of latitude, in degrees
  /** Two directions along a meridian, each stop as [metres north, flags]. */
  const route = (a: [number, object?][], b: [number, object?][]) =>
    ({
      directions: [a, b].map((stops, direction) => ({
        direction,
        available: stops.length > 0,
        stops: stops.map(([m, flags], occurrence) => ({ occurrence, passBy: false, location: { lat: 25 + m * M, lon: 121.5 }, ...flags })),
      })),
    }) as unknown as RouteDetail;
  const me = { lat: 25, lon: 121.5 };

  it('is the closest listed stop within 1 km, the first visit of one passed twice', () => {
    const detail = route([[2000], [300, { passBy: true }], [-400], [400], [-400]], [[1001]]);
    expect(nearestOccurrence(detail, 0, me)).toBe(2);
    expect(nearestOccurrence(detail, 1, me)).toBeNull();
    expect(nearestOccurrence(detail, 0, null)).toBeNull();
    expect(nearestOccurrence(route([[10, { location: null }]], []), 0, me)).toBeNull();
  });
  it('opens the direction whose stop is nearer, and the first when both are about as near', () => {
    expect(nearestDirection(route([[200], [900]], [[100], [900]]), me)).toBe(1);
    expect(nearestDirection(route([[100], [900]], [[60], [900]]), me)).toBe(0);
    expect(nearestDirection(route([[1500]], [[900]]), me)).toBe(1);
    expect(nearestDirection(route([[1500]], [[1500]]), me)).toBeUndefined();
  });
  it('is no longer said once the rider is clearly away from where they opened the route', () => {
    const detail = route([[100]], []);
    const at = (m: number) => ({ lat: 25 + m * M, lon: 121.5 });
    expect(nearestShown(detail, 0, me, at(250))).toBe(0);
    expect(nearestShown(detail, 0, me, null)).toBe(0);
    expect(nearestShown(detail, 0, me, at(350))).toBeNull();
    expect(nearestShown(detail, 0, me, { ...at(350), accuracy: 200 })).toBe(0); // a poor fix says nothing sure
  });
  it('at a terminal, opens the direction that leaves from it', () => {
    expect(nearestDirection(route([[5000], [10]], [[40], [5000]]), me)).toBe(1);
    expect(nearestDirection(route([[5000], [10]], [[5000], [40]]), me)).toBe(0); // neither leaves
    expect(nearestDirection(route([[5000], [10, { dropOffOnly: true }], [900]], [[40], [5000]]), me)).toBe(1);
    // Clearly nearer still wins.
    expect(nearestDirection(route([[5000], [10]], [[200], [5000]]), me)).toBe(0);
  });
});
