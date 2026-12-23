// services/arrivals: the page's one way to ETAs (step 4.5, docs/architecture/data-services.md#arrivals). Screens ask it for a watch per
// on-screen need; each watch is a poll loop with a purpose, publishes an `ArrivalsView` with the result's per-city `FeedClock`s
// (core/eta-clock), and keeps the loop's callbacks for the screens that still paint from them. One-off requests (the route's loop rows)
// and the warm-up prefetch go through it too.
//
// What 4.5 does not change yet (recorded in the plan row): the screens still decide when a watch runs, pauses and retries (`start`,
// `stop`, `setPaused`, `retryNow` after `connectionRestored`); the demand reducer takes that over in 4.6. The zero-state sheet's live
// times are a `home` watch since step 6.2 (features/home/view); the stop's session is features/stop/arrivals (step 4.8). The loop's mechanics
// (cadence from the source clock, backoff, single-flight, visibility) stay in data/poller, and the gates in the data worker.
//
// The poll loop and the worker client are taken by shape (services/ imports only core/ and ports/).

import { cityOf, feedClocksOf, type FeedClock } from '../core/eta-clock';
import { store, type ReadStore, type Store } from '../core/store';
import type { ArrivalScope, ArrivalsResult, City, Id } from '../core/types';
import type { Log } from '../ports';

/** Who a watch is for. A route watch keeps the loop's cadence floor even when a clock moved recently. */
export type ArrivalsPurpose = 'stop' | 'route' | 'home';
/** What a manual refresh asked for, and whether it started a request (data/poller's RefreshResult). */
export type ArrivalsRefresh = 'started' | 'busy' | 'backoff' | 'inactive';

/** data/poller's PollerState, by shape. */
export type ArrivalsLoopState =
  | { phase: 'loading'; manual: boolean }
  | { phase: 'result'; result: ArrivalsResult; unchanged: boolean; manual: boolean }
  | { phase: 'error'; error: unknown; retryAt: number; manual: boolean };

/** data/poller's Poller, by shape: cadence from the source clock, backoff, single-flight, visibility and stopped-request invalidation. */
export interface ArrivalsLoop {
  readonly retryAt: number | null;
  start(): void;
  stop(): void;
  setPaused(paused: boolean): void;
  refresh(manual?: boolean, clearFeeds?: () => void): ArrivalsRefresh;
  retryNow(): ArrivalsRefresh;
}

export interface ArrivalsDeps {
  /** The arrivals for these locations (the data worker client's `arrivals`, read at each call). */
  fetch(locationIds: Id[], scope?: ArrivalScope): Promise<ArrivalsResult>;
  /** Start the ETA downloads for these locations early; nothing is awaited. */
  prefetch(locationIds: Id[]): void;
  /** The device is back online, or the rider pressed Retry: clear the feeds' failure backoff (the worker's gates). */
  connectionRestored(): void;
  /** A poll loop around `fetch` (data/poller's `new Poller(fetch, onResult, onError, onState, minimumDelayMs, ports, city)`). `city` dates a
   *  result with no rows for the loop's cadence and its "unchanged" verdict, as it does for the watch's clocks. */
  loop(
    fetch: () => Promise<ArrivalsResult>,
    onResult: (r: ArrivalsResult, meta: { unchanged: boolean }) => void,
    onError: (e: unknown, meta: { retryAt: number }) => void,
    onState: (s: ArrivalsLoopState) => void,
    minimumDelayMs: number,
    city: City | undefined,
  ): ArrivalsLoop;
  /** The loop's cadence floor (data/poller MIN_DELAY_MS), which route watches keep. */
  routeFloorMs: number;
  log: Log;
}

/**
 * A watch over a set of locations, or over a composite request (the route's own rows and its loop rows, asked together). The one clock
 * of a result with no rows is dated by `city`, else by `scope`'s route's city, else as Taipei's (an unscoped request). A composite
 * request passes the scope of its main request (the route's); a stop watch passes `city` when one city's routes serve the whole stop
 * (core/eta-clock `cityOfLocations`), so an empty New Taipei result is not dated as Taipei's.
 */
export type ArrivalsWatchRequest = { purpose: ArrivalsPurpose; scope?: ArrivalScope; city?: City } & (
  { locationIds: readonly Id[] } | { fetch: () => Promise<ArrivalsResult> }
);

/** The loop's callbacks, in the order the loop calls them: `onState`, then `onResult` or `onError`. */
export interface ArrivalsHandlers {
  /** A `stop` watch starting on locations another watch (the home cards) has lately had an answer for: that answer, before the first
   *  request. It may hold other locations' rows too; how old is too old is the caller's to decide. */
  onSeed?(r: ArrivalsResult): void;
  onResult?(r: ArrivalsResult, meta: { unchanged: boolean; clocks: readonly FeedClock[] }): void;
  onError?(e: unknown, meta: { retryAt: number }): void;
  onState?(s: ArrivalsLoopState): void;
}

export interface ArrivalsView {
  phase: 'idle' | 'loading' | 'result' | 'error';
  /** The last result, kept through a failure (its rows age on their own clocks). */
  result: ArrivalsResult | null;
  /** The per-city feed clocks of `result`, with the verdict at receipt. */
  clocks: readonly FeedClock[];
  /** No feed clock `result` depends on moved since the previous result. Not a freshness verdict. */
  unchanged: boolean;
  /** The last failure, null after a result. */
  error: unknown;
  /** The failure backoff deadline (ms epoch), null after a result. */
  retryAt: number | null;
  /** The last request was a manual refresh. */
  manual: boolean;
}

