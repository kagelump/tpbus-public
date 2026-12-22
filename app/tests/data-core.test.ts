// DataCore (data/data-core.ts) in the same thread, step 4.3: the page's DataClient over an InProcessWorker on fake ports (VirtualClock,
// MemoryKv, MemoryLog) and in-memory feeds. No `self`, no fake IndexedDB, no stubbed fetch or timers (only the page's `location`, which
// DataClient resolves the seed URL against): each test builds a fresh core.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StaticIndex } from '../src/core/types';
import { DataClient, ENSURE_REGIONS_TIMEOUT_MS } from '../src/data/client';
import { REFRESH_REJECTED_MS, REFRESH_REJECTION_KEY, REFRESH_TIMEOUT_MS, TTL_MS } from '../src/data/cache';
import { InProcessWorker } from '../src/data/in-process-worker';
import { sourceIndex, type StaticTables } from '../src/data/static-index';
import { createTransitFeeds, type TransitFeeds } from '../src/data/transit-feeds';
import { MemoryKv, MemoryLog, VirtualClock, flushMicrotasks } from '../src/sim';
import { downloadRegionsManifest, PACK_WORK_DELAY_MS, type DataCoreDeps } from '../src/data/data-core';
import { manifestOf } from '../src/services/sched-regions';
import type { SchedRegion } from '../src/core/sched-regions';
import { aaaBundle, bbbBundle, klBundle, manifestRows } from './fixtures/sched-regions';
import { BACKOFF_BASE_MS, REUSE_MS } from '../src/data/eta-gate';
import { PACK_CHECK_MS, PACK_UNREACHABLE_RETRY_MS, type PackManifestEntry, type PackRef } from '../src/core/packs';
import { PACK_RECORDS_KEY, type PackPublisher } from '../src/services/static-packs';

const fx = <T>(n: string): T => JSON.parse(readFileSync(new URL(`../public/fixtures/${n}.json`, import.meta.url), 'utf8')) as T;
type Rows = { BusInfo: Record<string, unknown>[] };
/** The fixture tables twice over (the copy's ids offset), so an index built from them passes the refresh check (≥ 5000 visits). */
const tables = (): StaticTables => {
  const twice = (f: Rows, keys: string[]): Rows => ({
    ...f,
    BusInfo: [...f.BusInfo, ...f.BusInfo.map(r => ({ ...r, ...Object.fromEntries(keys.map(k => [k, Number(r[k]) + 1e7])) }))],
  });
  return {
    loc: twice(fx('GetStopLocation'), ['id']),
    stop: twice(fx('GetStop'), ['Id', 'routeId', 'stopLocationId']),
    route: twice(fx('GetRoute'), ['Id']),
  } as unknown as StaticTables;
};

/** Taipei-only feeds from the fixture tables, counting downloads. `simulated` picks a live or a fixture registry. */
function memoryFeeds(clock: VirtualClock, simulated = false) {
  const n = { static: 0, eta: 0 };
  const feeds: TransitFeeds = createTransitFeeds(
    [
      {
        id: 'tpe',
        static: {
          fetch: async () => {
            n.static++;
            return { source: 'tpe', body: tables(), receivedAt: clock.now() };
          },
        },
        eta: {
          fetch: async () => {
            n.eta++;
            return { source: 'tpe', body: fx('GetEstimateTime'), receivedAt: Date.now() };
          },
        },
      },
    ],
    { simulated },
  );
  return { feeds, n };
}

