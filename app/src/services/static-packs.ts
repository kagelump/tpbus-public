// services/static-packs: the static data as regional, versioned packs (Phase 4 step 4.4a; D4, D5, D10; renderer contract §19.3). The
// data worker owns one (data/data-core.ts), so the index the page's catalog is built from and the one ETAs are matched against stay the
// same: the catalog is built from the packs loaded.
//
// - Loading (`ensure`): a region's active pack from the device, else its previous one (last good), else the baked baseline (the bundled
//   seed for the default region). A missing or corrupt pack is repaired from a local copy first (R8); nothing is evicted for its age.
// - The once-a-day check (`check`, `refreshDue`, `nextCheckIn`): at most one per rolling 24 h per region, its attempt recorded before
//   the request goes out; one that cannot reach the publisher is retried no sooner than an hour and does not use the window (R4). A
//   downloaded pack is validated before it is staged (R7); a failed or rejected one keeps the active pack (R8).
// - Activation (`activate`): the new pack becomes active and the old one previous, both kept on the device (R6). The page adopts the
//   new index at a safe moment through its adoption gate (src/app/catalog-adoption.ts).
//
// The publisher is a seam (`PackPublisher`): data/pack-publisher.ts reads a manifest and packs from a base URL. While no host publishes
// packs (config.ts `PACKS_BASE` is empty), the worker has none: no check runs, and the live-feed refresh stays the device's producer of
// the default region's pack, which it activates here like a published one.
//
// Ports and the publisher are taken by shape (services/ imports only core/ and ports/).
import {
  packCheckIn,
  packProblem,
  packRef,
  type PackFile,
  type PackManifest,
  type PackManifestEntry,
  type PackOutcome,
  type PackRecord,
  type PackRef,
  type RegionId,
  DEFAULT_REGION,
} from '../core/packs';
import { store, type ReadStore, type Store } from '../core/store';
import type { StaticIndex } from '../core/types';
import type { Clock, KvStore, Log } from '../ports';

/** A pack host: the manifest, then a pack's file. Both reject on failure; `unreachable` says the host could not be reached at all. */
export interface PackPublisher {
  manifest(signal?: AbortSignal): Promise<PackManifest>;
  /** The pack file of a manifest entry, parsed, with the sha256 (hex) of its bytes. */
  download(entry: PackManifestEntry, signal?: AbortSignal): Promise<{ file: unknown; sha256: string }>;
  /** Whether an error from `manifest` or `download` means the host was not reached (offline, DNS, timeout): no window used. */
  unreachable(error: unknown): boolean;
}

/** An index read from the device or the baseline, as the worker's migration judges it (data/cache's `migrateStaticIndex`). */
export interface PackMigration {
  index: StaticIndex;
  upgraded: boolean;
  hasEnglish: boolean;
}
/** Where a loaded pack came from. */
export type PackOrigin = 'active' | 'previous' | 'baseline';
export interface LoadedPack {
  region: RegionId;
  origin: PackOrigin;
  migration: PackMigration;
  ref: PackRef;
}
/** What a check did. `index` is the newly active pack's, when it activated one. */
export interface PackCheck {
  region: RegionId;
  outcome: PackOutcome;
  reason?: string;
  index?: StaticIndex;
}

export interface StaticPacksDeps {
  clock: Clock;
  /** The IndexedDB face: pack bodies and the records. */
  kv: Pick<KvStore, 'get' | 'put'>;
  log: Log;
  /** A region's baked baseline, raw (the bundled seed for the default region); null or a rejection when there is none. */
  baseline(region: RegionId): Promise<StaticIndex | null | undefined>;
  /** Accept a raw index (null when its format is not supported). */
  migrate(raw: StaticIndex | null | undefined): PackMigration | null;
  /** Whether `next` may replace `active` (data/cache's `refreshOutcome`: counts within ±20 %, no source lost). Null when it may. */
  judge(next: StaticIndex, active: StaticIndex | undefined): string | null;
  /** The pack host, or null while none publishes packs. */
  publisher: PackPublisher | null;
}

/** The default region's bodies keep the keys the index cache had, so an older bundle (an OTA rollback) still finds its cache. */
const activeKey = (region: RegionId) => (region === DEFAULT_REGION ? 'static-v1' : `static-v1:${region}`);
const previousKey = (region: RegionId) => (region === DEFAULT_REGION ? 'static-prev-v1' : `static-prev-v1:${region}`);
export const PACK_RECORDS_KEY = 'static-packs-v1';

export class StaticPacks {
  /** The packs loaded, one per region, in the order they were ensured. */
  readonly loaded: ReadStore<readonly PackRef[]>;
  private readonly l: Store<readonly PackRef[]>;
  private records: Record<RegionId, PackRecord> | null = null;
  private readonly checks = new Map<RegionId, Promise<PackCheck>>();

