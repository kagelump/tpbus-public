import { describe, expect, it, vi } from 'vitest';
import {
  INDEX_KEY,
  INDEX_MAX_AGE_MS,
  INDEX_URL,
  TileIndex,
  TileLoadStats,
  makeTileLoader,
  launchTiles,
  parseTileUrl,
  planTileRetry,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
  type RetryEvent,
  type RetryState,
  type KeptTile,
  type TileStore,
} from '../src/data/tile-cache';
import { STYLE_CACHE_KEY, refreshBaseStyle, useKeptTiles } from '../src/data/base-style';
import { withoutAbortSignalTimeout } from './support/no-abort-timeout';

const NOW = Date.UTC(2026, 10, 25);
const OLD = 'https://t/planet/old/{z}/{x}/{y}.pbf',
  NEW = 'https://t/planet/new/{z}/{x}/{y}.pbf';
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const bytes = (s: string, status = 200) => Promise.resolve(new Response(status === 200 ? new TextEncoder().encode(s) : null, { status }));
const text = (b: ArrayBuffer) => new TextDecoder().decode(b);
const kv = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};
const savedIndex = (template: string, age: number) => ({ [INDEX_KEY]: JSON.stringify({ template, at: NOW - age }) });
function memStore(init: KeptTile[] = []): TileStore & { m: Map<string, KeptTile> } {
  const m = new Map(init.map(t => [t.k, t]));
  return { m, get: async k => m.get(k), put: async t => void m.set(t.k, t), prune: async () => {} };
}
const hooks = () => ({ start: vi.fn(), finish: vi.fn() });
const URL_14 = 'tpbus-tile://14/13722/7013';

describe('tile index', () => {
  it('uses a recent saved index at once and refreshes it in the background', async () => {
    const store = kv(savedIndex(OLD, 1000));
    let release!: () => void;
    const fetchFn = vi.fn(() =>
      new Promise<void>(r => {
        release = r;
      }).then(() => json({ tiles: [NEW] })),
    );
    const index = new TileIndex(fetchFn, store, () => NOW);
    expect(await index.template()).toBe(OLD);
    expect(fetchFn).toHaveBeenCalledWith(INDEX_URL, expect.anything());
    release();
    expect(await index.latest()).toBe(NEW);
    expect(JSON.parse(store.m.get(INDEX_KEY)!).template).toBe(NEW);
  });
  it('waits for the network when the saved index is too old, and uses the old one only when offline', async () => {
    expect(
      await new TileIndex(
        () => json({ tiles: [NEW] }),
        kv(savedIndex(OLD, INDEX_MAX_AGE_MS + 1)),
        () => NOW,
      ).template(),
    ).toBe(NEW);
    expect(
      await new TileIndex(
        () => Promise.reject(new Error('offline')),
        kv(savedIndex(OLD, INDEX_MAX_AGE_MS + 1)),
        () => NOW,
      ).template(),
    ).toBe(OLD);
    await expect(
      new TileIndex(
        () => Promise.reject(new Error('offline')),
        kv(),
        () => NOW,
      ).template(),
    ).rejects.toThrow();
  });
});

