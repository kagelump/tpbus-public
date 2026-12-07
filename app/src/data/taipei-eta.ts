// Acceptance check for one Taipei ETA download (#35 D4). Before this, any JSON was a successful update: `{}` or an empty
// `BusInfo` replaced every good Taipei row with "無資料" and the stop said "已更新", and an older copy of the blob (a CDN edge
// serving yesterday's file) replaced newer rows. New Taipei already rejects both in NtpcEtaSnapshots.ingest.
import { SKEW_TOLERANCE_MS } from '../core/status';
import { parseEtaInteger, parseTaipeiTime, type Feed, type RawEta } from './taipei-parse';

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
   * but is never remembered or compared against: otherwise one bad future stamp would hide every real feed after it until restart.
   */
  accept(json: unknown, now = Date.now()): Feed<RawEta> {
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new TaipeiEtaPayloadError('payload is not an object');
    const feed = json as Feed<RawEta>;
    if (!Array.isArray(feed.BusInfo)) throw new TaipeiEtaPayloadError('missing BusInfo rows');
    if (!feed.BusInfo.some(usableRow)) throw new TaipeiEtaPayloadError('no usable rows');
    const clock = parseTaipeiTime(feed.EssentialInfo?.UpdateTime);
    if (!Number.isFinite(clock)) return feed;
    if (clock > now + SKEW_TOLERANCE_MS) {
      this.future.add(feed);
      return feed;
    }
    if (this.last && clock < this.last.clock) return this.last.feed;
    this.last = { feed, clock };
    return feed;
  }
}
