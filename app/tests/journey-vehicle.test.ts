import { describe, expect, it } from 'vitest';
import { journeyPlate, JourneyVehicleMatcher, PLATE_RESTORE, restoredPlate, VEHICLE_MATCH } from '../src/core/journey-vehicle';
import type { Batch, BusFix, VehicleKey } from '../src/core/prediction/types';

const T0 = 1_800_000_000_000;
const ROUTE = 'tpe:R10132';
/** A point `m` metres east along one street. */
const at = (m: number) => ({ lat: 25.05, lon: 121.5 + m / 100_840 });
/** The rider moves east at `speed` m/s from `fromM` (by default where an 8 m/s ride from T0 would be), one fix a second. */
function ride(
  matcher: JourneyVehicleMatcher,
  fromMs: number,
  seconds: number,
  o: { speed?: number; accuracy?: number; fromM?: number } = {},
) {
  const speed = o.speed ?? 8,
    fromM = o.fromM ?? ((fromMs - T0) / 1000) * 8;
  for (let s = 0; s <= seconds; s++) matcher.rider({ ...at(fromM + s * speed), at: fromMs + s * 1000, accuracy: o.accuracy ?? 8 });
}
const report = (vehicle: VehicleKey, m: number, t: number, extra: Partial<BusFix> = {}): BusFix => ({
  vehicle,
  source: 'tpe',
  routeId: ROUTE,
  pathId: 'tpe:P101320',
  dir: 0,
  ...at(m),
  speedMps: 8,
  azDeg: 90,
  t,
  status: 'normal',
  ...extra,
});
/** A poll received 20 s after `t`; the source clock equals the device clock (published as received). */
const poll = (fixes: BusFix[], receivedAt: number, publishedAt: number | null = receivedAt): Batch => ({
  source: 'tpe',
  publishedAt,
  receivedAt,
  fixes,
  dropped: {},
});
const BUS: VehicleKey = 'tpe:EAL-2092';
const OTHER: VehicleKey = 'tpe:EAL-2088';

/** Rider and bus together: reports at 0, 20, 40 s (the bus where the rider was), each polled 15 s later. */
function rideWithBus(matcher: JourneyVehicleMatcher, extra: (t: number) => BusFix[] = () => []) {
  ride(matcher, T0, 60);
  const changed = [0, 20, 40].map(s =>
    matcher.batch(poll([report(BUS, s * 8, T0 + s * 1000), ...extra(T0 + s * 1000)], T0 + (s + 15) * 1000)),
  );
  return changed;
}