describe('tile loader', () => {
  it('answers from the kept copy without downloading the tile', async () => {
    const store = memStore([{ k: '14/13722/7013', v: OLD, at: NOW, data: new TextEncoder().encode('kept').buffer as ArrayBuffer }]);
    const fetchFn = vi.fn((u: string) => (u === INDEX_URL ? json({ tiles: [OLD] }) : bytes('net')));
    const load = makeTileLoader(new TileIndex(fetchFn, kv(savedIndex(OLD, 1000)), () => NOW), store, hooks(), fetchFn, () => NOW);
    expect(text((await load(URL_14)).data)).toBe('kept');
    await new Promise(r => setTimeout(r, 0));
    expect(fetchFn.mock.calls.filter(c => c[0] !== INDEX_URL)).toHaveLength(0);
  });
  it('shows a kept tile from an older release and replaces it in the background', async () => {
    const store = memStore([{ k: '14/13722/7013', v: OLD, at: NOW, data: new TextEncoder().encode('old').buffer as ArrayBuffer }]);
    const fetchFn = vi.fn((u: string) => (u === INDEX_URL ? json({ tiles: [NEW] }) : bytes('new')));
    const load = makeTileLoader(new TileIndex(fetchFn, kv(savedIndex(OLD, 1000)), () => NOW), store, hooks(), fetchFn, () => NOW);
    expect(text((await load(URL_14)).data)).toBe('old');
    await vi.waitFor(() => expect(store.m.get('14/13722/7013')!.v).toBe(NEW));
    expect(fetchFn).toHaveBeenCalledWith('https://t/planet/new/14/13722/7013.pbf', expect.anything());
  });
  it('downloads and keeps a missing tile', async () => {
    const store = memStore(),
      h = hooks();
    const fetchFn = vi.fn((u: string) => (u === INDEX_URL ? json({ tiles: [NEW] }) : bytes('net')));
    const load = makeTileLoader(new TileIndex(fetchFn, kv(), () => NOW), store, h, fetchFn, () => NOW);
    expect(text((await load(URL_14)).data)).toBe('net');
    await vi.waitFor(() => expect(store.m.get('14/13722/7013')?.v).toBe(NEW));
    expect(h.start).toHaveBeenCalledWith({ z: 14, x: 13722, y: 7013 });
    expect(h.finish).toHaveBeenCalledWith({ z: 14, x: 13722, y: 7013 }, true, { kept: false, readMs: expect.any(Number), bytes: 3 });
  });
  it('re-reads the index once when a kept release has been withdrawn', async () => {
    const fetchFn = vi.fn((u: string) => (u === INDEX_URL ? json({ tiles: [NEW] }) : u.includes('/old/') ? bytes('', 404) : bytes('new')));
    let indexReads = 0;
    const counted = (u: string, _i?: RequestInit) => {
      if (u === INDEX_URL) indexReads++;
      return fetchFn(u);
    };
    const index = new TileIndex(
      () => new Promise(() => {}),
      kv(savedIndex(OLD, 1000)),
      () => NOW,
    ); // background refresh never answers
    (index as unknown as { fetchFn: typeof counted }).fetchFn = counted;
    const load = makeTileLoader(index, memStore(), hooks(), fetchFn, () => NOW);
    expect(text((await load(URL_14)).data)).toBe('new');
    expect(text((await load('tpbus-tile://14/13722/7014')).data)).toBe('new');
    expect(indexReads).toBe(1);
  });
  it('fails a tile the network cannot give, and reports it', async () => {
    const h = hooks(),
      fetchFn = (u: string) => (u === INDEX_URL ? json({ tiles: [NEW] }) : bytes('', 500));
    const load = makeTileLoader(new TileIndex(fetchFn, kv(), () => NOW), memStore(), h, fetchFn, () => NOW);
    await expect(load(URL_14)).rejects.toThrow(/500/);
    expect(h.finish).toHaveBeenCalledWith({ z: 14, x: 13722, y: 7013 }, false, undefined);
  });
  it('fails a 404 tile without a status, so the map retries it instead of drawing it as empty land', async () => {
    const fetchFn = (u: string) => (u === INDEX_URL ? json({ tiles: [NEW] }) : bytes('', 404));
    const load = makeTileLoader(new TileIndex(fetchFn, kv(), () => NOW), memStore(), hooks(), fetchFn, () => NOW);
    const e = await load(URL_14).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Error);
    expect((e as { status?: number }).status).toBeUndefined();
  });
  it('answers from a read started before the map asked, without reading again', async () => {
    const store = memStore([{ k: '14/13722/7013', v: OLD, at: NOW, data: new TextEncoder().encode('kept').buffer as ArrayBuffer }]);
    const get = vi.spyOn(store, 'get'),
      h = hooks();
    const fetchFn = vi.fn((u: string) => (u === INDEX_URL ? json({ tiles: [OLD] }) : bytes('net')));
    const load = makeTileLoader(new TileIndex(fetchFn, kv(savedIndex(OLD, 1000)), () => NOW), store, h, fetchFn, () => NOW);
    load.prefetch([
      { z: 14, x: 13722, y: 7013 },
      { z: 14, x: 13722, y: 7013 },
    ]);
    expect(get).toHaveBeenCalledTimes(1);
    const [a, b] = await Promise.all([load(URL_14), load(URL_14)]); // past z14 the map asks twice for one source tile
    expect([text(a.data), text(b.data)]).toEqual(['kept', 'kept']);
    expect(a.data).not.toBe(b.data); // each its own copy
    expect(get).toHaveBeenCalledTimes(1);
    expect(h.finish).toHaveBeenCalledWith({ z: 14, x: 13722, y: 7013 }, true, expect.objectContaining({ kept: true, early: true }));
  });
  it('shares a read between requests for the same tile, then reads afresh', async () => {
    vi.useFakeTimers();
    try {
      const store = memStore([{ k: '14/13722/7013', v: OLD, at: NOW, data: new TextEncoder().encode('kept').buffer as ArrayBuffer }]);
      const get = vi.spyOn(store, 'get');
      const fetchFn = vi.fn((u: string) => (u === INDEX_URL ? json({ tiles: [OLD] }) : bytes('net')));
      const load = makeTileLoader(new TileIndex(fetchFn, kv(savedIndex(OLD, 1000)), () => NOW), store, hooks(), fetchFn, () => NOW);
      await Promise.all([load(URL_14), load(URL_14)]);
      expect(get).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2000);
      await load(URL_14);
      expect(get).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('holds kept-tile upkeep (newer release, last-used time) until launch is quiet', async () => {
    const DAY = 24 * 3600_000,
      store = memStore([
        { k: '14/13722/7013', v: OLD, at: NOW, data: new TextEncoder().encode('old').buffer as ArrayBuffer },
        { k: '14/13722/7014', v: NEW, at: NOW - 2 * DAY, data: new TextEncoder().encode('stale').buffer as ArrayBuffer },
      ]);
    const put = vi.spyOn(store, 'put');
    const fetchFn = vi.fn((u: string) => (u === INDEX_URL ? json({ tiles: [NEW] }) : bytes('new')));
    let release!: () => void;
    const quiet = new Promise<void>(r => (release = r)),
      h = hooks();
    const load = makeTileLoader(new TileIndex(fetchFn, kv(savedIndex(OLD, 1000)), () => NOW), store, h, fetchFn, () => NOW, quiet);
    expect(text((await load(URL_14)).data)).toBe('old');
    expect(text((await load('tpbus-tile://14/13722/7014')).data)).toBe('stale');
    expect(h.finish).toHaveBeenCalledWith({ z: 14, x: 13722, y: 7013 }, true, { kept: true, readMs: expect.any(Number), bytes: 3 });
    await new Promise(r => setTimeout(r, 10));
    expect(fetchFn.mock.calls.filter(c => c[0] !== INDEX_URL)).toHaveLength(0);
    expect(put).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(store.m.get('14/13722/7013')!.v).toBe(NEW));
    await vi.waitFor(() => expect(store.m.get('14/13722/7014')!.at).toBe(NOW));
  });
});

