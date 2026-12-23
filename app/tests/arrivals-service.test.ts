// services/arrivals (step 4.5): watches over the real data/poller loop on a VirtualClock, with a fake worker client. The loop's own
// mechanics are poller.test's; this pins what the service adds: the purpose's cadence floor, the per-city FeedClocks, the view store,
// and that requests reach the client at call time.
import { describe, expect, it, vi } from 'vitest';
import { ArrivalsService, type ArrivalsDeps, type ArrivalsView } from '../src/services/arrivals';
import { MIN_DELAY_MS, Poller, PRESS_MS } from '../src/data/poller';
import type { Arrival, ArrivalScope, ArrivalsResult, Id } from '../src/core/types';
import { FakePresence, MemoryLog, VirtualClock, flushMicrotasks } from '../src/sim';

const arrival = (routeId: string): Arrival => ({
  key: `p|${routeId}|s`,
  routeId,
  stopId: 's',
  routeName: routeId,
  destination: '',
  nextStop: null,
  locationId: 'L',
  direction: 0,
  status: 'eta',
  etaSeconds: 120,
});

function setup(answer: (ids: Id[], scope?: ArrivalScope) => Promise<ArrivalsResult>) {
  const clock = new VirtualClock(),
    presence = new FakePresence(),
    log = new MemoryLog();
  const calls: { ids: Id[]; scope?: ArrivalScope }[] = [];
  const restored: number[] = [];
  const prefetched: Id[][] = [];
  const deps: ArrivalsDeps = {
    fetch: (ids, scope) => {
      calls.push({ ids, scope });
      return answer(ids, scope);
    },
    prefetch: ids => prefetched.push(ids),
    connectionRestored: () => restored.push(clock.now()),
    loop: (fetch, onResult, onError, onState, minimumDelayMs, city) =>
      new Poller(fetch, onResult, onError, onState, minimumDelayMs, { clock, scheduler: clock, presence }, city),
    routeFloorMs: MIN_DELAY_MS,
    log,
  };
  return { clock, presence, log, calls, restored, prefetched, service: new ArrivalsService(deps) };
}

