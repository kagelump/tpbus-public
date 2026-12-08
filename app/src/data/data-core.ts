// The data worker's logic as a class over ports (Phase 4 step 4.3, docs/architecture/data-services.md#data-core-the-workers-logic-runnable-anywhere):
// the static index (seed → IndexedDB → live refresh, with the 24 h TTL, the retry ladder and the six-hour rejection) and ETA arrivals.
// It was module state in data/worker.ts; now the worker is a shim that builds one DataCore and relays messages (data/worker-protocol.ts),
// and a test or a replay builds its own in the same thread (data/in-process-worker.ts), so each one starts fresh.
//
// What 4.3 does not change: every rule, timer, cache key, download and reply is as before. The providers stay (live per city, fixture
// on one shared gate), and so does the branch between them; the clock, timers, cache and timing log are the ports (live by default).
import type { ArrivalScope, ArrivalsResult, StaticIndex, TransitProvider } from '../core/types';
import type { Cancel, Clock, KvStore, Log, Scheduler } from '../ports';
import { TaipeiProvider, FixtureProvider } from './providers';
import { fixtureFeeds, liveFeeds, type TransitFeeds } from './transit-feeds';
import { fetchJsonGz } from './gunzip';
import { EtaGate } from './eta-gate';
import { failedSources, isPending } from './eta-sources';
import {
  refreshOutcome,
  migrateStaticIndex,
  missingSources,
  nextRefreshIn,
  rejectedRefreshDelay,
  REFRESH_REJECTION_KEY,
  REFRESH_TIMEOUT_MS,
  TTL_MS,
  type RefreshRejection,
} from './cache';

export interface InitRequest {
  /** `?fixture` (the sample feeds) or `?fixture=long` (a minimal index with one >25 km route). */
  fixture?: boolean | 'long';
  /** The bundled seed's URL; the fixture files sit next to it. */
  seedUrl: string;
}
export interface InitResult {
  index: StaticIndex;
  source: string;
}
/** What the core tells the page between replies: a refreshed index, or a refresh that failed or was rejected (the page keeps its index). */
export type DataCoreEvent =
  | { event: 'index'; index: StaticIndex; source: 'refresh' }
  | { event: 'refresh-failed'; reason: string }
  | { event: 'refresh-rejected'; reason: string };

export interface DataCoreDeps {
  clock: Clock;
  scheduler: Pick<Scheduler, 'after'>;
  /** The IndexedDB face only (`get`, `put`): the index under 'static-v1' and the last rejection. */
  kv: Pick<KvStore, 'get' | 'put'>;
  log: Log;
  /** The live feeds (default `liveFeeds()`). */
  feeds?: TransitFeeds;
  /** The `?fixture` feeds for a seed URL (default `fixtureFeeds`). */
  fixtureFeeds?: (seedUrl: string) => TransitFeeds;
  /** The bundled seed, raw (default: download `seedUrl`, then without ".gz"). Rejects when it cannot be read. */
  seed?: (seedUrl: string) => Promise<StaticIndex | null | undefined>;
  /** `?fixture=long`'s index (default: `fixtures/long-route-index.json` next to the seed). */
  longFixture?: (seedUrl: string) => Promise<StaticIndex>;
}
const downloadLongFixture = async (seedUrl: string) =>
  (await (await fetch(new URL('fixtures/long-route-index.json', seedUrl))).json()) as StaticIndex;

/** Android's asset merger inflates *.gz files and drops the suffix, and Capacitor answers the missing .gz path with index.html; fetchJsonGz
 *  accepts plain JSON, so retry without ".gz". */
const downloadSeed = (seedUrl: string) =>
  fetchJsonGz<StaticIndex>(seedUrl).catch(() => fetchJsonGz<StaticIndex>(seedUrl.replace(/\.gz$/, '')));

const INDEX_KEY = 'static-v1';

export class DataCore {
  private provider: TransitProvider;
  private index: StaticIndex | undefined;
  // The fixture provider has one feed; the live provider owns one gate per city.
  private gate: EtaGate<unknown>;
  private readonly listeners = new Set<(e: DataCoreEvent) => void>();
  // A refresh is never the last one: a failed or rejected attempt is retried with a backoff, and a good one is repeated when its index
  // turns a day old (cache.ts nextRefreshIn). Without this a launch with no network, or an app left open for days, stayed on the index it
  // started with.
  private refreshing = false;
  private refreshFails = 0;
  private refreshRejected = false;
  private refreshTimer: Cancel | undefined;
  private disposed = false;

