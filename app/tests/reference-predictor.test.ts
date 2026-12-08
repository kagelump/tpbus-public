import { describe, expect, it } from 'vitest';
import { createPredictor, REFERENCE, ReferencePredictor } from '../src/core/prediction/reference';
import { LIVE_VIEW, NEXT_BUS } from '../src/core/prediction/policy';
import { NO_GEO } from '../src/core/prediction/contract';
import type { Batch, BusFix } from '../src/core/prediction/types';
import { at, syntheticIndex, TestClock } from './contracts/prediction-conformance';

const T0 = Date.parse('2026-12-01T02:00:00Z');
const fix = (t: number, y: number, o: Partial<BusFix> = {}): BusFix => ({
  vehicle: 'tpe:A',
  source: 'tpe',
  routeId: 'tpe:R1',
  pathId: 'tpe:PR1',
  dir: 0,
  ...at(0, y),
  speedMps: null,
  azDeg: null,
  t,
  status: 'normal',
  ...o,
});
const batch = (fixes: BusFix[], t: number): Batch => ({ source: 'tpe', publishedAt: t, receivedAt: t, fixes, dropped: {} });
function make() {
  const clock = new TestClock(T0);
  const pr = createPredictor({ simEnabled: true, log: () => {}, geo: NO_GEO }).create({
    clock,
    index: syntheticIndex(),
  }) as ReferencePredictor;
  return { clock, pr };
}

describe('reference predictor (#543 P.6)', () => {
  it('rejects future, duplicate, late and impossible reports, and counts them', () => {
    const { pr } = make();
    expect(pr.ingest(batch([fix(T0, 200)], T0)).accepted).toBe(1);
    const rep = pr.ingest(
      batch([fix(T0, 200), fix(T0 - 5000, 150), fix(T0 + REFERENCE.futureMs + 60_000, 900), { ...fix(T0 + 1000, 0), lat: 0, lon: 0 }], T0),
    );
    expect(rep.accepted).toBe(0);
    expect(rep.rejected).toMatchObject({ duplicate: 1, late: 1, future: 1, badCoords: 1 });
  });

  it('interpolates between its reports and extrapolates at the reported speed, capped at the product maximum', () => {
    const { pr } = make();
    pr.ingest(batch([fix(T0, 200)], T0));
    pr.ingest(batch([fix(T0 + 20_000, 400, { speedMps: 10 })], T0 + 20_000));
    expect(pr.predict('tpe:A', T0 + 10_000)!).toMatchObject({ quality: 'interpolated' });
    expect(pr.predict('tpe:A', T0 + 10_000)!.s).toBeCloseTo(300, 0);
    const ahead = pr.predict('tpe:A', T0 + 30_000)!;
    expect(ahead.quality).toBe('extrapolated');
    expect(ahead.s).toBeCloseTo(500, 0);
    pr.ingest(batch([fix(T0 + 40_000, 600, { speedMps: 40 })], T0 + 40_000));
    expect(pr.predict('tpe:A', T0 + 41_000)!.speedMps).toBe(NEXT_BUS.maxMps);
  });

  it('holds a bus past the horizon and calls it stale once its newest report is 90 s old', () => {
    const { pr } = make();
    pr.ingest(batch([fix(T0, 200, { speedMps: 5 })], T0));
    const held = pr.predict('tpe:A', T0 + LIVE_VIEW.guessAheadMs + 5000)!;
    expect(held.quality).toBe('held');
    expect(held.s).toBeCloseTo(200 + (5 * LIVE_VIEW.guessAheadMs) / 1000, 0);
    expect(pr.predict('tpe:A', T0 + 91_000)!.quality).toBe('stale');
  });

  it('a single stray report is jitter; two in a row off the route make it off route', () => {
    const { pr } = make();
    pr.ingest(batch([fix(T0, 200)], T0));
    pr.ingest(batch([fix(T0 + 20_000, 400, at(REFERENCE.offRouteM + 100, 400))], T0 + 20_000));
    expect(pr.predict('tpe:A', T0 + 20_000)!.quality).not.toBe('offRoute');
    pr.ingest(batch([fix(T0 + 40_000, 600, at(REFERENCE.offRouteM + 100, 600))], T0 + 40_000));
    const off = pr.predict('tpe:A', T0 + 40_000)!;
    expect(off.quality).toBe('offRoute');
    expect(off.s).toBeNull();
  });

  it('a bus with no known route direction is unresolved, shown at its report', () => {
    const { pr } = make();
    pr.ingest(batch([fix(T0, 200, { routeId: null, dir: null })], T0));
    const p = pr.predict('tpe:A', T0)!;
    expect(p).toMatchObject({ quality: 'unresolved', s: null, pattern: null });
    expect(p.lat).toBeCloseTo(at(0, 200).lat, 9);
  });

  it('ignores a report a little behind its place (GPS error); one far behind starts a new pass', () => {
    const { pr } = make();
    pr.ingest(batch([fix(T0, 1000)], T0));
    pr.ingest(batch([fix(T0 + 20_000, 960)], T0 + 20_000));
    expect(pr.matchPts('tpe:A').map(m => Math.round(m.s))).toEqual([1000]);
    pr.ingest(batch([fix(T0 + 40_000, 200)], T0 + 40_000));
    expect(pr.matchPts('tpe:A').map(m => Math.round(m.s))).toEqual([200]);
  });

  it('names each changed bus once, and forgets a bus not heard from for 15 minutes', () => {
    const { pr } = make();
    const seen: string[][] = [];
    pr.subscribe(ev => seen.push(ev.changed));
    expect(pr.ingest(batch([fix(T0, 200), fix(T0 + 5000, 250)], T0 + 5000)).changed).toEqual(['tpe:A']);
    expect(seen).toEqual([['tpe:A']]);
    const later = T0 + REFERENCE.forgetMs + 60_000;
    pr.ingest(batch([{ ...fix(later, 200), vehicle: 'tpe:B' }], later));
    expect(pr.vehicleKeys()).toEqual(['tpe:B']);
  });

  it('a box query leaves out buses with no place on a route unless asked for them', () => {
    const { pr } = make();
    pr.ingest(batch([fix(T0, 200), { ...fix(T0, 400), vehicle: 'tpe:U', routeId: null, dir: null }], T0));
    const world = { south: -90, west: -180, north: 90, east: 180 };
    expect(pr.busesInBBox(world, T0).map(p => p.vehicle)).toEqual(['tpe:A']);
    expect(
      pr
        .busesInBBox(world, T0, { includeUnmatched: true })
        .map(p => p.vehicle)
        .sort(),
    ).toEqual(['tpe:A', 'tpe:U']);
  });

  it("keeps one city's clock for playback while it is heard from, whatever the other city's latency", () => {
    const { pr, clock } = make();
    pr.ingest(batch([fix(T0, 200)], T0)); // tpe: no latency
    clock.t = T0 + 20_000;
    pr.ingest({ source: 'ntpc', publishedAt: T0 + 5_000, receivedAt: T0 + 20_000, fixes: [], dropped: {} }); // ntpc: 15 s late
    expect(pr.sourceAtDevice(clock.t)).toBe(T0 + 20_000);
  });
});
