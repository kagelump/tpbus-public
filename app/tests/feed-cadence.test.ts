import { describe, expect, it } from 'vitest';
import {
  GPS_MAX_POLL_MS,
  GPS_MIN_POLL_MS,
  GpsCadence,
  MAX_SOURCE_PERIOD_MS,
  reportPeriodMs,
  STALLED_RETRY_MS,
  UNCHANGED_RETRY_MS,
} from '../src/core/feed-cadence';
import type { Batch, BusFix } from '../src/core/prediction/types';
import { BusFeedPoller } from '../src/data/busfeeds/poller';
import { FakePresence, flushMicrotasks, VirtualClock } from '../src/sim';

const T0 = Date.UTC(2026, 10, 18, 1, 0, 0);
const fix = (i: number, t: number): BusFix => ({
  vehicle: `tpe:B${i}`,
  source: 'tpe',
  routeId: null,
  pathId: null,
  dir: 0,
  lat: 25.05,
  lon: 121.5,
  speedMps: 5,
  azDeg: 90,
  t,
  status: 'normal',
});
/**
 * The snapshot published at `at` (source clock) of `n` buses that each report every `periodS` seconds at their own phase, the newest
 * fix reaching the feed `lagS` seconds after the bus took it; `stale` more buses last reported 10 minutes ago (parked).
 */
function snapshot(at: number, { n = 400, periodS = 20, lagS = 2, stale = 0 } = {}): Batch {
  const fixes: BusFix[] = [];
  for (let i = 0; i < n; i++) {
    const phase = ((i * 7919) % (periodS * 1000)) / 1000, // spread evenly, deterministically
      sinceReport = (((at / 1000 - lagS - phase) % periodS) + periodS) % periodS;
    fixes.push(fix(i, Math.round((at - (lagS + sinceReport) * 1000) / 1000) * 1000));
  }
  for (let i = 0; i < stale; i++) fixes.push(fix(n + i, at - 600_000));
  return { source: 'tpe', publishedAt: at, receivedAt: at + 2_000, fixes, dropped: {} };
}

describe('reportPeriodMs: how often the buses report, from the spread of their fix ages at publish time', () => {
  it('reads the 20 s both cities measured, whatever the feed lag', () => {
    expect(reportPeriodMs(snapshot(T0))).toBe(20_000);
    expect(reportPeriodMs(snapshot(T0, { lagS: 8 }))).toBe(20_000);
  });
  it('follows a faster or slower fleet', () => {
    expect(reportPeriodMs(snapshot(T0, { periodS: 10 }))).toBe(10_000);
    expect(reportPeriodMs(snapshot(T0, { periodS: 40 }))).toBe(40_000);
  });
  it('in a mixed fleet follows the slower buses, and a fleet that reports all at once reads ~0 (the cadence clamps both)', () => {
    const fast = snapshot(T0, { n: 280, periodS: 10 }),
      slow = snapshot(T0, { n: 120, periodS: 30 });
    const mixed = reportPeriodMs({ publishedAt: T0, fixes: [...fast.fixes, ...slow.fixes] })!;
    expect(mixed).toBeGreaterThanOrEqual(20_000);
    expect(mixed).toBeLessThanOrEqual(30_000);
    const together = { publishedAt: T0, fixes: Array.from({ length: 50 }, (_, i) => fix(i, T0 - 3_000)) };
    expect(reportPeriodMs(together)).toBe(0);
    const c = new GpsCadence(20_000);
    c.observe({ ...snapshot(T0), fixes: together.fixes }, T0);
    expect(c.delayMs(T0)).toBe(GPS_MIN_POLL_MS);
  });
  it('is not moved by parked buses or a few silent ones', () => {
    expect(reportPeriodMs(snapshot(T0, { stale: 200 }))).toBe(20_000);
  });
  it('says nothing from a handful of buses or a snapshot with no clock', () => {
    expect(reportPeriodMs(snapshot(T0, { n: 10 }))).toBeNull();
    expect(reportPeriodMs({ ...snapshot(T0), publishedAt: null })).toBeNull();
  });
});

