// How often to poll the cities' live feeds: the retry rules the ETA and GPS pollers share, and the GPS feed's own cadence, at the rate
// its buses report, which the feed shows itself (#293). Pure: the pollers (data/poller.ts, data/busfeeds/poller.ts) pass the time in.
//
// The blob is rewritten every ~5 s, but buses send a position only about every 20 s (2026-11-18 Taipei day and the New Taipei
// fixture: the age of a bus's newest fix when the snapshot is published runs from ~2 s to ~20 s, a little denser at the young end, so
// some buses report faster; p10/p50/p90 = 2/8/18 s). Polling faster than the buses
// report downloads the whole ~50 KB file again for few new positions; slower skips positions. So the poller learns that report period
// from each snapshot and polls at it, within [GPS_MIN_POLL_MS, GPS_MAX_POLL_MS].
//
// The rest follows the ETA poller's schedule (data/poller.ts `nextDelay`): a snapshot whose clock did not move is retried after
// UNCHANGED_RETRY_MS, and once the clock has stood still for MAX_SOURCE_PERIOD_MS the feed has stalled and is asked about once a minute.
import type { Batch } from './prediction/types';

export const /** A learned source period is capped here, so a feed that once published slowly is still checked at least this often; a clock
   *  that has stood still this long has stalled. */
  MAX_SOURCE_PERIOD_MS = 120_000,
  /** Retry when no clock moved: the feed is a little late. */
  UNCHANGED_RETRY_MS = 15_000,
  /** Retry when no clock moved and the newest is older than MAX_SOURCE_PERIOD_MS: the feed has stalled, so ask about once a minute. */
  STALLED_RETRY_MS = 60_000;

export const /** Never poll a city's GPS more often than this, whatever its buses do (the old fixed period: no more requests than before). */
  GPS_MIN_POLL_MS = 15_000,
  /** Never less often than this while buses are shown, so a feed whose buses report slowly still looks live. */
  GPS_MAX_POLL_MS = 30_000;
/** Fixes a snapshot needs before its fix ages say anything about the report period (a night feed with a handful of buses says nothing). */
const MIN_FIXES = 20,
  /** A fix older than this at publish time is a parked or lost bus, not one between two reports. */
  MAX_AGE_MS = 120_000,
  /** Recent estimates kept (odd, so the median is one of them); the period is their median, so one odd snapshot moves nothing. */
  WINDOW = 7;

const quantile = (sorted: number[], p: number) => sorted[Math.floor(p * (sorted.length - 1))]!;

/**
 * The buses' report period in one snapshot, or null when it has too few fixes. A bus that reports every R seconds is, at any instant,
 * between 0 and R since its last report, plus the feed's lag; across many buses the age of their newest fix at publish time is spread
 * evenly over [lag, lag + R]. The spread between its 10th and 90th percentiles is then 0.8 R, whatever the lag, and a few long-silent
 * buses (the top 10 %) do not move it. In a mixed fleet the spread follows the slower buses (a 10 s / 30 s mix reads about 30 s), which
 * the 15-30 s clamp bounds; a fleet that reports all at once has no spread and is polled at the 15 s floor.
 */
export function reportPeriodMs(b: Pick<Batch, 'publishedAt' | 'fixes'>): number | null {
  if (b.publishedAt === null) return null;
  const ages: number[] = [];
  for (const f of b.fixes) {
    const age = b.publishedAt - f.t;
    if (age >= 0 && age <= MAX_AGE_MS) ages.push(age);
  }
  if (ages.length < MIN_FIXES) return null;
  ages.sort((x, y) => x - y);
  return Math.round((quantile(ages, 0.9) - quantile(ages, 0.1)) / 0.8 / 1000) * 1000;
}

/** What a poll loop learns from each batch to choose its next delay (data/busfeeds/poller `BusFeedPoller`). */
export interface PollCadence<T> {
  observe(b: T, now: number): void;
  /** The wait before the next poll after the last batch observed. */
  delayMs(now: number): number;
}

/** One GPS poller's schedule: the learned report period, or `fallbackMs` until a snapshot shows one; unchanged and stalled retries. */
export class GpsCadence implements PollCadence<Batch> {
  private estimates: number[] = [];
  private published: number | null = null;
  /** Device time when the feed's clock was last seen to move. */
  private movedAt = 0;
  private unchanged = false;
  constructor(private readonly fallbackMs: number) {}

  observe(b: Batch, now: number): void {
    // An unknown clock is never read as "unchanged" (as data/poller's `clocksUnchanged`).
    this.unchanged = b.publishedAt !== null && b.publishedAt === this.published;
    if (this.unchanged) return; // the same snapshot again: its ages are already counted
    if (b.publishedAt !== null) {
      this.published = b.publishedAt;
      this.movedAt = now;
    }
    const est = reportPeriodMs(b);
    if (est === null) return;
    this.estimates.push(est);
    if (this.estimates.length > WINDOW) this.estimates.shift();
  }

  /** The learned report period (ms) before clamping, or null until a snapshot has shown one. */
  get periodMs(): number | null {
    if (!this.estimates.length) return null;
    const s = [...this.estimates].sort((x, y) => x - y);
    return s[Math.floor((s.length - 1) / 2)]!;
  }

  delayMs(now: number): number {
    if (this.unchanged) return now - this.movedAt < MAX_SOURCE_PERIOD_MS ? UNCHANGED_RETRY_MS : STALLED_RETRY_MS;
    return Math.min(GPS_MAX_POLL_MS, Math.max(GPS_MIN_POLL_MS, this.periodMs ?? this.fallbackMs));
  }
}
