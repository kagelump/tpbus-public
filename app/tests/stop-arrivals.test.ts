// features/stop/arrivals (step 4.8): the open stop's arrivals session through its Deps, with a scripted watch; and features/stop/model's
// side rule and src/app/connectivity. The same session over the real data core is tests/kernel-*.test.ts.
import { describe, expect, it } from 'vitest';
import { StopArrivalsController, type StopArrivalsDeps, type StopArrivalRefresh } from '../src/features/stop/arrivals';
import { busiestLocation, stopFrameSide } from '../src/features/stop/model';
import { connectionChanged } from '../src/app/connectivity';
import type { ArrivalsResult, Place } from '../src/core/types';
import { VirtualClock } from '../src/sim';

type Handlers = Parameters<StopArrivalsDeps['watch']>[1];
const place = (id: string, ...locs: string[]): Place =>
  ({ id, name: id, lat: 25, lon: 121.5, locations: locs.map(l => ({ id: l, lat: 25, lon: 121.5 })) }) as unknown as Place;
const index = {
  visitsByLocation: { a1: [{ routeId: 'tpe:1' }], a2: [{ routeId: 'tpe:1' }, { routeId: 'tpe:2' }], b1: [], n1: [{ routeId: 'ntpc:3' }] },
} as never;
const result = (o: Partial<ArrivalsResult> = {}): ArrivalsResult =>
  ({ arrivals: [], sourceUpdatedAt: 1, fetchedAt: 1, provider: 'fixture', simulated: true, fromReuse: false, ...o }) as ArrivalsResult;

function setup() {
  const clock = new VirtualClock();
  let mounted: string | null = null;
  const watches: { request: unknown; h: Handlers; log: string[]; refresh: StopArrivalRefresh; retryAt: number | null }[] = [];
  const renders: string[] = [];
  const c = new StopArrivalsController({
    index: () => index,
    placeId: () => mounted,
    watch: (request, h) => {
      const w = { request, h, log: [] as string[], refresh: 'started' as StopArrivalRefresh, retryAt: null as number | null };
      watches.push(w);
      return {
        get retryAt() {
          return w.retryAt;
        },
        start: () => void w.log.push('start'),
        stop: () => void w.log.push('stop'),
        setPaused: p => void w.log.push(`paused:${p}`),
        refresh: () => w.refresh,
        retryNow: () => (w.log.push('retryNow'), 'started'),
      };
    },
    render: why => void renders.push(why),
    clock,
  });
  return { c, clock, watches, renders, mount: (id: string | null) => (mounted = id) };
}