function setup(
  o: { seed?: StaticIndex | null; cached?: StaticIndex; publisher?: PackPublisher; appVersion?: string; deps?: Partial<DataCoreDeps> } = {},
) {
  const clock = new VirtualClock(Date.UTC(2026, 10, 20, 2, 0, 0));
  const kv = new MemoryKv();
  if (o.cached) kv.data.set('static-v1', structuredClone(o.cached));
  const live = memoryFeeds(clock),
    fixture = memoryFeeds(clock, true);
  const worker = new InProcessWorker({
    clock,
    scheduler: clock,
    kv,
    log: new MemoryLog(clock),
    feeds: live.feeds,
    fixtureFeeds: () => fixture.feeds,
    seed: async () => {
      if (o.seed === undefined) throw new Error('no seed');
      return structuredClone(o.seed);
    },
    publisher: o.publisher ?? null,
    appVersion: o.appVersion,
    ...o.deps,
  });
  const client = new DataClient(worker);
  const indexes: { index: StaticIndex; source: string; packs?: PackRef[] }[] = [];
  client.onIndex = (index, source, packs) => indexes.push({ index, source, packs });
  return { clock, kv, live, fixture, worker, client, indexes };
}
/** The worker's messages, then the task the client hands a pushed index over on (a real timer: the client runs on the page's ports). */
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await flushMicrotasks(50); // each index message waits for the page's ack: a round trip per part
    await new Promise(r => setTimeout(r, 0));
  }
};
/** A cached index an hour old that has every source the app wants (so it is not refreshed at once). */
const freshCache = (): StaticIndex => {
  const ix = sourceIndex('tpe', tables());
  return {
    ...ix,
    sources: ['tpe', 'ntpc'],
    routeIdByPath: { ...ix.routeIdByPath, 'ntpc:P1': 'ntpc:R1' },
    builtAt: Date.UTC(2026, 10, 20, 1, 0, 0),
  };
};
beforeEach(() => vi.stubGlobal('location', { href: 'http://app.test/' }));
afterEach(() => vi.unstubAllGlobals());

