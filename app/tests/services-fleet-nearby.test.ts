import { describe, expect, it } from 'vitest';
import { FleetService, type FleetDeps } from '../src/services/fleet';
import type { BusCandidate, NextBusOpts, Predictor, PredictorFactory } from '../src/core/prediction/contract';
import { FRESHNESS } from '../src/core/freshness';
import { emptyStopEventLog } from '../src/core/stop-events';
import type { StaticIndex } from '../src/core/types';

// FleetService.busNearStop (#290): the stop card's question to the predictor, on the city's source clock, with the stop events' veto.

const NOW = 1_700_000_000_000;
const index = { sequences: { 'tpe:R:0': [{ stopId: 'a' }, { stopId: 'b' }] } } as unknown as StaticIndex;
const row = { routeId: 'tpe:R', direction: 0 as const, stopId: 'b' };

function setup(o: { offsetMs: number | null; candidates: BusCandidate[] }) {
  const asked: { pattern: string; occurrence: number; eta: unknown; t: number | undefined; o?: NextBusOpts }[] = [];
  const pr = {
    index,
    clockStatus: () => ({ offsetMs: o.offsetMs }),
    sourceNow: () => NOW,
    shapeFor: () => ({ stopS: [0, 500] }),
    nextBusToStop: (pattern: string, occurrence: number, eta: unknown, t?: number, opts?: NextBusOpts) => {
      asked.push({ pattern, occurrence, eta, t, o: opts });
      return { next: null, held: 'no-eta', candidates: o.candidates };
    },
  } as unknown as Predictor;
  const predictor: PredictorFactory = { id: 'stub', create: () => pr };
  const deps = { index: () => index, clock: { now: () => NOW }, predictor, initialShapes: () => null } as unknown as FleetDeps;
  return { fleet: new FleetService(deps), asked };
}
const near = (ageMs: number): BusCandidate => ({
  vehicle: 'tpe:A',
  lat: 0,
  lon: 0,
  reason: 'approaching',
  distanceM: 80,
  stopsAway: 0,
  report: { t: NOW - ageMs, toStopM: 80 },
});

describe('FleetService.busNearStop', () => {
  it('is false with no predictor, an unknown stop, or no GPS heard from the city yet', () => {
    expect(setup({ offsetMs: 0, candidates: [near(0)] }).fleet.busNearStop(row)).toBe(false); // no predictor made yet
    const unheard = setup({ offsetMs: null, candidates: [near(0)] });
    unheard.fleet.ensurePredictor();
    expect(unheard.fleet.busNearStop(row)).toBe(false);
    const known = setup({ offsetMs: 0, candidates: [near(0)] });
    known.fleet.ensurePredictor();
    expect(known.fleet.busNearStop({ ...row, stopId: 'zz' })).toBe(false);
    expect(known.asked).toEqual([]);
  });

  it("asks for the row's occurrence at the city's source now, with no estimate, and judges the report's age", () => {
    const fresh = setup({ offsetMs: 0, candidates: [near(FRESHNESS.busNearbyMs)] });
    fresh.fleet.ensurePredictor();
    expect(fresh.fleet.busNearStop(row)).toBe(true);
    expect(fresh.asked[0]).toMatchObject({ pattern: 'tpe:R:0', occurrence: 1, eta: null, t: NOW });
    expect(fresh.asked[0]!.o?.reportedPast).toBeUndefined(); // no stop events parsed
    const old = setup({ offsetMs: 0, candidates: [near(FRESHNESS.busNearbyMs + 1)] });
    old.fleet.ensurePredictor();
    expect(old.fleet.busNearStop(row)).toBe(false);
  });

  it('hands the stop events to the pick, so a bus they say already left is not near', () => {
    const s = setup({ offsetMs: 0, candidates: [near(0)] });
    s.fleet.ensurePredictor();
    // The events feed's parsed log on the current index (normally set by its poller).
    (s.fleet as unknown as { events: unknown }).events = { log: emptyStopEventLog(), index };
    s.fleet.busNearStop(row);
    expect(typeof s.asked[0]!.o?.reportedPast).toBe('function');
  });
});
