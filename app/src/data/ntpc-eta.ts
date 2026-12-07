import { SKEW_TOLERANCE_MS } from '../core/status';
import { nowMs, tlog } from '../perf';
import { NEAR_TERM_S, nearTermClock, nearTermExpiry } from './eta-history';
import { idsFor, ntpcEtaKey, parseEtaInteger, parseTaipeiTime, type Feed, type RawEta } from './taipei-parse';

const ids = idsFor('ntpc');

interface NtpcEstimate {
  seconds: number;
  sourceUpdatedAt: number;
  expiresAt?: number;
}

export interface NtpcEtaSnapshot {
  sourceUpdatedAt: number;
  estimates: ReadonlyMap<string, NtpcEstimate>;
}

/** Tracks the citywide source clock and prediction history independently of the stops on screen. */
export class NtpcEtaSnapshots {
  private lastSourceTime = -Infinity;
  private snapshot: NtpcEtaSnapshot | null = null;

  ingest(feed: Feed<RawEta>, receivedAt: number): NtpcEtaSnapshot | null {
    const t = nowMs(),
      source = parseTaipeiTime(feed?.EssentialInfo?.UpdateTime);
    if (!Number.isFinite(source) || source > receivedAt + SKEW_TOLERANCE_MS || source < this.lastSourceTime) return null;
    if (!Array.isArray(feed.BusInfo)) throw new Error('New Taipei ETA: missing snapshot rows');

    const estimates = new Map<string, NtpcEstimate>(),
      conflicts = new Set<string>();
    const last = this.snapshot?.estimates;
    for (const row of feed.BusInfo) {
      const route = parseEtaInteger(row?.RouteID),
        stop = parseEtaInteger(row?.StopID);
      const seconds = parseEtaInteger(row?.EstimateTime);
      if (route === undefined || route <= 0 || stop === undefined || stop <= 0 || seconds === undefined || seconds < -4) continue;
      // The Observatory archive has GoBack 0 through 3, including 0 on direction-1 bundled visits.
      // RouteID and StopID identify the visit; the bundled stop index supplies its direction.
      const key = ntpcEtaKey(ids.route(route), ids.stop(stop));
      if (conflicts.has(key)) continue;
      const existing = estimates.get(key);
      if (existing && existing.seconds !== seconds) {
        estimates.delete(key);
        conflicts.add(key);
        continue;
      }
      const nearTerm = seconds >= 0 && seconds <= NEAR_TERM_S,
        clock = nearTermClock(seconds, source, last?.get(key));
      estimates.set(key, { seconds, sourceUpdatedAt: clock, ...(nearTerm ? { expiresAt: nearTermExpiry(seconds, clock) } : {}) });
    }

    if (!estimates.size) return null; // An unusable payload must not reset the previous prediction history.
    if (source === this.lastSourceTime) return this.snapshot;
    this.lastSourceTime = source;
    // A stationary payload with a newer timestamp does not renew the citywide prediction clock.
    let changed = !last || last.size !== estimates.size;
    if (!changed)
      for (const [key, value] of estimates) {
        if (last?.get(key)?.seconds !== value.seconds) {
          changed = true;
          break;
        }
      }
    if (changed) this.snapshot = { sourceUpdatedAt: source, estimates };
    tlog('index ntpc ETA', t, { rows: estimates.size, conflicts: conflicts.size, changed });
    return this.snapshot;
  }
}
