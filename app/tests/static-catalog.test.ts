// services/static-catalog (step 4.4): the catalog's loading, ready and failed states with Retry, refreshed indexes held as
// `latest` until adopted, and the data worker's restart. The worker client is a fake by shape; the adoption gate over the router
// (src/app/catalog-adoption.ts) is tested with a real Router.
import { describe, expect, it, vi } from 'vitest';
import type { Place, StaticIndex, StopLocation } from '../src/core/types';
import type { PackRef } from '../src/core/packs';
import { buildCatalog } from '../src/core/catalog';
import { groupPlaces } from '../src/core/group';
import type { MapFrame, StopFrame } from '../src/core/navigation';
import { MAX_RESTARTS, RESTART_MIN_INTERVAL_MS, StaticCatalog } from '../src/services/static-catalog';
import { installCatalogAdoption } from '../src/app/catalog-adoption';
import { Router } from '../src/shell/router';
import { MemoryLog, VirtualClock, flushMicrotasks } from '../src/sim';

const loc = (id: string, lat: number, lon: number): StopLocation => ({ id, name: id, address: '', lat, lon, bearing: '' });
const idx = (builtAt: number, ids = ['a1', 'b1']): StaticIndex =>
  ({
    builtAt,
    locations: Object.fromEntries(ids.map((id, i) => [id, loc(id, 25.04 + i * 0.01, 121.5)])),
    routes: {},
    sequences: {},
  }) as unknown as StaticIndex;

type Init = { index: StaticIndex; source: string };
const placesOf = (i: StaticIndex) => groupPlaces(Object.values(i.locations));
function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

function setup() {
  const clock = new VirtualClock(Date.UTC(2026, 11, 8, 2, 0, 0));
  const inits: ReturnType<typeof deferred<Init>>[] = [];
  const restarts: { reason: string; reply: ReturnType<typeof deferred<Init | null>> }[] = [];
  let push: (i: StaticIndex, s: string) => void = () => {};
  const catalog = new StaticCatalog({
    init: () => {
      const d = deferred<Init>();
      inits.push(d);
      return d.promise;
    },
    onIndex: fn => (push = fn),
    restartWorker: reason => {
      const reply = deferred<Init | null>();
      restarts.push({ reason, reply });
      return reply.promise;
    },
    clock,
    log: new MemoryLog(clock),
  });
  return { clock, catalog, inits, restarts, push: (i: StaticIndex, s = 'refresh') => push(i, s) };
}

