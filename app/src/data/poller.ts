import type { ArrivalsResult, City } from '../core/types';
import { cityClocks } from '../core/present';
import { feedClocksOf } from '../core/eta-clock';
import type { Cancel, Clock, Presence, Scheduler } from '../ports';
import { liveClock, liveScheduler } from '../platform/clock';
import { livePresence } from '../platform/presence';
import { work } from '../measurement/work';
import { MAX_SOURCE_PERIOD_MS, STALLED_RETRY_MS, UNCHANGED_RETRY_MS } from '../core/feed-cadence';
/** The retry rules shared with the GPS poller (core/feed-cadence). */
export { MAX_SOURCE_PERIOD_MS, STALLED_RETRY_MS, UNCHANGED_RETRY_MS };
export const MIN_DELAY_MS = 20_000,
  /** How often to poll while the feed keeps publishing: the freshness target. Shown data is at most about this old plus the
   *  feed's publish lag. A data and request-volume choice: 30 s is about 2x the requests of the old fixed ~62 s. */
  POLL_PERIOD_MS = 30_000,
  /** Wait this long past the feed's next expected clock: it appears in the blob ~2-3 s after its UpdateTime (launch-load-reliability.md M3). */
  PUBLISH_MARGIN_MS = 5_000,
  /** After a result built while a feed was still downloading. The gates share that download and reuse the other feed, so asking again costs no request. */
  PENDING_RETRY_MS = 2_000;
/** Clock steps FeedCadence remembers per city, and how many of them must show a slow feed before it believes a period. */
const STEP_WINDOW = 8,
  MIN_EVIDENCE = 2;
/** The feed clocks a result depends on: Taipei's and/or New Taipei's, for the cities its arrivals come from (null where unknown). With no
 *  arrivals, `city`'s clock (the watch's one city; Taipei's when there is none), so an empty New Taipei result never follows Taipei's. */
export const feedClocks = (res: ArrivalsResult | null, city?: City): (number | null)[] | null =>
  res ? cityClocks(res, res.arrivals, city) : null;
/** No feed clock moved between two results. An unknown clock is never read as "unchanged". */
export function clocksUnchanged(prev: (number | null)[] | null, cur: (number | null)[] | null): boolean {
  return !!prev && !!cur && prev.length === cur.length && cur.every((c, i) => c !== null && c === prev[i]);
}

/** Each city's feed clock in a result (core/eta-clock `feedClocksOf`), keyed by city so a result whose cities change is never compared
 *  across cities. */
export type CityClocks = Partial<Record<City, number | null>>;
export const cityClocksOf = (res: ArrivalsResult | null, city?: City): CityClocks | null =>
  res ? Object.fromEntries(feedClocksOf(res, res.arrivals, city).map(c => [c.city, c.sourceUpdatedAt])) : null;

/**
 * How often each city's feed publishes, when it is slower than our polling. Only a clock step that spans a poll which saw that clock
 * stand still is evidence of a slow feed: a feed at least as fast as our polls moves on every poll, and its steps only echo our own poll
 * gap (learning from those would feed our own delay back into the schedule). A step longer than MAX_SOURCE_PERIOD_MS is a stall, not a
 * period, and one step alone may be a single late update, so a period needs MIN_EVIDENCE such steps among the last STEP_WINDOW; it is
 * the smallest of them. Once STEP_WINDOW steps pass on the learned schedule the evidence runs out and the feed is checked again.
 */
export class FeedCadence {
  private steps = new Map<City, (number | null)[]>();
  private still = new Map<City, boolean>();
  observe(prev: CityClocks | null, cur: CityClocks | null) {
    if (!prev || !cur) return this.still.clear(); // no comparison: a later step must not count a still poll from before the gap
    for (const city of this.still.keys()) if (!(city in cur)) this.still.delete(city);
    for (const [city, c] of Object.entries(cur) as [City, number | null][]) {
      const p = prev[city];
      if (c === null || p === null || p === undefined) this.still.delete(city);
      else if (c === p) this.still.set(city, true);
      else if (c > p) {
        const step = c - p,
          s = this.steps.get(city) ?? [];
        s.push(this.still.get(city) && step <= MAX_SOURCE_PERIOD_MS ? step : null);
        if (s.length > STEP_WINDOW) s.shift();
        this.steps.set(city, s);
        this.still.set(city, false);
      }
    }
  }
  /** Each city's learned period (ms), absent until it has shown MIN_EVIDENCE signs of being slower than our polls. */
  periods(): Partial<Record<City, number>> {
    const out: Partial<Record<City, number>> = {};
    for (const [city, s] of this.steps) {
      const slow = s.filter((x): x is number => x !== null);
      if (slow.length >= MIN_EVIDENCE) out[city] = Math.min(...slow);
    }
    return out;
  }
  reset() {
    this.steps.clear();
    this.still.clear();
  }
}
/** What the poller has learned about the feeds (FeedCadence). */
export interface Cadence {
  periods?: Partial<Record<City, number>>;
}

