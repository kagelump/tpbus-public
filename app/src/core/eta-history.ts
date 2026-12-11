// ETA prediction history for both cities (step 4.5): one pure module over parsed rows. The feed adapters (data/taipei-eta,
// data/ntpc-eta) read the city's payload into `EtaRow`s and judge its clock (core/eta-clock); this module keeps what earlier snapshots
// said, so a repeated near-term estimate is dated by its first sighting instead of reading 進站中 for ever.
//
// The shared parts: the near-term rule, and a monotonic feed clock (the same clock returns the same snapshot, an older one makes no claim).
// The cities' own rules stay as they were (DESIGN.md, Freshness):
// - Taipei: only repeated near-term rows are held. The feed clock stays the feed clock, a stationary payload still renews it, a missing row
//   stays "no data", and duplicate keys stay last-wins.
// - New Taipei: every row is an estimate with its own clock. A key published twice with different values is dropped, an empty snapshot
//   changes nothing, and a stationary payload (every estimate unchanged) does not renew the citywide prediction clock.
import { OVERDUE_S } from './status';

/** A published estimate of at most this many seconds is "near-term": the bus should arrive within about a minute. */
export const NEAR_TERM_S = 60;

/** One row of a city's ETA feed, read by its adapter: the visit key (`ntpcEtaKey`, route|stop) and the published seconds or status code. */
export interface EtaRow {
  key: string;
  seconds: number;
}

export interface HeldEstimate {
  seconds: number;
  /** The source clock at which this exact near-term value was first published (the prediction's own clock). */
  sourceUpdatedAt: number;
  expiresAt: number;
}

/**
 * The shared near-term rule. A near-term estimate that a later snapshot repeats unchanged keeps the clock of its first
 * sighting, and expires `OVERDUE_S` after the bus should have arrived; the row then reads "unconfirmed" instead of 進站中 forever.
 * Returns the clock to date the estimate by. `previous` is the same key's entry in the previous snapshot.
 */
export function nearTermClock(seconds: number, source: number, previous?: { seconds: number; sourceUpdatedAt: number }): number {
  return seconds >= 0 && seconds <= NEAR_TERM_S && previous?.seconds === seconds ? previous.sourceUpdatedAt : source;
}
export const nearTermExpiry = (seconds: number, clock: number): number => clock + (seconds + OVERDUE_S) * 1000;
const isNearTerm = (seconds: number) => seconds >= 0 && seconds <= NEAR_TERM_S;

export interface TaipeiEtaHistory {
  /** The feed clock this history was built from. */
  sourceUpdatedAt: number;
  /** Near-term rows whose value repeats an earlier snapshot's, by `ntpcEtaKey` (route|stop). Only these get a held clock and an expiry. */
  repeated: ReadonlyMap<string, HeldEstimate>;
}

/**
 * Taipei's history. The lake shows Taipei repeating near-term values for minutes, and its feed clock still advances, so without
 * this a stuck "30 s" reads 進站中 for the whole run. `ingest` is idempotent per feed clock, so callers can pass the same (reused) feed for
 * every stop they render. Rows outside the near-term range are ignored, so the reader may skip them.
 */
export class TaipeiNearTermHistory {
  private lastClock = -Infinity;
  private last = new Map<string, { seconds: number; sourceUpdatedAt: number }>();
  private snapshot: TaipeiEtaHistory | null = null;

