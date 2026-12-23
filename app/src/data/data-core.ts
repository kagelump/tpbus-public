// The data worker's logic as a class over ports (Phase 4 step 4.3, docs/architecture/data-services.md#data-core-the-workers-logic-runnable-anywhere):
// the static index (seed → IndexedDB → live refresh, with the 24 h TTL, the retry ladder and the six-hour rejection) and ETA arrivals.
// It was module state in data/worker.ts; now the worker is a shim that builds one DataCore and relays messages (data/worker-protocol.ts),
// and a test or a replay builds its own in the same thread (data/in-process-worker.ts), so each one starts fresh.
//
// What 4.3 does not change: every rule, timer, cache key, download and reply is as before. The providers stay (live per city, fixture
// on one shared gate), and so does the branch between them; the clock, timers, cache and timing log are the ports (live by default).
import type { ArrivalScope, ArrivalsResult, StaticIndex, TransitProvider } from '../core/types';
import type { Cancel, Clock, KvStore, Log, Scheduler } from '../ports';
import { DEFAULT_REGION, PACK_UNREACHABLE_RETRY_MS, packRef, type PackRef } from '../core/packs';
import { StaticPacks, type LoadedPack, type PackPublisher } from '../services/static-packs';
import { TaipeiProvider, FixtureProvider } from './providers';
import type { PinFix } from '../core/pin-fixes';
import { fixtureFeeds, liveFeeds, type TransitFeeds } from './transit-feeds';
import { fetchJsonGz } from './gunzip';
import { intercityBundle, regionBundle, withScheduled, type IntercityBundle } from '../core/intercity';
import { regionManifest, REGIONS_MANIFEST, touchRegions, type SchedRegion } from '../core/sched-regions';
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
  /** The packs the index was built from (none for the `?fixture` data, which is not a pack). */
  packs: PackRef[];
}
/** What the core tells the page between replies: a refreshed index, or a refresh that failed or was rejected (the page keeps its index). */
export type DataCoreEvent =
  | { event: 'index'; index: StaticIndex; source: 'refresh' | 'pack' | 'baseline' | 'intercity' | 'region'; packs: PackRef[] }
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
  /**
   * The pack host (step 4.4a, data/pack-publisher.ts), or null (the default) while none publishes packs. With one, the once-a-day pack
   * check replaces the live-feed refresh as the way a newer index arrives; without, the live-feed refresh produces the region's pack.
   */
  publisher?: PackPublisher | null;
  /**
   * The stop pins moved onto their kerb (core/pin-fixes.ts), applied to every index built from the live feeds. Absent (the default):
   * none. The app's worker reads the shipped `geo/pin-fixes.json` (`loadShippedPinFixes`); a failed read fails that refresh.
   */
  pinFixes?: (signal?: AbortSignal) => Promise<PinFix[]>;
  /** The app's version: after an update, a newer baked baseline replaces an older pack on the device (R8). Empty: never checked. */
  appVersion?: string;
  /**
   * The intercity bundle next to the seed (core/intercity.ts), laid over every index this core posts (never over the one it keeps or
   * stores). Absent (the default): none. `downloadIntercity` reads `geo/intercity.json.gz`; a build without the file has no intercity routes.
   */
  intercity?: (seedUrl: string) => Promise<IntercityBundle | null>;
  /**
   * The scheduled regions' manifest next to the seed (core/sched-regions.ts): none when the build has no manifest. Rejects only when it
   * could not be read (then it is asked again at the next `ensureRegions`). Absent (the default): no regions.
   */
  regionsManifest?: (seedUrl: string) => Promise<SchedRegion[]>;
  /** One region's bundle, raw (checked here with `regionBundle`). Rejects or gives null when it cannot be read. Absent: no regions. */
  regionFile?: (seedUrl: string, region: SchedRegion) => Promise<unknown>;
}
/** What `ensureRegions` answers: the regions asked for that are loaded now. */
export interface EnsureRegionsResult {
  loaded: string[];
  /** This data has no regions at all (the fixture data): none failed to load. */
  none?: boolean;
}
/** The bundled intercity data next to the seed, or null when the build has none (a 404, or the dev server's index.html). */
export const downloadIntercity = async (seedUrl: string): Promise<IntercityBundle | null> => {
  const url = new URL('geo/intercity.json.gz', seedUrl).href;
  const raw = await fetchJsonGz<unknown>(url).catch(() => fetchJsonGz<unknown>(url.replace(/\.gz$/, '')).catch(() => null));
  return intercityBundle(raw);
};
/** The region manifest next to the seed; none for a missing file (a 404, or the dev server's index.html). A network or server failure rejects. */
export const downloadRegionsManifest = async (seedUrl: string): Promise<SchedRegion[]> => {
  const r = await fetch(new URL(REGIONS_MANIFEST, seedUrl));
  if (r.status >= 500) throw new Error(`HTTP ${r.status}`);
  if (!r.ok) return [];
  return regionManifest(await r.json().catch(() => null)).regions;
};
/** A region's bundle, gzip or (Android's asset merger inflates *.gz) plain. */
export const downloadRegionFile = (seedUrl: string, region: SchedRegion): Promise<unknown> => {
  const url = new URL(region.file, seedUrl).href;
  return fetchJsonGz<unknown>(url).catch(() => fetchJsonGz<unknown>(url.replace(/\.gz$/, '')));
};
const downloadLongFixture = async (seedUrl: string) =>
  (await (await fetch(new URL('fixtures/long-route-index.json', seedUrl))).json()) as StaticIndex;

