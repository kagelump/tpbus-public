// The page's side of the scheduled regions (core/sched-regions.ts, docs/architecture/data-services.md "Scheduled regions on demand"):
// which regions to ask the data core for, and when. Every ask names the pinned regions, those serving what the rider has on screen or
// saved (`pinnedIds`: the favourites, the open route, the open stop), plus the regions of the map's view (when it comes to rest,
// debounced, from REGION_MIN_ZOOM up, at most REGION_VIEW_MAX and never more than MAX_REGIONS with the pinned ones). The core drops
// only regions an ask does not name, so a pinned region is never dropped from under the screen. Boot asks once the data is there; a
// deep link's region is asked with the rest and the link waits a bounded time for it to reach the catalog before it is resolved. The
// index with the regions laid arrives like any refreshed index, through the catalog adoption gate. A restarted worker has no regions:
// `catalogChanged` asks again for the last set when the catalog in use lacks one.
import {
  MAX_REGIONS,
  NO_REGIONS,
  REGION_VIEW_MAX,
  regionManifest,
  regionsInView,
  regionsOfIds,
  type Bounds,
  type Regions,
} from '../core/sched-regions';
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
  /** The ids whose regions must stay loaded: the favourites, the open route, the open stop's locations. */
  pinnedIds(): readonly string[];
  /** Called on each change of the catalog in use. */
  onCatalog(fn: () => void): Cancel;
  scheduler: Pick<Scheduler, 'after'>;
  log: Log;
  /** No ask is in flight any more (`loading` turned false), or boot's first ask needed none: what said regions were loading says so no longer. */
  onSettled?(): void;
  /** The map came to rest over a region not yet laid (`arriving`), or an ask for one went out. */
  onArriving?(): void;
}

export class SchedRegions {
  private manifestP: Promise<Regions> | null = null;
  private viewTimer: Cancel | null = null;
  /** The map's view at its last rest. */
  private view: { bounds: Bounds | null; zoom: number } | null = null;
  /** The regions the last ask named: asked again when the catalog in use lacks one (a restarted worker). Kept when an ask fails. */
  private wanted: string[] = [];
  private asking = 0;
  /** An ask has been answered, or named no region. */
  private answered = false;
  /** The manifest once read, for `arriving`. */
  private known = NO_REGIONS;

  constructor(private readonly d: SchedRegionsDeps) {}

  /** The manifest's regions, read once; a failed read is forgotten. */
  regions(): Promise<Regions> {
    return (this.manifestP ??= this.d.manifest().then(
      m => (this.known = regionManifest(m)),
      e => {
        this.d.log.line('regions manifest unavailable', undefined, { err: String(e).slice(0, 80) });
        this.manifestP = null;
        return NO_REGIONS;
      },
    ));
  }

  /** An ask is in flight for a region not yet laid: regions may still arrive. */
  get loading(): boolean {
    return this.asking > 0 && this.wanted.some(id => !this.d.laid().includes(id));
  }

  /**
   * Stops may still arrive for where the map is: boot's first ask is not answered yet, the view waits out its debounce over a region not
   * yet laid, or an ask is in flight. False again once an ask failed, so nothing says "loading" for ever.
   */
  get arriving(): boolean {
    if (!this.answered || this.loading) return true;
    const laid = this.d.laid();
    return !!this.viewTimer && regionsInView(this.known.regions, this.view!.bounds, this.view!.zoom).some(id => !laid.includes(id));
  }

  /** The map came to rest: after REGION_VIEW_DEBOUNCE_MS without another move, ask for the pinned regions and those in view. */
  viewChanged(bounds: Bounds | null, zoom: number, center?: readonly [number, number]): void {
    // The map reports no bounds until its first scene is applied, which the launch's centring can beat: the region under the centre then.
    const at = center && { west: center[0], south: center[1], east: center[0], north: center[1] };
    this.view = { bounds: bounds ?? at ?? null, zoom };
    this.viewTimer?.();
    this.viewTimer = this.d.scheduler.after(REGION_VIEW_DEBOUNCE_MS, () => {
      this.viewTimer = null;
      void this.ask();
    });
    if (this.arriving) this.d.onArriving?.();
  }

  /** Ask now for the pinned regions and those of the last view (boot). */
  refresh(): Promise<{ loaded: string[] }> {
    return this.ask();
  }

  /**
   * Ask, with the rest, for the regions serving these ids (a deep link), and wait at most `waitMs` until the catalog in use has the ones
   * that loaded: then the link resolves. Resolves either way (a region that did not load leaves the link unresolved, as an unknown id).
   */
  async ensureForLink(ids: readonly string[], waitMs = REGION_LINK_WAIT_MS): Promise<void> {
    let settled = false;
    let stop: Cancel | null = null;
    let timer: Cancel | null = null;
    const deadline = new Promise<void>(resolve => (timer = this.d.scheduler.after(waitMs, resolve)));
    const ready = (async () => {
      const want = regionsOfIds(await this.regions(), ids, this.d.laid());
      if (!want.length || settled) return;
      const { loaded } = await this.ask(want);
      const linked = loaded.filter(id => want.includes(id));
      const laid = () => linked.every(id => this.d.laid().includes(id));
      if (settled || laid()) return;
      await new Promise<void>(resolve => {
        stop = this.d.onCatalog(() => laid() && resolve());
      });
    })().catch(() => {});
    await Promise.race([ready, deadline]);
    settled = true; // a `ready` still running subscribes no more
    (timer as Cancel | null)?.();
    (stop as Cancel | null)?.();
  }

  /** The catalog in use changed: if it lacks a region the last ask named (the worker restarted), ask again. */
  catalogChanged(): void {
    if (this.asking || !this.wanted.length) return;
    const laid = this.d.laid();
    if (this.wanted.some(id => !laid.includes(id))) void this.send(this.wanted);
  }

  /** The pinned regions, `extra` and the view's, the view's capped so all of them stay within MAX_REGIONS (at least one for the view). */
  private async ask(extra: readonly string[] = []): Promise<{ loaded: string[] }> {
    const rs = await this.regions();
    const pinned = [...new Set([...extra, ...regionsOfIds(rs, this.d.pinnedIds(), this.d.laid())])];
    const room = Math.max(1, Math.min(REGION_VIEW_MAX, MAX_REGIONS - pinned.length));
    const inView = this.view ? regionsInView(rs.regions, this.view.bounds, this.view.zoom, room) : [];
    const ids = [...new Set([...pinned, ...inView])];
    if (!ids.length) {
      if (!this.answered) {
        this.answered = true;
        this.d.onSettled?.();
      }
      return { loaded: [] };
    }
    this.wanted = ids;
    return this.send(ids);
  }

  private async send(ids: string[]): Promise<{ loaded: string[] }> {
    this.asking++;
    if (this.loading) this.d.onArriving?.();
    try {
      return await this.d.ensure(ids);
    } catch (e) {
      this.d.log.line('regions not loaded', undefined, { regions: ids.join(','), err: String(e).slice(0, 80) });
      return { loaded: [] };
    } finally {
      this.answered = true;
      if (!--this.asking) this.d.onSettled?.();
    }
  }

  dispose(): void {
    this.viewTimer?.();
    this.viewTimer = null;
  }
}
