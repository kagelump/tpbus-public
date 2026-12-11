import { describe, expect, it } from 'vitest';
import { BUS_NEARBY_M, busNearby, nearbyQuery } from '../src/core/bus-nearby';
import { FRESHNESS } from '../src/core/freshness';
import type { BusCandidate } from '../src/core/prediction/contract';
import type { StaticIndex } from '../src/core/types';

const NOW = 1_700_000_000_000;
const cand = (c: Partial<BusCandidate>): BusCandidate => ({
  vehicle: 'tpe:A',
  lat: 0,
  lon: 0,
  reason: 'approaching',
  distanceM: 100,
  stopsAway: 0,
  report: { t: NOW - 10_000, toStopM: 100 },
  ...c,
});
const near = (...c: Partial<BusCandidate>[]) => busNearby({ candidates: c.map(cand) }, NOW);

describe('busNearby (#290)', () => {
  it('needs a fresh report, matched to this direction, 0–150 m before the stop', () => {
    expect(BUS_NEARBY_M).toBe(150);
    expect(near({})).toBe(true);
    expect(near({ report: { t: NOW - FRESHNESS.busNearbyMs, toStopM: 0 } })).toBe(true);
    expect(near({ report: { t: NOW - 20_000, toStopM: BUS_NEARBY_M } })).toBe(true);
  });
  it('is not given on a guess, an old report, a bus too far off or past the stop, or one not approaching', () => {
    expect(near({ report: undefined })).toBe(false); // newest report not matched here: the position would be a guess
    expect(near({ report: { t: NOW - FRESHNESS.busNearbyMs - 1, toStopM: 50 } })).toBe(false);
    expect(near({ report: { t: NOW - 5_000, toStopM: BUS_NEARBY_M + 1 } })).toBe(false);
    expect(near({ report: { t: NOW - 5_000, toStopM: -5 } })).toBe(false);
    for (const reason of ['previous-leg', 'passed', 'reported-past', 'off-route', 'unrelated', 'may-short-turn'] as const)
      expect(near({ reason })).toBe(false);
    expect(busNearby(null, NOW)).toBe(false);
    // One qualifying bus among others is enough.
    expect(near({ reason: 'passed' }, { report: { t: NOW - 1_000, toStopM: 30 } })).toBe(true);
  });
});

describe('nearbyQuery', () => {
  const index = {
    sequences: {
      'tpe:R:0': [{ stopId: 'a' }, { stopId: 'b' }],
      'tpe:R:1': [{ stopId: 'c' }],
    },
  } as unknown as Pick<StaticIndex, 'sequences'>;
  it("finds the row's occurrence on its route direction", () => {
    expect(nearbyQuery(index, { routeId: 'tpe:R', direction: 0, stopId: 'b' })).toEqual({ pattern: 'tpe:R:0', occurrence: 1 });
    expect(nearbyQuery(index, { routeId: 'tpe:R', direction: 1, stopId: 'b' })).toBeNull();
    expect(nearbyQuery(index, { routeId: 'tpe:X', direction: 0, stopId: 'a' })).toBeNull();
  });
});