  /** `clock` is the feed's finite source clock, already accepted by the ingest policy (core/eta-clock). */
  ingest(clock: number, rows: () => Iterable<EtaRow>): TaipeiEtaHistory | null {
    if (clock === this.lastClock) return this.snapshot;
    if (clock < this.lastClock) return null; // an older copy of the feed: no history claims about it
    const next = new Map<string, { seconds: number; sourceUpdatedAt: number }>(),
      repeated = new Map<string, HeldEstimate>();
    for (const { key, seconds } of rows()) {
      if (!isNearTerm(seconds)) continue;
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

export interface NtpcEstimate {
  seconds: number;
  sourceUpdatedAt: number;
  expiresAt?: number;
}
/** A New Taipei estimate read from a feed whose clock the ingest policy only lets be displayed: dated by that feed's own clock (null when
 *  it gave none, or a future one that reads 時間未知 with the device-clock notice, as Taipei's does), and no expiry. */
export interface DisplayOnlyEstimate {
  seconds: number;
  sourceUpdatedAt: number | null;
  expiresAt?: number;
}
/**
 * New Taipei's rows by `ntpcEtaKey`. For a `display-only` feed (its clock missing or ahead of the device) `sourceUpdatedAt` is the feed's
 * own clock, null when it gave none: its rows read 時間未知 and are never remembered (`NtpcEstimateHistory.ingest` is not given it).
 */
export interface NtpcEtaSnapshot {
  sourceUpdatedAt: number | null;
  estimates: ReadonlyMap<string, DisplayOnlyEstimate>;
}
/** What one New Taipei ingest that made a new snapshot saw (the adapter's timing log). */
export interface NtpcIngestStats {
  rows: number;
  conflicts: number;
  changed: boolean;
}

/** Rows into estimates by key; a key whose rows disagree is dropped (counted as a conflict). */
function collectEstimates<E>(
  rows: Iterable<EtaRow>,
  make: (seconds: number, key: string) => E,
): { estimates: Map<string, E>; conflicts: number } {
  const estimates = new Map<string, E>(),
    seen = new Map<string, number>(),
    conflicts = new Set<string>();
  for (const { key, seconds } of rows) {
    if (conflicts.has(key)) continue;
    const prior = seen.get(key);
    if (prior !== undefined && prior !== seconds) {
      estimates.delete(key);
      conflicts.add(key);
      continue;
    }
    seen.set(key, seconds);
    estimates.set(key, make(seconds, key));
  }
  return { estimates, conflicts: conflicts.size };
}

/**
 * A snapshot for a feed whose clock the ingest policy only lets be displayed (`display-only`): its rows, without expiry, dated by the feed's
 * own clock (`clock`; null when it gave none) so they read 時間未知 for the same reason as Taipei's: a missing clock says the source gave
 * none, a future one gets the device-clock notice (core/eta-clock `judgeFeedClock`, #264). Pure: no history is read or written, so one bad
 * stamp cannot hide the feeds after it. Null when no row is usable.
 */
export function displayOnlySnapshot(rows: Iterable<EtaRow>, clock: number | null): NtpcEtaSnapshot | null {
  const sourceUpdatedAt = clock !== null && Number.isFinite(clock) ? clock : null;
  const { estimates } = collectEstimates<DisplayOnlyEstimate>(rows, seconds => ({ seconds, sourceUpdatedAt }));
  return estimates.size ? { sourceUpdatedAt, estimates } : null;
}

/** New Taipei's history: the citywide source clock and prediction history, independent of the stops on screen. */
export class NtpcEstimateHistory {
  private lastClock = -Infinity;
  private snapshot: { sourceUpdatedAt: number; estimates: ReadonlyMap<string, NtpcEstimate> } | null = null;

  /**
   * `clock` is the snapshot's finite source clock, already accepted by the ingest policy (core/eta-clock). Null for an older snapshot (read
   * before `rows` is called) or one with no usable row, which must not reset the previous history. `rows` may throw (an unreadable payload).
   */
  ingest(clock: number, rows: () => Iterable<EtaRow>, onSnapshot?: (stats: NtpcIngestStats) => void): NtpcEtaSnapshot | null {
    if (clock < this.lastClock) return null;
    const last = this.snapshot?.estimates;
    const { estimates, conflicts } = collectEstimates(rows(), (seconds, key) => {
      const held = nearTermClock(seconds, clock, last?.get(key));
      return { seconds, sourceUpdatedAt: held, ...(isNearTerm(seconds) ? { expiresAt: nearTermExpiry(seconds, held) } : {}) };
    });

    if (!estimates.size) return null; // An unusable payload must not reset the previous prediction history.
    if (clock === this.lastClock) return this.snapshot;
    this.lastClock = clock;
    // A stationary payload with a newer timestamp does not renew the citywide prediction clock.
    let changed = !last || last.size !== estimates.size;
    if (!changed)
      for (const [key, value] of estimates) {
        if (last?.get(key)?.seconds !== value.seconds) {
          changed = true;
          break;
        }
      }
    if (changed) this.snapshot = { sourceUpdatedAt: clock, estimates };
    onSnapshot?.({ rows: estimates.size, conflicts, changed });
    return this.snapshot;
  }
}
