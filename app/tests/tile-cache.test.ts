import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DOWN_AFTER_MS,
  FAILOVER_AFTER,
  FAILOVER_COOLDOWN_MS,
  FAILOVER_HOLD_MS,
  HOST_KEY,
  INDEX_KEY,
  INDEX_MAX_AGE_MS,
  startHost,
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
import type { TileHost } from '../src/data/tile-hosts';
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
    const index = new TileIndex(counted, kv(savedIndex(OLD, 1000)), () => NOW);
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

describe('tile host failover', () => {
  const PRIMARY: TileHost = { id: 'primary', index: 'https://p/planet', glyphs: 'https://p/fonts/{fontstack}/{range}.pbf' };
  const BACKUP: TileHost = { id: 'backup', index: 'https://b/planet', glyphs: 'https://b/fonts/{fontstack}/{range}.pbf' };
  const P = 'https://p/planet/r1/{z}/{x}/{y}.pbf',
    B = 'https://b/tiles/{z}/{x}/{y}.pbf';
  const tile = (y: number) => `tpbus-tile://14/13722/${y}`;
  /** A network where each host is up or down (down: the request fails as with no route to it); every request is logged. */
  function net(up: { p: boolean; b: boolean }) {
    const log: string[] = [];
    const fetchFn = vi.fn((u: string, i?: RequestInit) => {
      log.push(u);
      if (i?.signal?.aborted) return Promise.reject(new DOMException('aborted', 'AbortError'));
      const host = new URL(u).host as 'p' | 'b';
      if (!up[host]) return Promise.reject(new TypeError('Failed to fetch'));
      if (u === PRIMARY.index) return json({ tiles: [P] });
      if (u === BACKUP.index) return json({ tiles: [B] });
      return bytes(host);
    });
    /** Requests to an index (exact) or under a prefix. */
    const count = (prefix: string) => log.filter(u => (prefix.endsWith('/planet') ? u === prefix : u.startsWith(prefix))).length;
    return { fetchFn, log, count };
  }
  const setup = (up: { p: boolean; b: boolean }, store = kv(), clock = { t: NOW }) => {
    const n = net(up);
    const index = new TileIndex(n.fetchFn, store, () => clock.t, [PRIMARY, BACKUP]);
    const load = makeTileLoader(index, null, undefined, n.fetchFn, () => clock.t);
    return { ...n, index, load, store, clock, up };
  };

  it('moves to the fallback after a few failed tiles once its index answers, and remembers it', async () => {
    const s = setup({ p: true, b: true });
    expect(await s.index.template()).toBe(P);
    s.up.p = false;
    for (let i = 0; i < FAILOVER_AFTER - 1; i++) await expect(s.load(tile(i))).rejects.toThrow();
    expect(s.count('https://b/')).toBe(0); // a few failures alone do not move it
    expect(text((await s.load(tile(9))).data)).toBe('b'); // the tile that tipped it over is answered from the fallback
    expect(s.index.host().id).toBe('backup');
    const before = s.count('https://p/');
    expect(text((await s.load(tile(10))).data)).toBe('b');
    expect(s.count('https://p/')).toBe(before); // later tiles go straight there
    expect(s.count(BACKUP.index)).toBe(1);
    expect(JSON.parse(s.store.m.get(HOST_KEY)!)).toEqual({ id: 'backup', until: NOW + FAILOVER_HOLD_MS });
  });

  it("a tile that failed on the old host just before the move does not ask the new host's index again", async () => {
    const s = setup({ p: true, b: true });
    await s.index.template();
    s.up.p = false;
    for (let i = 0; i < FAILOVER_AFTER; i++) await s.load(tile(i)).catch(() => {});
    expect(s.index.host().id).toBe('backup');
    // A primary tile already in flight fails after the move and asks for a repair, which now lands on the fallback: the probe that
    // moved there was this session's download of its index, so the repair reuses it.
    expect(await s.index.repair()).toBe(B);
    expect(await Promise.all([s.index.repair(), s.index.template()])).toEqual([B, B]);
    expect(s.count(BACKUP.index)).toBe(1);
  });

  it('stays when the fallback does not answer either (offline), and tries it again only after a cooldown', async () => {
    const s = setup({ p: false, b: false }, kv({ [INDEX_KEY]: JSON.stringify({ template: P, at: NOW }) }));
    for (let i = 0; i < 4 * FAILOVER_AFTER; i++) await expect(s.load(tile(i))).rejects.toThrow();
    expect(s.count(BACKUP.index)).toBe(1); // one probe in the cooldown, however many tiles fail
    expect(s.index.host().id).toBe('primary');
    expect(s.store.m.has(HOST_KEY)).toBe(false);
    s.clock.t += FAILOVER_COOLDOWN_MS;
    s.up.b = true; // tiles kept failing through the cooldown: the next failure tries the fallback again
    expect(text((await s.load(tile(200))).data)).toBe('b');
    expect(s.count(BACKUP.index)).toBe(2);
  });

  it('asks the fallback once for many tiles failing at the same time, and each tile at most once more', async () => {
    const s = setup({ p: false, b: true }, kv({ [INDEX_KEY]: JSON.stringify({ template: P, at: NOW }) }));
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => s.load(tile(i))));
    expect(s.count(BACKUP.index)).toBe(1);
    expect(s.count('https://p/planet/r1/')).toBeLessThanOrEqual(12);
    expect(s.count('https://b/tiles/')).toBeLessThanOrEqual(12);
    expect(results.filter(r => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(12 - (FAILOVER_AFTER - 1));
  });

  it('uses the fallback at once when the primary index cannot be had and none is saved', async () => {
    const s = setup({ p: false, b: true });
    expect(text((await s.load(tile(0))).data)).toBe('b');
    expect(s.index.host().id).toBe('backup');
  });

  it('starts a launch on the fallback while the move is remembered, and on the primary after', () => {
    const store = kv({ [HOST_KEY]: JSON.stringify({ id: 'backup', until: NOW + 1000 }) });
    expect(new TileIndex(net({ p: true, b: true }).fetchFn, store, () => NOW, [PRIMARY, BACKUP]).host().id).toBe('backup');
    expect(new TileIndex(net({ p: true, b: true }).fetchFn, store, () => NOW + 1000, [PRIMARY, BACKUP]).host().id).toBe('primary');
    expect(startHost([PRIMARY], store, NOW)).toBe(0); // a host no longer configured (an OTA removed it)
  });

  it('moves back to the primary when the fallback fails and the primary answers', async () => {
    const store = kv({ [HOST_KEY]: JSON.stringify({ id: 'backup', until: NOW + FAILOVER_HOLD_MS }) });
    const s = setup({ p: true, b: false }, store);
    expect(s.index.host().id).toBe('backup');
    for (let i = 0; i < FAILOVER_AFTER - 1; i++) await s.load(tile(i)).catch(() => {});
    expect(text((await s.load(tile(9))).data)).toBe('p');
    expect(s.index.host().id).toBe('primary');
    expect(startHost([PRIMARY, BACKUP], store, NOW)).toBe(0);
  });

  it('stays on the fallback when the device goes offline after the move (an index kept from earlier proves nothing)', async () => {
    const s = setup({ p: true, b: true });
    await s.index.template();
    s.up.p = false;
    for (let i = 0; i < FAILOVER_AFTER; i++) await s.load(tile(i)).catch(() => {});
    expect(s.index.host().id).toBe('backup');
    s.up.b = false;
    const before = s.count('https://p/planet/r1/');
    for (let i = 0; i < 4 * FAILOVER_AFTER; i++) await expect(s.load(tile(50 + i))).rejects.toThrow();
    expect(s.index.host().id).toBe('backup');
    expect(s.count('https://p/planet/r1/')).toBe(before); // no tile is sent to the primary
    expect(s.count(PRIMARY.index)).toBe(2); // the launch's, and one probe in the cooldown
    expect(JSON.parse(s.store.m.get(HOST_KEY)!).id).toBe('backup');
  });

  it('goes back to the primary within a session once the hold is over, if it answers', async () => {
    const store = kv({ [HOST_KEY]: JSON.stringify({ id: 'backup', until: NOW + 1000 }) });
    const s = setup({ p: false, b: true }, store);
    expect(text((await s.load(tile(0))).data)).toBe('b');
    s.clock.t += 1000;
    expect(text((await s.load(tile(1))).data)).toBe('b'); // past the hold: the primary is asked, and does not answer
    await new Promise(r => setTimeout(r, 0));
    expect(s.index.host().id).toBe('backup');
    expect(s.count(PRIMARY.index)).toBe(1);
    await s.load(tile(2));
    expect(s.count(PRIMARY.index)).toBe(1); // held again before the next try
    s.up.p = true;
    s.clock.t += FAILOVER_HOLD_MS;
    await s.load(tile(3));
    await new Promise(r => setTimeout(r, 0));
    expect(s.index.host().id).toBe('primary');
    expect(text((await s.load(tile(4))).data)).toBe('p');
  });

  it('keeps kept tiles up again once back on the primary', async () => {
    const store = kv({ [HOST_KEY]: JSON.stringify({ id: 'backup', until: NOW + 1000 }) });
    const s = setup({ p: true, b: true }, store);
    await s.load(tile(0));
    s.clock.t += 1000;
    await s.load(tile(1)); // past the hold: back to the primary
    await new Promise(r => setTimeout(r, 0));
    expect(s.index.host().id).toBe('primary');
    expect(await s.index.latest()).toBe(P);
  });

  it('lets a native map go back to the primary once the hold is over', async () => {
    const store = kv({ [HOST_KEY]: JSON.stringify({ id: 'backup', until: NOW + 1000 }) });
    const s = setup({ p: true, b: true }, store);
    await s.index.check();
    expect(s.index.host().id).toBe('backup');
    s.clock.t += 1000;
    await s.index.check();
    expect(s.index.host().id).toBe('primary');
  });

  it("keeps kept-tile upkeep from spending the fallback's repair", async () => {
    const n = net({ p: true, b: true });
    const index = new TileIndex(n.fetchFn, kv(), () => NOW, [PRIMARY, BACKUP]);
    const repair = vi.spyOn(index, 'repair');
    let release!: () => void;
    const quiet = new Promise<void>(r => (release = r));
    const tiles = memStore([{ k: '14/13722/7013', v: 'https://p/planet/r0/{z}/{x}/{y}.pbf', at: NOW, data: new ArrayBuffer(1) }]);
    const load = makeTileLoader(index, tiles, undefined, n.fetchFn, () => NOW, quiet);
    await load(URL_14); // upkeep waits for quiet with the primary's template
    n.fetchFn.mockImplementation((u: string) =>
      u.startsWith('https://p/') ? Promise.reject(new TypeError('down')) : u === BACKUP.index ? json({ tiles: [B] }) : bytes('b'),
    );
    for (let i = 0; i < FAILOVER_AFTER; i++) await load(tile(i)).catch(() => {});
    expect(index.host().id).toBe('backup');
    repair.mockClear();
    release();
    await new Promise(r => setTimeout(r, 0));
    expect(repair).not.toHaveBeenCalled();
  });

  it('asks the network again on repair after a launch offline with a stale index', async () => {
    const store = kv({ [INDEX_KEY]: JSON.stringify({ template: OLD, at: NOW - 2 * INDEX_MAX_AGE_MS }) });
    const up = { on: false };
    const fetchFn = vi.fn((u: string) =>
      !up.on
        ? Promise.reject(new TypeError('offline'))
        : u === INDEX_URL
          ? json({ tiles: [NEW] })
          : u.includes('/old/')
            ? bytes('', 404)
            : bytes('new'),
    );
    const clock = { t: NOW };
    const load = makeTileLoader(new TileIndex(fetchFn, store, () => clock.t), null, undefined, fetchFn, () => clock.t);
    await expect(load(URL_14)).rejects.toThrow();
    up.on = true;
    clock.t += RETRY_FIRST_MS;
    expect(text((await load(URL_14)).data)).toBe('new');
  });

  it('does not count a tile the map cancelled', async () => {
    const s = setup({ p: true, b: true });
    await s.index.template();
    const abort = new AbortController();
    abort.abort();
    for (let i = 0; i < 2 * FAILOVER_AFTER; i++) await expect(s.load(tile(i), abort)).rejects.toThrow();
    expect(s.count(BACKUP.index)).toBe(0);
  });

  it('does not download kept tiles again from the fallback', async () => {
    const store = kv({ [HOST_KEY]: JSON.stringify({ id: 'backup', until: NOW + FAILOVER_HOLD_MS }) });
    const n = net({ p: true, b: true });
    const index = new TileIndex(n.fetchFn, store, () => NOW, [PRIMARY, BACKUP]);
    const tiles = memStore([{ k: '14/13722/7013', v: P, at: NOW - 2 * 24 * 3600_000, data: new TextEncoder().encode('kept').buffer }]);
    const load = makeTileLoader(index, tiles, undefined, n.fetchFn, () => NOW);
    expect(text((await load(URL_14)).data)).toBe('kept');
    await new Promise(r => setTimeout(r, 0));
    expect(n.count('https://b/tiles/')).toBe(0);
    expect(tiles.m.get('14/13722/7013')!.at).toBe(NOW); // its last-used time is still kept up
  });

  it('asks for the index again after a launch with no network and no saved index', async () => {
    const s = setup({ p: false, b: false });
    await expect(s.load(tile(0))).rejects.toThrow();
    s.up.p = true;
    await expect(s.load(tile(1))).rejects.toThrow(); // a wave of failed tiles shares the failed download
    s.clock.t += RETRY_FIRST_MS;
    expect(text((await s.load(tile(2))).data)).toBe('p');
  });

  it('lets a map that downloads its own tiles (native) move on a failed index download', async () => {
    const s = setup({ p: false, b: true }, kv({ [INDEX_KEY]: JSON.stringify({ template: P, at: NOW }) }));
    await s.index.check();
    expect(s.index.host().id).toBe('backup');
    const ok = setup({ p: true, b: true });
    await ok.index.check();
    expect(ok.index.host().id).toBe('primary');
    expect(ok.count(BACKUP.index)).toBe(0);
  });
});

