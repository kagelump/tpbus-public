// features/stop/arrivals: the open stop's arrivals session (step 4.8, so the L3 kernel runs the same code as the page). One `stop`
// watch of services/arrivals per mounted place, and what the stop sheet paints from it: the last result, the last error, the ↻ button's
// phase and backoff (`refresh`), "nothing changed" (`unchanged`) and the buses inferred to have just left.
//
// Moved from main.ts (`startStopPoller`, `refreshStop`'s request and the `poller`, `pollerPlaceId`, `result`, `lastError`, `stopRefresh`,
// `stopUnchanged` and `departures` bindings) with the bodies unchanged but for the clock (a port; `Date.now` before). Since step 6.1 the
// stop session (features/stop/controller) holds it; the stop screen (features/stop/screen) decides when it starts, stops and is
// cleared, the view renders the cards (`render`), and bootstrap.ts's sheet frame handler pauses it behind a peeked sheet.

import { cityOfLocations } from '../../core/eta-clock';
import { emptyDepartureLog, observeDepartures, type DepartureLog } from '../../core/departures';
import type { RefreshState } from '../../core/refresh';
import type { ArrivalsResult, City, Id, Place, StaticIndex } from '../../core/types';
import type { Clock } from '../../ports';

/** What a manual refresh asked for, and whether it started a request (data/poller's RefreshResult). */
export type StopArrivalRefresh = 'started' | 'busy' | 'backoff' | 'inactive';

/** A watch's loop, by the shape the stop session uses (services/arrivals `ArrivalsWatch`). */
export interface StopArrivalsWatch {
  readonly retryAt: number | null;
  start(): void;
  stop(): void;
  setPaused(paused: boolean): void;
  refresh(manual?: boolean): StopArrivalRefresh;
  retryNow(): StopArrivalRefresh;
}

export interface StopArrivalsDeps {
  /** The current static index. */
  index(): Pick<StaticIndex, 'visitsByLocation'>;
  /** The mounted place's id (bootstrap.ts `place`), read when the watch answers: an answer for another place is dropped. */
  placeId(): Id | null;
  /** A `stop` watch (services/arrivals `watch`); not started. */
  watch(
    request: { purpose: 'stop'; locationIds: Id[]; city: City | undefined },
    handlers: {
      onSeed(r: ArrivalsResult): void;
      onResult(r: ArrivalsResult, meta: { unchanged: boolean }): void;
      onError(e: unknown, meta: { retryAt: number }): void;
      onState(s: { phase: string }): void;
    },
  ): StopArrivalsWatch;
  /** Paint the stop's cards after the session changed: a result, an error, or a request starting. */
  render(why: 'result' | 'error' | 'loading'): void;
  clock: Clock;
}

/** Another watch's answer older than this does not open a stop: the first poll's is worth the wait. */
const SEED_MAX_AGE_MS = 60_000;

/** `r` cut down to the rows of these locations. */
function seedFor(r: ArrivalsResult, index: Pick<StaticIndex, 'visitsByLocation'>, locationIds: readonly Id[]): ArrivalsResult {
  const keys = new Set(locationIds.flatMap(l => (index.visitsByLocation[l] ?? []).map(v => `${v.routeId}|${v.stopId}`)));
  const arrivals = r.arrivals.filter(a => keys.has(`${a.routeId}|${a.stopId}`));
  // With no Taipei row left, the result's clock is New Taipei's, as a request for these locations alone would have it.
  const ntpc = cityOfLocations(index, locationIds) === 'ntpc' ? r.ntpcSourceUpdatedAt : undefined;
  return { ...r, arrivals, ...(ntpc !== undefined ? { sourceUpdatedAt: ntpc } : {}) };
}

export class StopArrivalsController {
  private poller: StopArrivalsWatch | null = null;
  private pollerPlaceId: Id | null = null;
  private _result: ArrivalsResult | null = null;
  private _lastError: string | null = null;
  private _refresh: RefreshState | null = null;
  private _unchanged = false;
  private _departures: DepartureLog = emptyDepartureLog();

  constructor(private readonly d: StopArrivalsDeps) {}

