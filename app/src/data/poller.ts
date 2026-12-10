import type { ArrivalsResult, City } from '../core/types';
import { cityClocks } from '../core/present';
import type { Cancel, Clock, Presence, Scheduler } from '../ports';
import { liveClock, liveScheduler } from '../platform/clock';
import { livePresence } from '../platform/presence';
import { work } from '../measurement/work';
export const MIN_DELAY_MS = 20_000,
  SOURCE_PERIOD_MS = 65_000,
  UNCHANGED_RETRY_MS = 15_000,
  /** After a result built while a feed was still downloading. The gates share that download and reuse the other feed, so asking again costs no request. */
  PENDING_RETRY_MS = 2_000;
/** The feed clocks a result depends on: Taipei's and/or New Taipei's, for the cities its arrivals come from (null where unknown). With no
 *  arrivals, `city`'s clock (the watch's one city; Taipei's when there is none), so an empty New Taipei result never follows Taipei's. */
export const feedClocks = (res: ArrivalsResult | null, city?: City): (number | null)[] | null =>
  res ? cityClocks(res, res.arrivals, city) : null;
/** No feed clock moved between two results. An unknown clock is never read as "unchanged". */
export function clocksUnchanged(prev: (number | null)[] | null, cur: (number | null)[] | null): boolean {
  return !!prev && !!cur && prev.length === cur.length && cur.every((c, i) => c !== null && c === prev[i]);
}
/**
 * When to fetch next: ~65 s after the source clock (the feeds publish a new clock every 30 s or faster, so polling ~65 s after it keeps one request about a minute; 65 s is a data and quota choice), never sooner than 20 s; retry sooner if no clock
 * moved, and almost at once if the result was built before one of its feeds had arrived (`sourcePending`, `intercityPending`). At a stop served by both cities either feed moving is a change, and the schedule follows Taipei's clock when it moved (the cadence
 * these stops always had), New Taipei's when only it moved, so a clock that stands still (a New Taipei snapshot whose estimates did not
 * change, a stalled feed) never pulls polling onto the 20 s floor.
 */
export function nextDelay(
  res: ArrivalsResult | null,
  prevClocks: (number | null)[] | null,
  now: number,
  jitter = Math.random(),
  city?: City,
): number {
  const clocks = feedClocks(res, city) ?? [],
    known = clocks.filter((c): c is number => c !== null);
  if (res?.sourcePending || res?.intercityPending) return PENDING_RETRY_MS + jitter * 500;
  if (!known.length) return 30_000;
  if (clocksUnchanged(prevClocks, clocks)) return UNCHANGED_RETRY_MS + jitter * 5_000;
  const sameShape = !!prevClocks && prevClocks.length === clocks.length,
    moved = clocks.filter((c, i): c is number => c !== null && (!sameShape || c !== prevClocks![i]));
  return Math.max(MIN_DELAY_MS, (moved[0] ?? Math.max(...known)) + SOURCE_PERIOD_MS - now) + jitter * 5_000;
}

/** What a manual refresh asked for, and whether it actually started a request. */
export type RefreshResult = 'started' | 'busy' | 'backoff' | 'inactive';
export interface PollResultMeta {
  previousSourceUpdatedAt: number | null;
  /** True only when no feed clock the result depends on advanced between two successful fetches (both cities' at a mixed stop). Not a freshness verdict. */
  unchanged: boolean;
}
export interface PollErrorMeta {
  /** Consecutive failures since the last success. */
  attempt: number;
  /** Failure backoff deadline (ms epoch); refresh() returns 'backoff' until then. */
  retryAt: number;
  retryInMs: number;
}
export type PollerState =
  | { phase: 'loading'; manual: boolean }
  | { phase: 'result'; result: ArrivalsResult; unchanged: boolean; manual: boolean }
  | { phase: 'error'; error: unknown; retryAt: number; manual: boolean };

/** The time, timers and visibility a poller runs on: the live ones by default, a VirtualClock and FakePresence in tests. */
export interface PollerPorts {
  clock: Clock;
  scheduler: Scheduler;
  presence: Presence;
}
export const LIVE_POLLER_PORTS: PollerPorts = { clock: liveClock, scheduler: liveScheduler, presence: livePresence };

