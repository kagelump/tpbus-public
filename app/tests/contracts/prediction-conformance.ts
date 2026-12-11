/**
 * The prediction contract's conformance suite: what every predictor behind `@tpbus/predictor` must do, on synthetic data only.
 * Public; the private repo runs it on the production predictor too. Accuracy is not checked here, only the contract: lifecycle, clock,
 * ingest gates, honest freshness, well-formed view output, scopes and the next-bus answer's shape.
 */
import { describe, expect, it } from 'vitest';
import { BUS_NEARBY_M, busNearby } from '../../src/core/bus-nearby';
import { FRESHNESS } from '../../src/core/freshness';
import { Frame } from '../../src/core/geometry/frame';
import type { Predictor, PredictorFactory } from '../../src/core/prediction/contract';
import type { Batch, BusFix, PatternKey, VehicleKey } from '../../src/core/prediction/types';
import type { RouteVisit, StaticIndex, StopLocation } from '../../src/core/types';

// Synthetic Taipei-like route tpe:R1: north along x = 0 from y = 0 to 3000 m, stops every 500 m; back south along x = 60.
const F = new Frame(25.03, 121.55);
export const at = (x: number, y: number) => ({ lat: F.lat(y), lon: F.lon(x) });
const YS = [0, 500, 1000, 1500, 2000, 2500, 3000];
export function syntheticIndex(routeName = 'R1'): StaticIndex {
  const routeId = `tpe:${routeName}`;
  const locations: Record<string, StopLocation> = {},
    visitsByLocation: Record<string, RouteVisit[]> = {};
  const leg = (dir: 0 | 1, x: number, ys: number[], seq0: number): RouteVisit[] =>
    ys.map((y, i) => {
      const id = `tpe:${routeName}L${dir}${i}`;
      locations[id] = { id, name: id, address: '', bearing: '', ...at(x, y) };
      const v: RouteVisit = { routeId, stopId: `${id}S`, direction: dir, seq: seq0 + i, locationId: id, name: id };
      (visitsByLocation[id] ??= []).push(v);
      return v;
    });
  const north = leg(0, 0, YS, 1),
    south = leg(1, 60, [...YS].reverse(), 101);
  return {
    version: 1,
    builtAt: 0,
    sourceUpdatedAt: '',
    locations,
    routes: { [routeId]: { id: routeId, name: routeName, departure: '', destination: '', operator: '' } },
    routeIdByPath: { [`tpe:P${routeName}`]: routeId },
    visitsByLocation,
    stats: { visits: north.length + south.length, droppedVisits: 0, syntheticLocations: 0 },
    sequences: { [`${routeId}:0`]: north, [`${routeId}:1`]: south },
  } as StaticIndex;
}

/** A device clock the test moves by hand. */
export class TestClock {
  constructor(public t: number) {}
  now = () => this.t;
}
const T0 = Date.parse('2026-12-01T02:00:00Z'); // source time of the first report
const fix = (vehicle: string, t: number, x: number, y: number, o: Partial<BusFix> = {}): BusFix => ({
  vehicle: `tpe:${vehicle}` as VehicleKey,
  source: 'tpe',
  routeId: 'tpe:R1',
  pathId: 'tpe:PR1',
  dir: 0,
  ...at(x, y),
  speedMps: null,
  azDeg: null,
  t,
  status: 'normal',
  ...o,
});
const batch = (fixes: BusFix[], publishedAt: number, receivedAt: number): Batch => ({
  source: 'tpe',
  publishedAt,
  receivedAt,
  fixes,
  dropped: {},
});
const P0: PatternKey = 'tpe:R1:0';

/**
 * A bus driving north at 10 m/s, reporting every 20 s; the device clock `skewMs` ahead of the source and each snapshot `latencyMs` late.
 * Returns the predictor, the clock and a function to drive it on.
 */
function driving(factory: PredictorFactory, o: { skewMs?: number; latencyMs?: number; reports?: number } = {}) {
  const skew = o.skewMs ?? 0,
    latency = o.latencyMs ?? 1500;
  const clock = new TestClock(T0 + skew + latency);
  const pr = factory.create({ clock, index: syntheticIndex() });
  let n = 0;
  const report = (vehicle = 'A', extra: Partial<BusFix> = {}, x = 0) => {
    const t = T0 + n * 20_000,
      y = 200 + n * 200;
    clock.t = t + skew + latency;
    pr.ingest(batch([fix(vehicle, t, x, y, { speedMps: 10, azDeg: 0, ...extra })], t, clock.t));
    n++;
  };
  for (let i = 0; i < (o.reports ?? 3); i++) report();
  return { pr, clock, report, sourceT: () => T0 + (n - 1) * 20_000 };
}
const finite = (x: number) => Number.isFinite(x);

