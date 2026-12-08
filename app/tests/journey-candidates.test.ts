// core/journey-candidates (step 5.4): the routes from a boarding stop to a get-off stop, keyed by their displayed occurrences.
import { describe, expect, it } from 'vitest';
import { journeyCandidates } from '../src/core/journey-candidates';
import type { Direction, RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

/** Routes by their stop locations in order (direction 0); a `/1` suffix puts the route's sequence in direction 1. */
function index(routes: Record<string, string[]>): StaticIndex {
  const locations: Record<string, StopLocation> = {};
  const sequences: Record<string, RouteVisit[]> = {};
  const visitsByLocation: Record<string, RouteVisit[]> = {};
  for (const [name, stops] of Object.entries(routes)) {
    const [id, dir] = name.split('/');
    const routeId = `tpe:${id}`,
      direction: Direction = dir === '1' ? 1 : 0;
    const seq = stops.map((loc, i): RouteVisit => {
      const locationId = `tpe:${loc}`;
      locations[locationId] ??= { id: locationId, name: loc, lat: 25, lon: 121 + i * 0.001, bearing: '', address: '' };
      const visit = { routeId, direction, stopId: `${routeId}:${i}`, locationId, name: loc, seq: i + 1 };
      (visitsByLocation[locationId] ??= []).push(visit);
      return visit;
    });
    sequences[`${routeId}:${direction}`] = seq;
  }
  const ids = Object.keys(routes).map(n => `tpe:${n.split('/')[0]}`);
  return {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations,
    routes: Object.fromEntries(ids.map(id => [id, { id, name: id, departure: '', destination: '', operator: '' }])),
    sequences,
    visitsByLocation,
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
}

describe('journeyCandidates', () => {
  it('lists each route and direction that reaches the get-off stop after the boarding stop, at its own occurrences', () => {
    const i = index({ A: ['B', 'C', 'D'], X: ['W', 'B', 'C', 'D', 'E'], Y: ['D', 'C', 'B'], Z: ['B', 'E'] });
    expect(journeyCandidates(i, 'tpe:B', 'tpe:D', 'en')).toEqual([
      { key: { routeId: 'tpe:A', direction: 0, boarding: 0, alighting: 2 }, rank: 0, catchability: 'unknown', nextVehicles: [] },
      { key: { routeId: 'tpe:X', direction: 0, boarding: 1, alighting: 3 }, rank: 1, catchability: 'unknown', nextVehicles: [] },
    ]);
  });

  it('takes the first visit of the boarding stop and the next visit of the get-off stop on a loop', () => {
    const i = index({ L: ['B', 'C', 'D', 'B', 'D'], 'L/1': ['D', 'B'] });
    expect(journeyCandidates(i, 'tpe:B', 'tpe:D', 'en').map(c => c.key)).toEqual([
      { routeId: 'tpe:L', direction: 0, boarding: 0, alighting: 2 },
    ]);
    expect(journeyCandidates(i, 'tpe:Q', 'tpe:D', 'en')).toEqual([]);
  });
});
