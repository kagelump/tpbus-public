// sim/device-track: a session's device track played on a VirtualClock (step 5.4), and the simulated reminder taking fixes by their
// coordinates (`locate`), as the kernel and `?replay=journey&ridesim` feed it.
import { describe, expect, it } from 'vitest';
import { RIDE_REMINDER_VERSION, type RideRouteSnapshot } from '../src/core/ride-reminder';
import { REMINDER_SESSION_MS } from '../src/core/plan-reminder';
import {
  JOURNEY_SCENARIO,
  SimulatedRideReminder,
  VirtualClock,
  journeySession,
  parseSession,
  playDeviceTrack,
  pointAlong,
  sessionStart,
  type DeviceTrackFix,
} from '../src/sim';

const RECORDED_AT = '2026-11-16T08:00:00+08:00';
const START = Date.parse(RECORDED_AT);
const fix = (t: number, lon = 121.5) => ({ t, fix: { lon, lat: 25.04 } });

describe('playDeviceTrack', () => {
  it('hands each fix on at its time, skips the ones already past, and stops when cancelled', () => {
    const clock = new VirtualClock(START + 1_500);
    const got: DeviceTrackFix[] = [];
    const cancel = playDeviceTrack(
      { recordedAt: RECORDED_AT, device: [fix(1_000), fix(2_000, 121.51), fix(5_000, 121.52), fix(9_000)] },
      { clock, scheduler: clock },
      f => void got.push(f),
    );
    clock.advance(500);
    expect(got).toEqual([{ lon: 121.51, lat: 25.04, timestampMs: START + 2_000 }]);
    clock.advance(3_000);
    expect(got.map(f => f.timestampMs)).toEqual([START + 2_000, START + 5_000]);
    cancel();
    clock.advance(10_000);
    expect(got).toHaveLength(2);
    expect(clock.pending()).toBe(0);
  });

  it('plays nothing for a session without a track', () => {
    const clock = new VirtualClock(START);
    playDeviceTrack({ recordedAt: RECORDED_AT }, { clock, scheduler: clock }, () => {
      throw new Error('no fix expected');
    });
    expect(clock.pending()).toBe(0);
  });
});

describe('the simulated reminder by coordinates', () => {
  const route: RideRouteSnapshot = {
    version: RIDE_REMINDER_VERSION,
    routeId: 'tpe:R',
    routeName: 'R',
    direction: 0,
    directionName: 'D',
    coordinates: [0, 1, 2, 3].map(i => [121.532 + 0.002 * i, 25.037] as const),
    stops: ['A', 'B', 'C', 'D'].map((name, occurrence) => ({ occurrence, stopId: `tpe:${name}`, name, vertex: occurrence })),
  };

  it('tracks the same as fixes placed along the route', async () => {
    const along = [20, 44, 68];
    const run = async (feed: (sim: SimulatedRideReminder, alongM: number, t: number) => void) => {
      const sim = new SimulatedRideReminder(() => START);
      await sim.start({ sessionId: 's', route, destinationOccurrence: 2, expiresAtMs: START + REMINDER_SESSION_MS, language: 'en' });
      along.forEach((m, i) => feed(sim, m, i * 3));
      return sim.published.map(s => [s.state, s.confidence, s.remainingStops]);
    };
    const placed = await run((sim, alongM, t) => sim.fix({ t, alongM, speedMps: 8 }));
    const located = await run((sim, alongM, t) => {
      const [lon, lat, heading] = pointAlong(route, alongM);
      sim.locate({ lon, lat, timestampMs: 1_800_000_000_000 + t * 1_000, speedMps: 8, headingDegrees: heading });
    });
    expect(located).toEqual(placed);
    expect(located.at(-1)).toEqual(['tracking', 'high', 2]);
  });
});

describe('the journey scenario session', () => {
  it('is a valid session: two ETA downloads and a ride on the device track from its start', () => {
    const s = parseSession(JSON.parse(JSON.stringify(journeySession())));
    expect(sessionStart(s)).toBe(Date.parse(JOURNEY_SCENARIO.recordedAt));
    expect(s.feeds.filter(e => e.feed === 'eta').map(e => e.t)).toEqual([0, JOURNEY_SCENARIO.laterEtaT]);
    expect(s.device?.[0]?.t).toBe(JOURNEY_SCENARIO.rideStartT);
    expect(s.device?.every((d, i, all) => i === 0 || d.t - all[i - 1]!.t === JOURNEY_SCENARIO.fixEveryMs)).toBe(true);
  });
});