describe('StaticCatalog', () => {
  it('starts loading, and is ready with the catalog built from the loaded index', async () => {
    const { catalog, inits } = setup();
    expect(catalog.state.get()).toMatchObject({ status: 'loading', generation: 0, catalog: null });
    const loaded = catalog.load();
    expect(catalog.load()).toBe(loaded); // one attempt at a time
    inits[0]!.resolve({ index: idx(1), source: 'cache' });
    const c = await loaded;
    expect(c.index.builtAt).toBe(1);
    expect(c.places.length).toBe(2);
    expect(catalog.state.get()).toMatchObject({ status: 'ready', generation: 1, source: 'cache' });
    expect(catalog.current).toBe(c);
    await expect(catalog.load()).resolves.toBe(c); // ready: no second init
    expect(inits).toHaveLength(1);
  });

  it('fails, not loading, when the loaded index cannot be built into a catalog', async () => {
    const clock = new VirtualClock(0);
    const catalog = new StaticCatalog({
      init: async () => ({ index: idx(1), source: 'cache' }),
      onIndex: () => {},
      restartWorker: async () => null,
      build: () => {
        throw new Error('corrupt');
      },
      clock,
      log: new MemoryLog(clock),
    });
    expect(String(await catalog.load().catch(e => e))).toContain('corrupt');
    expect(catalog.state.get().status).toBe('failed');
  });

  it('uses an init the page started, and fails until a retry loads', async () => {
    const { catalog, inits } = setup();
    const first = deferred<Init>();
    const seen: string[] = [];
    catalog.state.subscribe(v => seen.push(v.status));
    const loaded = catalog.load(first.promise).catch(e => e);
    expect(inits).toHaveLength(0);
    first.reject(new Error('no seed, no network'));
    expect(String(await loaded)).toContain('no seed');
    expect(catalog.state.get()).toMatchObject({ status: 'failed', catalog: null });
    const retried = catalog.retry();
    expect(catalog.state.get().status).toBe('loading');
    inits[0]!.resolve({ index: idx(1), source: 'live' });
    await retried;
    expect(seen).toEqual(['failed', 'loading', 'ready']);
  });

  it('holds a refreshed index as latest until it is adopted; a newer one supersedes it', async () => {
    const { catalog, inits, push } = setup();
    push(idx(2)); // before the first load: held, not adopted
    expect(catalog.latest.get()?.index.builtAt).toBe(2);
    const early = catalog.latest.get()!.generation;
    expect(catalog.adopt(early)).toBeNull(); // nothing is adopted before the first load
    const loaded = catalog.load();
    inits[0]!.resolve({ index: idx(1), source: 'cache' });
    await loaded;
    push(idx(3));
    const snap = catalog.latest.get()!;
    expect(catalog.adopt(early)).toBeNull(); // superseded
    const c = catalog.adopt(snap.generation)!;
    expect(c.index.builtAt).toBe(3);
    expect(catalog.latest.get()).toBeNull();
    expect(catalog.state.get()).toMatchObject({ status: 'ready', source: 'refresh' });
    expect(catalog.state.get().generation).toBeGreaterThan(snap.generation); // only grows, even for a snapshot offered during boot
  });

  it("builds each catalog from the places the worker grouped: the first load's, a refresh's when adopted, a restart's", async () => {
    const clock = new VirtualClock(0);
    const built: (readonly Place[] | undefined)[] = [];
    let push!: (i: StaticIndex, s: string, packs?: readonly PackRef[], places?: readonly Place[]) => void;
    const restarted = deferred<(Init & { places?: Place[] }) | null>();
    const catalog = new StaticCatalog({
      init: () => Promise.resolve({ index: idx(1), source: 'cache', places: placesOf(idx(1)) }),
      onIndex: fn => (push = fn),
      restartWorker: () => restarted.promise,
      build: (index, places) => {
        built.push(places);
        return buildCatalog(index, undefined, places);
      },
      clock,
      log: new MemoryLog(clock),
    });
    await catalog.load();
    expect(built[0]).toEqual(placesOf(idx(1)));
    const refreshed = placesOf(idx(2, ['a1', 'b1', 'c1']));
    push(idx(2, ['a1', 'b1', 'c1']), 'refresh', [], refreshed);
    expect(catalog.adopt(catalog.latest.get()!.generation)!.places).toEqual(refreshed);
    expect(built[1]).toBe(refreshed);
    catalog.restart('test');
    const again = placesOf(idx(3));
    restarted.resolve({ index: idx(3), source: 'cache', places: again });
    await flushMicrotasks();
    expect(catalog.latest.get()?.places).toBe(again);
  });

  describe('restart', () => {
    const ready = async () => {
      const s = setup();
      const loaded = s.catalog.load();
      s.inits[0]!.resolve({ index: idx(1), source: 'cache' });
      await loaded;
      return s;
    };

    it('restarts the worker and offers its index only when it is newer than the one in use', async () => {
      const { catalog, restarts, clock } = await ready();
      expect(catalog.restart('arrivals timed out')).toBe(true);
      expect(restarts[0]!.reason).toBe('arrivals timed out');
      restarts[0]!.reply.resolve({ index: idx(1), source: 'cache' }); // the same data: nothing to rebuild
      await flushMicrotasks();
      expect(catalog.latest.get()).toBeNull();
      clock.advance(RESTART_MIN_INTERVAL_MS);
      expect(catalog.restart('error')).toBe(true);
      restarts[1]!.reply.resolve({ index: idx(5), source: 'cache' });
      await flushMicrotasks();
      expect(catalog.latest.get()?.index.builtAt).toBe(5);
      clock.advance(RESTART_MIN_INTERVAL_MS);
      expect(catalog.restart('error')).toBe(true);
      restarts[2]!.reply.resolve({ index: idx(3), source: 'seed' }); // older than the waiting refresh: never goes back
      await flushMicrotasks();
      expect(catalog.latest.get()?.index.builtAt).toBe(5);
    });

    it('is spaced out and capped, so a worker that dies at once is not looped', async () => {
      const { catalog, restarts, clock } = await ready();
      expect(catalog.restart('a')).toBe(true);
      expect(catalog.restart('b')).toBe(false); // one at a time
      restarts[0]!.reply.resolve(null);
      await flushMicrotasks();
      expect(catalog.restart('c')).toBe(false); // too soon
      for (let n = 1; n < MAX_RESTARTS; n++) {
        clock.advance(RESTART_MIN_INTERVAL_MS);
        expect(catalog.restart(`n${n}`)).toBe(true);
        restarts[n]!.reply.reject(new Error('dead again'));
        await flushMicrotasks();
      }
      clock.advance(RESTART_MIN_INTERVAL_MS);
      expect(catalog.restart('one more')).toBe(false);
      expect(restarts).toHaveLength(MAX_RESTARTS);
      expect(catalog.state.get().status).toBe('ready'); // the catalog in use stays
    });
  });
});