describe('DataCore through DataClient, in process', () => {
  it('starts from the seed, refreshes from the feeds at once, posts the refreshed index and persists it', async () => {
    const at = Date.UTC(2026, 10, 20, 2, 0, 0);
    const seed = { ...sourceIndex('tpe', tables()), builtAt: at - 3 * TTL_MS };
    const s = setup({ seed });
    const r = await s.client.init(false);
    expect(r.source).toBe('seed');
    await s.clock.advanceAsync(0);
    await settle();
    expect(s.live.n.static).toBe(1);
    expect(s.indexes.map(i => i.source)).toEqual(['refresh']);
    expect(((await s.kv.get<StaticIndex>('static-v1')) as StaticIndex).builtAt).toBe(s.indexes[0]!.index.builtAt);
    expect(s.client.refreshProblem).toBeNull();
  });

  it('answers arrivals from the live feeds with the download metadata', async () => {
    const s = setup({ cached: freshCache() });
    const { index, source } = await s.client.init(false);
    expect(source).toBe('cache');
    const loc = Object.keys(index.visitsByLocation).find(id => index.visitsByLocation[id]!.length > 1)!;
    const a = await s.client.arrivals([loc]);
    expect(a).toMatchObject({ provider: 'taipei-open-data', simulated: false, fromReuse: false });
    expect(a.arrivals.length).toBeGreaterThan(0);
    expect((await s.client.arrivals([loc])).fromReuse).toBe(true);
    expect(s.live.n.eta).toBe(1);
    expect(s.live.n.static).toBe(0); // a fresh, complete cache needs no refresh
  });

  it('a refresh that fails reports a refresh problem and retries on the virtual clock', async () => {
    const s = setup({ seed: { ...sourceIndex('tpe', tables()), builtAt: Date.UTC(2026, 10, 1) } });
    let fail = true;
    const tpe = s.live.feeds.get('tpe')!,
      real = tpe.static.fetch;
    (tpe.static as { fetch: typeof real }).fetch = async signal => {
      if (fail) {
        s.live.n.static++;
        throw new TypeError('Failed to fetch');
      }
      return real(signal);
    };
    await s.client.init(false);
    await s.clock.advanceAsync(0);
    await settle();
    expect(s.client.refreshProblem).toMatchObject({ kind: 'failed' });
    expect(s.live.n.static).toBe(1);
    fail = false;
    await s.clock.advanceAsync(60_000); // REFRESH_RETRY_MS
    await settle();
    expect(s.indexes).toHaveLength(1);
    expect(s.client.refreshProblem).toBeNull();
    expect(await s.kv.get(REFRESH_REJECTION_KEY)).toBeUndefined();
  });

  it('?fixture serves the fixture feeds, simulated, never touching the cache, the seed or the live feeds', async () => {
    const s = setup();
    const { index, source } = await s.client.init(true);
    expect(source).toBe('fixture');
    const loc = Object.keys(index.visitsByLocation)[0]!;
    expect(await s.client.arrivals([loc])).toMatchObject({ provider: 'fixture', simulated: true });
    await s.clock.advanceAsync(2 * TTL_MS);
    expect([s.live.n.static, s.live.n.eta, s.fixture.n.static, s.fixture.n.eta]).toEqual([0, 0, 1, 1]);
    expect(s.kv.data.size).toBe(0);
  });

  it("the ETA gate's reuse window and failure backoff run on the core's clock, not the device's (step 4.8)", async () => {
    const s = setup();
    const { index } = await s.client.init(true);
    const loc = Object.keys(index.visitsByLocation)[0]!;
    await s.client.arrivals([loc]);
    await s.clock.advanceAsync(REUSE_MS - 1);
    expect((await s.client.arrivals([loc])).fromReuse).toBe(true);
    await s.clock.advanceAsync(1);
    expect((await s.client.arrivals([loc])).fromReuse).toBe(false);
    expect(s.fixture.n.eta).toBe(2);
    const eta = s.fixture.feeds.get('tpe')!.eta,
      real = eta.fetch;
    (eta as { fetch: typeof real }).fetch = () => Promise.reject(new TypeError('Failed to fetch'));
    await s.clock.advanceAsync(REUSE_MS);
    const failed = await s.client.arrivals([loc]).catch((e: Error & { retryAfterMs?: number }) => e);
    expect(failed).toBeInstanceOf(Error);
    (eta as { fetch: typeof real }).fetch = real;
    await s.clock.advanceAsync(BACKOFF_BASE_MS / 2);
    const backingOff = await s.client.arrivals([loc]).catch((e: Error & { retryAfterMs?: number }) => e);
    // Still backing off (twice the base after one failure), counted on the core's clock: no download.
    expect(backingOff).toMatchObject({ retryAfterMs: 2 * BACKOFF_BASE_MS - BACKOFF_BASE_MS / 2 });
    await s.clock.advanceAsync(2 * BACKOFF_BASE_MS - BACKOFF_BASE_MS / 2);
    expect((await s.client.arrivals([loc])).fromReuse).toBe(false);
  });

  it('a start with no cache, no seed and no feeds fails; each worker is a fresh core', async () => {
    const s = setup();
    const tpe = s.live.feeds.get('tpe')!;
    (tpe.static as { fetch: unknown }).fetch = async () => Promise.reject(new Error('offline'));
    await expect(s.client.init(false)).rejects.toThrow(/offline/);
    const other = setup({ seed: sourceIndex('tpe', tables()) });
    expect((await other.client.init(false)).source).toBe('seed');
  });

  it('a terminated worker answers and refreshes no more', async () => {
    const s = setup({ cached: freshCache() });
    await s.client.init(false);
    expect(s.clock.pending()).toBe(1); // the refresh when the index turns a day old
    s.worker.terminate();
    expect(s.clock.pending()).toBe(0);
    await s.clock.advanceAsync(2 * TTL_MS);
    expect(s.live.n.static).toBe(0);
    s.client.prefetch(['tpe:L1']);
    // init's only (and the acks of its index): nothing is posted to a dead worker
    expect(s.worker.requests.filter(r => r.op !== 'index-ack')).toHaveLength(1);
  });
  it('a refresh that fails validation is rejected: the index is kept, the rejection persisted and the next try waits six hours', async () => {
    const s = setup({ seed: { ...sourceIndex('tpe', tables()), builtAt: Date.UTC(2026, 10, 1) } });
    const tpe = s.live.feeds.get('tpe')!;
    const small = { loc: fx('GetStopLocation'), stop: fx('GetStop'), route: fx('GetRoute') } as StaticTables; // under 5000 visits
    (tpe.static as { fetch: unknown }).fetch = async () => {
      s.live.n.static++;
      return { source: 'tpe', body: small, receivedAt: s.clock.now() };
    };
    await s.client.init(false);
    await s.clock.advanceAsync(0);
    await settle();
    expect(s.client.refreshProblem).toMatchObject({ kind: 'rejected' });
    expect(s.indexes).toEqual([]);
    expect(await s.kv.get(REFRESH_REJECTION_KEY)).toMatchObject({ indexBuiltAt: Date.UTC(2026, 10, 1) });
    await s.clock.advanceAsync(REFRESH_REJECTED_MS - 1000);
    expect(s.live.n.static).toBe(1);
    await s.clock.advanceAsync(1000);
    expect(s.live.n.static).toBe(2);
  });

  it('a refresh accepted but not stored (storage full) is no failed refresh: no problem shown, no retry a minute later', async () => {
    const s = setup({ seed: { ...sourceIndex('tpe', tables()), builtAt: Date.UTC(2026, 10, 1) } });
    s.kv.put = async () => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    };
    await s.client.init(false);
    await s.clock.advanceAsync(0);
    await settle();
    expect(s.indexes.map(i => i.source)).toEqual(['refresh']); // the page has the new index
    expect(s.client.refreshProblem).toBeNull();
    await s.clock.advanceAsync(60_000); // REFRESH_RETRY_MS: no failure ladder
    expect(s.live.n.static).toBe(1);
  });

  it('a refresh download that never finishes is abandoned on the clock, and retried', async () => {
    const s = setup({ seed: { ...sourceIndex('tpe', tables()), builtAt: Date.UTC(2026, 10, 1) } });
    const tpe = s.live.feeds.get('tpe')!;
    (tpe.static as { fetch: unknown }).fetch = (signal?: AbortSignal) => {
      s.live.n.static++;
      return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)));
    };
    await s.client.init(false);
    await s.clock.advanceAsync(REFRESH_TIMEOUT_MS - 1);
    expect(s.client.refreshProblem).toBeNull();
    await s.clock.advanceAsync(1);
    await settle();
    expect(s.client.refreshProblem).toMatchObject({ kind: 'failed' });
    await s.clock.advanceAsync(60_000);
    expect(s.live.n.static).toBe(2);
  });

  it('a core terminated during a refresh writes and tells nothing when the download lands', async () => {
    const s = setup({ seed: { ...sourceIndex('tpe', tables()), builtAt: Date.UTC(2026, 10, 1) } });
    const tpe = s.live.feeds.get('tpe')!,
      real = tpe.static.fetch;
    let land: () => void = () => {};
    (tpe.static as { fetch: typeof real }).fetch = signal => new Promise(r => (land = () => r(real(signal))));
    await s.client.init(false);
    await settle();
    s.worker.terminate();
    land();
    await settle();
    await settle();
    expect(s.kv.data.size).toBe(0);
    expect(s.indexes).toEqual([]);
    expect(s.clock.pending()).toBe(0);
  });

  // Step 4.4a: the index is the default region's pack.
  describe('packs', () => {
    /** An index with a New Taipei route, as a published two-city pack has (its ids keep the ntpc: prefix). */
    const withNtpc = (ix: StaticIndex): StaticIndex => ({
      ...ix,
      routes: { ...ix.routes, 'ntpc:R1': { ...Object.values(ix.routes)[0]!, id: 'ntpc:R1' } },
    });
    /** A publisher offering `index` as the region's pack, counting requests; `offline` makes it unreachable. */
    const publisher = (index: () => StaticIndex, version = 'a'.repeat(64)) => {
      const n = { manifest: 0, download: 0 };
      let offline = false;
      const entry = (): PackManifestEntry => ({
        region: 'taipei',
        version,
        builtAt: new Date(index().builtAt).toISOString(),
        path: `taipei/${version}.json.gz`,
      });
      const p: PackPublisher = {
        manifest: async () => {
          n.manifest++;
          if (offline) throw new TypeError('Failed to fetch');
          return { format: 1, packs: [entry()] };
        },
        download: async () => {
          n.download++;
          return { file: { format: 1, region: 'taipei', index: index() }, sha256: version };
        },
        unreachable: e => e instanceof TypeError,
      };
      return { p, n, setOffline: (v: boolean) => (offline = v) };
    };

    it('a refresh keeps the index it replaced as the previous pack, which repairs a corrupt active one', async () => {
      const seed = { ...sourceIndex('tpe', tables()), builtAt: Date.UTC(2026, 10, 20, 2, 0, 0) - 3 * TTL_MS };
      const s = setup({ seed });
      expect((await s.client.init(false)).packs).toEqual([
        { region: 'taipei', version: `local-${seed.builtAt}`, builtAt: new Date(seed.builtAt).toISOString() },
      ]);
      await s.clock.advanceAsync(0);
      await settle();
      const refreshed = s.indexes[0]!;
      expect(refreshed.packs?.[0]?.version).toBe(`local-${refreshed.index.builtAt}`);
      expect((await s.kv.get<StaticIndex>('static-prev-v1'))?.builtAt).toBe(seed.builtAt);
      expect(await s.kv.get(PACK_RECORDS_KEY)).toMatchObject({
        taipei: { activeBuiltAt: refreshed.index.builtAt, previousVersion: `local-${seed.builtAt}` },
      });
      // the next launch finds the active pack corrupt: the previous one is loaded, not the seed
      const next = setup({ seed: { ...seed, builtAt: 1 } });
      for (const [k, v] of s.kv.data) next.kv.data.set(k, v);
      next.kv.data.set('static-v1', { version: 99 });
      const r = await next.client.init(false);
      expect(r.source).toBe('cache-previous');
      expect(r.index.builtAt).toBe(seed.builtAt);
      await settle();
      expect((await next.kv.get<StaticIndex>('static-v1'))?.version).toBe(1); // repaired: a readable active pack again
    });

    it('with a publisher, the daily pack check replaces the live refresh and is off the launch path', async () => {
      const cached = freshCache();
      const published = withNtpc({ ...freshCache(), builtAt: cached.builtAt + 3600_000 });
      const pub = publisher(() => published);
      const s = setup({ cached: { ...cached, builtAt: cached.builtAt - 3 * TTL_MS }, publisher: pub.p });
      await s.client.init(false); // a stale cache: without a publisher this would refresh from the feeds at once
      await s.clock.advanceAsync(PACK_WORK_DELAY_MS - 1);
      expect(pub.n.manifest).toBe(0);
      await s.clock.advanceAsync(1);
      await settle();
      expect(s.live.n.static).toBe(0);
      expect([pub.n.manifest, pub.n.download]).toEqual([1, 1]);
      expect(s.indexes.map(i => [i.source, i.index.builtAt, i.packs?.[0]?.version])).toEqual([['pack', published.builtAt, 'a'.repeat(64)]]);
      expect(await s.kv.get(PACK_RECORDS_KEY)).toMatchObject({ taipei: { activeVersion: 'a'.repeat(64), lastOutcome: 'activated' } });
      // once a day: nothing before the window ends, then the same version is "unchanged" (no download)
      await s.clock.advanceAsync(PACK_CHECK_MS - 1000);
      expect(pub.n.manifest).toBe(1);
      await s.clock.advanceAsync(1000);
      await settle();
      expect([pub.n.manifest, pub.n.download]).toEqual([2, 1]);
      expect(s.indexes).toHaveLength(1);
    });

    it('an unreachable publisher does not use the window: tried again in an hour, the index kept', async () => {
      const pub = publisher(() => withNtpc({ ...freshCache(), builtAt: freshCache().builtAt + 1 }));
      pub.setOffline(true);
      const s = setup({ cached: freshCache(), publisher: pub.p });
      await s.client.init(false);
      await s.clock.advanceAsync(PACK_WORK_DELAY_MS);
      await settle();
      expect(s.client.refreshProblem).toMatchObject({ kind: 'failed' });
      expect(await s.kv.get(PACK_RECORDS_KEY)).toMatchObject({ taipei: { lastOutcome: 'unreachable' } });
      pub.setOffline(false);
      await s.clock.advanceAsync(PACK_UNREACHABLE_RETRY_MS - 1000);
      expect(pub.n.manifest).toBe(1);
      await s.clock.advanceAsync(1000);
      await settle();
      expect(pub.n.manifest).toBe(2);
      expect(s.indexes.map(i => i.source)).toEqual(['pack']);
      expect(s.client.refreshProblem).toBeNull();
    });

    it('a published pack that fails validation is rejected and the active pack stays', async () => {
      const pub = publisher(() => ({ ...freshCache(), builtAt: freshCache().builtAt + 1, sources: ['tpe'] })); // New Taipei lost
      const s = setup({ cached: freshCache(), publisher: pub.p });
      await s.client.init(false);
      await s.clock.advanceAsync(PACK_WORK_DELAY_MS);
      await settle();
      expect(s.indexes).toEqual([]);
      expect(s.client.refreshProblem).toMatchObject({ kind: 'rejected' });
      expect((await s.kv.get<StaticIndex>('static-v1'))?.builtAt).toBe(freshCache().builtAt);
    });

    it('after an app update, a newer baked baseline replaces an older pack on the device, once per version', async () => {
      const cached = freshCache();
      const seed = { ...freshCache(), builtAt: cached.builtAt + 60_000 };
      const s = setup({ cached, seed, appVersion: '2.0.0' });
      expect((await s.client.init(false)).source).toBe('cache');
      await s.clock.advanceAsync(PACK_WORK_DELAY_MS);
      await settle();
      expect(s.indexes.map(i => [i.source, i.index.builtAt])).toEqual([['baseline', seed.builtAt]]);
      expect((await s.kv.get<StaticIndex>('static-v1'))?.builtAt).toBe(seed.builtAt);
      expect((await s.kv.get<StaticIndex>('static-prev-v1'))?.builtAt).toBe(cached.builtAt);
      // the same version again: the baseline is not read again
      const again = setup({ cached, seed: { ...seed, builtAt: seed.builtAt + 1 }, appVersion: '2.0.0' });
      for (const [k, v] of s.kv.data) again.kv.data.set(k, v);
      await again.client.init(false);
      await again.clock.advanceAsync(PACK_WORK_DELAY_MS);
      await settle();
      expect(again.indexes).toEqual([]);
    });

    it('with a publisher and an app update, the baseline comparison and the pack check both run', async () => {
      const cached = freshCache();
      const pub = publisher(() => withNtpc({ ...freshCache(), builtAt: cached.builtAt + 3600_000 }));
      const s = setup({ cached, seed: { ...freshCache(), builtAt: cached.builtAt + 60_000 }, publisher: pub.p, appVersion: '2.0.0' });
      await s.client.init(false);
      await s.clock.advanceAsync(PACK_WORK_DELAY_MS);
      await settle();
      expect(pub.n.manifest).toBe(1);
      expect(s.indexes.map(i => i.source).sort()).toEqual(['baseline', 'pack']);
      expect(s.indexes.at(-1)?.index.builtAt).toBeGreaterThan(cached.builtAt);
    });

    it('with a publisher, a Taipei-only cache is repaired at the first check, whatever the window', async () => {
      const taipeiOnly = { ...freshCache(), sources: ['tpe'] };
      const pub = publisher(() => withNtpc({ ...freshCache(), builtAt: taipeiOnly.builtAt + 1 }));
      const s = setup({ cached: taipeiOnly, publisher: pub.p });
      s.kv.data.set(PACK_RECORDS_KEY, { taipei: { lastAttemptAt: s.clock.now() - 3600_000, lastOutcome: 'unchanged' } });
      await s.client.init(false);
      await s.clock.advanceAsync(PACK_WORK_DELAY_MS);
      await settle();
      expect(pub.n.manifest).toBe(1);
      expect(s.indexes.map(i => i.source)).toEqual(['pack']);
    });
  });
});

