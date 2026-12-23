// One gate in front of the ETA feed (issue #7). Pollers are created and destroyed freely as the user moves
// between the board, the map and stops, and each may ask for the feed at any time. The gate lives in the data
// worker, so these guarantees hold across all of them, not per poller instance:
//   - Coalescing: concurrent callers share ONE in-flight download (a stopped poller's request is reused, not duplicated).
//   - Reuse window: a successful download is served to later callers for `reuseMs` (default 12 s) without touching
//     the network. Normal polling is >= 20 s apart, so only navigation and refresh taps are absorbed.
//   - Shared backoff: after a failure no new download starts until the backoff deadline (10 s * 2^n, max 5 min, or the
//     caller-visible hint if the transport reported one). Callers get an immediate BackoffError carrying the deadline.
//     Navigating between screens therefore cannot restart a failing feed's retry cycle. Only `clearBackoff` ends it early: the device is
//     back online, or the rider pressed Retry. A wait the server itself asked for is never cut short.
// A failed fetch never poisons the cache: the last good feed is kept only for the reuse window; stale-but-labelled
// display of the previous result is the UI's job, not the gate's.
export const REUSE_MS = 12_000,
  BACKOFF_BASE_MS = 10_000,
  BACKOFF_MAX_MS = 300_000;

/** Raised instead of a network request while a failure backoff is running. */
export class BackoffError extends Error {
  readonly retryAfterMs: number;
  constructor(
    readonly retryAt: number,
    now: number,
    readonly cause?: unknown,
  ) {
    super(`ETA feed backing off for ${Math.ceil((retryAt - now) / 1000)} s${cause ? `: ${String(cause)}` : ''}`);
    this.name = 'BackoffError';
    this.retryAfterMs = Math.max(0, retryAt - now);
  }
}

export interface GateOptions {
  reuseMs?: number;
  now?: () => number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
}
export interface GateResult<T> {
  feed: T;
  fetchedAt: number;
  fromReuse: boolean;
}

export class EtaGate<T> {
  private inflight: Promise<GateResult<T>> | null = null;
  private last: { feed: T; at: number } | null = null;
  private fails = 0;
  private backoffUntil = 0;
  /** The part of the backoff the server asked for (a retry hint), which `clearBackoff` keeps. */
  private askedUntil = 0;
  private lastError: unknown = null;
  /** Downloads actually started; exposed for tests and diagnostics. */
  started = 0;
  private reuseMs: number;
  private now: () => number;
  private base: number;
  private max: number;
  constructor(
    private download: () => Promise<T>,
    o: GateOptions = {},
  ) {
    this.reuseMs = o.reuseMs ?? REUSE_MS;
    this.now = o.now ?? Date.now;
    this.base = o.backoffBaseMs ?? BACKOFF_BASE_MS;
    this.max = o.backoffMaxMs ?? BACKOFF_MAX_MS;
  }
  get failures(): number {
    return this.fails;
  }
  get retryAt(): number | null {
    return this.backoffUntil > this.now() ? this.backoffUntil : null;
  }

  /**
   * The device just came back online, or the rider pressed Retry: the next caller may download at once instead of waiting out a backoff
   * earned on a bad signal, unless the server itself asked for the wait. The failure count starts again, so if that download fails too
   * the waits grow from the first step (20 s) rather than going straight back to minutes. An in-flight download is left alone (callers keep sharing it).
   */
  clearBackoff(): void {
    this.fails = 0;
    this.backoffUntil = this.askedUntil;
  }

  /** For a partial result while a refresh is in flight. The original clock and receipt time stay intact. */
  cached(): GateResult<T> | undefined {
    return this.last ? { feed: this.last.feed, fetchedAt: this.last.at, fromReuse: true } : undefined;
  }

  get(): Promise<GateResult<T>> {
    const now = this.now();
    if (this.inflight) return this.inflight;
    if (this.last && now - this.last.at >= 0 && now - this.last.at < this.reuseMs)
      return Promise.resolve({ feed: this.last.feed, fetchedAt: this.last.at, fromReuse: true });
    if (now < this.backoffUntil) return Promise.reject(new BackoffError(this.backoffUntil, now, this.lastError));
    this.started++;
    const p = this.download()
      .then(
        feed => {
          const at = this.now();
          this.fails = 0;
          this.backoffUntil = this.askedUntil = 0;
          this.lastError = null;
          this.last = { feed, at };
          return { feed, fetchedAt: at, fromReuse: false };
        },
        e => {
          this.fails++;
          this.lastError = e;
          const rawHint = (e as { retryAfterMs?: unknown })?.retryAfterMs;
          const hint = typeof rawHint === 'number' && Number.isFinite(rawHint) ? Math.max(0, rawHint) : 0;
          const wait = Math.max(Math.min(this.max, this.base * 2 ** this.fails), hint);
          this.askedUntil = hint && this.now() + hint; // 0 without a hint: a past time could be ahead once the clock is set back
          this.backoffUntil = this.now() + wait;
          throw new BackoffError(this.backoffUntil, this.now(), e);
        },
      )
      .finally(() => {
        this.inflight = null;
      });
    this.inflight = p;
    return p;
  }
}