describe('ArrivalsService', () => {
  it('hands a stop watch the last whole answer that covers its locations, before its first request', async () => {
    const t = new VirtualClock().now();
    const answer = (extra: Partial<ArrivalsResult> = {}): ArrivalsResult => ({
      provider: 'p',
      simulated: false,
      arrivals: [],
      sourceUpdatedAt: t,
      fetchedAt: t,
      ...extra,
    });
    let next = answer();
    const s = setup(async () => next);
    const order: string[] = [];
    const seeds: ArrivalsResult[] = [];
    const open = (purpose: 'stop' | 'home', ...locationIds: string[]) =>
      s.service.watch(
        { purpose, locationIds },
        { onSeed: r => void (order.push('seed'), seeds.push(r)), onState: x => order.push(x.phase) },
      );
    open('stop', 'L').start(); // nothing asked for yet
    expect(seeds).toEqual([]);
    const home = answer();
    next = home;
    await s.service.fetch(['L', 'M']);
    next = answer({ failedSources: ['ntpc'] }); // a partial answer is not kept
    await s.service.fetch(['L', 'M', 'N']);
    await s.service.fetch(['L'], { routeId: 'tpe:1', direction: 0 }); // nor one route's rows
    order.length = 0;
    open('stop', 'N').start();
    open('home', 'L').start();
    expect(seeds).toEqual([]);
    order.length = 0;
    open('stop', 'M').start();
    expect(seeds).toEqual([home]);
    expect(order[0]).toBe('seed');
  });

  it('publishes each result with its per-city feed clocks and hands the same to onResult', async () => {
    const t = new VirtualClock().now();
    const r: ArrivalsResult = {
      provider: 'p',
      simulated: false,
      arrivals: [arrival('tpe:1'), arrival('ntpc:2')],
      sourceUpdatedAt: t - 5_000,
      ntpcSourceUpdatedAt: t + 60_000,
      fetchedAt: t,
    };
    const s = setup(async () => r);
    const seen: unknown[] = [];
    const states: string[] = [];
    const w = s.service.watch(
      { purpose: 'stop', locationIds: ['L'] },
      { onResult: (res, meta) => seen.push([res, meta]), onState: st => states.push(st.phase) },
    );
    const views: ArrivalsView[] = [];
    w.state.subscribe(v => views.push(v));
    expect(w.state.get().phase).toBe('idle');
    w.start();
    await flushMicrotasks();
    const clocks = [
      { city: 'tpe', sourceUpdatedAt: t - 5_000, receivedAt: t, verdict: 'ok' },
      { city: 'ntpc', sourceUpdatedAt: t + 60_000, receivedAt: t, verdict: 'ahead' },
    ];
    expect(states).toEqual(['loading', 'result']);
    expect(views.map(v => v.phase)).toEqual(['loading', 'result']);
    expect(w.state.get()).toMatchObject({ phase: 'result', result: r, clocks, unchanged: false, error: null, retryAt: null });
    expect(seen).toEqual([[r, { unchanged: false, clocks }]]);
    expect(s.calls).toEqual([{ ids: ['L'], scope: undefined }]);
    expect(s.log.lines.map(l => l.label)).toEqual(['arrivals round trip (stop)']);
    w.stop();
    expect(w.state.get().phase).toBe('idle');
    expect(s.presence.listeners()).toBe(0);
  });

  it("still calls the screen's onState when a view subscriber throws, and gives onResult this result's clocks", async () => {
    const t = new VirtualClock().now();
    const r: ArrivalsResult = { provider: 'p', simulated: false, arrivals: [], sourceUpdatedAt: t, fetchedAt: t };
    const s = setup(async () => r);
    const states: string[] = [];
    const clocks: unknown[] = [];
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const w = s.service.watch(
      { purpose: 'stop', locationIds: ['L'] },
      { onState: st => states.push(st.phase), onResult: (_r, meta) => clocks.push(meta.clocks) },
    );
    const unsubscribe = w.state.subscribe(() => {
      throw new Error('subscriber');
    });
    w.start();
    await flushMicrotasks();
    expect(states).toEqual(['loading', 'result']);
    expect(clocks).toEqual([[{ city: 'tpe', sourceUpdatedAt: t, receivedAt: t, verdict: 'ok' }]]);
    expect(clocks[0]).toBe(w.state.get().clocks);
    errors.mockRestore();
    unsubscribe();
    w.stop();
  });

  it('keeps the last result through a failure and exposes the backoff deadline', async () => {
    let fail = false;
    const t0 = new VirtualClock().now();
    const ok: ArrivalsResult = { provider: 'p', simulated: false, arrivals: [], sourceUpdatedAt: t0, fetchedAt: t0 };
    const s = setup(async () => {
      if (fail) throw new Error('offline');
      return ok;
    });
    const errors: number[] = [];
    const w = s.service.watch({ purpose: 'home', locationIds: ['L'] }, { onError: (_e, meta) => errors.push(meta.retryAt) });
    w.start();
    await flushMicrotasks();
    fail = true;
    expect(w.refresh()).toBe('started');
    await flushMicrotasks();
    expect(errors).toHaveLength(1);
    expect(w.retryAt).toBe(errors[0]);
    expect(w.state.get()).toMatchObject({ phase: 'error', result: ok, retryAt: errors[0], manual: true });
    expect(w.refresh()).toBe('backoff'); // pressed again at once
    expect(s.restored).toHaveLength(1);
    s.clock.advance(PRESS_MS);
    fail = false;
    expect(w.refresh()).toBe('started'); // well inside the 20 s wait: the feeds' own waits are cleared first
    expect(s.restored).toHaveLength(2);
    await flushMicrotasks();
    expect(w.state.get()).toMatchObject({ phase: 'result', retryAt: null });
    w.stop();
  });

  it('keeps the cadence floor for a route watch only', async () => {
    // An unchanged source clock is asked again after 15 s (no jitter here); a route watch waits at least MIN_DELAY_MS (20 s).
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    const t0 = new VirtualClock().now();
    const s = setup(async () => ({
      provider: 'p',
      simulated: false,
      arrivals: [],
      sourceUpdatedAt: t0 - 60_000,
      fetchedAt: s.clock.now(),
    }));
    const route = s.service.watch({ purpose: 'route', fetch: () => s.service.fetch(['R'], { routeId: 'tpe:1', direction: 0 }) });
    const stop = s.service.watch({ purpose: 'stop', locationIds: ['S'] });
    route.start();
    stop.start();
    const count = () => s.calls.map(c => c.ids[0]).join('');
    await flushMicrotasks();
    expect(count()).toBe('RS');
    await s.clock.advanceAsync(29_999);
    expect(count()).toBe('RS');
    await s.clock.advanceAsync(1); // both: on the 30 s poll target after a first result whose clock is a minute old
    expect(count()).toBe('RSRS');
    await s.clock.advanceAsync(15_000); // unchanged: the stop asks again after 15 s, the route not before 20 s
    expect(count()).toBe('RSRSS');
    await s.clock.advanceAsync(5_000);
    expect(count()).toBe('RSRSSR');
    route.stop();
    stop.stop();
    random.mockRestore();
  });

  it("dates an empty result of a composite watch by its scope's city", async () => {
    const t = new VirtualClock().now();
    // A scoped New Taipei result carries New Taipei's clock in both fields.
    const s = setup(async () => ({
      provider: 'p',
      simulated: false,
      arrivals: [],
      sourceUpdatedAt: t,
      ntpcSourceUpdatedAt: t,
      fetchedAt: t,
    }));
    const scope: ArrivalScope = { routeId: 'ntpc:1', direction: 0 };
    const w = s.service.watch({ purpose: 'route', fetch: () => s.service.fetch(['R'], scope), scope });
    w.start();
    await flushMicrotasks();
    expect(w.state.get().clocks).toEqual([{ city: 'ntpc', sourceUpdatedAt: t, receivedAt: t, verdict: 'ok' }]);
    w.stop();
  });

  it("dates an empty result of a stop watch by its one city's own clock", async () => {
    const t = new VirtualClock().now();
    const s = setup(async () => ({
      provider: 'p',
      simulated: false,
      arrivals: [],
      sourceUpdatedAt: t - 5_000, // an unscoped request's clock is Taipei's
      ntpcSourceUpdatedAt: t - 40_000,
      fetchedAt: t,
    }));
    const w = s.service.watch({ purpose: 'stop', locationIds: ['S'], city: 'ntpc' });
    w.start();
    await flushMicrotasks();
    expect(w.state.get().clocks).toEqual([{ city: 'ntpc', sourceUpdatedAt: t - 40_000, receivedAt: t, verdict: 'ok' }]);
    w.stop();
  });

  it("polls an empty stop result on its one city's clock: Taipei's moving is no change, and sets no cadence", async () => {
    const t0 = new VirtualClock().now();
    const s = setup(async () => ({
      provider: 'p',
      simulated: false,
      arrivals: [],
      sourceUpdatedAt: s.clock.now() - 5_000, // an unscoped request's clock is Taipei's, and it moves every poll
      ntpcSourceUpdatedAt: t0 - 40_000, // New Taipei's stands still
      fetchedAt: s.clock.now(),
    }));
    const seen: boolean[] = [];
    const w = s.service.watch({ purpose: 'stop', locationIds: ['S'], city: 'ntpc' }, { onResult: (_r, m) => seen.push(m.unchanged) });
    w.start();
    await flushMicrotasks();
    // The result is dated by New Taipei's clock: the next poll (on the 30 s target, no period learned yet) finds it unchanged even
    // though Taipei's moved.
    await s.clock.advance(35_000); // the 30 s target plus at most 5 s of jitter
    await flushMicrotasks();
    expect(s.calls).toHaveLength(2);
    expect(seen).toEqual([false, true]);
    w.stop();
  });

  it("an empty stop result whose one city gave no clock polls as unknown, not on the other city's clock", async () => {
    const s = setup(async () => ({
      provider: 'p',
      simulated: false,
      arrivals: [],
      sourceUpdatedAt: s.clock.now(),
      fetchedAt: s.clock.now(),
    }));
    const seen: boolean[] = [];
    const w = s.service.watch({ purpose: 'stop', locationIds: ['S'], city: 'ntpc' }, { onResult: (_r, m) => seen.push(m.unchanged) });
    w.start();
    await flushMicrotasks();
    await s.clock.advance(30_000); // no known clock: the 30 s poll target
    await flushMicrotasks();
    expect(s.calls).toHaveLength(2);
    expect(seen).toEqual([false, false]); // an unknown clock is never "unchanged"
    w.stop();
  });

  it('passes one-off requests, prefetch and the connection restore through to the client', async () => {
    const s = setup(async () => ({ provider: 'p', simulated: false, arrivals: [], sourceUpdatedAt: null, fetchedAt: 0 }));
    await s.service.fetch(['A', 'B'], { routeId: 'tpe:1', direction: 1 });
    s.service.prefetch(['C']);
    s.service.connectionRestored();
    expect(s.calls).toEqual([{ ids: ['A', 'B'], scope: { routeId: 'tpe:1', direction: 1 } }]);
    expect(s.prefetched).toEqual([['C']]);
    expect(s.restored).toHaveLength(1);
  });
});