describe('a tile host that stops answering', () => {
  const HOST: TileHost = { id: 'one', index: 'https://p/planet', glyphs: 'https://p/fonts/{fontstack}/{range}.pbf' };
  const BACKUP: TileHost = { id: 'two', index: 'https://b/planet', glyphs: 'https://b/fonts/{fontstack}/{range}.pbf' };
  const device = { onLine: true };
  const page = { hidden: false };
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    Object.assign(device, { onLine: true });
    Object.assign(page, { hidden: false });
    vi.stubGlobal('navigator', device);
    vi.stubGlobal('document', page);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  function setup(hosts = [HOST]) {
    const up = { p: true, b: true };
    const fetchFn = (u: string) => {
      const host = new URL(u).host as 'p' | 'b';
      if (!up[host]) return Promise.reject(new TypeError('Failed to fetch'));
      return u.endsWith('/planet') ? json({ tiles: [`https://${host}/r1/{z}/{x}/{y}.pbf`] }) : bytes('t');
    };
    const index = new TileIndex(fetchFn, kv(), () => Date.now(), hosts);
    const onDown = vi.fn();
    index.onDown = onDown;
    const load = makeTileLoader(index, null, undefined, fetchFn);
    const tiles = (n = 3) => Promise.allSettled(Array.from({ length: n }, (_, i) => load(`tpbus-tile://14/13722/${7000 + i}`)));
    return { up, index, onDown, tiles, wait: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
  }

  it('is told once downloads have kept failing for a while, not for each tile, and without the tile', async () => {
    const s = setup();
    await s.tiles();
    s.up.p = false;
    await s.tiles(8);
    await s.wait(DOWN_AFTER_MS / 2);
    await s.tiles(8);
    expect(s.onDown).not.toHaveBeenCalled();
    await s.wait(DOWN_AFTER_MS / 2);
    await s.tiles(1);
    expect(s.onDown.mock.calls).toEqual([[]]);
  });

  it('is told when even the index cannot be had', async () => {
    const s = setup();
    s.up.p = false;
    await s.tiles();
    await s.wait(DOWN_AFTER_MS);
    await s.tiles(1);
    expect(s.onDown).toHaveBeenCalled();
  });

  it('is not told of a dip: a tile answered between starts over, and so does a long gap', async () => {
    const s = setup();
    s.up.p = false;
    await s.tiles();
    s.up.p = true;
    await s.wait(DOWN_AFTER_MS / 2);
    await s.tiles();
    s.up.p = false;
    await s.wait(DOWN_AFTER_MS / 2);
    await s.tiles();
    await s.wait(3600_000);
    await s.tiles();
    expect(s.onDown).not.toHaveBeenCalled();
  });

  it('is never told while the phone is offline or the app is in the background, nor just after', async () => {
    for (const [on, off] of [
      [() => (device.onLine = false), () => (device.onLine = true)],
      [() => (page.hidden = true), () => (page.hidden = false)],
    ] as const) {
      const s = setup();
      s.up.p = false;
      on();
      for (let i = 0; i < 5; i++) {
        await s.tiles();
        await s.index.check();
        await s.wait(DOWN_AFTER_MS);
      }
      off();
      await s.tiles();
      expect(s.onDown).not.toHaveBeenCalled();
      await s.tiles();
      expect(s.onDown).not.toHaveBeenCalled();
    }
  });

  it('starts over when the phone was offline, or the app away, between two failures', async () => {
    const s = setup();
    s.up.p = false;
    await s.tiles();
    await s.wait(1.5 * DOWN_AFTER_MS);
    s.index.interrupted(); // back online: the retry fails, the network is not routable yet
    await s.tiles();
    expect(s.onDown).not.toHaveBeenCalled();
    await s.wait(DOWN_AFTER_MS);
    await s.tiles();
    expect(s.onDown).toHaveBeenCalled(); // it really is down
  });

  it('for a native map that moved to the next host, does not check that one again by itself', async () => {
    const s = setup([HOST, BACKUP]);
    s.up.p = false;
    await s.index.check();
    expect(s.index.host().id).toBe('two');
    s.up.b = false;
    s.up.p = true;
    await s.wait(3 * DOWN_AFTER_MS);
    expect(s.index.host().id).toBe('two');
  });

  it('is told at once when the next host answers and this one does not', async () => {
    const s = setup([HOST, BACKUP]);
    await s.tiles();
    s.up.p = false;
    await s.tiles(FAILOVER_AFTER);
    expect(s.index.host().id).toBe('two');
    expect(s.onDown).toHaveBeenCalledTimes(1);
  });

  it('for a native map, checks a failed index once more before telling', async () => {
    const s = setup();
    s.up.p = false;
    await s.index.check();
    expect(s.onDown).not.toHaveBeenCalled();
    await s.wait(DOWN_AFTER_MS);
    expect(s.onDown).toHaveBeenCalledTimes(1);
    await s.wait(10 * DOWN_AFTER_MS);
    expect(s.onDown).toHaveBeenCalledTimes(1); // no more checks by itself
    const dip = setup();
    dip.up.p = false;
    await dip.index.check();
    dip.up.p = true;
    await dip.wait(DOWN_AFTER_MS);
    expect(dip.onDown).not.toHaveBeenCalled();
  });
});
