// services/static-catalog: the page's one owner of the stop catalog (Phase 4 step 4.4, docs/architecture/data-services.md#staticcatalog).
// It loads the static index from the data worker (loading, then ready, or failed until a retry loads it), holds the catalog built
// from it (core/catalog: the index, its places and their lookups) under a generation, and keeps a refreshed index as `latest` until the
// app adopts it at an idle moment (the adoption gate, src/app/catalog-adoption.ts, over `router.whenIdle`). It also restarts a dead
// data worker: the calls waiting on it fail at once, the worker loads its index again, and an index that differs from the one in
// use is offered like a refresh.
//
// What 4.4 does not change: the worker's cache, seed, live fallback and refresh rules; when an index is adopted (no open stop, no card
// motion; now also not while a stop's close is finishing); the Retry panel (ui/startup-error) and what it says.
//
// The worker client is taken by shape (services/ imports only core/ and ports/).

import { buildCatalog, type CatalogState } from '../core/catalog';
import { store, type ReadStore, type Store } from '../core/store';
import type { Place, StaticIndex } from '../core/types';
import type { PackRef } from '../core/packs';
import type { Clock, Log } from '../ports';

export type CatalogStatus = 'loading' | 'ready' | 'failed';

export interface CatalogView {
  status: CatalogStatus;
  /** The generation of `catalog`: 0 before the first load, then the snapshot's it was built from. */
  generation: number;
  /** The catalog in use: null until the first load; kept through a later failure (none can happen after ready today). */
  catalog: CatalogState | null;
  /** Where `catalog`'s index came from (the worker's `source`: cache, seed, live, fixture, refresh, pack, …). */
  source: string | null;
  /**
   * The region packs `catalog` was built from (step 4.4a): what a renderer's local dataset must match. Empty for the `?fixture`
   * data, and for an index a browser flow handed over in place of a refresh.
   */
  packs: readonly PackRef[];
  /** The last load's failure while `failed`. */
  error: unknown;
}

/** An index the worker sent that the app has not adopted yet. */
export interface CatalogSnapshot {
  generation: number;
  index: StaticIndex;
  source: string;
  packs: readonly PackRef[];
  /** Its places as the data worker grouped them; absent when the index came without (a browser flow's). */
  places?: readonly Place[];
}
type Loaded = { index: StaticIndex; source: string; packs?: readonly PackRef[]; places?: readonly Place[] };

export interface StaticCatalogDeps {
  /** Load the index (the worker client's init with the page's choice of data): cache, else seed, else live. Rejects when none loads. */
  init(): Promise<Loaded>;
  /** Install the handler for indexes the worker pushes after init (refreshes; browser flows call it too). */
  onIndex(fn: (index: StaticIndex, source: string, packs?: readonly PackRef[], places?: readonly Place[]) => void): void;
  /**
   * Replace the data worker with a fresh one and load its index again (the worker client's `restart`): resolves with that index, or
   * null when no load had answered yet. Waiting calls are rejected by the client.
   */
  restartWorker(reason: string): Promise<Loaded | null>;
  /** Build a catalog (default core/catalog's `buildCatalog`; the page times its parts), from the worker's grouped places where it sent them. */
  build?(index: StaticIndex, places?: readonly Place[]): CatalogState;
  clock: Clock;
  log: Log;
}

/** Restarts are spaced at least this far apart, and at most MAX_RESTARTS happen in a session: a worker that dies at once is not looped. */
export const RESTART_MIN_INTERVAL_MS = 60_000;
export const MAX_RESTARTS = 3;

export class StaticCatalog {
  readonly state: ReadStore<CatalogView>;
  readonly latest: ReadStore<CatalogSnapshot | null>;
  private readonly s: Store<CatalogView>;
  private readonly l: Store<CatalogSnapshot | null>;
  private generations = 0;
  private loading: Promise<CatalogState> | null = null;
  private restarts = 0;
  private lastRestartAt = -Infinity;
  private restarting = false;

  constructor(private readonly deps: StaticCatalogDeps) {
    this.s = store<CatalogView>({ status: 'loading', generation: 0, catalog: null, source: null, packs: [], error: null });
    this.l = store<CatalogSnapshot | null>(null);
    this.state = { get: this.s.get, subscribe: this.s.subscribe };
    this.latest = { get: this.l.get, subscribe: this.l.subscribe };
    deps.onIndex((index, source, packs, places) => this.offer(index, source, packs, places));
  }

  /** The catalog in use, or null before the first load. */
  get current(): CatalogState | null {
    return this.s.get().catalog;
  }