describe('launch tiles', () => {
  const TPE: [number, number] = [121.5437, 25.0418];
  it('covers the view at the zoom the map loads tiles at, at most z14', () => {
    const t = launchTiles(TPE, 14.7, 0, 390, 844);
    expect(new Set(t.map(k => k.z))).toEqual(new Set([14]));
    expect(t).toContainEqual({ z: 14, x: 13723, y: 7014 }); // the tile under the centre
    expect(t.length).toBeGreaterThanOrEqual(2);
    expect(t.length).toBeLessThanOrEqual(6);
    expect(launchTiles(TPE, 16.2, 0, 390, 844).length).toBe(1); // a z14 tile is ~2,350 px across at z16.2: one covers this view
    expect(launchTiles(TPE, 12.3, 0, 390, 844).every(k => k.z === 12)).toBe(true);
  });
  it('turns the view box with the bearing', () => {
    const tall = launchTiles(TPE, 13, 0, 100, 2000),
      wide = launchTiles(TPE, 13, 90, 100, 2000);
    const span = (ks: { x: number; y: number }[], c: 'x' | 'y') => Math.max(...ks.map(k => k[c])) - Math.min(...ks.map(k => k[c]));
    expect(span(tall, 'y')).toBeGreaterThan(span(tall, 'x'));
    expect(span(wide, 'x')).toBeGreaterThan(span(wide, 'y'));
  });
  it('gives nothing for a view it cannot place', () => {
    expect(launchTiles([NaN, 25], 14, 0, 390, 844)).toEqual([]);
    expect(launchTiles(TPE, 14, 0, 0, 844)).toEqual([]);
  });
});