export interface ArrivalsWatch {
  readonly purpose: ArrivalsPurpose;
  readonly state: ReadStore<ArrivalsView>;
  /** The loop's failure backoff deadline. */
  readonly retryAt: number | null;
  start(): void;
  stop(): void;
  setPaused(paused: boolean): void;
  /** ↻ or Retry: asks now, also during a backoff, at most once every few seconds (data/poller PRESS_MS). Never overlaps a request. */
  refresh(manual?: boolean): ArrivalsRefresh;
  /** Back online (after `ArrivalsService.connectionRestored`): poll now. */
  retryNow(): ArrivalsRefresh;
}

const IDLE: ArrivalsView = { phase: 'idle', result: null, clocks: [], unchanged: false, error: null, retryAt: null, manual: false };

class Watch implements ArrivalsWatch {
  readonly state: ReadStore<ArrivalsView>;
  private readonly view: Store<ArrivalsView> = store(IDLE);
  private readonly loop: ArrivalsLoop;
  private clocks: { result: ArrivalsResult; clocks: readonly FeedClock[] } | null = null;

  constructor(
    readonly purpose: ArrivalsPurpose,
    fetch: () => Promise<ArrivalsResult>,
    private readonly city: City | undefined,
    h: ArrivalsHandlers,
    minimumDelayMs: number,
    private readonly d: ArrivalsDeps,
    private readonly seed?: () => void,
  ) {
    this.state = { get: this.view.get, subscribe: this.view.subscribe };
    this.loop = d.loop(
      fetch,
      (r, meta) => h.onResult?.(r, { unchanged: meta.unchanged, clocks: this.clocksOf(r) }),
      (e, meta) => h.onError?.(e, meta),
      s => {
        // The screen's callback runs even if a subscriber of the view throws (the loop logs that error).
        try {
          this.view.update(v => {
            if (s.phase === 'loading') return { ...v, phase: 'loading', manual: s.manual };
            if (s.phase === 'error') return { ...v, phase: 'error', error: s.error, retryAt: s.retryAt, manual: s.manual };
            const clocks = this.clocksOf(s.result);
            return { phase: 'result', result: s.result, clocks, unchanged: s.unchanged, error: null, retryAt: null, manual: s.manual };
          });
        } finally {
          h.onState?.(s);
        }
      },
      minimumDelayMs,
      city,
    );
  }
  /** One list per result, so the view and `onResult` share it. */
  private clocksOf(r: ArrivalsResult): readonly FeedClock[] {
    if (this.clocks?.result !== r) this.clocks = { result: r, clocks: feedClocksOf(r, r.arrivals, this.city) };
    return this.clocks.clocks;
  }
  get retryAt() {
    return this.loop.retryAt;
  }
  start() {
    this.seed?.();
    this.loop.start();
  }
  stop() {
    this.loop.stop();
    this.view.update(v => (v.phase === 'idle' ? v : { ...v, phase: 'idle' }));
  }
  setPaused(paused: boolean) {
    this.loop.setPaused(paused);
  }
  refresh(manual?: boolean) {
    return this.loop.refresh(manual, () => this.d.connectionRestored());
  }
  retryNow() {
    return this.loop.retryNow();
  }
}

export class ArrivalsService {
  /** The last complete unscoped answer, and the locations asked for: what `onSeed` hands on. */
  private latest: { ids: ReadonlySet<Id>; result: ArrivalsResult } | null = null;

  constructor(private readonly d: ArrivalsDeps) {}

  /** One request, outside any watch (the route's loop rows). */
  fetch(locationIds: readonly Id[], scope?: ArrivalScope): Promise<ArrivalsResult> {
    return this.ask([...locationIds], scope);
  }
  private async ask(ids: Id[], scope?: ArrivalScope): Promise<ArrivalsResult> {
    const r = await this.d.fetch(ids, scope);
    // A partial answer is no better to open a stop on than the loading line.
    if (!scope && !r.sourcePending && !r.intercityPending && !r.failedSources?.length) this.latest = { ids: new Set(ids), result: r };
    return r;
  }
  /** Warm the feeds for a place about to open; the first poll then reuses the download. A failure is that poll's to report. */
  prefetch(locationIds: readonly Id[]): void {
    this.d.prefetch([...locationIds]);
  }
  /** The device is back online: clear the feeds' backoff, so the watches' `retryNow` can download at once. */
  connectionRestored(): void {
    this.d.connectionRestored();
  }
  /** A poll loop for one on-screen need. It does not start until `start()`. */
  watch(req: ArrivalsWatchRequest, handlers: ArrivalsHandlers = {}): ArrivalsWatch {
    const minimumDelayMs = req.purpose === 'route' ? this.d.routeFloorMs : 0;
    const city = req.scope ? cityOf(req.scope) : req.city;
    if ('fetch' in req) return new Watch(req.purpose, req.fetch, city, handlers, minimumDelayMs, this.d);
    const ids = [...req.locationIds],
      log = this.d.log;
    const fetch = async () => {
      const t = log.mark();
      const r = await this.ask(ids, req.scope);
      log.line(`arrivals round trip (${req.purpose})`, t);
      return r;
    };
    const seed = () => {
      if (req.purpose === 'stop' && this.latest && ids.every(id => this.latest!.ids.has(id))) handlers.onSeed?.(this.latest.result);
    };
    return new Watch(req.purpose, fetch, city, handlers, minimumDelayMs, this.d, seed);
  }
}
