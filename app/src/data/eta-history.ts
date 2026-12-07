import { OVERDUE_S } from '../core/status';
import { idsFor, parseEtaInteger, parseTaipeiTime, ntpcEtaKey, type Feed, type RawEta } from './taipei-parse';

/** A published estimate of at most this many seconds is "near-term": the bus should arrive within about a minute. */
export const NEAR_TERM_S = 60;

export interface HeldEstimate {
  seconds: number;
  /** The source clock at which this exact near-term value was first published (the prediction's own clock). */
  sourceUpdatedAt: number;
  expiresAt: number;
}

/**
 * The shared near-term rule (issue #15). A near-term estimate that a later snapshot repeats unchanged keeps the clock of its first
 * sighting, and expires `OVERDUE_S` after the bus should have arrived; the row then reads "unconfirmed" instead of 進站中 forever.
 * Returns the clock to date the estimate by. `previous` is the same key's entry in the previous snapshot.
 */
export function nearTermClock(seconds: number, source: number, previous?: { seconds: number; sourceUpdatedAt: number }): number {
  return seconds >= 0 && seconds <= NEAR_TERM_S && previous?.seconds === seconds ? previous.sourceUpdatedAt : source;
}
export const nearTermExpiry = (seconds: number, clock: number): number => clock + (seconds + OVERDUE_S) * 1000;

export interface TaipeiEtaHistory {
  /** The feed clock this history was built from. */
  sourceUpdatedAt: number;
  /** Near-term rows whose value repeats an earlier snapshot's, by `ntpcEtaKey` (route|stop). Only these get a held clock and an expiry. */
  repeated: ReadonlyMap<string, HeldEstimate>;
}

/**
 * Prediction history for the Taipei feed. The lake shows Taipei repeating near-term values for minutes (issue #15), and its feed clock
 * still advances, so without this a stuck "30 s" reads 進站中 for the whole run. Unlike New Taipei, nothing else changes: the feed clock
 * stays the feed clock, a stationary payload still renews it, a missing row stays "no data", and duplicate keys stay last-wins.
 * `ingest` is idempotent per feed clock, so callers can pass the same (reused) feed for every stop they render.
 */
export class TaipeiEtaSnapshots {
  private lastClock = -Infinity;
  private last = new Map<string, { seconds: number; sourceUpdatedAt: number }>();
  private snapshot: TaipeiEtaHistory | null = null;

  ingest(feed: Feed<RawEta> | null | undefined): TaipeiEtaHistory | null {
    const clock = parseTaipeiTime(feed?.EssentialInfo?.UpdateTime);
    if (!feed || !Array.isArray(feed.BusInfo) || !Number.isFinite(clock)) return null;
    if (clock === this.lastClock) return this.snapshot;
    if (clock < this.lastClock) return null; // an older copy of the feed: no history claims about it
    const ids = idsFor('tpe'),
      next = new Map<string, { seconds: number; sourceUpdatedAt: number }>(),
      repeated = new Map<string, HeldEstimate>();
    for (const row of feed.BusInfo) {
      const seconds = parseEtaInteger(row?.EstimateTime);
      if (seconds === undefined || seconds < 0 || seconds > NEAR_TERM_S) continue;
      const key = ntpcEtaKey(ids.route(Number(row.RouteID)), ids.stop(Number(row.StopID)));
      const held = nearTermClock(seconds, clock, this.last.get(key));
      next.set(key, { seconds, sourceUpdatedAt: held });
      if (held !== clock) repeated.set(key, { seconds, sourceUpdatedAt: held, expiresAt: nearTermExpiry(seconds, held) });
      else repeated.delete(key); // a later duplicate row with a new value: last row wins, as in parseArrivals
    }
    this.last = next;
    this.lastClock = clock;
    this.snapshot = { sourceUpdatedAt: clock, repeated };
    return this.snapshot;
  }
}