describe('tile loading diagnostics', () => {
  it('counts source tiles once and reports the first answer for each tile', () => {
    let now = 0;
    const stats = new TileLoadStats(() => now),
      a = { z: 14, x: 1, y: 1 },
      b = { z: 14, x: 2, y: 1 },
      c = { z: 14, x: 3, y: 1 },
      d = { z: 14, x: 4, y: 1 };
    for (const key of [a, b, c, d]) stats.start(key);
    now = 10;
    stats.finish(a, true, { kept: true, early: true, readMs: 10, bytes: 1024 });
    stats.start(a); // another over-zoomed tile uses the same source tile
    now = 30;
    stats.finish(a, true, { kept: false, readMs: 100, bytes: 8192 });
    stats.finish(b, true, { kept: true, readMs: 30, bytes: 2048 });
    stats.finish(c, true, { kept: false, readMs: 1, bytes: 1024 });
    stats.finish(d, false);
    now = 60;
    stats.sourceReady({ z: 15, x: 3, y: 2 }, 14); // the first parsed tile cut from a
    stats.sourceReady(d, 14); // no successful loader response
    now = 90;
    stats.sourceReady(a, 14); // already timed
    stats.sourceReady(b, 14);
    stats.stop();
    now = 100;
    stats.sourceReady(c, 14);
    stats.start({ z: 14, x: 5, y: 1 });
    expect(stats.summary()).toEqual({
      tiles: 4,
      kept: 2,
      early: 1,
      downloaded: 1,
      failed: 1,
      readP50: 30,
      readMax: 30,
      kb: 4,
      sourceReady: 2,
      requestToSourceP50Ms: 90,
      requestToSourceMaxMs: 90,
      responseToSourceP50Ms: 60,
      responseToSourceMaxMs: 60,
    });
  });
});

