// The page's side of the scheduled regions (core/sched-regions.ts, docs/architecture/data-services.md "Scheduled regions on demand"):
// which regions to ask the data core for, and when. The map coming to rest asks for the regions in view (debounced, from
// REGION_MIN_ZOOM up); boot asks for the regions owning the rider's favourites and a deep link's id, and waits a bounded time for the
// link's region to reach the catalog before the link is resolved. The index with the regions laid arrives like any refreshed index,
// through the catalog adoption gate. The worker keeps the regions it loaded; after a worker restart the catalog lacks them, and
// `catalogChanged` asks for the last set again.
import { regionManifest, regionsInView, regionsOfIds, type Bounds, type SchedRegion } from '../core/sched-regions';
import type { Cancel, Log, Scheduler } from '../ports';

/** How long the map waits after coming to rest before asking for its regions. */
export const REGION_VIEW_DEBOUNCE_MS = 400;
/** The longest boot waits for a deep link's region before resolving the link without it. */
export const REGION_LINK_WAIT_MS = 5000;

export interface SchedRegionsDeps {
  /** The manifest, raw (`geo/sched/regions.json`); a missing file is no regions. Rejects on a network failure (asked again later). */
  manifest(): Promise<unknown>;
  /** Ask the data core for these regions (DataClient.ensureRegions); resolves after the index with them laid was posted. */
  ensure(ids: string[]): Promise<{ loaded: string[] }>;
  /** The regions laid over the catalog in use (`index.intercity.regions`). */
  laid(): readonly string[];
  /** Called on each change of the catalog in use. */
  onCatalog(fn: () => void): Cancel;
  scheduler: Pick<Scheduler, 'after'>;
  log: Log;
}

export class SchedRegions {
  private manifestP: Promise<SchedRegion[]> | null = null;
  private viewTimer: Cancel | null = null;
  /** The regions the last call asked for and got: asked again when the catalog in use lacks one (a restarted worker). */
  private wanted: string[] = [];
  private asking: Promise<unknown> | null = null;

  constructor(private readonly d: SchedRegionsDeps) {}

  /** The manifest's regions, read once; a failed read is forgotten. */
  regions(): Promise<SchedRegion[]> {
    return (this.manifestP ??= this.d.manifest().then(regionManifest, e => {
      this.d.log.line('regions manifest unavailable', undefined, { err: String(e).slice(0, 80) });
      this.manifestP = null;
      return [];
    }));
  }

  /** The map came to rest: after REGION_VIEW_DEBOUNCE_MS without another move, ask for the regions in view. */
  viewChanged(bounds: Bounds | null, zoom: number): void {
    this.viewTimer?.();
    this.viewTimer = this.d.scheduler.after(REGION_VIEW_DEBOUNCE_MS, () => {
      this.viewTimer = null;
      void this.regions().then(rs => this.ask(regionsInView(rs, bounds, zoom)));
    });
  }

  /** Ask for the regions owning these ids (route, stop, location or place ids); not awaited by callers that need not wait. */
  async ensureForIds(ids: readonly string[]): Promise<string[]> {
    const want = regionsOfIds(await this.regions(), ids);
    if (want.length) await this.ask(want);
    return want;
  }

  /**
   * Ask for the regions owning these ids and wait, at most `waitMs`, until the catalog in use has the ones that loaded: then a deep
   * link to them resolves. Resolves either way (a region that did not load leaves the link unresolved, as an unknown id).
   */
  async ensureForLink(ids: readonly string[], waitMs = REGION_LINK_WAIT_MS): Promise<void> {
    let timer: Cancel | null = null;
    let stop: Cancel | null = null;
    const deadline = new Promise<void>(resolve => (timer = this.d.scheduler.after(waitMs, resolve)));
    const ready = (async () => {
      const want = regionsOfIds(await this.regions(), ids);
      if (!want.length) return;
      const { loaded } = await this.ask(want);
      const laid = () => loaded.every(id => this.d.laid().includes(id));
      if (laid()) return;
      await new Promise<void>(resolve => (stop = this.d.onCatalog(() => laid() && resolve())));
    })().catch(() => {});
    await Promise.race([ready, deadline]);
    (timer as Cancel | null)?.();
    (stop as Cancel | null)?.();
  }

  /** The catalog in use changed: if it lacks a region the last call asked for (the worker restarted), ask again. */
  catalogChanged(): void {
    if (this.asking || !this.wanted.length) return;
    const laid = this.d.laid();
    if (this.wanted.some(id => !laid.includes(id))) void this.ask(this.wanted, true);
  }

  private async ask(ids: string[], again = false): Promise<{ loaded: string[] }> {
    if (!ids.length) return { loaded: [] };
    const p = this.d.ensure(ids).catch(e => {
      this.d.log.line('regions not loaded', undefined, { regions: ids.join(','), err: String(e).slice(0, 80) });
      return { loaded: [] as string[] };
    });
    this.asking = p;
    try {
      const got = await p;
      if (!again) this.wanted = got.loaded;
      return got;
    } finally {
      if (this.asking === p) this.asking = null;
    }
  }

  dispose(): void {
    this.viewTimer?.();
    this.viewTimer = null;
  }
}