  constructor(private readonly deps: StaticPacksDeps) {
    this.l = store<readonly PackRef[]>([]);
    this.loaded = { get: this.l.get, subscribe: this.l.subscribe };
  }

  /** The records, read once per instance (a crash-safe attempt time needs them before each check). */
  private async readRecords(): Promise<Record<RegionId, PackRecord>> {
    if (!this.records) this.records = (await this.deps.kv.get<Record<RegionId, PackRecord>>(PACK_RECORDS_KEY)) ?? {};
    return this.records;
  }
  /** Record writes run one after another, each on the latest records, so two patches never overwrite each other. */
  private writes: Promise<unknown> = Promise.resolve();
  private writeRecord(region: RegionId, patch: Partial<PackRecord>): Promise<PackRecord> {
    const write = this.writes.then(() => this.patchRecord(region, patch));
    this.writes = write.catch(() => {});
    return write;
  }
  private async patchRecord(region: RegionId, patch: Partial<PackRecord>): Promise<PackRecord> {
    const records = await this.readRecords();
    const prev: PackRecord = records[region] ?? {
      activeVersion: '',
      activeBuiltAt: 0,
      previousVersion: null,
      lastAttemptAt: null,
      lastOutcome: null,
      lastSuccessAt: null,
    };
    const next = { ...prev, ...patch };
    this.records = { ...records, [region]: next };
    await this.deps.kv.put(PACK_RECORDS_KEY, this.records);
    return next;
  }
  async record(region: RegionId): Promise<PackRecord | undefined> {
    return (await this.readRecords())[region];
  }

  /**
   * Load the packs covering these regions: the active one, else the previous (last good), else the baseline. Never downloads. A region
   * with none of them is left out (it reads as "not loaded", never "no service"). Already loaded regions are loaded again.
   */
  async ensure(regions: readonly RegionId[]): Promise<LoadedPack[]> {
    const out: LoadedPack[] = [];
    for (const region of regions) {
      const [records, active] = await Promise.all([this.readRecords(), this.deps.kv.get<StaticIndex>(activeKey(region))]);
      const record = records[region];
      let loaded = this.loadedFrom(region, 'active', active, record && { version: record.activeVersion, builtAt: record.activeBuiltAt });
      if (!loaded) {
        const previous = await this.deps.kv.get<StaticIndex>(previousKey(region));
        const known = record?.previousVersion ? { version: record.previousVersion, builtAt: record.previousBuiltAt ?? NaN } : undefined;
        loaded = this.loadedFrom(region, 'previous', previous, known);
        if (loaded) this.deps.log.line('pack repaired from the previous version', undefined, { region });
      }
      if (!loaded) {
        const baseline = await this.deps.baseline(region).catch(() => null); // no readable baseline: not loaded
        loaded = this.loadedFrom(region, 'baseline', baseline);
      }
      if (loaded) out.push(loaded);
    }
    const refs = new Map(this.l.get().map(r => [r.region, r]));
    for (const p of out) refs.set(p.region, p.ref);
    this.l.set([...refs.values()]);
    return out;
  }
  private loadedFrom(
    region: RegionId,
    origin: PackOrigin,
    raw: StaticIndex | null | undefined,
    known?: { version: string; builtAt: number },
  ): LoadedPack | null {
    const migration = raw ? this.deps.migrate(raw) : null;
    if (!migration) return null;
    // A recorded version names this body only when it was built at the recorded time: an older bundle (an OTA rollback) may have
    // written the body since, and a cache from before packs has no record.
    const named = known?.version && known.builtAt === migration.index.builtAt ? known.version : undefined;
    const ref = packRef(region, migration.index, named);
    return { region, origin, migration, ref };
  }

  /**
   * Make `index` the region's active pack: the one it replaces is kept as the previous (last good), both on the device. `replaced` is
   * the index in use before (it may have come from the baseline, which is not on the device yet).
   */
  async activate(region: RegionId, index: StaticIndex, replaced: StaticIndex | undefined, version?: string): Promise<PackRef> {
    const ref = packRef(region, index, version);
    const record = await this.record(region);
    if (replaced && replaced.builtAt !== index.builtAt) await this.deps.kv.put(previousKey(region), replaced);
    await this.deps.kv.put(activeKey(region), index);
    await this.writeRecord(region, {
      activeVersion: ref.version,
      activeBuiltAt: index.builtAt,
      previousVersion: replaced
        ? (record?.activeBuiltAt === replaced.builtAt && record.activeVersion) || packRef(region, replaced).version
        : null,
      previousBuiltAt: replaced?.builtAt,
    });
    this.l.set([...this.l.get().filter(r => r.region !== region), ref]);
    return ref;
  }
  /** Write the active pack again in place (an old cache brought up to the current format), with no other change. */
  /** The active pack was unreadable and the previous one loaded: it becomes the active one again (the repair, R8). */
  async promotePrevious(region: RegionId, index: StaticIndex): Promise<void> {
    const record = await this.record(region);
    await this.deps.kv.put(activeKey(region), index);
    await this.writeRecord(region, {
      activeVersion:
        record?.previousBuiltAt === index.builtAt && record.previousVersion ? record.previousVersion : packRef(region, index).version,
      activeBuiltAt: index.builtAt,
    });
  }
  /** Record the app version that loaded the region (a launch from the baseline itself has nothing newer to compare). */
  async noteAppVersion(region: RegionId, appVersion: string): Promise<void> {
    if ((await this.record(region))?.appVersion !== appVersion) await this.writeRecord(region, { appVersion });
  }
  async rewriteActive(region: RegionId, index: StaticIndex): Promise<void> {
    await this.deps.kv.put(activeKey(region), index);
  }

