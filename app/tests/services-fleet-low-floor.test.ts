import { describe, expect, it } from 'vitest';
import { FleetService, type FleetDeps, type FleetPoller } from '../src/services/fleet';
import type { NextBus, Predictor, PredictorFactory } from '../src/core/prediction/contract';
import type { Batch, BusFix, VehicleKey } from '../src/core/prediction/types';
import type { StaticIndex } from '../src/core/types';

// FleetService.nextBusToStop adds the picked bus's own vehicle kind (the GPS feed's CarType, `BusFix.lowFloor`) to the predictor's pick.

const index = {} as StaticIndex;
const pick = (vehicle: VehicleKey): NextBus => ({
  vehicle,
  lat: 0,
  lon: 0,
  reason: 'approaching',
  distanceM: 300,
  stopsAway: 2,
});
const fix = (vehicle: VehicleKey, lowFloor?: boolean): BusFix => ({
  vehicle,
  source: 'tpe',
  routeId: 'tpe:R',
  pathId: 'tpe:P1',
  dir: 0,
  lat: 25,
  lon: 121.5,
  speedMps: 5,
  azDeg: 0,
  t: 0,
  status: 'normal',
  ...(lowFloor === undefined ? {} : { lowFloor }),
});
const batch = (...fixes: BusFix[]): Batch => ({ source: 'tpe', publishedAt: null, receivedAt: 0, fixes, dropped: {} });

function setup(liftRamp?: FleetDeps['loaders']['liftRamp']) {
  let next: NextBus | null = null,
    now = 0,
    changes = 0;
  const onBatch: ((b: Batch) => void)[] = [];
  const pr = {
    index,
    ingest: () => {},
    prepare: () => {},
    setIndex: () => {},
    setShapes: () => {},
    subscribe: () => () => {},
    view: () => ({ focus: () => {} }),
    sourceNow: () => 0,
    shapeFor: () => null,
    clockStatus: () => ({ offsetMs: null }),
    nextBusToStop: () => ({ next, candidates: next ? [next] : [] }),
  } as unknown as Predictor;
  const predictor: PredictorFactory = { id: 'stub', create: () => pr };
  const deps = {
    index: () => index,
    clock: { now: () => now },
    feeds: { tpe: async () => batch() },
    poller: (_fetch: unknown, cb: (b: Batch) => void): FleetPoller => {
      onBatch.push(cb);
      return { start: () => {}, stop: () => {} };
    },
    predictor,
    initialShapes: () => null,
    onBatch: () => {},
    onChange: () => void changes++,
    onFeedError: () => {},
    journey: () => null,
    layer: () => null,
    needShapes: () => {},
    onView: () => {},
    viewOptions: () => ({}),
    log: () => {},
    loaders: { busColors: async () => null, ...(liftRamp && { liftRamp }) },
  } as unknown as FleetDeps;
  const fleet = new FleetService(deps);
  fleet.ensurePredictor();
  fleet.prime('tpe'); // starts the map's Taipei poller
  const result = () => fleet.nextBusToStop({ pattern: 'tpe:R:0', occurrence: 1, eta: null, delayMs: 0, horizonMs: 0, drawn: () => null });
  const ask = () => result()!.next;
  return {
    feed: (b: Batch) => onBatch.forEach(cb => cb(b)),
    pickNext: (v: VehicleKey | null) => void (next = v ? pick(v) : null),
    ask,
    result,
    advance: (ms: number) => void (now += ms),
    changes: () => changes,
  };
}

describe('FleetService.nextBusToStop: the picked bus’s vehicle kind', () => {
  it('adds low-floor from the bus’s GPS reports and follows the pick when it moves to another bus', () => {
    const s = setup();
    s.feed(batch(fix('tpe:A', true), fix('tpe:B', false), fix('tpe:C')));
    s.pickNext('tpe:A');
    expect(s.ask()).toMatchObject({ vehicle: 'tpe:A', lowFloor: true, stopsAway: 2 });
    const r = s.result()!;
    expect(r.candidates[0]).toBe(r.next); // the pick's candidate entry is the same object, kind included
    s.pickNext('tpe:B');
    expect(s.ask()).toMatchObject({ vehicle: 'tpe:B', lowFloor: false });
    s.pickNext('tpe:C');
    expect(s.ask()).not.toHaveProperty('lowFloor'); // the feed never said
    s.pickNext(null);
    expect(s.ask()).toBeNull();
  });

  it('keeps the last kind heard when a later report does not say, and takes a new one when it does', () => {
    const s = setup();
    s.pickNext('tpe:A');
    s.feed(batch(fix('tpe:A', true)));
    s.feed(batch(fix('tpe:A')));
    expect(s.ask()!.lowFloor).toBe(true);
    s.feed(batch(fix('tpe:A', false)));
    expect(s.ask()!.lowFloor).toBe(false);
  });
});

describe('FleetService.nextBusToStop: the picked bus’s lift or ramp', () => {
  const settle = () => new Promise(r => setTimeout(r, 0));
  it('loads the registry on the first pick, then marks a listed bus only, and lets it redraw', async () => {
    let loads = 0,
      changed: (() => void) | null = null;
    const listed = new Set<string>(['tpe:A']);
    const s = setup(async c => ((loads++, (changed = c)), v => listed.has(v)));
    s.pickNext('tpe:A');
    expect(s.ask()).not.toHaveProperty('liftRamp'); // not loaded yet
    await settle();
    expect(s.changes()).toBe(1); // its chunk is in: the pick is asked again
    expect(s.ask()).toMatchObject({ vehicle: 'tpe:A', liftRamp: true });
    s.feed(batch(fix('tpe:A', true)));
    expect(s.ask()).toMatchObject({ lowFloor: true, liftRamp: true });
    const r = s.result()!;
    expect(r.candidates[0]).toBe(r.next);
    s.pickNext('tpe:B');
    expect(s.ask()).not.toHaveProperty('liftRamp'); // never a "no lift" claim
    expect(loads).toBe(1);
    changed!(); // the registry redraws through onChange when a list arrives
    expect(s.changes()).toBe(2);
  });

  it('asks again on the next pick when its chunk failed to load', async () => {
    let loads = 0;
    const s = setup(async () => {
      if (loads++ === 0) throw new Error('offline');
      return () => true;
    });
    s.pickNext('tpe:A');
    s.ask();
    await settle();
    expect(s.ask()).not.toHaveProperty('liftRamp');
    await settle();
    expect(s.ask()).toMatchObject({ liftRamp: true });
    expect(loads).toBe(2);
  });

  it('shows nothing without a loader', () => {
    const s = setup();
    s.pickNext('tpe:A');
    expect(s.ask()).not.toHaveProperty('liftRamp');
  });
});