describe('tile protocol addresses', () => {
  it('parses only kept-tile addresses', () => {
    expect(parseTileUrl(URL_14)).toEqual({ z: 14, x: 13722, y: 7013 });
    expect(parseTileUrl('https://x/14/1/2')).toBeNull();
  });
  it('points the style at the kept-tile protocol', () => {
    const style = useKeptTiles(
      { sources: { openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' }, ne2: { type: 'raster' } } },
      'tpbus-tile',
    );
    expect(style.sources.openmaptiles).toMatchObject({ type: 'vector', tiles: ['tpbus-tile://{z}/{x}/{y}'], maxzoom: 14 });
    expect(style.sources.ne2).toEqual({ type: 'raster' });
  });
});

describe('tile index repair', () => {
  it('keeps the saved index when the network is down', async () => {
    const index = new TileIndex(
      () => Promise.reject(new Error('offline')),
      kv(savedIndex(OLD, 1000)),
      () => NOW,
    );
    expect(await index.template()).toBe(OLD);
    expect(await index.repair()).toBe(OLD);
    expect(await index.template()).toBe(OLD);
  });
});

describe('failed tile retries', () => {
  const at = (s: Partial<RetryState> = {}): RetryState => ({ attempt: 0, failed: 3, pending: false, online: true, visible: true, ...s });

  it('does nothing while no tile in view has failed, and starts afresh after', () => {
    for (const ev of ['failed', 'retried', 'online', 'foreground'] as RetryEvent[])
      expect(planTileRetry(ev, at({ failed: 0, attempt: 4, pending: true }))).toEqual({ attempt: 0, at: 'none' });
  });
  it('retries a failed tile after a short wait, and a second failure leaves the due retry as it is', () => {
    expect(planTileRetry('failed', at())).toEqual({ attempt: 0, at: RETRY_FIRST_MS });
    expect(planTileRetry('failed', at({ pending: true }))).toEqual({ attempt: 0, at: 'keep' });
  });
  it('doubles the wait after each retry that leaves tiles failed, up to the cap', () => {
    let s = at();
    const waits: (number | string)[] = [];
    for (let i = 0; i < 8; i++) {
      const p = planTileRetry('retried', s);
      waits.push(p.at);
      s = { ...s, attempt: p.attempt };
    }
    expect(waits).toEqual([4000, 8000, 16000, 32000, RETRY_MAX_MS, RETRY_MAX_MS, RETRY_MAX_MS, RETRY_MAX_MS]);
  });
  it('retries only once a minute while the device says it is offline, and nothing in the background', () => {
    // A web view can report offline wrongly and send no `online` event later, so offline slows the retries without stopping them.
    expect(planTileRetry('offline', at({ online: false, attempt: 1, pending: true }))).toEqual({ attempt: 1, at: RETRY_MAX_MS });
    expect(planTileRetry('failed', at({ online: false, attempt: 1 }))).toEqual({ attempt: 1, at: RETRY_MAX_MS });
    expect(planTileRetry('failed', at({ online: false, attempt: 1, pending: true }))).toEqual({ attempt: 1, at: 'keep' });
    expect(planTileRetry('retried', at({ online: false, attempt: 1 }))).toEqual({ attempt: 2, at: RETRY_MAX_MS });
    expect(planTileRetry('background', at({ visible: false, attempt: 3, pending: true }))).toEqual({ attempt: 3, at: 'none' });
    expect(planTileRetry('failed', at({ visible: false, online: false }))).toEqual({ attempt: 0, at: 'none' });
  });
  it('retries at once when the network or the foreground comes back, and starts the wait afresh', () => {
    expect(planTileRetry('online', at({ attempt: 3 }))).toEqual({ attempt: 0, at: 'now' });
    expect(planTileRetry('foreground', at({ attempt: 3, pending: true }))).toEqual({ attempt: 0, at: 'now' });
  });
  it('sends few retries over ten minutes of failing downloads, fewer still while offline', () => {
    // Drives the plan the way the map adapter does: a timer per plan, each retry failing every tile again.
    const run = (online: boolean) => {
      let t = 0,
        due: number | null = null,
        attempt = 0,
        retries = 0;
      const apply = (ev: RetryEvent) => {
        const p = planTileRetry(ev, { attempt, failed: 5, pending: due !== null, online, visible: true });
        attempt = p.attempt;
        if (p.at === 'keep') return;
        due = p.at === 'none' ? null : p.at === 'now' ? t : t + p.at;
      };
      apply('failed');
      while (due !== null && due <= 600_000) {
        t = due;
        due = null;
        retries++;
        apply('retried');
        apply('failed'); // the retried tiles fail again
      }
      return retries;
    };
    expect(run(false)).toBe(10); // once a minute
    const n = run(true);
    expect(n).toBeGreaterThan(5);
    expect(n).toBeLessThanOrEqual(15); // 2 + 4 + … + 32 s, then one a minute
  });
});

describe('a WebView without AbortSignal.timeout', () => {
  withoutAbortSignalTimeout();
  it('still downloads the tile index and the base style, each with a signal', async () => {
    const fetchFn = vi.fn((_u: string, _init?: RequestInit) => json({ tiles: [NEW] }));
    expect(await new TileIndex(fetchFn, kv(), () => NOW).template()).toBe(NEW);
    expect(fetchFn.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    const style = { version: 8, layers: [], sources: {} },
      styleFetch = vi.fn((_u: string, _init?: RequestInit) => json(style)),
      store = kv();
    expect(await refreshBaseStyle(styleFetch, store)).toEqual(style);
    expect(styleFetch.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(store.m.get(STYLE_CACHE_KEY)).toBe(JSON.stringify(style));
  });
});