describe('catalog adoption gate (src/app/catalog-adoption)', () => {
  const cam = { center: [121.5, 25.03] as [number, number], zoom: 16, pitch: 0, bearing: 0 };
  const map: MapFrame = { kind: 'map', camera: cam };
  const stop: StopFrame = {
    kind: 'stop',
    placeId: 'p',
    locationId: 'a1',
    camera: cam,
    freeCamera: cam,
    detent: 'half',
    cardsScrollTop: 0,
    cardsScrollLeft: 0,
  };
  const gate = async () => {
    const s = setup();
    const loaded = s.catalog.load();
    s.inits[0]!.resolve({ index: idx(1), source: 'cache' });
    await loaded;
    const router = new Router(map);
    let busy = false;
    router.setBusy(() => busy);
    const applied: number[] = [],
      held: number[] = [];
    const stopGate = installCatalogAdoption({
      catalog: s.catalog,
      router,
      applied: c => applied.push(c.index.builtAt),
      held: snap => held.push(snap.index.builtAt),
    });
    return { ...s, router, applied, held, stopGate, setBusy: (b: boolean) => (busy = b) };
  };

  it('adopts a refresh at once when the router is idle', async () => {
    const { push, applied, held, catalog } = await gate();
    push(idx(2));
    expect(applied).toEqual([2]);
    expect(held).toEqual([]);
    expect(catalog.current?.index.builtAt).toBe(2);
  });

  it('waits while busy, hands each arrival to `held`, and adopts the newest at the settle that finds it idle', async () => {
    const { push, applied, held, router, setBusy, catalog } = await gate();
    setBusy(true); // a stop is open
    push(idx(2));
    push(idx(3));
    expect(applied).toEqual([]);
    expect(held).toEqual([2, 3]);
    router.settle(); // still busy
    expect(applied).toEqual([]);
    setBusy(false);
    router.settle();
    expect(applied).toEqual([3]);
    expect(catalog.current?.index.builtAt).toBe(3);
    router.settle(); // once
    expect(applied).toEqual([3]);
  });

  describe('a region that arrives while a scheduled stop is open', () => {
    const laid = (builtAt: number, ids: string[], regions: string[]) => ({
      ...idx(builtAt, ids),
      visitsByLocation: {},
      intercity: { regions, builds: {}, live: {}, timetable: {} },
    });
    const opened = async () => {
      const s = setup();
      const loaded = s.catalog.load();
      s.inits[0]!.resolve({ index: laid(1, ['kl:a'], ['kl']), source: 'cache' });
      await loaded;
      const router = new Router(map);
      let open: string | null = 'place:kl:a',
        busy = true;
      router.setBusy(() => busy);
      const applied: string[][] = [];
      installCatalogAdoption({
        catalog: s.catalog,
        router,
        applied: c => applied.push(c.places.map(p => p.id).sort()),
        openStop: () => open,
      });
      const close = () => {
        open = null;
        busy = false;
        router.settle();
      };
      return { ...s, applied, close, moving: () => (open = null) };
    };
    const lazy = () => vi.dynamicImportSettled();

    it('is used around the stop at once, and adopted whole when the stop closes', async () => {
      const { push, applied, catalog, close } = await opened();
      const place = catalog.current!.placeById.get('place:kl:a');
      const next = laid(2, ['kl:a', 'txg:b'], ['kl', 'txg']);
      push(next);
      await lazy();
      expect(applied).toEqual([['place:kl:a', 'place:txg:b']]);
      expect(catalog.current!.placeById.get('place:kl:a')).toBe(place);
      expect(catalog.latest.get()?.index).toBe(next);
      close();
      expect(applied).toHaveLength(2);
      expect(catalog.current!.index).toBe(next);
      expect(catalog.latest.get()).toBeNull();
    });

    it('only the newest of two is used', async () => {
      const { push, applied } = await opened();
      push(laid(2, ['kl:a', 'txg:b'], ['kl', 'txg']));
      push(laid(3, ['kl:a', 'txg:b', 'cha:c'], ['kl', 'txg', 'cha']));
      await lazy();
      expect(applied).toEqual([['place:cha:c', 'place:kl:a', 'place:txg:b']]);
    });

    it('a stop that closes, or starts to move, before it is laid leaves the wait as it was', async () => {
      const a = await opened();
      a.push(laid(2, ['kl:a', 'txg:b'], ['kl', 'txg']));
      a.close();
      await lazy();
      expect(a.applied).toHaveLength(1); // the adoption at the close, nothing after it
      const b = await opened();
      b.push(laid(2, ['kl:a', 'txg:b'], ['kl', 'txg']));
      b.moving();
      await lazy();
      expect(b.applied).toEqual([]);
    });

    it('a refresh without a new region waits', async () => {
      const { push, applied } = await opened();
      push(laid(2, ['kl:a', 'kl:z'], ['kl']));
      await lazy();
      expect(applied).toEqual([]);
    });
  });

  it('a deferred close keeps it waiting until the close finishes', async () => {
    const { push, applied, router } = await gate();
    router.push(stop);
    let finishClose = () => {};
    router.deferClose(
      () => router.settle(),
      run => {
        finishClose = run;
        return () => {};
      },
    );
    push(idx(2));
    expect(applied).toEqual([]);
    finishClose();
    expect(applied).toEqual([2]);
  });

  it('a refresh held before the gate was installed is looked at after the installing code has run', async () => {
    const s = setup();
    s.push(idx(2)); // during boot, before the first load
    const loaded = s.catalog.load();
    s.inits[0]!.resolve({ index: idx(1), source: 'cache' });
    await loaded;
    const applied: number[] = [];
    const router = new Router(map);
    installCatalogAdoption({ catalog: s.catalog, router, applied: c => applied.push(c.index.builtAt) });
    expect(applied).toEqual([]);
    await flushMicrotasks();
    expect(applied).toEqual([2]);
  });

  it('router.idle() resolves at the settle that finds it idle', async () => {
    const { router, setBusy } = await gate();
    setBusy(true);
    let idle = false;
    void router.idle().then(() => (idle = true));
    router.settle();
    await flushMicrotasks();
    expect(idle).toBe(false);
    setBusy(false);
    router.settle();
    await flushMicrotasks();
    expect(idle).toBe(true);
  });

  it('stops waiting when the gate is removed', async () => {
    const { push, applied, router, setBusy, stopGate } = await gate();
    setBusy(true);
    push(idx(2));
    stopGate();
    setBusy(false);
    router.settle();
    expect(applied).toEqual([]);
  });
});