describe('StopArrivalsController', () => {
  it('starts one stop watch per place, dated by its one city, and keeps a running one', () => {
    const s = setup();
    const a = place('A', 'a1', 'a2');
    s.mount('A');
    s.c.start(a);
    s.c.start(a);
    expect(s.watches).toHaveLength(1);
    expect(s.watches[0]!.request).toEqual({ purpose: 'stop', locationIds: ['a1', 'a2'], city: 'tpe' });
    expect(s.watches[0]!.log).toEqual(['start']);
    expect(s.c).toMatchObject({ polling: true, placeId: 'A' });
    s.mount('B');
    s.c.start(place('B', 'b1'));
    expect(s.watches[0]!.log).toEqual(['start', 'stop']);
    expect(s.watches[1]!.request).toEqual({ purpose: 'stop', locationIds: ['b1'], city: undefined });
  });

  it('opens on the home cards’ last answer, cut to its own rows, until its first poll answers', () => {
    const s = setup();
    const at = s.clock.now();
    const row = (routeId: string, stopId?: string) => ({ routeId, stopId }) as unknown as ArrivalsResult['arrivals'][number];
    const home = result({ arrivals: [row('tpe:1'), row('tpe:9'), row('ntpc:3')], fetchedAt: at - 20_000 });
    s.mount('A');
    s.c.start(place('A', 'a1'));
    const h = s.watches[0]!.h;
    h.onSeed(home);
    expect(s.c.result!.arrivals).toEqual([row('tpe:1')]);
    expect(s.c.refresh).toBeNull(); // not this watch's own answer
    h.onResult(result({ fetchedAt: at }), { unchanged: false });
    h.onSeed(home);
    expect(s.c.result!.fetchedAt).toBe(at); // never over an answer
    // Too old, or for a stop no longer open: the loading line, as before.
    s.c.release();
    s.c.start(place('A', 'a1'));
    s.watches[1]!.h.onSeed(result({ fetchedAt: at - 61_000 }));
    s.mount('B');
    s.watches[1]!.h.onSeed(home);
    expect(s.c.result).toBeNull();
  });

  it('dates a New Taipei stop by New Taipei’s clock, whatever else the home cards held', () => {
    const s = setup();
    s.mount('N');
    s.c.start(place('N', 'n1'));
    s.watches[0]!.h.onSeed(result({ sourceUpdatedAt: 5, ntpcSourceUpdatedAt: 7, fetchedAt: s.clock.now() }));
    expect(s.c.result!.sourceUpdatedAt).toBe(7);
  });

  it('turns the watch’s answers into the sheet’s state, and renders after each', () => {
    const s = setup();
    s.mount('A');
    s.c.start(place('A', 'a1'));
    const h = s.watches[0]!.h;
    h.onState({ phase: 'loading' });
    expect(s.c.refresh).toEqual({ phase: 'loading' });
    h.onResult(result(), { unchanged: false });
    expect(s.c).toMatchObject({ refresh: { phase: 'ok' }, lastError: null, unchanged: false });
    h.onResult(result(), { unchanged: true });
    expect(s.c.refresh).toEqual({ phase: 'unchanged' });
    h.onResult(result({ fromReuse: true }), { unchanged: false });
    expect(s.c.refresh).toEqual({ phase: 'reused' });
    h.onResult(result({ failedSources: ['ntpc'] } as Partial<ArrivalsResult>), { unchanged: false });
    expect(s.c.refresh).toEqual({ phase: 'partial' });
    const kept = s.c.result;
    h.onError(new TypeError('Failed to fetch'), { retryAt: 99 });
    expect(s.c).toMatchObject({ refresh: { phase: 'error', retryAt: 99 }, lastError: 'TypeError: Failed to fetch' });
    expect(s.c.result).toBe(kept);
    h.onState({ phase: 'result' }); // only a request starting is painted
    expect(s.renders).toEqual(['loading', 'result', 'result', 'result', 'result', 'error']);
  });

  it('drops answers once another place is mounted (a search overlay over the stop keeps it)', () => {
    const s = setup();
    s.mount('A');
    s.c.start(place('A', 'a1'));
    s.mount('B');
    s.watches[0]!.h.onResult(result(), { unchanged: false });
    s.watches[0]!.h.onError(new Error('x'), { retryAt: 1 });
    expect(s.c).toMatchObject({ result: null, lastError: null, refresh: null });
    expect(s.renders).toEqual([]);
  });

  it('↻ reports what the watch did: loading, a backoff with its deadline, or nothing to update', () => {
    const s = setup();
    expect(s.c.manualRefresh()).toBe(false);
    s.mount('A');
    s.c.start(place('A', 'a1'));
    const w = s.watches[0]!;
    expect(s.c.manualRefresh()).toBe(true);
    expect(s.c.refresh).toEqual({ phase: 'loading' });
    w.refresh = 'busy';
    s.c.manualRefresh();
    expect(s.c.refresh).toEqual({ phase: 'loading' });
    w.refresh = 'backoff';
    w.retryAt = 1234;
    s.c.manualRefresh();
    expect(s.c.refresh).toEqual({ phase: 'backoff', retryAt: 1234 });
    w.refresh = 'inactive';
    s.c.manualRefresh();
    expect(s.c.refresh).toEqual({ phase: 'inactive' });
  });

  it('stop keeps the results, clear forgets them, release does both; pause and retry reach the watch', () => {
    const s = setup();
    s.mount('A');
    s.c.start(place('A', 'a1'));
    s.watches[0]!.h.onResult(result(), { unchanged: true });
    s.c.setPaused(true);
    s.c.retryNow();
    s.c.stop();
    expect(s.watches[0]!.log).toEqual(['start', 'paused:true', 'retryNow', 'stop']);
    expect(s.c).toMatchObject({ polling: false, placeId: null, refresh: { phase: 'unchanged' }, unchanged: true });
    expect(s.c.result).not.toBeNull();
    s.c.clear();
    expect(s.c).toMatchObject({ result: null, lastError: null, refresh: null, unchanged: false });
    s.c.start(place('A', 'a1'));
    s.c.release();
    expect(s.watches[1]!.log).toEqual(['start', 'stop']);
    s.c.setPaused(false); // no watch: nothing to do
    s.c.retryNow();
  });
});

describe('features/stop/model', () => {
  it('opens on the side with the most visits', () => {
    expect(busiestLocation(index, place('A', 'a1', 'a2'))).toBe('a2');
    expect(busiestLocation(index, place('B', 'b1'))).toBe('b1');
  });
  it('shows the frame’s side, else the side already selected on the same stop, else the busiest', () => {
    const a = place('A', 'a1', 'a2');
    expect(stopFrameSide(index, a, 'a1', { placeId: null, locationId: null })).toBe('a1');
    expect(stopFrameSide(index, a, null, { placeId: 'A', locationId: 'a1' })).toBe('a1');
    expect(stopFrameSide(index, a, null, { placeId: 'B', locationId: 'b1' })).toBe('a2');
    expect(stopFrameSide(index, a, null, { placeId: 'A', locationId: null })).toBe('a2');
  });
});

describe('src/app/connectivity', () => {
  const deps = () => {
    const log: string[] = [];
    return {
      log,
      d: {
        arrivals: { connectionRestored: () => void log.push('restored') },
        routeArrivals: { connection: (o: boolean) => void log.push(`route:${o}`), repaint: () => void log.push('repaint') },
        stopArrivals: { retryNow: () => void log.push('stop:retry') },
        home: { retryNow: () => void log.push('home:retry') },
        regions: { retry: async () => void log.push('regions:retry') },
      },
    };
  };
  it('back online: the worker’s backoff is cleared first, then the route, the stop and the home sheet poll, then the route sheet repaints', () => {
    const { log, d } = deps();
    connectionChanged(true, d);
    expect(log).toEqual(['restored', 'regions:retry', 'route:true', 'stop:retry', 'home:retry', 'repaint']);
  });
  it('offline: the route pauses and repaints; nothing retries', () => {
    const { log, d } = deps();
    connectionChanged(false, d);
    expect(log).toEqual(['route:false', 'repaint']);
  });
});
