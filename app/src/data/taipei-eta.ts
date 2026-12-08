// The Taipei ETA feed: the acceptance check for one download, and its rows read into core/eta-history.
//
// Acceptance (#35 D4). Before this, any JSON was a successful update: `{}` or an empty `BusInfo` replaced every good Taipei row with
// "無資料" and the stop said "已更新", and an older copy of the blob (a CDN edge serving yesterday's file) replaced newer rows. New Taipei
// already rejects an older or empty snapshot in NtpcEtaSnapshots.ingest. What a missing or future clock does is the ingest policy
// (core/eta-clock), the same for both cities.
import { feedClockAction, judgeFeedClock } from '../core/eta-clock';
import { NEAR_TERM_S, TaipeiNearTermHistory, type EtaRow, type TaipeiEtaHistory } from '../core/eta-history';
import { idsFor, ntpcEtaKey, parseEtaInteger, parseTaipeiTime, type Feed, type RawEta } from './taipei-parse';

/** A Taipei payload that cannot be a real update: the gate treats it as a failed download (backoff, last rows kept with an error). */
export class TaipeiEtaPayloadError extends Error {
  constructor(reason: string) {
    super(`Taipei ETA: ${reason}`);
    this.name = 'TaipeiEtaPayloadError';
  }
}

const usableRow = (r: unknown): boolean => {
  const row = r as Partial<RawEta> | null;
  return (
    !!row &&
    typeof row === 'object' &&
    (parseEtaInteger(row.RouteID) ?? 0) > 0 &&
    (parseEtaInteger(row.StopID) ?? 0) > 0 &&
    parseEtaInteger(row.EstimateTime) !== undefined
  );
};

export class TaipeiEtaGuard {
  private last: { feed: Feed<RawEta>; clock: number } | null = null;
  private readonly future = new WeakSet<object>();
  /** True for a feed `accept` passed through with a clock too far ahead of receipt: usable for display, not for prediction history. */
  isFutureClock(feed: unknown): boolean {
    return !!feed && typeof feed === 'object' && this.future.has(feed);
  }
  /**
   * Returns the feed to use. Throws when the payload is not an object, has no `BusInfo` array, or has no usable row. A missing or
   * unreadable `UpdateTime` with good rows is accepted: the rows then read 時間未知 and the stop says the source gave no update time.
   * A clock older than the last accepted one returns the last accepted feed, so it reads as an unchanged source clock, not an error.
   * A clock more than SKEW_TOLERANCE_MS ahead of `now` (receipt) is passed through as is (it reads 時間未知 with the device-clock notice)
   * but is never remembered or compared against: otherwise one bad future stamp would hide every real feed after it until restart. Both
   * are the ingest policy's `display-only` (core/eta-clock FEED_CLOCK_POLICY).
   */
  accept(json: unknown, now = Date.now()): Feed<RawEta> {
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new TaipeiEtaPayloadError('payload is not an object');
    const feed = json as Feed<RawEta>;
    if (!Array.isArray(feed.BusInfo)) throw new TaipeiEtaPayloadError('missing BusInfo rows');
    if (!feed.BusInfo.some(usableRow)) throw new TaipeiEtaPayloadError('no usable rows');
    const clock = parseTaipeiTime(feed.EssentialInfo?.UpdateTime);
    if (feedClockAction('tpe', clock, now) === 'display-only') {
      if (judgeFeedClock(clock, now) === 'ahead') this.future.add(feed);
      return feed;
    }
    if (this.last && clock < this.last.clock) return this.last.feed;
    this.last = { feed, clock };
    return feed;
  }
}

const tpeIds = idsFor('tpe');
function* nearTermRows(feed: Feed<RawEta>): Iterable<EtaRow> {
  for (const row of feed.BusInfo) {
    const seconds = parseEtaInteger(row?.EstimateTime);
    if (seconds === undefined || seconds < 0 || seconds > NEAR_TERM_S) continue; // the history keeps near-term rows only
    yield { key: ntpcEtaKey(tpeIds.route(Number(row.RouteID)), tpeIds.stop(Number(row.StopID))), seconds };
  }
}

/**
 * Prediction history for the Taipei feed (core/eta-history TaipeiNearTermHistory): a feed with no rows or no readable clock makes no
 * history claim. A feed the guard passed through with a future clock must not be given (providers.ts checks `isFutureClock`).
 */
export class TaipeiEtaSnapshots {
  private readonly history = new TaipeiNearTermHistory();
  ingest(feed: Feed<RawEta> | null | undefined): TaipeiEtaHistory | null {
    const clock = parseTaipeiTime(feed?.EssentialInfo?.UpdateTime);
    if (!feed || !Array.isArray(feed.BusInfo) || !Number.isFinite(clock)) return null;
    return this.history.ingest(clock, () => nearTermRows(feed));
  }
}