  constructor(private readonly deps: DataCoreDeps) {
    this.provider = new TaipeiProvider(deps.feeds ?? liveFeeds());
    this.gate = new EtaGate<unknown>(() => this.provider.fetchFeed());
  }

  /** Refreshed indexes and refresh problems, after init. */
  onEvent(fn: (e: DataCoreEvent) => void): Cancel {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit(e: DataCoreEvent) {
    for (const fn of this.listeners) fn(e);
  }

  /** IndexedDB → migrate, else the seed, else live; schedules the refresh. Rejects only when none of them gives an index (#262: call again). */
  async init(m: InitRequest): Promise<InitResult> {
    const { clock, kv, log } = this.deps;
    if (m.fixture === 'long') {
      // Scoped #45 fixture: a minimal static index with one >25 km route, never a fabricated live route.
      const idx = await (this.deps.longFixture ?? downloadLongFixture)(m.seedUrl);
      this.index = idx;
      return { index: idx, source: 'fixture:long' };
    }
    if (m.fixture) {
      this.provider = new FixtureProvider((this.deps.fixtureFeeds ?? fixtureFeeds)(m.seedUrl)); // the sample feeds next to the seed
      this.gate = new EtaGate<unknown>(() => this.provider.fetchFeed());
      const index = await this.provider.loadStatic();
      this.index = index;
      return { index, source: 'fixture' };
    }
    const tInit = log.mark();
    log.line('worker init start');
    const tc = log.mark(),
      [raw, rejection] = await Promise.all([kv.get<StaticIndex>(INDEX_KEY), kv.get<RefreshRejection>(REFRESH_REJECTION_KEY)]);
    log.line('idb read', tc, { hit: !!raw });
    const cached = migrateStaticIndex(raw);
    if (cached) {
      const index = cached.index;
      this.index = index;
      if (cached.upgraded || !cached.hasEnglish) {
        // Old cache: keep its Chinese names as the safe fallback, then fetch English from the source.
        void kv.put(INDEX_KEY, index);
        this.startRefresh(rejection); // not awaited: persisting is never on the path to showing the app
        return { index, source: cached.upgraded ? 'cache-migrated' : 'cache' };
      }
      // A cache written before New Taipei support is Taipei-only: refresh now instead of waiting out the 24 h TTL.
      log.line('cache ready', tInit, {
        ageH: Math.round((clock.now() - index.builtAt) / 3600_000),
        sources: (index.sources ?? ['tpe']).join(','),
      });
      if (clock.now() - index.builtAt > TTL_MS || missingSources(index).length) this.startRefresh(rejection);
      else this.scheduleRefresh(); // fresh now: come back when it turns a day old (the app may stay open that long)
      return { index, source: 'cache' };
    }
    try {
      const seedRaw = await (this.deps.seed ?? downloadSeed)(m.seedUrl);
      const seed = migrateStaticIndex(seedRaw);
      log.line('seed ready', tInit);
      if (!seed) throw new Error('seed has an unsupported index version');
      // The seed is a bundled local file: re-reading it next launch costs ~0.25 s, so it is not written to IndexedDB (that write was 0.4 s on the boot path).
      // The refresh below writes the merged index; if it never finishes, the next launch starts from the seed again.
      this.index = seed.index;
      this.startRefresh(rejection);
      return { index: seed.index, source: seed.upgraded ? 'seed-migrated' : 'seed' };
    } catch {
      const index = await this.provider.loadStatic();
      this.index = index;
      void kv.put(INDEX_KEY, index);
      this.scheduleRefresh();
      return { index, source: 'live' };
    }
  }

  /** Refresh now, unless this index generation's last refresh was rejected less than REFRESH_REJECTED_MS ago (persisted): then wait out the rest. */
  private startRefresh(rejection: RefreshRejection | undefined) {
    const wait = this.index ? rejectedRefreshDelay(this.index.builtAt, rejection, this.deps.clock.now()) : null;
    if (wait === null) return void this.refresh();
    this.refreshRejected = true;
    this.setRefreshTimer(wait);
  }
  private scheduleRefresh() {
    this.refreshTimer?.();
    this.refreshTimer = undefined;
    if (!this.index) return;
    this.setRefreshTimer(nextRefreshIn(this.index.builtAt, this.refreshFails, this.deps.clock.now(), this.refreshRejected));
  }
  private setRefreshTimer(ms: number) {
    this.refreshTimer?.();
    this.refreshTimer = this.disposed ? undefined : this.deps.scheduler.after(ms, () => void this.refresh());
  }
  private async refresh() {
    if (this.refreshing || this.disposed) return;
    const { clock, kv, log } = this.deps;
    this.refreshing = true;
    this.refreshTimer?.();
    this.refreshTimer = undefined;
    const t = log.mark();
    log.line('refresh start');
    // A download that never finishes is abandoned (on the scheduler, so a virtual clock times it out too).
    const timeout = new AbortController(),
      cancelTimeout = this.deps.scheduler.after(REFRESH_TIMEOUT_MS, () =>
        timeout.abort(new DOMException('The refresh timed out.', 'TimeoutError')),
      );
    try {
      const next = await this.provider.loadStatic(timeout.signal);
      if (this.disposed) return; // a dead core writes and tells nothing
      const outcome = refreshOutcome(next, this.index);
      if (outcome.kind === 'retry') throw new Error(outcome.reason); // e.g. the New Taipei proxy was down: retry soon, keep the index
      this.refreshRejected = outcome.kind === 'reject';
      if (outcome.kind === 'reject') {
        this.emit({ event: 'refresh-rejected', reason: outcome.reason });
        // Persist only a rejected dataset; a lost source or transport failure ('retry') stays in memory so a launch after the network is back refreshes at once.
        void kv.put(REFRESH_REJECTION_KEY, {
          at: clock.now(),
          indexBuiltAt: this.index?.builtAt ?? 0,
          reason: outcome.reason,
        } satisfies RefreshRejection);
        return;
      }
      this.refreshFails = 0;
      this.index = next;
      this.emit({ event: 'index', index: next, source: 'refresh' });
      log.line('refresh done (index posted)', t);
      const tw = log.mark();
      await kv.put(INDEX_KEY, next);
      log.line('idb write refresh (after post)', tw); // persisted after the UI has it
    } catch (e) {
      this.refreshFails++;
      this.refreshRejected = false;
      this.emit({ event: 'refresh-failed', reason: String(e) });
    } finally {
      cancelTimeout();
      this.refreshing = false;
      this.scheduleRefresh();
    }
  }

  /** Warm the ETA gates for the stop the app is about to open; the first poll then reuses these downloads. Live data only; never rejects. */
  prefetch(locationIds: string[]): void {
    const { provider, index } = this;
    if (!index || !(provider instanceof TaipeiProvider)) return;
    const { log } = this.deps,
      t = log.mark();
    void provider.getFeed(index, locationIds).then(
      () => log.line('eta prefetch done', t),
      e => log.line('eta prefetch failed', t, { err: String(e).slice(0, 80) }),
    );
  }

  /** Clear the ETA gates' failure backoff; the pollers then retry at once (main.ts 'online'). Failure counts are kept. */
  connectionRestored(): void {
    this.gate.clearBackoff();
    if (this.provider instanceof TaipeiProvider) this.provider.connectionRestored();
  }

  /** Arrivals for these boarding sides (one route direction with `scope`), with the downloads' metadata. Needs init. */
  async arrivals(locationIds: string[], scope?: ArrivalScope): Promise<ArrivalsResult> {
    const { log } = this.deps;
    const tg = log.mark(),
      got = this.provider instanceof TaipeiProvider ? await this.provider.getFeed(this.index!, locationIds, scope) : await this.gate.get(),
      { feed, fetchedAt, fromReuse } = got;
    log.line('arrivals gate', tg, { reuse: fromReuse });
    // fetchedAt is when the bytes were downloaded, not when this caller asked: a reused feed must not look newly fetched.
    // The index is read again: a refresh that landed during the download is the one the rows are matched against.
    const tp = log.mark(),
      res = this.provider.arrivalsFrom(this.index!, locationIds, feed, scope);
    log.line('arrivalsFrom (parse+match)', tp, { arrivals: res.arrivals.length });
    const failed = failedSources(got);
    return {
      ...res,
      fetchedAt,
      fromReuse,
      ...(isPending(got) ? { sourcePending: true } : {}),
      ...(failed ? { failedSources: failed } : {}),
    };
  }

  /** Stop the refresh timer; nothing more is emitted. */
  dispose(): void {
    this.disposed = true;
    this.refreshTimer?.();
    this.refreshTimer = undefined;
    this.listeners.clear();
  }
}