describe('JourneyVehicleMatcher', () => {
  it('names the bus after three reports where the rider was, spanning 40 s and 200 m of riding', () => {
    const matcher = new JourneyVehicleMatcher(ROUTE, 0);
    expect(rideWithBus(matcher)).toEqual([false, false, true]);
    expect(matcher.vehicle).toBe(BUS);
    expect(journeyPlate(matcher.vehicle!)).toBe('EAL-2092');
  });

  it('does not count the same report twice', () => {
    const matcher = new JourneyVehicleMatcher(ROUTE, 0);
    ride(matcher, T0, 60);
    for (let i = 0; i < 4; i++) matcher.batch(poll([report(BUS, 0, T0)], T0 + 15_000 + i * 15_000));
    expect(matcher.vehicle).toBeNull();
  });

  it('names nothing while the rider waits beside a bus at the stop', () => {
    const matcher = new JourneyVehicleMatcher(ROUTE, 0);
    ride(matcher, T0, 60, { speed: 0 });
    for (const s of [0, 20, 40]) matcher.batch(poll([report(BUS, 0, T0 + s * 1000, { speedMps: 0 })], T0 + (s + 15) * 1000));
    expect(matcher.vehicle).toBeNull();
    expect(matcher.wantsReports(T0 + 60_000)).toBe(false);
  });

  it('names nothing when another bus of the route runs alongside (bunched buses)', () => {
    const matcher = new JourneyVehicleMatcher(ROUTE, 0);
    rideWithBus(matcher, t => [report(OTHER, ((t - T0) / 1000) * 8 + 90, t)]);
    expect(matcher.vehicle).toBeNull();
  });

  it('ignores buses of other routes, the other direction, and ones ending duty', () => {
    const matcher = new JourneyVehicleMatcher(ROUTE, 0);
    rideWithBus(matcher, t => [
      report('tpe:AAA-0001', ((t - T0) / 1000) * 8 + 30, t, { routeId: 'tpe:R999' }),
      report('tpe:AAA-0002', ((t - T0) / 1000) * 8 + 30, t, { dir: 1 }),
      report('tpe:AAA-0003', ((t - T0) / 1000) * 8 + 30, t, { status: 'endingDuty' }),
    ]);
    expect(matcher.vehicle).toBe(BUS);
  });

  it('starts over when the candidate reports far from the rider', () => {
    const matcher = new JourneyVehicleMatcher(ROUTE, 0);
    ride(matcher, T0, 100);
    matcher.batch(poll([report(BUS, 0, T0)], T0 + 15_000));
    matcher.batch(poll([report(BUS, 160, T0 + 20_000)], T0 + 35_000));
    matcher.batch(poll([report(BUS, 320 + 400, T0 + 40_000)], T0 + 55_000)); // 400 m ahead of the rider
    matcher.batch(poll([report(BUS, 480, T0 + 60_000)], T0 + 75_000));
    expect(matcher.vehicle).toBeNull();
    matcher.batch(poll([report(BUS, 640, T0 + 80_000)], T0 + 95_000));
    matcher.batch(poll([report(BUS, 800, T0 + 100_000)], T0 + 115_000));
    expect(matcher.vehicle).toBe(BUS); // three fresh agreements again: 60, 80, 100 s
  });

  it('drops a named bus after two reports in a row far from the rider (the rider got off)', () => {
    const matcher = new JourneyVehicleMatcher(ROUTE, 0);
    rideWithBus(matcher);
    ride(matcher, T0 + 61_000, 60, { speed: 0, fromM: 488 }); // off the bus, standing at 488 m
    matcher.batch(poll([report(BUS, 480 + 500, T0 + 80_000)], T0 + 95_000));
    expect(matcher.vehicle).toBe(BUS);
    expect(matcher.batch(poll([report(BUS, 480 + 700, T0 + 100_000)], T0 + 115_000))).toBe(true);
    expect(matcher.vehicle).toBeNull();
  });

  it('compares each report with where the rider was at its time, through the feed clock offset', () => {
    // The device clock runs 30 s ahead of the feed's: a report stamped t (feed clock) was made at device time t + 30 s.
    const skew = 30_000;
    const matcher = new JourneyVehicleMatcher(ROUTE, 0);
    ride(matcher, T0, 90);
    for (const s of [10, 30, 50]) {
      const device = T0 + s * 1000;
      matcher.batch(poll([report(BUS, s * 8, device - skew)], device + 15_000, device + 15_000 - skew));
    }
    expect(matcher.vehicle).toBe(BUS);
  });

  it('needs the rider placed at the report time: a gap in the rider fixes is no evidence', () => {
    const matcher = new JourneyVehicleMatcher(ROUTE, 0);
    ride(matcher, T0, 5);
    ride(matcher, T0 + 55_000, 5); // the app was in the background in between
    for (const s of [0, 20, 40]) matcher.batch(poll([report(BUS, s * 8, T0 + s * 1000 + 10_000)], T0 + (s + 25) * 1000));
    expect(matcher.vehicle).toBeNull();
  });

  it('ignores inaccurate rider fixes', () => {
    const matcher = new JourneyVehicleMatcher(ROUTE, 0);
    ride(matcher, T0, 60, { accuracy: 80 });
    expect(matcher.wantsReports(T0 + 60_000)).toBe(false);
  });

  it('gives up on the feed after its polls when no bus is ever named', () => {
    const matcher = new JourneyVehicleMatcher(ROUTE, 0);
    ride(matcher, T0, 30);
    expect(matcher.wantsReports(T0 + 30_000)).toBe(true);
    for (let i = 0; i < VEHICLE_MATCH.maxPolls; i++) matcher.batch(poll([report(OTHER, 5000, T0 + i)], T0 + 30_000));
    expect(matcher.wantsReports(T0 + 30_000)).toBe(false);
  });

  it('wants the feed only while the rider moves and no bus is named', () => {
    const matcher = new JourneyVehicleMatcher(ROUTE, 0);
    expect(matcher.wantsReports(T0)).toBe(false);
    ride(matcher, T0, 20);
    expect(matcher.wantsReports(T0 + 20_000)).toBe(true);
    expect(matcher.wantsReports(T0 + 200_000)).toBe(false); // nothing recent
    rideWithBus(matcher);
    expect(matcher.wantsReports(T0 + 60_000)).toBe(false);
  });
});