/**
 * When to fetch next. While the feed keeps publishing: every POLL_PERIOD_MS, but never before the feed's next expected clock (its
 * learned period after the clock that moved, plus PUBLISH_MARGIN_MS), so a feed slower than our target is asked right after it
 * publishes instead of twice per update. If no clock moved, retry after UNCHANGED_RETRY_MS, or STALLED_RETRY_MS once the newest clock
 * is older than both MAX_SOURCE_PERIOD_MS and its learned period plus the margin and one retry (a stalled feed is asked about once a
 * minute); almost at once if the result was built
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
  const fc = res ? feedClocksOf(res, res.arrivals, city) : [],
    clocks = fc.map(c => c.sourceUpdatedAt),
    known = clocks.filter((c): c is number => c !== null),
    periodOf = (i: number) => cadence.periods?.[fc[i]!.city] ?? null;
  if (res?.sourcePending || res?.intercityPending) return PENDING_RETRY_MS + jitter * 500;
  if (!known.length) return POLL_PERIOD_MS;
  if (clocksUnchanged(prevClocks, clocks)) {
    const newest = Math.max(...known),
      stalledAfter = Math.max(MAX_SOURCE_PERIOD_MS, (periodOf(clocks.indexOf(newest)) ?? 0) + PUBLISH_MARGIN_MS + UNCHANGED_RETRY_MS);
    return (now - newest < stalledAfter ? UNCHANGED_RETRY_MS : STALLED_RETRY_MS) + jitter * 5_000;
  }
  const sameShape = !!prevClocks && prevClocks.length === clocks.length,
    moved = clocks.findIndex((c, i) => c !== null && (!sameShape || c !== prevClocks![i])),
    at = moved >= 0 ? moved : clocks.indexOf(Math.max(...known)),
    period = periodOf(at),
    // never more than one period past now, however far behind the device clock runs
    untilPublish = period === null ? 0 : Math.min(period + PUBLISH_MARGIN_MS, clocks[at]! + period + PUBLISH_MARGIN_MS - now);
  return Math.max(POLL_PERIOD_MS, untilPublish) + jitter * 5_000;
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

/** Presses on Retry or ↻ closer together than this start one request, so tapping cannot hammer a feed that is down. */
export const PRESS_MS = 3_000;

export class Poller {
  private t: Cancel | undefined;
  private prev: number | null = null;
  private prevClocks: (number | null)[] | null = null;
  private prevCityClocks: CityClocks | null = null;
  private cadence = new FeedCadence();
  /** The last result was built while an intercity direction was still downloading: the next one is its completion, not a repeat. */
  private prevIntercityPending = false;
  /** The last result was built while a city feed was still downloading: its follow-up comes 2 s later, so the two say nothing about cadence. */
  private prevSourcePending = false;
  private active = false;
  private fail = 0;
  private pressedAt = 0;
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
    this.prevCityClocks = null;
    this.prevIntercityPending = false;
    this.prevSourcePending = false;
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
    this.prevCityClocks = null;
    this.prevIntercityPending = false;
    this.prevSourcePending = false;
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
   * Manual refresh/retry on the existing instance. It never overlaps an in-flight request and keeps the previous source clock. A press
   * (`clearFeeds` given: it ends the feeds' own waits) asks now whatever the backoff, at most once in PRESS_MS; otherwise a failure
   * backoff, its count and its deadline stand.
   */
  refresh(manual = true, clearFeeds?: () => void): RefreshResult {
    if (!this.active || this.paused || this.hidden()) return 'inactive';
    if (this.inFlight) return 'busy';
    if (clearFeeds && Math.abs(this.now() - this.pressedAt) >= PRESS_MS) {
      this.pressedAt = this.now();
      clearFeeds();
      this.fail = 0;
    } else if (this.backoffUntil !== null && this.now() < this.backoffUntil) return 'backoff';
    this.clear();
    this.tick(manual);
    return 'started';
  }
  /**
   * Connectivity came back: poll now instead of waiting out a backoff earned while offline. Like refresh() it never
   * overlaps an in-flight request and sends nothing while stopped, paused or hidden; unlike it, it clears this poller's own backoff
   * deadline and its failure count, so if the feed is still down the waits grow again from the first step. The worker gate's
   * backoff must be cleared first (DataClient.connectionRestored), or this poll just gets the gate's BackoffError back.
   */
  retryNow(): RefreshResult {
    this.fail = 0;
    if (this.inFlight) return 'busy';
    this.backoffUntil = null; // also while hidden or paused: coming back then polls at once (a phone unlocked after the signal returned)
    if (!this.active || this.paused || this.hidden()) return 'inactive';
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
    const cityClocksNow = cityClocksOf(r, this.city);
    // A half-arrived result and its quick follow-up hold a clock still only because we asked twice in 2 s: no cadence evidence.
    const quick = afterPending || this.prevSourcePending || !!r.sourcePending;
    this.cadence.observe(quick ? null : this.prevCityClocks, cityClocksNow);
    this.prevSourcePending = !!r.sourcePending;
    this.prevCityClocks = cityClocksNow;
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
      // the route cadence floor does not apply to a half-arrived result: the missing feed (a city's, or an intercity direction's first
      // Keelung eBus download) is already on its way. For an intercity direction only once in a row: a slow or hanging Keelung download
      // must not re-poll the city feed every 2 s on a route page.
      this.sched(
        r.sourcePending || (r.intercityPending && !afterPending)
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
