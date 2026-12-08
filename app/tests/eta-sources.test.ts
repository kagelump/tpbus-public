import { afterEach, describe, expect, it, vi } from 'vitest';
import { EtaGate, BackoffError } from '../src/data/eta-gate';
import { combineEta, failedSources, isPending, NEW_TAIPEI_GRACE_MS } from '../src/data/eta-sources';
import { TaipeiProvider } from '../src/data/providers';
import { createTransitFeeds, type SourceFeeds } from '../src/data/transit-feeds';
import { VirtualClock, flushMicrotasks } from '../src/sim';

const ok = <T>(v: T) => new EtaGate<T>(async () => v);
const bad = (hint?: number) =>
  new EtaGate<never>(async () => {
    throw Object.assign(new Error('down'), hint ? { retryAfterMs: hint } : {});
  });

describe('combineEta', () => {
  it("a Taipei-only place (no New Taipei gate) fails the poll when Taipei fails, with the gate's backoff error and hint", async () => {
    const e = await combineEta(bad(30_000), null).catch(x => x);
    expect(e).toBeInstanceOf(BackoffError);
    expect(e.retryAfterMs).toBeGreaterThanOrEqual(30_000 - 50);
  });
  it('a Taipei-only place succeeds with the Taipei feed and marks New Taipei skipped, not fetched', async () => {
    const r = await combineEta(ok({ t: 1 }), null);
    expect(r.feed).toEqual({ tpe: { t: 1 }, ntpc: null });
    expect(r.states).toEqual({ tpe: 'fetched', ntpc: 'skipped' });
  });
  it('propagates the retry deadline when only New Taipei applies and fails', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const ntpc = bad(30_000);
    await expect(combineEta(null, ntpc)).rejects.toMatchObject({ name: 'BackoffError', retryAt: 31_000 });
    await expect(combineEta(null, ntpc)).rejects.toBeInstanceOf(BackoffError);
    expect(ntpc.started).toBe(1);
  });
  it('with both sources applicable, one failing leaves the other serving', async () => {
    const a = await combineEta(bad(), ok({ n: 1 }));
    expect(a.feed).toEqual({ tpe: null, ntpc: { n: 1 } });
    expect(a.states).toEqual({ tpe: 'failed', ntpc: 'fetched' });
    const b = await combineEta(ok({ t: 1 }), bad());
    expect(b.feed).toEqual({ tpe: { t: 1 }, ntpc: null });
    expect(b.states.ntpc).toBe('failed');
  });
  afterEach(() => vi.useRealTimers());

  it('returns Taipei while a slow New Taipei download continues and serves it to a later stop', async () => {
    vi.useFakeTimers();
    const tpe = ok('Taipei');
    let resolveNewTaipei!: (value: string) => void;
    const ntpc = new EtaGate(
      () =>
        new Promise<string>(resolve => {
          resolveNewTaipei = resolve;
        }),
    );
    const poll = combineEta(tpe, ntpc);
    await vi.advanceTimersByTimeAsync(750);
    const half = await poll;
    expect(half).toMatchObject({ feed: { tpe: 'Taipei', ntpc: null }, states: { ntpc: 'pending' } });
    expect(isPending(half)).toBe(true); // the caller is told to ask again shortly
    resolveNewTaipei('New Taipei');
    const full = await combineEta(tpe, ntpc);
    expect(full).toMatchObject({ feed: { tpe: 'Taipei', ntpc: 'New Taipei' } });
    expect(isPending(full)).toBe(false);
    expect(isPending({})).toBe(false); // a plain gate result (the fixture provider) has no states
    expect(await combineEta(null, ntpc)).toMatchObject({ feed: { tpe: null, ntpc: 'New Taipei' } });
    expect(ntpc.started).toBe(1);
    expect(tpe.started).toBe(1); // asking again reused the Taipei download
  });

  it('keeps the old snapshot download clock when a mixed view gets the last available New Taipei snapshot', async () => {
    vi.useFakeTimers();
    let now = 1000,
      calls = 0;
    const tpe = ok('Taipei');
    const ntpc = new EtaGate(() => (++calls === 1 ? Promise.resolve('old') : new Promise<string>(() => {})), { now: () => now });
    await ntpc.get();
    now += 15_000;
    const poll = combineEta(tpe, ntpc);
    await vi.advanceTimersByTimeAsync(750);
    expect(await poll).toMatchObject({ feed: { tpe: 'Taipei', ntpc: 'old' }, fetchedAt: 1000, states: { ntpc: 'pending' } });
  });

  it('both applicable and both failing fails the poll', async () => {
    await expect(combineEta(bad(), bad())).rejects.toBeInstanceOf(BackoffError);
  });
  it('fetchedAt is the older download and a result is "reused" only when every used source was', async () => {
    let now = 1000;
    const t = new EtaGate(async () => 'T', { now: () => now }),
      n = new EtaGate(async () => 'N', { now: () => now });
    await t.get();
    now = 5000;
    const r = await combineEta(t, n); // Taipei reused from t=1000, New Taipei fetched at 5000
    expect(r.fetchedAt).toBe(1000);
    expect(r.fromReuse).toBe(false);
    expect(r.states).toEqual({ tpe: 'reuse', ntpc: 'fetched' });
    now = 5100;
    const again = await combineEta(t, n);
    expect(again.fromReuse).toBe(true);
  });

  describe('one city failing at a stop served by both (#35 D2)', () => {
    /** A gate whose next download fails when `down` is set. */
    const flaky = <T>(value: () => T, now: () => number) => {
      const state = { down: false };
      const gate = new EtaGate<T>(
        async () => {
          if (state.down) throw new Error('HTTP 503');
          return value();
        },
        { now },
      );
      return { gate, state };
    };
    it('falls back to the failed city last good download, with its own receipt time, and lists the city as failed', async () => {
      let now = 1_000;
      const t = flaky(
          () => ({ clock: now }),
          () => now,
        ),
        n = flaky(
          () => 'N',
          () => now,
        );
      const first = await combineEta(t.gate, n.gate);
      expect(first.failed).toEqual([]);
      expect(failedSources(first)).toBeUndefined();
      now = 61_000;
      t.state.down = true;
      const partial = await combineEta(t.gate, n.gate);
      expect(partial.states).toEqual({ tpe: 'failed', ntpc: 'fetched' });
      expect(partial.failed).toEqual(['tpe']);
      expect(failedSources(partial)).toEqual(['tpe']);
      expect(partial.feed).toEqual({ tpe: { clock: 1_000 }, ntpc: 'N' }); // the old feed, never a new clock
      expect(partial.fetchedAt).toBe(1_000); // the older receipt time: the result never looks newly fetched
      expect(partial.fromReuse).toBe(false);
    });
    it('without an earlier download the failed city has no feed, and is still listed', async () => {
      const r = await combineEta(ok('T'), bad());
      expect(r.feed).toEqual({ tpe: 'T', ntpc: null });
      expect(r.failed).toEqual(['ntpc']);
    });
    it('a failed city costs no extra downloads while its backoff runs', async () => {
      let now = 0;
      const t = flaky(
          () => 'T',
          () => now,
        ),
        n = flaky(
          () => 'N',
          () => now,
        );
      await combineEta(t.gate, n.gate);
      n.state.down = true;
      now = 13_000; // past the reuse window
      await combineEta(t.gate, n.gate);
      expect(n.gate.started).toBe(2);
      for (const at of [14_000, 20_000, 25_000, 30_000]) {
        now = at; // inside New Taipei's 20 s backoff
        const r = await combineEta(t.gate, n.gate);
        expect(r.failed).toEqual(['ntpc']);
        expect(r.feed.ntpc).toBe('N');
      }
      expect(n.gate.started).toBe(2);
    });
  });
});