  /**
   * Load the index and build the catalog from it: `loading`, then `ready`, or `failed` (the promise rejects; `retry` loads again). While
   * a load runs, a second call shares it. After ready, resolves with the catalog in use. `started` is an init the page began earlier
   * (boot starts the worker's init alongside the map and builds the catalog only once the map is up); later attempts call `deps.init`.
   */
  load(started?: Promise<Loaded>): Promise<CatalogState> {
    const view = this.s.get();
    if (view.status === 'ready' && view.catalog) return Promise.resolve(view.catalog);
    if (this.loading) return this.loading;
    if (view.status !== 'loading') this.s.set({ ...view, status: 'loading', error: null });
    let attempt: Promise<Loaded>;
    try {
      attempt = started ?? this.deps.init();
    } catch (e) {
      attempt = Promise.reject(e);
    }
    const loading = attempt
      .then(({ index, source, packs = [], places }) => {
        const catalog = this.build(index, places);
        this.loading = null;
        this.s.set({ status: 'ready', generation: ++this.generations, catalog, source, packs, error: null });
        return catalog;
      })
      .catch((error: unknown) => {
        // the init failed, or its index could not be built into a catalog
        this.loading = null;
        this.s.set({ ...this.s.get(), status: 'failed', error });
        throw error;
      });
    this.loading = loading;
    return loading;
  }

  /** The Retry of a failed load: load again. The same as `load`, by name. */
  retry(): Promise<CatalogState> {
    return this.load();
  }

  /**
   * A refreshed index from the worker: kept as `latest` (a newer one supersedes it) until the app adopts it. Its generation names it
   * while it waits; adopting it gives the catalog a new one, so the catalog's generation only grows (a refresh can arrive during boot).
   */
  offer(index: StaticIndex, source: string, packs: readonly PackRef[] = [], places?: readonly Place[]): CatalogSnapshot {
    const snapshot: CatalogSnapshot = { generation: ++this.generations, index, source, packs, ...(places ? { places } : {}) };
    this.l.set(snapshot);
    return snapshot;
  }

  /**
   * Make `latest` the catalog in use, if it is still the snapshot of `generation` and the first load has finished. Returns the new
   * catalog, or null when there was nothing to adopt. `beside` is what to use of it while a stop stays open (core/catalog-beside): the
   * snapshot then stays `latest`, to be adopted whole once the stop closes.
   */
  adopt(generation: number, beside?: { index: StaticIndex; places: readonly Place[] }): CatalogState | null {
    const snapshot = this.l.get();
    if (!snapshot || snapshot.generation !== generation || this.s.get().status !== 'ready') return null;
    const { index, places } = beside ?? snapshot;
    const catalog = this.build(index, places);
    if (!beside) this.l.set(null);
    this.s.set({ status: 'ready', generation: ++this.generations, catalog, source: snapshot.source, packs: snapshot.packs, error: null });
    return catalog;
  }

  /**
   * The data worker is dead or stuck: replace it and load its index again. The new index is offered like a refresh only when it
   * is newer than the one in use and than `latest` (a fresh worker may load an older seed than a refresh the page already has); the same
   * data is not rebuilt. Spaced by RESTART_MIN_INTERVAL_MS and
   * capped at MAX_RESTARTS per session. Returns whether a restart started.
   */
  restart(reason: string): boolean {
    const now = this.deps.clock.now();
    if (this.restarting || this.restarts >= MAX_RESTARTS || now - this.lastRestartAt < RESTART_MIN_INTERVAL_MS) return false;
    this.restarting = true;
    this.restarts++;
    this.lastRestartAt = now;
    this.deps.log.line('data worker restart', undefined, { reason, n: this.restarts });
    let reload: Promise<Loaded | null>;
    try {
      reload = this.deps.restartWorker(reason);
    } catch (e) {
      reload = Promise.reject(e);
    }
    reload
      .then(
        got => {
          if (!got) return;
          const newest = Math.max(this.s.get().catalog?.index.builtAt ?? -Infinity, this.l.get()?.index.builtAt ?? -Infinity);
          if (got.index.builtAt > newest) this.offer(got.index, got.source, got.packs, got.places);
        },
        e => this.deps.log.line('data worker restart failed', undefined, { err: String(e).slice(0, 80) }),
      )
      .finally(() => (this.restarting = false));
    return true;
  }

  private build(index: StaticIndex, places?: readonly Place[]): CatalogState {
    return this.deps.build ? this.deps.build(index, places) : buildCatalog(index, undefined, places);
  }
}