  /**
   * A newer baked baseline after an app update (R8): when the app version differs from the one that last loaded the region, the
   * baseline is read and returned if it was built after `active`; the caller judges and activates it. At most once per app version.
   */
  async newerBaseline(region: RegionId, active: StaticIndex, appVersion: string): Promise<PackMigration | null> {
    const record = await this.record(region);
    if (!appVersion || record?.appVersion === appVersion) return null;
    await this.writeRecord(region, { appVersion });
    const baseline = this.deps.migrate(await this.deps.baseline(region).catch(() => null));
    return baseline && baseline.index.builtAt > active.builtAt ? baseline : null;
  }

  /** The loaded regions whose daily check is due now (none without a publisher). */
  async refreshDue(now: number): Promise<RegionId[]> {
    if (!this.deps.publisher) return [];
    const records = await this.readRecords();
    return this.l
      .get()
      .map(r => r.region)
      .filter(region => packCheckIn(records[region], now) === 0);
  }
  /** Milliseconds until the next loaded region's check is due, or null without a publisher or a loaded pack. */
  async nextCheckIn(now: number): Promise<number | null> {
    if (!this.deps.publisher || !this.l.get().length) return null;
    const records = await this.readRecords();
    return Math.min(...this.l.get().map(r => packCheckIn(records[r.region], now)));
  }

  /**
   * The daily check of one region (R4): one at a time (a second caller joins it). Its attempt is recorded before the manifest is asked
   * for. The pack is downloaded only when the version offered differs from the active one, validated (R7, then `judge` against
   * `active`), and activated; anything else keeps the active pack (R8). Never rejects.
   */
  check(region: RegionId, active: StaticIndex | undefined, signal?: AbortSignal): Promise<PackCheck> {
    const running = this.checks.get(region);
    if (running) return running;
    const run = this.runCheck(region, active, signal).finally(() => this.checks.delete(region));
    this.checks.set(region, run);
    return run;
  }
  private async runCheck(region: RegionId, active: StaticIndex | undefined, signal?: AbortSignal): Promise<PackCheck> {
    const { publisher, clock, log } = this.deps;
    if (!publisher) return { region, outcome: 'failed', reason: 'no publisher' };
    const record = await this.writeRecord(region, { lastAttemptAt: clock.now() });
    const done = async (outcome: PackOutcome, reason?: string, index?: StaticIndex): Promise<PackCheck> => {
      const succeeded = outcome === 'unchanged' || outcome === 'activated';
      await this.writeRecord(region, { lastOutcome: outcome, reason, ...(succeeded ? { lastSuccessAt: clock.now() } : {}) }).catch(e =>
        log.line('pack record write failed', undefined, { err: String(e).slice(0, 80) }),
      );
      log.line('pack check', undefined, { region, outcome, ...(reason ? { reason: reason.slice(0, 80) } : {}) });
      return { region, outcome, ...(reason ? { reason } : {}), ...(index ? { index } : {}) };
    };
    try {
      const manifest = await publisher.manifest(signal);
      const entry = manifest.packs.find(p => p.region === region);
      if (!entry) return done('failed', 'not published');
      if (entry.version === record.activeVersion && record.activeBuiltAt === active?.builtAt) return done('unchanged');
      const { file, sha256 } = await publisher.download(entry, signal);
      const problem = packProblem(entry, file, sha256);
      if (problem) return done('rejected', problem);
      const migration = this.deps.migrate((file as PackFile).index);
      if (!migration) return done('rejected', 'unsupported index version');
      const judged = this.deps.judge(migration.index, active);
      if (judged) return done('rejected', judged);
      await this.activate(region, migration.index, active, entry.version);
      return done('activated', undefined, migration.index);
    } catch (e) {
      return done(publisher.unreachable(e) ? 'unreachable' : 'failed', String(e));
    }
  }
}