describe('combineEta on an injected clock (a VirtualClock, no faked Date or timers)', () => {
  const start = Date.UTC(2026, 0, 5, 1, 0, 0);
  const hanging = <T>() => new Promise<T>(() => {});
  it("New Taipei's grace wait runs on the given timer: pending only when that clock reaches it", async () => {
    const clock = new VirtualClock(start),
      opts = { now: () => clock.now(), after: (ms: number, fn: () => void) => clock.after(ms, fn) };
    let done: unknown = null;
    void combineEta(new EtaGate(async () => 'Taipei', opts), new EtaGate(hanging<string>, opts), opts).then(r => (done = r));
    await flushMicrotasks();
    clock.advance(NEW_TAIPEI_GRACE_MS - 1);
    await flushMicrotasks();
    expect(done).toBeNull();
    clock.advance(1);
    await flushMicrotasks();
    expect(done).toMatchObject({ feed: { tpe: 'Taipei', ntpc: null }, states: { ntpc: 'pending' }, fetchedAt: start });
    expect(clock.pending()).toBe(0); // the timer is the clock's, and nothing is left waiting on it
  });
  it("TaipeiProvider waits for New Taipei on the clock it is given (DataCore's)", async () => {
    const clock = new VirtualClock(start),
      feed = (id: 'tpe' | 'ntpc', eta: () => Promise<unknown>): SourceFeeds => ({
        id,
        static: { fetch: hanging },
        eta: { fetch: async () => ({ source: id, body: await eta(), receivedAt: clock.now() }) },
      });
    const tpeEta = {
      EssentialInfo: { UpdateTime: '2026/01/05 08:59:55' },
      BusInfo: [{ RouteID: 1, StopID: 1, EstimateTime: '60', GoBack: '0' }],
    };
    const p = new TaipeiProvider(createTransitFeeds([feed('tpe', async () => tpeEta), feed('ntpc', hanging)], { simulated: false }), {
      now: () => clock.now(),
      after: (ms, fn) => clock.after(ms, fn),
    });
    let got: unknown = null;
    void p.fetchFeed().then(f => (got = f));
    await flushMicrotasks();
    expect(got).toBeNull();
    clock.advance(NEW_TAIPEI_GRACE_MS);
    await flushMicrotasks();
    expect(got).toMatchObject({ tpe: { BusInfo: tpeEta.BusInfo }, ntpc: null });
  });
});
