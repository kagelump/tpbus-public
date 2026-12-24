// services/intercity: the intercity rows added to an arrivals answer, one Keelung eBus download per route direction in view,
// reused for a while, backed off after a failure, and never asked when the stop has no intercity route or the switch forces the timetable.
// An answer never waits for a download: the first one stands in with the timetable, marked as loading.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { withIntercity, type IntercityBundle } from '../src/core/intercity';
import { intercityArrivals, KL_ETA_LEAD_S, type IntercityMode } from '../src/core/intercity-arrivals';
import {
  loadLiveFeedParser,
  FAIL_BACKOFF_MS,
  FAIL_BACKOFF_MAX_MS,
  FEED_DOWN_AFTER,
  IntercityService,
  REUSE_MS,
  ROWS_WAIT_MS,
  type KlTransport,
} from '../src/services/intercity';
import type { ArrivalsResult, StaticIndex } from '../src/core/types';

// The answers' parsers are a chunk of their own (core/live-feed-parse): in, so an answer is read as it lands.
beforeAll(async () => void (await loadLiveFeedParser()));

const T0 = Date.UTC(2026, 11, 10, 0, 0); // 08:00 Taipei, a Thursday

const index = (): StaticIndex => {
  const base: StaticIndex = {
    version: 1,
    sources: ['tpe'],
    builtAt: 1,
    sourceUpdatedAt: 'x',
    locations: {
      'tpe:L1': { id: 'tpe:L1', name: '市府', address: '', lat: 25.04, lon: 121.56, bearing: '' },
      'tpe:L9': { id: 'tpe:L9', name: '別處', address: '', lat: 25.0, lon: 121.5, bearing: '' },
    },
    routes: {},
    visitsByLocation: {},
    stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
    sequences: {},
  };
  const b: IntercityBundle = {
    format: 'intercity/1',
    builtAt: '',
    timetableUpdatedAt: null,
    locations: {},
    routes: { 'kl:R1': { id: 'kl:R1', name: '1813', departure: '基隆', destination: '台北', operator: '' } },
    sequences: { 'kl:R1:0': [{ routeId: 'kl:R1', stopId: 'kl:S1', direction: 0, seq: 0, locationId: 'tpe:L1', name: '市府' }] },
    live: { 'kl:R1:0': [{ path: 100, subRoute: '', seq: [0] }] },
    timetable: { 'kl:R1:0': { trips: [{ days: 0b0111110, at: [510], sub: '' }], headways: [], noService: [] } },
  };
  return withIntercity(base, b);
};

const empty = (): ArrivalsResult => ({ provider: 'tpe', simulated: false, arrivals: [], sourceUpdatedAt: null, fetchedAt: T0 });
/** Let the started downloads land. */
const settle = () => new Promise(r => setTimeout(r, 0));

function setup(o: { fail?: boolean; mode?: IntercityMode; transport?: 'none'; down?: (feed: string) => void } = {}) {
  let now = T0;
  const calls: number[] = [];
  const transport: KlTransport = {
    fetchPath: async path => {
      calls.push(path);
      if (o.fail) throw new Error('offline');
      return { body: { time: now - 5000, data: [{ seq: 0, id: 'x', infoId: 240, stopInfo: '4分鐘', carNo: '' }] }, receivedAt: now };
    },
  };
  const svc = new IntercityService({
    transport: o.transport === 'none' ? null : transport,
    clock: { now: () => now },
    mode: () => o.mode ?? 'auto',
  });
  svc.onFeedDown = feed => o.down?.(feed);
  return { svc, calls, advance: (ms: number) => (now += ms), idx: index() };
}