  /** The open stop's last arrivals (kept through a failure), null before the first. */
  get result(): ArrivalsResult | null {
    return this._result;
  }
  /** The last poll error, null after a result. */
  get lastError(): string | null {
    return this._lastError;
  }
  /** The ↻ button's phase and backoff. */
  get refresh(): RefreshState | null {
    return this._refresh;
  }
  /** No feed clock the result depends on moved since the previous result. */
  get unchanged(): boolean {
    return this._unchanged;
  }
  /** Inferred recently departed buses at the open stop, reset per place. */
  get departures(): DepartureLog {
    return this._departures;
  }
  /** A watch is running (for a place, current or not). */
  get polling(): boolean {
    return this.poller !== null;
  }
  /** The place the watch polls for. */
  get placeId(): Id | null {
    return this.pollerPlaceId;
  }

  /** Watch `p`'s arrivals; a watch already running for `p` carries on. A drop-off-only stop has none to watch (nobody boards there). */
  start(p: Pick<Place, 'id' | 'locations' | 'dropOffOnly'>): void {
    if (p.dropOffOnly) return this.release();
    if (this.poller && this.pollerPlaceId === p.id) return;
    this._departures = emptyDepartureLog();
    this.poller?.stop();
    this.pollerPlaceId = p.id;
    const locationIds = p.locations.map(x => x.id);
    // A stop served by one city's routes dates an empty result by that city's feed clock. Taken from the index when the watch starts.
    const poller = this.d.watch(
      { purpose: 'stop', locationIds, city: cityOfLocations(this.d.index(), locationIds) },
      {
        onSeed: r => {
          // The home cards' answer, so the stop opens on the times just seen on its card, not on "loading". Its first poll follows.
          const age = this.d.clock.now() - r.fetchedAt;
          if (this.d.placeId() !== p.id || this._result || age < 0 || age > SEED_MAX_AGE_MS) return;
          this._result = seedFor(r, this.d.index(), locationIds);
        },
        onResult: (r, meta) => {
          // A search overlay may be active over the stop; the mounted place still owns this poller.
          if (this.d.placeId() !== p.id) return;
          this._result = r;
          this._departures = observeDepartures(this._departures, r, this.d.clock.now());
          this._lastError = null;
          this._unchanged = meta.unchanged;
          this._refresh = { phase: r.failedSources?.length ? 'partial' : r.fromReuse ? 'reused' : meta.unchanged ? 'unchanged' : 'ok' };
          this.d.render('result');
        },
        onError: (e, meta) => {
          if (this.d.placeId() !== p.id) return;
          this._lastError = String(e);
          this._refresh = { phase: 'error', retryAt: meta.retryAt };
          this.d.render('error');
        },
        onState: s => {
          if (this.d.placeId() !== p.id) return;
          if (s.phase === 'loading') {
            this._refresh = { phase: 'loading' };
            this.d.render('loading');
          }
        },
      },
    );
    this.poller = poller;
    poller.start();
  }
  /** Stop watching (the results stay until `clear`). */
  stop(): void {
    this.poller?.stop();
    this.poller = null;
    this.pollerPlaceId = null;
  }
  /** Forget the results, the error and the refresh state (another place, or none). */
  clear(): void {
    this._result = null;
    this._lastError = null;
    this._refresh = null;
    this._unchanged = false;
  }
  /** Both: the stop's session is over. */
  release(): void {
    this.stop();
    this.clear();
  }
  /** Peeked behind the map: keep the data but stop polling until reopened (core/live-demand `stopEtaNeed`). */
  setPaused(paused: boolean): void {
    this.poller?.setPaused(paused);
  }
  /** The ↻ button: asks now, also during a backoff, unless it was pressed a moment ago (`backoff`); never overlaps a request. False without a watch (nothing to paint). */
  manualRefresh(): boolean {
    const poller = this.poller;
    if (!poller) return false;
    const state = poller.refresh();
    if (state === 'started' || state === 'busy') this._refresh = { phase: 'loading' };
    else if (state === 'backoff') this._refresh = { phase: 'backoff', retryAt: poller.retryAt };
    else this._refresh = { phase: 'inactive' };
    return true;
  }
  /** Back online (after `ArrivalsService.connectionRestored`): poll now. The watch's own state callback paints "loading". */
  retryNow(): void {
    this.poller?.retryNow();
  }
}
