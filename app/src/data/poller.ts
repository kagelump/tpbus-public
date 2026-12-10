import type { ArrivalsResult, City } from '../core/types';
import { cityClocks } from '../core/present';
import type { Cancel, Clock, Presence, Scheduler } from '../ports';
import { liveClock, liveScheduler } from '../platform/clock';
import { livePresence } from '../platform/presence';
import { work } from '../measurement/work';
export const MIN_DELAY_MS = 20_000,
  /** How often to poll while the feed keeps publishing: the freshness target. Shown data is at most about this old plus the
   *  feed's publish lag. A data and request-volume choice: 30 s is about 2x the requests of the old fixed ~62 s. */
  POLL_PERIOD_MS = 30_000,
  /** Wait this long past the feed's next expected clock: it appears in the blob ~2-3 s after its UpdateTime (launch-load-reliability.md M3). */
  PUBLISH_MARGIN_MS = 5_000,
  /** A learned source period is capped here, so a feed that once published slowly is still checked at least this often. */
  MAX_SOURCE_PERIOD_MS = 120_000,
  /** Retry when no clock moved: the feed is a little late. */
  UNCHANGED_RETRY_MS = 15_000,
  /** Retry when no clock moved and the newest is older than MAX_SOURCE_PERIOD_MS: the feed has stalled, so ask about once a minute. */
  STALLED_RETRY_MS = 60_000,
  /** After a result built while a feed was still downloading. The gates share that download and reuse the other feed, so asking again costs no request. */
  PENDING_RETRY_MS = 2_000;
/** Clock steps FeedCadence remembers per feed clock. */
const STEP_WINDOW = 8;
/** The feed clocks a result depends on: Taipei's and/or New Taipei's, for the cities its arrivals come from (null where unknown). With no
 *  arrivals, `city`'s clock (the watch's one city; Taipei's when there is none), so an empty New Taipei result never follows Taipei's. */
export const feedClocks = (res: ArrivalsResult | null, city?: City): (number | null)[] | null =>
  res ? cityClocks(res, res.arrivals, city) : null;
/** No feed clock moved between two results. An unknown clock is never read as "unchanged". */
export function clocksUnchanged(prev: (number | null)[] | null, cur: (number | null)[] | null): boolean {
  return !!prev && !!cur && prev.length === cur.length && cur.every((c, i) => c !== null && c === prev[i]);
}

/**
 * How often each feed clock (by position in `feedClocks`) publishes, when it is slower than our polling. Only a clock step that spans a
 * poll which saw that clock stand still is evidence of a slow feed: a feed at least as fast as our polls moves on every poll, and its
 * steps only echo our own poll gap (learning from those would feed our own delay back into the schedule). The period is the smallest
 * such step among the last STEP_WINDOW steps, so after that many polls on a learned schedule it expires and is checked again.
 */
export class FeedCadence {
  private steps: (number | null)[][] = [];
  private still: boolean[] = [];
  observe(prev: (number | null)[] | null, cur: (number | null)[] | null) {
    if (!prev || !cur || prev.length !== cur.length) return;
    cur.forEach((c, i) => {
      const p = prev[i];
      if (c === null || p === null || p === undefined) return;
      if (c === p) this.still[i] = true;
      else if (c > p) {
        const s = (this.steps[i] ??= []);
        s.push(this.still[i] ? c - p : null);
        if (s.length > STEP_WINDOW) s.shift();
        this.still[i] = false;
      }
    });
  }
  /** Each clock's learned period (ms, capped at MAX_SOURCE_PERIOD_MS), null when it has shown no sign of being slower than our polls. */
  periods(): (number | null)[] {
    return Array.from(this.steps, s => {
      const slow = (s ?? []).filter((x): x is number => x !== null);
      return slow.length ? Math.min(MAX_SOURCE_PERIOD_MS, ...slow) : null;
    });
  }
  reset() {
    this.steps = [];
    this.still = [];
  }
}
/** What the poller has learned about the feeds (FeedCadence). */
export interface Cadence {
  periods?: readonly (number | null)[];
}

/**
 * When to fetch next. While the feed keeps publishing: every POLL_PERIOD_MS, but never before the feed's next expected clock (its
 * learned period after the clock that moved, plus PUBLISH_MARGIN_MS), so a feed slower than our target is asked right after it
 * publishes instead of twice per update. If no clock moved, retry after UNCHANGED_RETRY_MS, or STALLED_RETRY_MS once the newest clock
 * is older than any period we would believe (a stalled feed is asked about once a minute); almost at once if the result was built
 * before one of its feeds had arrived (`sourcePending`, `intercityPending`). At a stop served by both cities either feed moving is a change, and the schedule follows Taipei's clock when it
 * moved, New Taipei's when only it moved, so a clock that stands still (a New Taipei snapshot whose estimates did not change, a
 * stalled feed) never holds polling back.
 */
export function nextDelay(
  res: ArrivalsResult | null,
  prevClocks: (number | null)[] | null,
  now: number,
  jitter = Math.random(),
  city?: City,
  cadence: Cadence = {},
): number {
  const clocks = feedClocks(res, city) ?? [],
    known = clocks.filter((c): c is number => c !== null);
  if (res?.sourcePending || res?.intercityPending) return PENDING_RETRY_MS + jitter * 500;
  if (!known.length) return POLL_PERIOD_MS;
  if (clocksUnchanged(prevClocks, clocks))
    return (now - Math.max(...known) < MAX_SOURCE_PERIOD_MS ? UNCHANGED_RETRY_MS : STALLED_RETRY_MS) + jitter * 5_000;
  const sameShape = !!prevClocks && prevClocks.length === clocks.length,
    moved = clocks.findIndex((c, i) => c !== null && (!sameShape || c !== prevClocks![i])),
    at = moved >= 0 ? moved : clocks.indexOf(Math.max(...known)),
    period = cadence.periods?.[at] ?? null,
    nextPublish = period === null ? -Infinity : clocks[at]! + period + PUBLISH_MARGIN_MS;
  return Math.max(POLL_PERIOD_MS, nextPublish - now) + jitter * 5_000;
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
  private cadence = new FeedCadence();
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
    this.cadence.reset();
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
    this.cadence.reset();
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
    this.cadence.observe(previousClocks, clocks);
    const cadence: Cadence = { periods: this.cadence.periods() };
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
      // the route cadence floor does not apply to a half-arrived result: the missing feed is already on its way
      this.sched(
        r.sourcePending
          ? nextDelay(r, previousClocks, this.now(), Math.random(), this.city, cadence)
          : Math.max(this.minimumDelayMs, nextDelay(r, previousClocks, this.now(), Math.random(), this.city, cadence)),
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