export class Poller {
  private t: Cancel | undefined;
  private prev: number | null = null;
  private prevClocks: (number | null)[] | null = null;
  /** The last result was built while an intercity direction was still downloading: the next one is its completion, not a repeat. */
  private prevIntercityPending = false;
  private active = false;
  private fail = 0;
  private gen = 0;
  private inFlight = false;
  private paused = false;
  private pendingStart = false;
  private unsubscribe: Cancel | null = null;
  private backoffUntil: number | null = null;
  /** Only visibility: coming back online is retryNow()'s job (the app calls it once the worker's gate is cleared). */
  private vis = (e: string) => {
    if (e === 'hidden') this.clear();
    else if (e === 'visible') this.resume();
  };
  constructor(
    private fetcher: () => Promise<ArrivalsResult>,
    private onResult: (r: ArrivalsResult, meta: PollResultMeta) => void,
    private onError: (e: unknown, meta: PollErrorMeta) => void,
    private onState?: (s: PollerState) => void,
    private minimumDelayMs = 0,
    private ports: PollerPorts = LIVE_POLLER_PORTS,
    /** The one city a result with no rows is dated by (a stop served by one city's routes, or a route's city). */
    private city?: City,
  ) {
    this.listen();
  }
  private now() {
    return this.ports.clock.now();
  }
  private hidden() {
    return this.ports.presence.hidden();
  }

  get busy(): boolean {
    return this.inFlight;
  }
  get failureCount(): number {
    return this.fail;
  }
  get retryAt(): number | null {
    return this.backoffUntil;
  }

