// The catalog adoption gate (Phase 4 step 4.4, docs/architecture/app-shell.md#app-level-stores): a refreshed index the StaticCatalog
// holds as `latest` replaces the catalog in use only when the router is idle (no stop open, no route card motion, no close finishing),
// because ids and places must not change under an open sheet. Before 4.4 this was main.ts's `pendingIndex` and `applyPending`.
// A snapshot that brings a region is the exception: with a scheduled stop open, its other stops are used at once and the open one is kept
// as it was (core/catalog-beside), so the rider's surroundings do not stay empty until they close the stop.
//
// It waits with `router.whenIdle`, the synchronous face of `router.idle()`: an index adopted at a settle point (a stop closing, a card
// motion ending) is in place before the code after that point runs, as `applyPending` was.
import type { CatalogState } from '../core/catalog';
import type { ReadStore } from '../core/store';
import type { Place, StaticIndex } from '../core/types';
import type { Cancel } from '../ports';
import type { CatalogSnapshot, CatalogView } from '../services/static-catalog';

export interface CatalogAdoptionDeps {
  catalog: {
    readonly state: ReadStore<CatalogView>;
    readonly latest: ReadStore<CatalogSnapshot | null>;
    adopt(generation: number, beside?: { index: StaticIndex; places: readonly Place[] }): CatalogState | null;
  };
  router: { whenIdle(fn: () => void): Cancel };
  /** The catalog in use changed: the page applies it (map places, open route, buses, the zero-state sheet). */
  applied(catalog: CatalogState): void;
  /** A snapshot arrived while the app is busy and waits for idle; the page may take what is safe under an open stop (`routeIdByPath`). */
  held?(snapshot: CatalogSnapshot): void;
  /** The place id of the stop that keeps the app busy; null when something else does (a card motion, a close finishing). */
  openStop?(): string | null;
  /** Where a snapshot that was already waiting at install is looked at (default `queueMicrotask`, after the installing code has run). */
  defer?(fn: () => void): void;
}

/** Start the gate. A snapshot already waiting is looked at on a microtask, after the code that installed the gate has run. */
export function installCatalogAdoption(d: CatalogAdoptionDeps): Cancel {
  let waiting: Cancel | null = null;
  let stopped = false;
  let seen: CatalogSnapshot | null = null;
  const adoptLatest = () => {
    const snapshot = d.catalog.latest.get();
    if (!snapshot) return;
    const catalog = d.catalog.adopt(snapshot.generation);
    if (catalog) d.applied(catalog);
  };
  const hold = (snapshot: CatalogSnapshot) => {
    d.held?.(snapshot);
    if (d.openStop?.())
      void import('../core/catalog-beside').then(
        ({ besideStop }) => {
          const inUse = d.catalog.state.get().catalog,
            open = d.openStop!();
          // adopted, superseded or the gate removed while the module loaded: nothing to do
          if (stopped || !inUse || !open || d.catalog.latest.get() !== snapshot) return;
          const beside = besideStop(inUse, snapshot, open),
            catalog = beside && d.catalog.adopt(snapshot.generation, beside);
          if (catalog) d.applied(catalog);
        },
        () => {}, // the module did not load: the snapshot waits for the stop to close
      );
  };
  const consider = (snapshot: CatalogSnapshot | null) => {
    if (stopped || !snapshot || snapshot === seen || d.catalog.state.get().status !== 'ready') return;
    seen = snapshot;
    if (waiting) {
      hold(snapshot); // already waiting: the newest snapshot is the one adopted then
      return;
    }
    let done = false;
    const cancel = d.router.whenIdle(() => {
      done = true;
      waiting = null;
      adoptLatest();
    });
    if (done) return;
    waiting = cancel;
    hold(snapshot);
  };
  const unsubscribe = d.catalog.latest.subscribe(s => consider(s));
  (d.defer ?? queueMicrotask)(() => consider(d.catalog.latest.get()));
  return () => {
    stopped = true;
    unsubscribe();
    waiting?.();
    waiting = null;
  };
}