/** Android's asset merger inflates *.gz files and drops the suffix, and Capacitor answers the missing .gz path with index.html; fetchJsonGz
 *  accepts plain JSON, so retry without ".gz". */
const downloadSeed = (seedUrl: string) =>
  fetchJsonGz<StaticIndex>(seedUrl).catch(() => fetchJsonGz<StaticIndex>(seedUrl.replace(/\.gz$/, '')));

/** Pack checks and the baseline comparison wait at least this long after init: never on the launch path. */
export const PACK_WORK_DELAY_MS = 10_000;
/** How long an index waits for the intercity bundle before it is posted without it (the overlay follows as an `index` event). */
export const INTERCITY_WAIT_MS = 1500;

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
  /** The region packs the index is built from (step 4.4a): one region today, the default. */
  readonly packs: StaticPacks;
  private packTimer: Cancel | undefined;
  private baselineTimer: Cancel | undefined;

  constructor(private readonly deps: DataCoreDeps) {
    this.provider = new TaipeiProvider(deps.feeds ?? liveFeeds(), {
      now: () => deps.clock.now(),
      after: (ms, fn) => deps.scheduler.after(ms, fn),
      pinFixes: deps.pinFixes,
    });
    this.gate = new EtaGate<unknown>(() => this.provider.fetchFeed(), { now: () => this.deps.clock.now() });
    this.packs = new StaticPacks({
      clock: deps.clock,
      kv: deps.kv,
      log: deps.log,
      baseline: region => (region === DEFAULT_REGION && this.seedUrl ? (deps.seed ?? downloadSeed)(this.seedUrl) : Promise.resolve(null)),
      migrate: migrateStaticIndex,
      judge: (next, active) => {
        const outcome = refreshOutcome(next, active);
        return outcome.kind === 'accept' ? null : outcome.reason;
      },
      publisher: deps.publisher ?? null,
    });
  }
  private seedUrl: string | null = null;
  private intercity: Promise<IntercityBundle | null> | null = null;
  /** The loaded region bundles, by region id; `regionOrder` is their order of last `ensureRegions`, oldest first. */
  private readonly regions = new Map<string, IntercityBundle>();
  private regionOrder: string[] = [];
  /** Region downloads in flight: a second call for one shares it. Removed when settled, so a failed one is tried again. */
  private readonly regionLoads = new Map<string, Promise<IntercityBundle | null>>();
  private manifest: Promise<SchedRegion[]> | null = null;
  /** Each index posted (init or event): a late intercity overlay goes out only if no newer index did. */
  private posted = 0;
  /** The intercity bundle, read once; a failed read (not a missing file) is tried again at the next index. */
  private bundle(): Promise<IntercityBundle | null> | null {
    const load = this.deps.intercity;
    if (!load || !this.seedUrl) return null;
    return (this.intercity ??= load(this.seedUrl).catch(e => {
      this.deps.log.line('intercity bundle unavailable', undefined, { err: String(e).slice(0, 80) });
      this.intercity = null;
      return null;
    }));
  }
  /**
   * An index as this core posts it: with the intercity routes laid over it. The city index never waits more than INTERCITY_WAIT_MS for
   * the bundle (a local asset in the app, a download on the web): a later bundle is posted as an `index` event (`intercity`).
   */
  private async out(index: StaticIndex, packs: PackRef[]): Promise<StaticIndex> {
    const generation = ++this.posted;
    const pending = this.bundle();
    if (!pending) return this.lay(index, null);
    let timer: Cancel | null = null;
    const waited = await Promise.race([
      pending,
      new Promise<undefined>(resolve => (timer = this.deps.scheduler.after(INTERCITY_WAIT_MS, () => resolve(undefined)))),
    ]);
    (timer as Cancel | null)?.();
    if (waited !== undefined) return this.lay(index, waited);
    void pending.then(b => {
      if (b && !this.disposed && generation === this.posted)
        this.emit({ event: 'index', index: this.lay(index, b), source: 'intercity', packs });
    });
    return this.lay(index, null);
  }
  /**
   * The bare index with the boot bundle and every loaded region laid over it. Always from the bare index (`this.index` is never an
   * overlaid one), so a region dropped since the last post is gone from this one.
   */
  private lay(index: StaticIndex, boot: IntercityBundle | null): StaticIndex {
    const regions = this.regionOrder.map(id => this.regions.get(id)).filter((b): b is IntercityBundle => !!b);
    return withScheduled(index, boot ? [boot, ...regions] : regions);
  }

  /**
   * Load the named regions (core/sched-regions.ts) not loaded yet, mark all of them as the most recently asked for, drop the least
   * recently asked beyond MAX_REGIONS (never one named here), and post an `index` event (`region`) when that changed what is laid.
   * Unknown ids are ignored; a region that fails to load is left out (asked again by a later call). Never rejects.
   */
  async ensureRegions(ids: readonly string[]): Promise<EnsureRegionsResult> {
    const { regionFile } = this.deps;
    const seedUrl = this.seedUrl;
    if (!regionFile || !seedUrl) return { loaded: [], none: true };
    if (this.disposed) return { loaded: [] };
    const manifest = await this.regionsManifest(seedUrl);
    const rows = [...new Set(ids)].map(id => manifest.find(r => r.id === id)).filter((r): r is SchedRegion => !!r);
    const got = await Promise.all(rows.map(r => this.loadRegion(seedUrl, r)));
    if (this.disposed) return { loaded: [] };
    let changed = false;
    rows.forEach((r, i) => {
      const b = got[i];
      if (b && !this.regions.has(r.id)) {
        this.regions.set(r.id, b);
        this.regionOrder.push(r.id);
        changed = true;
      }
    });
    const loaded = rows.filter(r => this.regions.has(r.id)).map(r => r.id);
    const { order, evicted } = touchRegions(this.regionOrder, loaded);
    this.regionOrder = order;
    for (const id of evicted) this.regions.delete(id);
    if (evicted.length) this.deps.log.line('regions dropped', undefined, { regions: evicted.join(',') });
    if ((changed || evicted.length) && this.index)
      await this.emitIndex({ event: 'index', index: this.index, source: 'region', packs: this.packRefs() });
    return { loaded };
  }
  private regionsManifest(seedUrl: string): Promise<SchedRegion[]> {
    const load = this.deps.regionsManifest;
    if (!load) return Promise.resolve([]);
    return (this.manifest ??= load(seedUrl).catch(e => {
      this.deps.log.line('regions manifest unavailable', undefined, { err: String(e).slice(0, 80) });
      this.manifest = null;
      return [];
    }));
  }
  private loadRegion(seedUrl: string, region: SchedRegion): Promise<IntercityBundle | null> {
    const have = this.regions.get(region.id);
    if (have) return Promise.resolve(have);
    const inflight = this.regionLoads.get(region.id);
    if (inflight) return inflight;
    const t = this.deps.log.mark();
    const p = Promise.resolve()
      .then(() => this.deps.regionFile!(seedUrl, region))
      .then(raw => {
        const b = regionBundle(raw, region.id);
        this.deps.log.line(b ? 'region loaded' : 'region file rejected', t, { region: region.id });
        return b;
      })
      .catch(e => {
        this.deps.log.line('region load failed', t, { region: region.id, err: String(e).slice(0, 80) });
        return null;
      })
      .finally(() => this.regionLoads.delete(region.id));
    this.regionLoads.set(region.id, p);
    return p;
  }
  private async emitIndex(e: Extract<DataCoreEvent, { event: 'index' }>) {
    const index = await this.out(e.index, e.packs);
    if (!this.disposed) this.emit({ ...e, index });
  }
  private packRefs(): PackRef[] {
    return [...this.packs.loaded.get()];
  }

  /** Refreshed indexes and refresh problems, after init. */
  onEvent(fn: (e: DataCoreEvent) => void): Cancel {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit(e: DataCoreEvent) {
    for (const fn of this.listeners) fn(e);
  }

  /** IndexedDB → migrate, else the seed, else live; schedules the refresh. Rejects only when none of them gives an index (call again). */
  async init(m: InitRequest): Promise<InitResult> {
    const { clock, kv, log } = this.deps;
    if (m.fixture === 'long') {
      // Scoped fixture: a minimal static index with one >25 km route, never a fabricated live route.
      const idx = await (this.deps.longFixture ?? downloadLongFixture)(m.seedUrl);
      this.index = idx;
      return { index: idx, source: 'fixture:long', packs: [] };
    }
    if (m.fixture) {
      // The sample feeds next to the seed, stamped and judged on the core's clock.
      const sample = this.deps.fixtureFeeds ?? ((url: string) => fixtureFeeds(url, () => this.deps.clock.now()));
      this.provider = new FixtureProvider(sample(m.seedUrl), { now: () => this.deps.clock.now() });
      this.gate = new EtaGate<unknown>(() => this.provider.fetchFeed(), { now: () => this.deps.clock.now() });
      const index = await this.provider.loadStatic();
      this.index = index;
      return { index, source: 'fixture', packs: [] };
    }
    const tInit = log.mark();
    log.line('worker init start');
    this.seedUrl = m.seedUrl;
    const tc = log.mark(),
      [loaded, rejection] = await Promise.all([
        this.packs.ensure([DEFAULT_REGION]).then(l => l[0] as LoadedPack | undefined),
        kv.get<RefreshRejection>(REFRESH_REJECTION_KEY),
      ]);
    log.line('idb read', tc, { hit: loaded?.origin === 'active' || loaded?.origin === 'previous', origin: loaded?.origin ?? 'none' });
    if (loaded && loaded.origin !== 'baseline') {
      // The device's pack: the active one, or the previous (last good) one when the active is missing or unreadable.
      const cached = loaded.migration,
        index = cached.index,
        cache = loaded.origin === 'active' ? 'cache' : 'cache-previous';
      this.index = index;
      if (loaded.origin === 'previous') void this.packs.promotePrevious(DEFAULT_REGION, index); // repair: the active pack again
      // An old or incomplete cache is a repair, not a refresh: with a publisher, its pack check ignores the daily window (R8).
      this.afterInit(false, cached.upgraded || !cached.hasEnglish || missingSources(index).length > 0);
      if (cached.upgraded || !cached.hasEnglish) {
        // Old cache: keep its Chinese names as the safe fallback, then fetch English from the source.
        void this.packs.rewriteActive(DEFAULT_REGION, index);
        this.startRefresh(rejection); // not awaited: persisting is never on the path to showing the app
        return {
          index: await this.out(index, this.packRefs()),
          source: cached.upgraded ? `${cache}-migrated` : cache,
          packs: this.packRefs(),
        };
      }
      // A cache written before New Taipei support is Taipei-only: refresh now instead of waiting out the 24 h TTL.
      log.line('cache ready', tInit, {
        ageH: Math.round((clock.now() - index.builtAt) / 3600_000),
        sources: (index.sources ?? ['tpe']).join(','),
      });
      if (clock.now() - index.builtAt > TTL_MS || missingSources(index).length) this.startRefresh(rejection);
      else this.scheduleRefresh(); // fresh now: come back when it turns a day old (the app may stay open that long)
      return { index: await this.out(index, this.packRefs()), source: cache, packs: this.packRefs() };
    }
    if (loaded) {
      // The baked baseline (the bundled seed): re-reading it next launch costs ~0.25 s, so it is not written to IndexedDB (that write
      // was 0.4 s on the boot path). The refresh below writes the merged index; if it never finishes, the next launch starts from the
      // seed again.
      log.line('seed ready', tInit);
      this.index = loaded.migration.index;
      this.afterInit(true);
      this.startRefresh(rejection);
      return {
        index: await this.out(this.index, this.packRefs()),
        source: loaded.migration.upgraded ? 'seed-migrated' : 'seed',
        packs: this.packRefs(),
      };
    }
    const index = await this.provider.loadStatic();
    this.index = index;
    void this.packs.activate(DEFAULT_REGION, index, undefined).then(
      () => this.afterInit(),
      e => log.line('pack write failed', undefined, { err: String(e).slice(0, 80) }),
    );
    this.scheduleRefresh();
    return { index: await this.out(index, [packRef(DEFAULT_REGION, index)]), source: 'live', packs: [packRef(DEFAULT_REGION, index)] };
  }

  /**
   * After init (live data only): the pack work, off the launch path. With a publisher, the daily pack check is scheduled (`repair`: at
   * the first chance, ignoring the window); after an app update, a newer baked baseline than the device's pack replaces it (R8).
   * `fromBaseline`: the index is the baseline itself, so only the app version is recorded.
   */
  private afterInit(fromBaseline = false, repair = false) {
    const appVersion = this.deps.appVersion ?? '';
    if (appVersion && fromBaseline) void this.packs.noteAppVersion(DEFAULT_REGION, appVersion).catch(() => {});
    else if (appVersion && !this.disposed)
      this.baselineTimer = this.deps.scheduler.after(PACK_WORK_DELAY_MS, () => void this.adoptNewerBaseline(appVersion));
    if (this.deps.publisher) void this.schedulePackCheck(PACK_WORK_DELAY_MS, repair);
  }
  private async adoptNewerBaseline(appVersion: string) {
    try {
      const active = this.index;
      if (!active || this.disposed) return;
      const newer = await this.packs.newerBaseline(DEFAULT_REGION, active, appVersion);
      if (this.disposed || !newer || !this.index || newer.index.builtAt <= this.index.builtAt) return;
      const outcome = refreshOutcome(newer.index, this.index);
      if (outcome.kind !== 'accept') return void this.deps.log.line('newer baseline not taken', undefined, { reason: outcome.reason });
      const replaced = this.index;
      this.index = newer.index;
      await this.emitIndex({ event: 'index', index: newer.index, source: 'baseline', packs: [packRef(DEFAULT_REGION, newer.index)] });
      await this.packs.activate(DEFAULT_REGION, newer.index, replaced);
    } catch (e) {
      this.deps.log.line('newer baseline failed', undefined, { err: String(e).slice(0, 80) });
    }
  }
  /** The next daily pack check, at least `minMs` from now (`repair`: as soon as that, whatever the window). */
  private async schedulePackCheck(minMs = 0, repair = false) {
    let due: number | null;
    try {
      due = repair ? 0 : await this.packs.nextCheckIn(this.deps.clock.now());
    } catch {
      due = PACK_UNREACHABLE_RETRY_MS; // the records could not be read: try again later
    }
    if (due === null || this.disposed) return;
    this.packTimer?.();
    this.packTimer = this.deps.scheduler.after(Math.max(minMs, due, 1000), () => void this.checkPacks(repair));
  }
  private async checkPacks(repair: boolean) {
    try {
      const regions = repair ? this.packs.loaded.get().map(r => r.region) : await this.packs.refreshDue(this.deps.clock.now());
      for (const region of regions) {
        const timeout = new AbortController(),
          cancelTimeout = this.deps.scheduler.after(REFRESH_TIMEOUT_MS, () =>
            timeout.abort(new DOMException('The pack check timed out.', 'TimeoutError')),
          );
        const checked = await this.packs.check(region, this.index, timeout.signal).finally(cancelTimeout);
        if (this.disposed) return;
        if (checked.outcome === 'activated' && checked.index) {
          this.index = checked.index;
          await this.emitIndex({ event: 'index', index: checked.index, source: 'pack', packs: this.packRefs() });
        } else if (checked.outcome === 'rejected') this.emit({ event: 'refresh-rejected', reason: checked.reason ?? 'rejected' });
        else if (checked.outcome === 'failed' || checked.outcome === 'unreachable')
          this.emit({ event: 'refresh-failed', reason: checked.reason ?? checked.outcome });
      }
    } catch (e) {
      this.deps.log.line('pack check failed', undefined, { err: String(e).slice(0, 80) });
    } finally {
      if (!this.disposed) void this.schedulePackCheck(); // never the last one, even when this one threw
    }
  }

  /** Refresh now, unless this index generation's last refresh was rejected less than REFRESH_REJECTED_MS ago (persisted): then wait out the rest. */
  private startRefresh(rejection: RefreshRejection | undefined) {
    if (this.deps.publisher) return; // the daily pack check brings newer data (afterInit)
    const wait = this.index ? rejectedRefreshDelay(this.index.builtAt, rejection, this.deps.clock.now()) : null;
    if (wait === null) return void this.refresh();
    this.refreshRejected = true;
    this.setRefreshTimer(wait);
  }
  private scheduleRefresh() {
    this.refreshTimer?.();
    this.refreshTimer = undefined;
    if (!this.index || this.deps.publisher) return;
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
        void kv
          .put(REFRESH_REJECTION_KEY, {
            at: clock.now(),
            indexBuiltAt: this.index?.builtAt ?? 0,
            reason: outcome.reason,
          } satisfies RefreshRejection)
          .catch(e => log.line('idb write refresh rejection failed', undefined, { err: String(e).slice(0, 80) }));
        return;
      }
      this.refreshFails = 0;
      const replaced = this.index;
      this.index = next;
      // The refreshed index is the region's pack until packs are published: its ref is posted with it, and it is persisted after the
      // UI has it, with the one it replaces kept as the previous (last good) pack.
      const refs = [...this.packRefs().filter(r => r.region !== DEFAULT_REGION), packRef(DEFAULT_REGION, next)];
      await this.emitIndex({ event: 'index', index: next, source: 'refresh', packs: refs });
      log.line('refresh done (index posted)', t);
      const tw = log.mark();
      // The refresh is done: a write that fails (storage full) loses it only for the next launch, so it is no failed refresh.
      await this.packs.activate(DEFAULT_REGION, next, replaced).then(
        () => log.line('idb write refresh (after post)', tw),
        e => log.line('idb write refresh failed (index kept in memory)', tw, { err: String(e).slice(0, 80) }),
      );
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

  /** Clear the ETA gates' failure backoff; the pollers then retry at once (back online, or the rider pressed Retry). Failure counts start again. */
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
    this.packTimer?.();
    this.packTimer = undefined;
    this.baselineTimer?.();
    this.baselineTimer = undefined;
    this.listeners.clear();
  }
}