describe('IntercityService', () => {
  it('answers at once with the timetable marked as loading, then the live row; reuses a direction for a while', async () => {
    const { svc, calls, advance, idx } = setup();
    const first = await svc.augment(empty(), idx, ['tpe:L1']);
    expect(first.arrivals).toMatchObject([{ routeId: 'kl:R1', tier: 'scheduled', fallback: 'loading', scheduledAt: T0 + 30 * 60_000 }]);
    expect(first.intercityPending).toBe(true);
    await settle();
    const r = await svc.augment(empty(), idx, ['tpe:L1']);
    expect(r.arrivals).toMatchObject([{ routeId: 'kl:R1', etaSeconds: 240 - KL_ETA_LEAD_S, tier: 'mid' }]); // Keelung eBus runs long
    expect(r.intercityPending).toBeUndefined();
    expect(calls).toEqual([100]);
    advance(REUSE_MS - 1000);
    await svc.augment(empty(), idx, ['tpe:L1']);
    expect(calls).toEqual([100]);
    advance(2000);
    await svc.augment(empty(), idx, ['tpe:L1']);
    expect(calls).toEqual([100, 100]);
  });

  it('a failed direction shows the timetable with the reason, and waits before asking again', async () => {
    const { svc, calls, advance, idx } = setup({ fail: true });
    await svc.augment(empty(), idx, ['tpe:L1']);
    await settle();
    const r = await svc.augment(empty(), idx, ['tpe:L1']);
    expect(r.arrivals).toMatchObject([{ tier: 'scheduled', fallback: 'failed', scheduledAt: T0 + 30 * 60_000 }]);
    expect(r.intercityPending).toBeUndefined();
    advance(FAIL_BACKOFF_MS - 1000);
    await svc.augment(empty(), idx, ['tpe:L1']);
    expect(calls).toHaveLength(1);
    advance(2000);
    await svc.augment(empty(), idx, ['tpe:L1']);
    expect(calls).toHaveLength(2);
  });

  it('Retry asks a failed direction at the next answer instead of waiting out its backoff, which goes on growing', async () => {
    const { svc, calls, advance, idx } = setup({ fail: true });
    const ask = async () => {
      await svc.augment(empty(), idx, ['tpe:L1']);
      await settle();
    };
    await ask();
    await ask();
    expect(calls).toHaveLength(1);
    svc.retry();
    const asking = await svc.augment(empty(), idx, ['tpe:L1']);
    expect(asking).toMatchObject({ intercityPending: true, arrivals: [{ fallback: 'loading' }] }); // the poller comes back in 2 s
    await settle();
    expect(calls).toHaveLength(2);
    advance(2 * FAIL_BACKOFF_MS - 1000);
    await ask();
    expect(calls).toHaveLength(2);
  });

  it('reports the feed down once, on the third failure in a row', async () => {
    const down: string[] = [];
    const { svc, calls, advance, idx } = setup({ fail: true, down: f => void down.push(f) });
    for (let i = 0; i < FEED_DOWN_AFTER + 2; i++) {
      await svc.augment(empty(), idx, ['tpe:L1']);
      await settle();
      advance(FAIL_BACKOFF_MAX_MS + 1000);
    }
    expect(calls.length).toBe(FEED_DOWN_AFTER + 2);
    expect(down).toEqual(['kl']);
  });

  it('leaves a stop with no intercity route alone, and asks nothing when forced to the timetable or unable to reach the feed', async () => {
    const plain = setup();
    const r0 = empty();
    expect(await plain.svc.augment(r0, plain.idx, ['tpe:L9'])).toBe(r0);
    expect(await plain.svc.augment(r0, null, ['tpe:L1'])).toBe(r0);
    expect(plain.calls).toEqual([]);
    const sched = setup({ mode: 'schedule' });
    expect((await sched.svc.augment(empty(), sched.idx, ['tpe:L1'])).arrivals).toMatchObject([{ tier: 'scheduled', fallback: 'none' }]);
    expect(sched.calls).toEqual([]);
    const web = setup({ transport: 'none' });
    expect((await web.svc.augment(empty(), web.idx, ['tpe:L1'])).arrivals).toMatchObject([{ fallback: 'unavailable' }]);
  });

  it('never holds the city rows for a hanging feed: it answers from what it has, still loading, and asks once', async () => {
    let calls = 0;
    const svc = new IntercityService({
      transport: { fetchPath: () => (calls++, new Promise(() => {})) },
      clock: { now: () => T0 },
      mode: () => 'auto',
    });
    const idx = index();
    expect((await svc.augment(empty(), idx, ['tpe:L1'])).arrivals).toMatchObject([{ tier: 'scheduled', fallback: 'loading' }]);
    await settle();
    const again = await svc.augment(empty(), idx, ['tpe:L1']);
    expect(again.arrivals).toMatchObject([{ fallback: 'loading' }]);
    expect(again.intercityPending).toBe(true);
    expect(calls).toBe(1); // the hanging download is shared, not repeated
  });

  it('gives the city rows without the rest when the code for it is slow, says more is coming, and adds it once it is there', async () => {
    vi.useFakeTimers();
    try {
      let arrive!: () => void;
      const rows = () => new Promise<{ intercityArrivals: typeof intercityArrivals }>(r => (arrive = () => r({ intercityArrivals })));
      const svc = new IntercityService({ transport: null, clock: { now: () => T0 }, mode: () => 'auto', rows });
      const first = svc.augment(empty(), index(), ['tpe:L1']);
      await vi.advanceTimersByTimeAsync(ROWS_WAIT_MS);
      expect(await first).toEqual({ ...empty(), intercityPending: true });
      arrive();
      expect((await svc.augment(empty(), index(), ['tpe:L1'])).arrivals).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it('asks for that code again after it could not be loaded', async () => {
    let tries = 0;
    const rows = async () => {
      if (!tries++) throw new Error('offline');
      return { intercityArrivals };
    };
    const svc = new IntercityService({ transport: null, clock: { now: () => T0 }, mode: () => 'auto', rows });
    await expect(svc.augment(empty(), index(), ['tpe:L1'])).rejects.toThrow('offline');
    expect((await svc.augment(empty(), index(), ['tpe:L1'])).arrivals).toHaveLength(1);
  });
  it('a route view asks only its own direction', async () => {
    const { svc, calls, idx } = setup();
    const r = await svc.augment(empty(), idx, ['tpe:L1'], { routeId: 'kl:R1', direction: 0 });
    expect(r.arrivals).toHaveLength(1);
    expect(calls).toEqual([100]);
    const city = setup();
    await city.svc.augment(empty(), city.idx, ['tpe:L1'], { routeId: 'tpe:R5', direction: 0 });
    expect(city.calls).toEqual([]);
  });
});