  /** Pause while the stop sheet is collapsed behind the map. */
  setPaused(v: boolean) {
    if (v === this.paused) return;
    this.paused = v;
    if (v) this.clear();
    else this.resume();
  }
  start() {
    if (this.active) return;
    this.active = true;
    this.gen++;
    this.prev = null;
    this.prevClocks = null;
    this.prevIntercityPending = false;
    this.fail = 0;
    this.backoffUntil = null;
    this.pendingStart = false;
    this.listen();
    if (this.inFlight) {
      this.pendingStart = true;
      return;
    } // never overlap the old lifecycle's request
    this.tick(false);
  }
  /** The request set changed: the next result must not be compared with a clock seen for a different set of locations. */
  resetSourceClock() {
    this.prev = null;
    this.prevClocks = null;
    this.prevIntercityPending = false;
  }
  stop() {
    this.active = false;
    this.gen++;
    this.pendingStart = false;
    this.clear();
    this.unlisten();
  }
  /**
   * Manual refresh/retry on the existing instance. It never overlaps an in-flight request, never
   * bypasses a failure backoff, and keeps the failure count/deadline and previous source clock.
   */
  refresh(manual = true): RefreshResult {
    if (!this.active || this.paused || this.hidden()) return 'inactive';
    if (this.inFlight) return 'busy';
    if (this.backoffUntil !== null && this.now() < this.backoffUntil) return 'backoff';
    this.clear();
    this.tick(manual);
    return 'started';
  }
  /**
   * Connectivity came back: poll now instead of waiting out a backoff earned while offline. Like refresh() it never
   * overlaps an in-flight request and does nothing while stopped, paused or hidden; unlike it, it clears this poller's own backoff
   * deadline. The failure count stays, so if the feed is still down the next backoff is longer, not reset. The worker gate's
   * backoff must be cleared first (DataClient.connectionRestored), or this poll just gets the gate's BackoffError back.
   */
  retryNow(): RefreshResult {
    if (!this.active || this.paused || this.hidden()) return 'inactive';
    if (this.inFlight) return 'busy';
    this.backoffUntil = null;
    this.clear();
    this.tick(false);
    return 'started';
  }
  private listen() {
    if (this.unsubscribe) return;
    this.unsubscribe = this.ports.presence.subscribe(this.vis);
  }
  private unlisten() {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }
  private clear() {
    this.t?.();
    this.t = undefined;
  }
  private resume() {
    if (!this.active || this.paused || this.hidden() || this.inFlight) return;
    if (this.backoffUntil !== null && this.now() < this.backoffUntil) this.sched(this.backoffUntil - this.now());
    else this.tick(false);
  }
  private emit(s: PollerState) {
    try {
      this.onState?.(s);
    } catch (e) {
      console.error('[tpbus] poller state callback failed', e);
    }
  }
  private finishTick() {
    if (!this.active) return;
    if (!this.inFlight && this.pendingStart) {
      this.pendingStart = false;
      this.tick(false);
    }
  }
  private async tick(manual: boolean) {
    this.clear();
    if (!this.active || this.hidden() || this.paused || this.inFlight) return;
    const g = this.gen;
    this.inFlight = true;
    this.pendingStart = false;
    this.emit({ phase: 'loading', manual });
    if (!this.active || g !== this.gen) {
      this.inFlight = false;
      return;
    }
    let r: ArrivalsResult;
    try {
      r = await this.fetcher();
    } catch (e) {
      this.inFlight = false;
      if (g !== this.gen) {
        this.finishTick();
        return;
      }
      this.fail++;
      // A shared gate/transport may know the real retry time (e.g. its backoff deadline); never retry sooner than it says.
      const rawHint = (e as { retryAfterMs?: unknown })?.retryAfterMs;
      const hint = typeof rawHint === 'number' && Number.isFinite(rawHint) ? Math.max(0, rawHint) : 0;
      const retryInMs = Math.max(Math.min(300_000, 10_000 * 2 ** this.fail), hint);
      const retryAt = this.now() + retryInMs;
      this.backoffUntil = retryAt;
      const meta: PollErrorMeta = { attempt: this.fail, retryAt, retryInMs };
      this.emit({ phase: 'error', error: e, retryAt, manual });
      if (!this.active || g !== this.gen) {
        this.finishTick();
        return;
      }
      try {
        this.onError(e, meta);
      } catch (callbackError) {
        console.error('[tpbus] poller error callback failed', callbackError);
      }
      if (!this.inFlight && this.active && g === this.gen) this.sched(retryInMs);
      this.finishTick();
      return;
    }
    this.inFlight = false;
    if (g !== this.gen) {
      this.finishTick();
      return;
    }
    this.fail = 0;
    this.backoffUntil = null;
    // A result after one built while an intercity direction was still downloading brings that direction: it is not "unchanged", and its
    // cadence follows the city clocks afresh rather than the quick follow-up's.
    const afterPending = this.prevIntercityPending;
    const previous = this.prev,
      previousClocks = afterPending ? null : this.prevClocks,
      clocks = feedClocks(r, this.city);
    const unchanged = clocksUnchanged(previousClocks, clocks);
    this.prev = r.sourceUpdatedAt;
    this.prevClocks = clocks;
    this.prevIntercityPending = !!r.intercityPending;
    const meta: PollResultMeta = { previousSourceUpdatedAt: previous, unchanged };
    this.emit({ phase: 'result', result: r, unchanged, manual });
    if (!this.active || g !== this.gen) {
      this.finishTick();
      return;
    }
    try {
      work('eta_apply', () => this.onResult(r, meta));
    } catch (callbackError) {
      console.error('[tpbus] poller result callback failed', callbackError);
    }
    if (!this.inFlight && this.active && g === this.gen)
      // the route cadence floor does not apply to a half-arrived result: the missing feed (a city's, or an intercity direction's first
      // Keelung eBus download) is already on its way
      this.sched(
        r.sourcePending || r.intercityPending
          ? nextDelay(r, previousClocks, this.now(), Math.random(), this.city)
          : Math.max(this.minimumDelayMs, nextDelay(r, previousClocks, this.now(), Math.random(), this.city)),
      );
    this.finishTick();
  }
  private sched(ms: number) {
    if (this.active && !this.paused && !this.hidden() && !this.inFlight)
      this.t = this.ports.scheduler.after(Math.min(ms, 2_147_483_647), () => {
        this.t = undefined;
        if (this.backoffUntil !== null && this.now() < this.backoffUntil) this.resume();
        else this.tick(false);
      });
  }
}
