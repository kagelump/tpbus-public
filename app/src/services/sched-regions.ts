// The page's side of the scheduled regions (core/sched-regions.ts, docs/architecture/data-services.md "Scheduled regions on demand"):
// which regions to ask the data core for, and when. Every ask names the pinned regions, those serving what the rider has on screen or
// saved (`pinnedIds`: the favourites, the open route, the open stop), plus the regions of the map's view (when it comes to rest,
// debounced, from REGION_MIN_ZOOM up, at most REGION_VIEW_MAX and never more than MAX_REGIONS with the pinned ones) and those of the place
// the zero-state sheet ranks from (`near`), which need not be on the map: the sheet lists you while the map shows another city. The core drops
// only regions an ask does not name, so a pinned region is never dropped from under the screen. Boot asks once the data is there; a
// deep link's region is asked with the rest and the link waits a bounded time for it to reach the catalog before it is resolved. The
// index with the regions laid arrives like any refreshed index, through the catalog adoption gate. A restarted worker has no regions:
// `catalogChanged` asks again for the last set when the catalog in use lacks one. A region (or the manifest) that did not load is asked
// for again with a growing wait, when the connection is back, and when the rider says so (`retry`); until then `failedAt` says that a
// place's stops are not all there.
import {
  MAX_REGIONS,
  NO_REGIONS,
  REGION_MIN_ZOOM,
  REGION_VIEW_MAX,
  regionManifest,
  regionsInView,
  regionsOfIds,
  type Bounds,
  type Regions,
} from '../core/sched-regions';
import { inTaiwan, type LatLon } from '../core/nearby';
import type { Cancel, Log, Scheduler } from '../ports';

/** How long the map waits after coming to rest before asking for its regions. */
export const REGION_VIEW_DEBOUNCE_MS = 400;
/** The longest boot waits for a deep link's region before resolving the link without it. */
export const REGION_LINK_WAIT_MS = 5000;
/** The wait before a failed region is asked for again: doubled after each failure in a row, up to the maximum. */
export const REGION_RETRY_MIN_MS = 5000;
export const REGION_RETRY_MAX_MS = 5 * 60_000;
/** The shortest time a retry the rider asked for shows as running. */
export const REGION_RETRY_SHOWN_MS = 600;

/** The manifest in an answer to its download: none where there is no such file; a server's own failure rejects, to be asked again. */
export const manifestOf = (r: Response): Promise<unknown> | null =>
  r.ok ? r.json().catch(() => null) : r.status < 500 ? null : Promise.reject(new Error(`HTTP ${r.status}`));

const pointBounds = (lon: number, lat: number): Bounds => ({ west: lon, south: lat, east: lon, north: lat });

export interface SchedRegionsDeps {
  /** The manifest, raw (`geo/sched/regions.json`); a missing file is no regions. Rejects on a network failure (asked again later). */
  manifest(): Promise<unknown>;
  /** Ask the data core for these regions (DataClient.ensureRegions); resolves after the index with them laid was posted. */
  ensure(ids: string[]): Promise<{ loaded: string[]; none?: boolean }>;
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
  /** Where the zero-state sheet ranks from (`near`). */
  private at: LatLon | null = null;
  /** The regions the last ask named: asked again when the catalog in use lacks one (a restarted worker). Kept when an ask fails. */
  private wanted: string[] = [];
  private asking = 0;
  /** An ask has been answered, or named no region. */
  private answered = false;
  /** The manifest once read, for `arriving` and `failedAt`. */
  private known = NO_REGIONS;
  private manifestFailed = false;
  /** Regions whose last ask did not load them, oldest first. */
  private readonly failed = new Set<string>();
  /** Failures in a row, for the wait before the next retry. */
  private failures = 0;
  private retryTimer: Cancel | null = null;
  private retrying = false;

  constructor(private readonly d: SchedRegionsDeps) {}

  /** The manifest's regions, read once; a failed read is forgotten. */
  regions(): Promise<Regions> {
    return (this.manifestP ??= this.d.manifest().then(
      m => {
        this.manifestFailed = false;
        return (this.known = regionManifest(m));
      },
      e => {
        this.d.log.line('regions manifest unavailable', undefined, { err: String(e).slice(0, 80) });
        this.manifestP = null;
        this.manifestFailed = true;
        return NO_REGIONS;
      },
    ));
  }

  /** An ask is in flight for a region not yet laid: regions may still arrive. */
  get loading(): boolean {
    return this.asking > 0 && this.wanted.some(id => !this.d.laid().includes(id));
  }

  /**
   * Stops may still arrive for where the map is, or where the sheet ranks from: boot's first ask is not answered yet, an ask for a region
   * not yet laid waits out the debounce, or one is in flight. False again once an ask failed, so nothing says "loading" for ever.
   */
  get arriving(): boolean {
    if (!this.answered || this.loading || this.retrying) return true;
    if (!this.viewTimer) return false;
    const laid = this.d.laid();
    return [...this.inView(this.known), ...this.around(this.known)].some(id => !laid.includes(id));
  }
  /** As `arriving`, for the place the sheet ranks from alone: its own county is not all there yet. */
  get arrivingNear(): boolean {
    const laid = this.d.laid();
    return this.arriving && this.around(this.known).some(id => !laid.includes(id));
  }
  private inView({ regions }: Regions): string[] {
    return this.view ? regionsInView(regions, this.view.bounds, this.view.zoom) : [];
  }
  /** The regions whose box holds the place the sheet ranks from, without those that did not load: the retry has them. */
  private around({ regions }: Regions, max?: number): string[] {
    if (!this.at) return [];
    const open = regions.filter(r => !this.failed.has(r.id));
    return regionsInView(open, pointBounds(this.at.lon, this.at.lat), REGION_MIN_ZOOM, max);
  }

