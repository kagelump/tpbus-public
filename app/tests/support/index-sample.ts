// A small static index built the parsers' way (each visit one object in both of its lists), for the index transfer and shareVisits tests.
import type { RouteVisit, StaticIndex, StopLocation } from '../../src/core/types';

const loc = (id: string, name: string, lat: number): StopLocation =>
  ({ id, name, lat, lon: 121.5, address: `${name} addr` }) as StopLocation;
const visit = (routeId: string, direction: 0 | 1, seq: number, locationId: string, extra: Partial<RouteVisit> = {}): RouteVisit => ({
  routeId,
  stopId: `${locationId}-s`,
  direction,
  seq,
  locationId,
  name: locationId,
  ...extra,
});

/** A small index built the parsers' way: each visit is one object in both of its lists. */
export function sampleIndex(stops = 30): StaticIndex {
  const locations: Record<string, StopLocation> = {},
    visitsByLocation: Record<string, RouteVisit[]> = {},
    sequences: Record<string, RouteVisit[]> = {};
  for (let i = 0; i < stops; i++) locations[`tpe:L${i}`] = loc(`tpe:L${i}`, `Stop ${i % 7}`, 25 + i * 0.01);
  for (const [r, d] of [
    ['tpe:R1', 0],
    ['tpe:R1', 1],
    ['tpe:R2', 0],
  ] as const) {
    const seq: RouteVisit[] = [];
    for (let i = 0; i < stops; i += r === 'tpe:R2' ? 2 : 1) {
      const v = visit(r, d, seq.length, `tpe:L${i}`);
      seq.push(v);
      (visitsByLocation[v.locationId] ??= []).push(v);
    }
    // a set-down-only stop: in its sequence, in no stop's list
    seq.push(visit(r, d, seq.length, 'tpe:L0', { alightOnly: true }));
    sequences[`${r}:${d}`] = seq;
  }
  return {
    version: 1,
    builtAt: 1,
    sourceUpdatedAt: 'x',
    locations,
    routes: { 'tpe:R1': { id: 'tpe:R1', name: '1' } as never, 'tpe:R2': { id: 'tpe:R2', name: '2' } as never },
    visitsByLocation,
    sequences,
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
  };
}
