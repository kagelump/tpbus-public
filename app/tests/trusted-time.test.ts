import { describe, it, expect, vi } from 'vitest';
import {
  CLOCK_OK_INTERVAL_MS,
  createDeviceClockMonitor,
  fetchTrustedTime,
  resultClocks,
  SAMPLE_INTERVAL_MS,
  type TrustedTimeDeps,
} from '../src/data/trusted-time';
import { STALE_MS } from '../src/core/status';
import type { Arrival, ArrivalsResult } from '../src/core/types';

const T = Date.UTC(2026, 11, 10, 2, 0, 0); // trusted time
const MIN = 60_000;

/** A monitor whose device clock reads `offset` fast, over a trusted clock answering `answer` (a body, or a rejection). */
function setup(
  offset: number,
  answer: () => Promise<{ body: unknown; date: string | null }> = async () => ({ body: { now: T }, date: null }),
) {
  let mono = 0;
  const fetchTime = vi.fn(answer),
    onChange = vi.fn();
  const deps: TrustedTimeDeps = { fetchTime, now: () => T + offset, monotonic: () => mono, onChange };
  return { m: createDeviceClockMonitor(deps), fetchTime, onChange, advance: (ms: number) => (mono += ms) };
}
const flush = () => new Promise(r => setTimeout(r, 0));

describe('device clock monitor (#263)', () => {
  it('never asks the trusted clock while the data reads fresh, or without a clock', () => {
    const { m, fetchTime } = setup(0);
    m.observe([T - 20_000, null, undefined]);
    expect(fetchTime).not.toHaveBeenCalled();
    expect(m.estimate()).toBeNull();
  });

  it('asks when a feed clock reads ahead of the device (#264), and once the slow clock is measured, says so', async () => {
    const { m, fetchTime } = setup(-5 * MIN);
    m.observe([T - 10_000]); // a correct source clock, 4m50s ahead of a device 5 min slow
    expect(fetchTime).toHaveBeenCalledTimes(1);
    await flush();
    expect(m.estimate()!.offsetMs).toBeCloseTo(-5 * MIN, -2);
  });

  it('asks once when a feed reads stale, and measures a fast device clock', async () => {
    const { m, fetchTime, onChange } = setup(12 * MIN);
    m.observe([T - 20_000]); // 20 s old by trusted time, 12 min old on the device
    m.observe([T - 20_000]); // in flight: no second request
    await flush();
    expect(fetchTime).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);
    const e = m.estimate()!;
    expect(Math.abs(e.offsetMs - 12 * MIN)).toBeLessThanOrEqual(e.errorMs + 1);
  });

  it('asks at most once per interval while the clock reads fast and the data stays stale, on the monotonic clock', async () => {
    const { m, fetchTime, advance } = setup(12 * MIN);
    const stuck = T - 20_000;
    m.observe([stuck]);
    await flush();
    advance(SAMPLE_INTERVAL_MS - 1);
    m.observe([stuck]);
    expect(fetchTime).toHaveBeenCalledTimes(1);
    advance(1);
    m.observe([stuck]);
    await flush();
    expect(fetchTime).toHaveBeenCalledTimes(2);
  });

  it('a failed request (proxy not deployed, offline) leaves no estimate and waits the interval before trying again', async () => {
    const { m, fetchTime, onChange, advance } = setup(12 * MIN, () => Promise.reject(new Error('HTTP 404')));
    m.observe([T - 20_000]);
    await flush();
    expect(m.estimate()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    m.observe([T - 20_000]);
    expect(fetchTime).toHaveBeenCalledTimes(1);
    advance(SAMPLE_INTERVAL_MS);
    m.observe([T - 20_000]);
    expect(fetchTime).toHaveBeenCalledTimes(2);
  });

  it('falls back to the Date header when the body has no time', async () => {
    const { m } = setup(12 * MIN, async () => ({ body: null, date: new Date(T).toUTCString() }));
    m.observe([T - 20_000]);
    await flush();
    expect(m.estimate()!.errorMs).toBeGreaterThanOrEqual(500);
  });
  it('once the clock is shown right (a real outage), waits the longer interval, past the sample’s 15 min', async () => {
    let mono = 0,
      wall = T;
    const fetchTime = vi.fn(async () => ({ body: { now: wall }, date: null }));
    const m = createDeviceClockMonitor({ fetchTime, now: () => wall, monotonic: () => mono, onChange: () => {} });
    const tick = (ms: number) => ((mono += ms), (wall += ms));
    const stuck = T - STALE_MS - MIN;
    m.observe([stuck]);
    await flush();
    for (const ms of [SAMPLE_INTERVAL_MS, 6 * MIN, CLOCK_OK_INTERVAL_MS - SAMPLE_INTERVAL_MS - 6 * MIN - 1]) {
      tick(ms);
      m.observe([stuck]);
      expect(fetchTime).toHaveBeenCalledTimes(1); // at 10, 16 and just under 30 min: the estimate has expired, the wait has not
    }
    tick(1);
    m.observe([stuck]);
    expect(fetchTime).toHaveBeenCalledTimes(2);
  });

  it('a sample taken before the person set the clock back no longer counts', async () => {
    let offset = 12 * MIN;
    const fetchTime = vi.fn(async () => ({ body: { now: T }, date: null }));
    const m = createDeviceClockMonitor({ fetchTime, now: () => T + offset, monotonic: () => 0, onChange: () => {} });
    m.observe([T - 20_000]);
    await flush();
    expect(m.estimate()).not.toBeNull();
    offset = 0; // fixed: the sample's device times are now in the future
    expect(m.estimate()).toBeNull();
  });
});

describe('fetchTrustedTime', () => {
  it('rejects a non-OK answer and reads a non-JSON body as null with its Date header', async () => {
    const real = globalThis.fetch;
    try {
      globalThis.fetch = vi.fn(async () => new Response('nope', { status: 404 })) as typeof fetch;
      await expect(fetchTrustedTime('/ntpc/time')(new AbortController().signal)).rejects.toThrow('HTTP 404');
      globalThis.fetch = vi.fn(async () => new Response('<html>', { headers: { date: 'Thu, 10 Dec 2026 02:00:00 GMT' } })) as typeof fetch;
      expect(await fetchTrustedTime('/ntpc/time')(new AbortController().signal)).toEqual({
        body: null,
        date: 'Thu, 10 Dec 2026 02:00:00 GMT',
      });
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe('resultClocks', () => {
  const row = (o: Partial<Arrival>) => ({ ...o }) as Arrival;
  it('yields the answer clock and each live row clock, never a timetable row', () => {
    const r: Pick<ArrivalsResult, 'sourceUpdatedAt' | 'arrivals'> = {
      sourceUpdatedAt: 1,
      arrivals: [row({ sourceUpdatedAt: 2, tier: 'mid' }), row({ sourceUpdatedAt: 3, tier: 'scheduled' }), row({})],
    };
    expect([...resultClocks(r)]).toEqual([1, 2]);
    expect([...resultClocks(null)]).toEqual([]);
  });
});