export function describePredictorConformance(name: string, factory: PredictorFactory) {
  describe(`prediction contract conformance: ${name}`, () => {
    describe('lifecycle', () => {
      it('creates a predictor on the index and clock it is given', () => {
        const index = syntheticIndex();
        const pr = factory.create({ clock: new TestClock(T0), index });
        expect(pr.index).toBe(index);
        expect(pr.shapeFor(P0)?.length).toBeGreaterThan(2900);
        expect(typeof factory.id).toBe('string');
      });

      it('tells subscribers which buses a batch changed, until they unsubscribe', () => {
        const clock = new TestClock(T0 + 1000);
        const pr = factory.create({ clock, index: syntheticIndex() });
        const seen: VehicleKey[][] = [];
        const off = pr.subscribe(ev => seen.push(ev.changed));
        pr.ingest(batch([fix('A', T0, 0, 200)], T0, T0 + 1000));
        expect(seen).toEqual([['tpe:A']]);
        off();
        pr.ingest(batch([fix('A', T0 + 20_000, 0, 400)], T0 + 20_000, T0 + 21_000));
        expect(seen).toHaveLength(1);
      });

      it('a refreshed index replaces the old one: shapes and answers come from the new one', () => {
        const { pr } = driving(factory);
        const next = syntheticIndex('R2');
        pr.setIndex(next);
        expect(pr.index).toBe(next);
        expect(pr.shapeFor(P0)).toBeNull();
        expect(pr.shapeFor('tpe:R2:0')).not.toBeNull();
      });

      it('prepare never throws, with or without cities', () => {
        const pr = factory.create({ clock: new TestClock(T0), index: syntheticIndex() });
        expect(() => pr.prepare([])).not.toThrow();
        expect(() => pr.prepare(['tpe', 'ntpc'])).not.toThrow();
      });

      it('a view can be disposed twice', () => {
        const { pr } = driving(factory);
        const view = pr.view({ delay: 0, scope: { kind: 'route', routeId: 'tpe:R1' } });
        view.dispose();
        expect(() => view.dispose()).not.toThrow();
      });
    });

    describe('clock', () => {
      it('knows no offset before the first batch', () => {
        const pr = factory.create({ clock: new TestClock(T0), index: syntheticIndex() });
        expect(pr.clockStatus('tpe').offsetMs).toBeNull();
      });

      for (const skewMs of [-300_000, 0, 300_000])
        it(`keeps source time within 10 s whatever the device clock says (skew ${skewMs / 60_000} min)`, () => {
          const { pr, clock } = driving(factory, { skewMs });
          const trueSource = clock.t - skewMs;
          expect(Math.abs(pr.sourceNow('tpe') - trueSource)).toBeLessThan(10_000);
        });
    });

    describe('ingest gates', () => {
      it('a duplicate or out-of-order report does not move the bus', () => {
        const { pr, clock, sourceT } = driving(factory);
        const view = pr.view({ delay: 0, scope: { kind: 'route', routeId: 'tpe:R1' } });
        view.frame(clock.t);
        const before = pr.nextBusToStop(P0, 6, null).candidates.find(c => c.vehicle === 'tpe:A');
        const t = sourceT();
        pr.ingest(batch([fix('A', t, 0, 2500), fix('A', t - 10_000, 0, 2600)], t + 1000, clock.t));
        const after = pr.nextBusToStop(P0, 6, null).candidates.find(c => c.vehicle === 'tpe:A');
        expect(after).toEqual(before);
      });

      it('rejects reports with impossible coordinates', () => {
        const clock = new TestClock(T0 + 1000);
        const pr = factory.create({ clock, index: syntheticIndex() });
        pr.ingest(batch([{ ...fix('Z', T0, 0, 0), lat: NaN, lon: NaN }], T0, clock.t));
        const view = pr.view({ delay: 0, scope: { kind: 'bbox', bounds: () => ({ south: -90, west: -180, north: 90, east: 180 }) } });
        expect(view.frame(clock.t).some(b => b.vehicle === 'tpe:Z')).toBe(false);
      });
    });

    describe('freshness (ETAs and positions stay honest)', () => {
      it('a live bus reports its age, which grows while no report comes; it goes stale after 90 s', () => {
        const { pr, clock } = driving(factory);
        const view = pr.view({ delay: 0, scope: { kind: 'route', routeId: 'tpe:R1' } });
        view.pin('tpe:A'); // kept past its hide limit, as a ridden bus is
        const bus = () => view.frame(clock.t).find(b => b.vehicle === 'tpe:A');
        const age0 = bus()!.liveAgeS;
        expect(age0).toBeGreaterThanOrEqual(0);
        expect(age0).toBeLessThan(5);
        clock.t += 30_000;
        expect(bus()!.liveAgeS).toBeCloseTo(age0 + 30, 0);
        expect(bus()!.quality).not.toBe('stale');
        clock.t += 70_000;
        const late = bus()!;
        expect(late.quality).toBe('stale');
        expect(late.liveAgeS).toBeGreaterThan(90);
      });

      it('a silent bus is hidden past its hide limit (90 s for a bus reporting every 20 s), unless the view pins it', () => {
        const { pr, clock } = driving(factory);
        const view = pr.view({ delay: 0, scope: { kind: 'route', routeId: 'tpe:R1' } });
        const bus = () => view.frame(clock.t).find(b => b.vehicle === 'tpe:A');
        expect(bus()!.hideAfterS).toBe(90);
        clock.t += 85_000;
        expect(bus()).toBeDefined();
        clock.t += 10_000;
        view.frame(clock.t);
        clock.t += 1000; // past the quick fade-out
        expect(bus()).toBeUndefined();
        view.pin('tpe:A');
        expect(bus()).toMatchObject({ vehicle: 'tpe:A', hideAfterS: 90 });
      });

      it('does not guess past the horizon: an old enough bus is held, never extrapolated', () => {
        const { pr, clock } = driving(factory);
        const view = pr.view({ delay: 0, horizonMs: 10_000, scope: { kind: 'route', routeId: 'tpe:R1' } });
        view.frame(clock.t);
        clock.t += 60_000;
        const b = view.frame(clock.t).find(x => x.vehicle === 'tpe:A')!;
        expect(b.quality).toBe('held');
      });
    });

    describe('view output', () => {
      it('is well formed, on the route, and moves forward from frame to frame', () => {
        const { pr, clock, report } = driving(factory);
        const view = pr.view({ delay: 0, scope: { kind: 'route', routeId: 'tpe:R1' } });
        const shape = pr.shapeFor(P0)!;
        let lastS = -Infinity;
        for (let i = 0; i < 60; i++) {
          if (i % 20 === 19) report();
          else clock.t += 1000;
          const frame = view.frame(clock.t);
          for (const b of frame) {
            expect([b.displayLat, b.displayLon, b.displayHeading, b.fade, b.liveAgeS].every(finite)).toBe(true);
            expect(b.fade).toBeGreaterThanOrEqual(0);
            expect(b.fade).toBeLessThanOrEqual(1);
            expect(b.displayHeading).toBeGreaterThanOrEqual(0);
            expect(b.displayHeading).toBeLessThan(360);
          }
          const a = frame.find(b => b.vehicle === 'tpe:A');
          if (!a || a.displayS === null) continue;
          expect(a.pattern).toBe(P0);
          expect(a.displayS).toBeGreaterThanOrEqual(0);
          expect(a.displayS).toBeLessThanOrEqual(shape.length);
          expect(a.displayS).toBeGreaterThanOrEqual(lastS - 0.5);
          lastS = a.displayS;
        }
        expect(lastS).toBeGreaterThan(0);
      });

      it('draws a bus where its route shape says, near its reports', () => {
        const { pr, clock } = driving(factory);
        const view = pr.view({ delay: 0, scope: { kind: 'route', routeId: 'tpe:R1' } });
        const a = view.frame(clock.t).find(b => b.vehicle === 'tpe:A')!;
        expect(a).toBeDefined();
        expect(Math.abs(a.displayLon - at(0, 0).lon)).toBeLessThan(0.001); // on x = 0
        expect(a.displayLat).toBeGreaterThan(at(0, 300).lat);
        expect(a.displayLat).toBeLessThan(at(0, 1200).lat);
      });

      it('two reports in a row far off the route make the bus off route, with no place along it', () => {
        const { pr, clock, report } = driving(factory);
        const view = pr.view({ delay: 0, scope: { kind: 'route', routeId: 'tpe:R1' } });
        view.frame(clock.t);
        report('A', {}, 400);
        report('A', {}, 400);
        const a = view.frame(clock.t).find(b => b.vehicle === 'tpe:A')!;
        expect(a.quality).toBe('offRoute');
        expect(a.displayS).toBeNull();
      });
    });

    describe('scopes', () => {
      it('a stop scope holds the bus approaching the stop, and names the side it is heading for', () => {
        const { pr, clock } = driving(factory);
        const stop = pr.index.sequences[P0]![5]!.locationId;
        const view = pr.view({
          delay: 0,
          scope: { kind: 'bbox', bounds: () => ({ south: -90, west: -180, north: 90, east: 180 }) },
        });
        view.focus({ kind: 'stop', locationIds: [stop] });
        view.frame(clock.t);
        clock.t += 1000;
        const frame = view.frame(clock.t);
        expect(frame.some(b => b.vehicle === 'tpe:A')).toBe(true);
        expect(view.approachingSides).not.toBeNull();
      });

      it("a route scope holds both directions' buses", () => {
        const clock = new TestClock(T0 + 1000);
        const pr = factory.create({ clock, index: syntheticIndex() });
        for (let i = 0; i < 3; i++) {
          const t = T0 + i * 20_000;
          clock.t = t + 1000;
          pr.ingest(
            batch(
              [
                fix('N', t, 0, 200 + 200 * i, { speedMps: 10, azDeg: 0 }),
                fix('S', t, 60, 2800 - 200 * i, { dir: 1, speedMps: 10, azDeg: 180 }),
              ],
              t,
              clock.t,
            ),
          );
        }
        const view = pr.view({ delay: 0, scope: { kind: 'route', routeId: 'tpe:R1' } });
        view.frame(clock.t);
        const keys = view.frame(clock.t + 500).map(b => b.vehicle);
        expect(keys).toEqual(expect.arrayContaining(['tpe:N', 'tpe:S']));
      });
    });

    describe('next bus', () => {
      it('with no estimate, the pick is held (no-eta), and the bus is still judged', () => {
        const { pr, clock } = driving(factory);
        pr.view({ delay: 0, scope: { kind: 'route', routeId: 'tpe:R1' } }).frame(clock.t);
        const r = pr.nextBusToStop(P0, 5, null);
        expect(r).toMatchObject({ next: null, held: 'no-eta' });
        expect(r.candidates.find(c => c.vehicle === 'tpe:A')?.reason).toBe('approaching');
      });

      it('with a current estimate it can make, the approaching bus is picked', () => {
        const { pr, clock } = driving(factory);
        pr.view({ delay: 0, scope: { kind: 'route', routeId: 'tpe:R1' } }).frame(clock.t);
        const r = pr.nextBusToStop(P0, 5, { etaSeconds: 180, sourceUpdatedAt: pr.sourceNow('tpe') });
        expect(r.next).toMatchObject({ vehicle: 'tpe:A', reason: 'approaching' });
        expect(r.next!.stopsAway).toBeGreaterThan(0);
      });

      it("an approaching bus carries its newest report's distance before the stop, so 公車在附近 rests on a report (#290)", () => {
        const { pr, clock, sourceT } = driving(factory, { reports: 4 }); // newest report 200 m before stop 2 (y = 800 of 1000)
        const view = pr.view({ delay: 0, scope: { kind: 'route', routeId: 'tpe:R1' } });
        view.frame(clock.t);
        const mine = () => pr.nextBusToStop(P0, 2, null).candidates.find(c => c.vehicle === 'tpe:A')!;
        expect(mine().report!.t).toBe(sourceT());
        expect(mine().report!.toStopM).toBeGreaterThan(BUS_NEARBY_M);
        expect(busNearby(pr.nextBusToStop(P0, 2, null), pr.sourceNow('tpe'))).toBe(false);
        const t = sourceT() + 20_000;
        clock.t = t + 1500;
        pr.ingest(batch([fix('A', t, 0, 900, { speedMps: 5, azDeg: 0 })], t, clock.t));
        view.frame(clock.t);
        expect(mine().report!.t).toBe(t);
        expect(mine().report!.toStopM).toBeGreaterThan(50);
        expect(mine().report!.toStopM).toBeLessThan(150);
        expect(busNearby(pr.nextBusToStop(P0, 2, null), pr.sourceNow('tpe'))).toBe(true);
        clock.t += FRESHNESS.busNearbyMs + 5000; // no newer report: too old to say so any more
        expect(busNearby(pr.nextBusToStop(P0, 2, null), pr.sourceNow('tpe'))).toBe(false);
      });

      it('a stop it cannot place answers none-approaching', () => {
        const { pr } = driving(factory);
        expect(pr.nextBusToStop('tpe:NOPE:0', 0, null)).toEqual({ next: null, held: 'none-approaching', candidates: [] });
      });
    });
  });
}

export type { Predictor };