  /** Stops at `at` may be missing: a region whose box holds it did not load, or which regions there are could not be read. */
  failedAt(at: LatLon): boolean {
    if (this.manifestFailed) return inTaiwan(at.lat, at.lon);
    const laid = this.d.laid();
    return this.known.regions.some(
      ({ id, bbox: [w, s, e, n] }) => this.failed.has(id) && !laid.includes(id) && w <= at.lon && at.lon <= e && s <= at.lat && at.lat <= n,
    );
  }

  /**
   * Ask again now for what did not load (the rider's tap, the connection back); nothing when all did, or while a retry runs. The waits
   * start over. Takes at least REGION_RETRY_SHOWN_MS, so a tap that fails at once offline is still seen to have done something.
   */
  async retry(): Promise<void> {
    if (!this.missing) return;
    this.failures = 0;
    if (!this.retrying) await this.askFailed(new Promise<void>(resolve => this.d.scheduler.after(REGION_RETRY_SHOWN_MS, resolve)));
  }
  private get missing(): boolean {
    return this.manifestFailed || this.failed.size > 0;
  }
  private async askFailed(shown?: Promise<void>) {
    this.retryTimer?.();
    this.retryTimer = null;
    this.retrying = true;
    this.d.onArriving?.();
    await this.ask([...this.failed].slice(-REGION_VIEW_MAX));
    await shown;
    this.retrying = false;
    this.settle();
  }
  /**
   * Everything asked for is answered: while something is missing, a retry is due after the wait. One already due stays as it is, so asks
   * for other regions (the rider pans on) neither put it off nor lengthen the wait.
   */
  private settle() {
    if (this.retrying) return; // askFailed settles
    if (!this.missing) {
      this.retryTimer?.();
      this.retryTimer = null;
      this.failures = 0;
    } else
      this.retryTimer ??= this.d.scheduler.after(Math.min(REGION_RETRY_MIN_MS * 2 ** this.failures++, REGION_RETRY_MAX_MS), () => {
        void this.askFailed();
      });
    this.d.onSettled?.();
  }

  /** The map came to rest: after REGION_VIEW_DEBOUNCE_MS without another move, ask for the pinned regions and those in view. */
  viewChanged(bounds: Bounds | null, zoom: number, center?: readonly [number, number]): void {
    // The region under the centre when the bounds are not this view's: the map reports none until its first scene is applied, which the
    // launch's centring can beat, and on the web map a move's end is heard before its bounds are, so they can still be the last place's.
    const [lon, lat] = center ?? [];
    const here =
      lon === undefined ||
      lat === undefined ||
      (bounds && bounds.west <= lon && lon <= bounds.east && bounds.south <= lat && lat <= bounds.north)
        ? bounds
        : pointBounds(lon, lat);
    this.view = { bounds: here, zoom };
    this.askSoon();
    if (this.arriving) this.d.onArriving?.();
  }
  /** The zero-state sheet ranks from `at` now (null: from nowhere): ask for the regions there too, wherever the map is. Called while the
   *  sheet paints, so it paints nothing itself: `arriving` already says that they are on their way. */
  near(at: LatLon | null): void {
    this.at = at;
    const laid = this.d.laid();
    if (!this.viewTimer && this.around(this.known).some(id => !laid.includes(id) && !this.wanted.includes(id))) this.askSoon();
  }
  private askSoon() {
    this.viewTimer?.();
    this.viewTimer = this.d.scheduler.after(REGION_VIEW_DEBOUNCE_MS, () => {
      this.viewTimer = null;
      void this.ask();
    });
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

  /** The pinned regions, `extra`, those around the sheet's place and the view's, the last two capped so all of them stay within MAX_REGIONS
   *  (at least one for each). */
  private async ask(extra: readonly string[] = []): Promise<{ loaded: string[] }> {
    const unread = this.manifestFailed;
    const rs = await this.regions();
    const pinned = [...new Set([...extra, ...regionsOfIds(rs, this.d.pinnedIds(), this.d.laid())])];
    const room = (used: number) => Math.max(1, Math.min(REGION_VIEW_MAX, MAX_REGIONS - used));
    const kept = [...new Set([...pinned, ...this.around(rs, room(pinned.length))])];
    const inView = this.inView(rs).filter(id => !kept.includes(id));
    const ids = [...kept, ...inView.slice(0, room(kept.length))];
    if (!ids.length) {
      const first = !this.answered;
      this.answered = true;
      if ((first || unread || this.manifestFailed) && !this.asking) this.settle();
      return { loaded: [] };
    }
    this.wanted = ids;
    return this.send(ids);
  }

  private async send(ids: string[]): Promise<{ loaded: string[] }> {
    this.asking++;
    if (this.loading) this.d.onArriving?.();
    let loaded: string[] = [],
      none: boolean | undefined;
    try {
      ({ loaded, none } = await this.d.ensure(ids));
      return { loaded };
    } catch (e) {
      this.d.log.line('regions not loaded', undefined, { regions: ids.join(','), err: String(e).slice(0, 80) });
      return { loaded: [] };
    } finally {
      this.answered = true;
      for (const id of ids) {
        this.failed.delete(id);
        if (!none && !loaded.includes(id)) this.failed.add(id);
      }
      if (!--this.asking) this.settle();
    }
  }

  dispose(): void {
    this.viewTimer?.();
    this.viewTimer = null;
    this.retryTimer?.();
    this.retryTimer = null;
  }
}