describe('GpsCadence', () => {
  it('polls at the fallback period until a snapshot shows the report period, then at that period', () => {
    const c = new GpsCadence(25_000);
    expect(c.delayMs(T0)).toBe(25_000);
    c.observe(snapshot(T0, { n: 5 }), T0);
    expect(c.delayMs(T0)).toBe(25_000);
    c.observe(snapshot(T0 + 25_000), T0 + 25_000);
    expect(c.periodMs).toBe(20_000);
    expect(c.delayMs(T0 + 25_000)).toBe(20_000);
  });
  it('stays within 15-30 s however fast or slow the buses report', () => {
    const fast = new GpsCadence(20_000),
      slow = new GpsCadence(20_000);
    fast.observe(snapshot(T0, { periodS: 5 }), T0);
    slow.observe(snapshot(T0, { periodS: 90 }), T0);
    expect(fast.delayMs(T0)).toBe(GPS_MIN_POLL_MS);
    expect(slow.delayMs(T0)).toBe(GPS_MAX_POLL_MS);
  });
  it('takes the median of recent snapshots: one odd snapshot moves nothing', () => {
    const c = new GpsCadence(20_000);
    for (let i = 0; i < 4; i++) c.observe(snapshot(T0 + i * 20_000), T0 + i * 20_000);
    c.observe(snapshot(T0 + 80_000, { periodS: 60 }), T0 + 80_000);
    expect(c.periodMs).toBe(20_000);
  });
  it('retries an unchanged snapshot after 15 s, and once a minute once the clock has stood still for 2 minutes', () => {
    const c = new GpsCadence(20_000),
      s = snapshot(T0);
    c.observe(s, T0);
    c.observe(s, T0 + 20_000);
    expect(c.delayMs(T0 + 20_000)).toBe(UNCHANGED_RETRY_MS);
    c.observe(s, T0 + MAX_SOURCE_PERIOD_MS);
    expect(c.delayMs(T0 + MAX_SOURCE_PERIOD_MS)).toBe(STALLED_RETRY_MS);
    c.observe(snapshot(T0 + MAX_SOURCE_PERIOD_MS + 60_000), T0 + MAX_SOURCE_PERIOD_MS + 60_000); // it moves again
    expect(c.delayMs(T0 + MAX_SOURCE_PERIOD_MS + 60_000)).toBe(20_000);
  });
  it('never reads an unknown clock as unchanged', () => {
    const c = new GpsCadence(20_000),
      s = { ...snapshot(T0), publishedAt: null };
    c.observe(s, T0);
    c.observe(s, T0 + 20_000);
    expect(c.delayMs(T0 + 20_000)).toBe(20_000);
  });
});

describe('BusFeedPoller with a GPS cadence', () => {
  /** Polls a feed that publishes a new snapshot every 5 s (source clock = device clock) for `ms`, and returns the request times. */
  async function pollTimes(feed: (now: number) => Batch, ms: number, cadence = true) {
    const clock = new VirtualClock(T0),
      times: number[] = [];
    const p = new BusFeedPoller(
      async () => {
        times.push(clock.now() - T0);
        return feed(clock.now());
      },
      () => {},
      { periodMs: 20_000, ...(cadence ? { cadence: new GpsCadence(20_000) } : {}) },
      { clock, scheduler: clock, presence: new FakePresence() },
    );
    p.start();
    for (let t = 0; t < ms; t += 1_000) {
      await flushMicrotasks();
      clock.runUntil(T0 + t);
    }
    p.stop();
    return times;
  }
  const live = (periodS: number) => (now: number) => snapshot(Math.floor(now / 5_000) * 5_000, { periodS });

  it('polls a fleet reporting every 20 s every 20 s: 180 requests an hour instead of the old 240', async () => {
    const times = await pollTimes(live(20), 600_000);
    expect(times.slice(0, 4)).toEqual([0, 20_000, 40_000, 60_000]);
    expect(times.length).toBe(30); // 10 minutes
  });
  it('follows a fleet that reports every 30 s', async () => {
    const times = await pollTimes(live(30), 120_000);
    expect(times).toEqual([0, 30_000, 60_000, 90_000]);
  });
  it('backs a stalled feed off to once a minute', async () => {
    const frozen = snapshot(T0 - 5_000);
    const times = await pollTimes(() => frozen, 300_000);
    // The first repeat shows at 20 s; then 15 s retries while the clock may only be late, then once a minute once it has stood still
    // 2 minutes since it was first seen.
    expect(times).toEqual([0, 20_000, 35_000, 50_000, 65_000, 80_000, 95_000, 110_000, 125_000, 185_000, 245_000]);
  });
  it('without a cadence (the stop-event feed) keeps its fixed period', async () => {
    const times = await pollTimes(live(30), 60_000, false);
    expect(times).toEqual([0, 20_000, 40_000]);
  });
});