describe('scheduled regions on demand (ensureRegions)', () => {
  /** A region file host: each download waits for `release` (all at once by default), and `fail` names files that throw once. */
  function regionHost(rows: SchedRegion[] = manifestRows()) {
    const files: Record<string, unknown> = { aaa: aaaBundle(), bbb: bbbBundle() };
    for (const r of rows)
      files[r.id] ??= { ...aaaBundle(), region: r.id, routes: { [`${r.id}:R1`]: aaaBundle().routes['aaa:R1'] }, sequences: {} };
    const n: Record<string, number> = {};
    const fail = new Set<string>();
    const deps: Partial<DataCoreDeps> = {
      regionsManifest: async () => rows,
      regionFile: async (_seed, r) => {
        n[r.id] = (n[r.id] ?? 0) + 1;
        await Promise.resolve();
        if (fail.delete(r.id)) throw new Error('offline');
        return structuredClone(files[r.id]);
      },
    };
    return { deps, n, fail, files };
  }
  const regionsOf = (i: StaticIndex) => i.intercity?.regions ?? [];

  it('loads the named regions once, shares a download in flight, and posts the index with them laid', async () => {
    const h = regionHost();
    const s = setup({ cached: freshCache(), deps: { ...h.deps, intercity: async () => klBundle() } });
    const { index } = await s.client.init(false);
    expect(regionsOf(index)).toEqual(['kl']);
    const [a, b] = await Promise.all([s.client.ensureRegions(['aaa', 'bbb']), s.client.ensureRegions(['bbb', 'zzz'])]);
    expect(a.loaded).toEqual(['aaa', 'bbb']);
    expect(b.loaded).toEqual(['bbb']); // an unknown region is ignored
    expect(h.n).toEqual({ aaa: 1, bbb: 1 });
    await settle(); // the client hands a pushed index over on a task of its own
    const last = s.indexes.at(-1)!;
    expect(last.source).toBe('region');
    expect(regionsOf(last.index)).toEqual(['kl', 'aaa', 'bbb']);
    expect(last.index.visitsByLocation['aaa:L1']!.filter(v => v.routeId === 'thb:R9')).toHaveLength(1);
    const posted = s.indexes.length;
    expect((await s.client.ensureRegions(['aaa'])).loaded).toEqual(['aaa']);
    await settle();
    expect(s.indexes.length).toBe(posted); // nothing changed: no index posted
    expect(h.n.aaa).toBe(1);
  });

  it('a failed or mislabelled download is forgotten, and a later call tries again', async () => {
    const h = regionHost();
    h.fail.add('aaa');
    h.files.bbb = { ...bbbBundle(), region: 'aaa' };
    const s = setup({ cached: freshCache(), deps: h.deps });
    await s.client.init(false);
    expect((await s.client.ensureRegions(['aaa', 'bbb'])).loaded).toEqual([]);
    expect(s.indexes).toEqual([]);
    h.files.bbb = bbbBundle();
    expect((await s.client.ensureRegions(['aaa', 'bbb'])).loaded).toEqual(['aaa', 'bbb']);
    expect(h.n).toEqual({ aaa: 2, bbb: 2 });
    await settle();
    expect(regionsOf(s.indexes.at(-1)!.index)).toEqual(['aaa', 'bbb']);
  });

  it('keeps at most MAX_REGIONS: the least recently asked is dropped from the next index, never one asked now', async () => {
    const rows = Array.from({ length: 8 }, (_, i): SchedRegion => ({
      id: `r${i}`,
      name: `r${i}`,
      nameEn: `r${i}`,
      bbox: [120, 23, 121, 24],
      file: `sched/r${i}.json.gz`,
      sources: [`r${i}`],
    }));
    const h = regionHost(rows);
    const s = setup({ cached: freshCache(), deps: h.deps });
    await s.client.init(false);
    await s.client.ensureRegions(['r0', 'r1', 'r2', 'r3', 'r4', 'r5']);
    await s.client.ensureRegions(['r0']); // r0 is now the most recent
    await s.client.ensureRegions(['r6', 'r7']);
    await settle();
    const last = s.indexes.at(-1)!.index;
    expect(regionsOf(last).sort()).toEqual(['r0', 'r4', 'r5', 'r6', 'r7', 'r3'].sort());
    expect(last.routes['r1:R1']).toBeUndefined();
    expect(last.routes['r2:R1']).toBeUndefined();
    expect(last.routes['r7:R1']).toBeDefined();
    // A refreshed index lays the same regions.
    await s.client.ensureRegions(['r1']);
    expect(h.n.r1).toBe(2); // dropped, so downloaded again
    await settle();
    expect(regionsOf(s.indexes.at(-1)!.index)).not.toContain('r3');
  });

  it('a slow region download times the call out without taking the worker for lost', async () => {
    const s = setup({
      cached: freshCache(),
      deps: { regionsManifest: async () => manifestRows(), regionFile: () => new Promise(() => {}) },
    });
    // A client on the virtual clock (the shared one times out on the page's).
    const client = new DataClient(s.worker, { clock: s.clock, scheduler: s.clock, seedUrl: () => 'http://app.test/seed-static.json.gz' });
    await client.init(false);
    const lost: string[] = [];
    client.onWorkerLost = r => lost.push(r);
    const call = client.ensureRegions(['aaa']);
    const failed = call.then(
      () => null,
      e => e as Error,
    );
    await s.clock.advanceAsync(ENSURE_REGIONS_TIMEOUT_MS);
    await settle();
    expect((await failed)?.name).toBe('DataWorkerTimeoutError');
    await s.clock.advanceAsync(1);
    expect(lost).toEqual([]);
  });

  it('without a manifest or a seed (the `?fixture` data) there are no regions', async () => {
    const s = setup({ cached: freshCache(), deps: { regionsManifest: async () => [], regionFile: async () => aaaBundle() } });
    await s.client.init(false);
    expect(await s.client.ensureRegions(['aaa'])).toEqual({ loaded: [] });
    const f = setup({ deps: regionHost().deps });
    await f.client.init(true);
    expect(await f.client.ensureRegions(['aaa'])).toEqual({ loaded: [], none: true });
  });

  it('a manifest the server failed to give rejects, to be asked for again; a missing one is no regions', async () => {
    const answer = (status: number) => vi.stubGlobal('fetch', async () => new Response('', { status }));
    try {
      answer(503);
      await expect(downloadRegionsManifest('https://x.test/seed')).rejects.toThrow('503');
      answer(404);
      expect(await downloadRegionsManifest('https://x.test/seed')).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
    await expect(manifestOf(new Response('', { status: 503 }))).rejects.toThrow('503');
    expect(await manifestOf(new Response('', { status: 404 }))).toBeNull();
    expect(await manifestOf(new Response('{"a":1}'))).toEqual({ a: 1 });
  });
});