describe('the plate across a reload or relaunch', () => {
  const SESSION = '6f1c2a54-9d1e-4b7a-8f0e-2a6c1d9b7e31';
  const saved = (heldAt: number, extra: object = {}) => ({ sessionId: SESSION, vehicle: BUS, heldAt, ...extra });

  it('shows a plate held moments ago at once, and holds one from a longer gap back', () => {
    const now = T0 + 600_000;
    expect(restoredPlate(saved(now - 5_000), SESSION, now)).toEqual({ vehicle: BUS, shown: true });
    expect(restoredPlate(saved(now - PLATE_RESTORE.shownWithinMs), SESSION, now)).toEqual({ vehicle: BUS, shown: true });
    expect(restoredPlate(saved(now - PLATE_RESTORE.shownWithinMs - 1), SESSION, now)).toEqual({ vehicle: BUS, shown: false });
    // A held time the clock can't vouch for is a long gap.
    expect(restoredPlate(saved(now + PLATE_RESTORE.clockSlackMs + 1), SESSION, now)).toEqual({ vehicle: BUS, shown: false });
    expect(restoredPlate(saved(Number.NaN), SESSION, now)).toEqual({ vehicle: BUS, shown: false });
  });

  it('never carries a plate to another ride, and ignores anything malformed', () => {
    const now = T0;
    expect(restoredPlate(saved(now), 'another-session', now)).toBeNull();
    expect(restoredPlate(null, SESSION, now)).toBeNull();
    expect(restoredPlate('EAL-2092', SESSION, now)).toBeNull();
    expect(restoredPlate(saved(now, { vehicle: 'EAL-2092' }), SESSION, now)).toBeNull();
    expect(restoredPlate(saved(now, { vehicle: 'xyz:EAL-2092' }), SESSION, now)).toBeNull();
    expect(restoredPlate(saved(now, { vehicle: 42 }), SESSION, now)).toBeNull();
  });

  it('names a plate restored at once before any report, and stops polling for it', () => {
    const matcher = new JourneyVehicleMatcher(ROUTE, 0);
    matcher.restore(BUS, true);
    expect(matcher.vehicle).toBe(BUS);
    ride(matcher, T0, 30);
    expect(matcher.wantsReports(T0 + 30_000)).toBe(false);
  });

  it('names a plate held back by one report where the rider was, instead of three', () => {
    const matcher = new JourneyVehicleMatcher(ROUTE, 0);
    matcher.restore(BUS, false);
    expect(matcher.vehicle).toBeNull();
    ride(matcher, T0, 30);
    expect(matcher.wantsReports(T0 + 30_000)).toBe(true); // still polls for it
    expect(matcher.batch(poll([report(BUS, 0, T0)], T0 + 15_000))).toBe(true);
    expect(matcher.vehicle).toBe(BUS);
  });

  it('forgets a held-back plate reported far from the rider (the rider changed buses), then needs three reports again', () => {
    const matcher = new JourneyVehicleMatcher(ROUTE, 0);
    matcher.restore(BUS, false);
    ride(matcher, T0, 100);
    matcher.batch(poll([report(BUS, 600, T0)], T0 + 15_000)); // 600 m from where the rider was
    matcher.batch(poll([report(BUS, 160, T0 + 20_000)], T0 + 35_000));
    expect(matcher.vehicle).toBeNull();
    matcher.batch(poll([report(BUS, 320, T0 + 40_000)], T0 + 55_000));
    matcher.batch(poll([report(BUS, 480, T0 + 60_000)], T0 + 75_000));
    expect(matcher.vehicle).toBe(BUS); // three fresh agreements: 20, 40, 60 s
  });

  it('does not take a held-back plate on a report beside another bus of the route', () => {
    const matcher = new JourneyVehicleMatcher(ROUTE, 0);
    matcher.restore(BUS, false);
    ride(matcher, T0, 30);
    matcher.batch(poll([report(BUS, 0, T0), report(OTHER, 90, T0)], T0 + 15_000));
    expect(matcher.vehicle).toBeNull();
  });
});
