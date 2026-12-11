// New Taipei's ETA snapshot: the payload read into rows for core/eta-history, behind the ingest policy for its clock (core/eta-clock).
import { feedClockAction } from '../core/eta-clock';
import { displayOnlySnapshot, NtpcEstimateHistory, type EtaRow, type NtpcEtaSnapshot } from '../core/eta-history';
import { nowMs, tlog } from '../perf';
import { idsFor, ntpcEtaKey, parseEtaInteger, parseTaipeiTime, type Feed, type RawEta } from './taipei-parse';

export type { NtpcEtaSnapshot } from '../core/eta-history';

const ids = idsFor('ntpc');

function* ntpcRows(feed: Feed<RawEta>): Iterable<EtaRow> {
  if (!Array.isArray(feed.BusInfo)) throw new Error('New Taipei ETA: missing snapshot rows');
  for (const row of feed.BusInfo) {
    const route = parseEtaInteger(row?.RouteID),
      stop = parseEtaInteger(row?.StopID);
    const seconds = parseEtaInteger(row?.EstimateTime);
    if (route === undefined || route <= 0 || stop === undefined || stop <= 0 || seconds === undefined || seconds < -4) continue;
    // The Observatory archive has GoBack 0 through 3, including 0 on direction-1 bundled visits.
    // RouteID and StopID identify the visit; the bundled stop index supplies its direction.
    yield { key: ntpcEtaKey(ids.route(route), ids.stop(stop)), seconds };
  }
}

/** Tracks the citywide source clock and prediction history independently of the stops on screen. */
export class NtpcEtaSnapshots {
  private readonly history = new NtpcEstimateHistory();

  /**
   * Null (the gate's failed download) for a clock the ingest policy rejects, an older snapshot, or one with no usable row. A missing or
   * future clock is the policy's `display-only`: the rows keep that clock (null when missing), read 時間未知 with the same notice as
   * Taipei's, and touch no history.
   */
  ingest(feed: Feed<RawEta>, receivedAt: number): NtpcEtaSnapshot | null {
    const t = nowMs(),
      source = parseTaipeiTime(feed?.EssentialInfo?.UpdateTime);
    const action = feedClockAction('ntpc', source, receivedAt);
    if (action === 'reject') return null; // no row of the policy table rejects today; kept so a policy change needs no code here
    if (action === 'display-only') return displayOnlySnapshot(ntpcRows(feed), source);
    return this.history.ingest(
      source,
      () => ntpcRows(feed),
      stats => tlog('index ntpc ETA', t, { ...stats }),
    );
  }
}
