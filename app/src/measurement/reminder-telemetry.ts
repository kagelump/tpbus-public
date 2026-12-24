// Get-off reminder field telemetry: what the page learns of each native ride, as one bounded `reminder_ride` (analytics/catalog.ts). The
// native session owns the ride; the page sees its statuses (services/reminder-session `receive`), live while it runs and on the next
// resume or launch after the WebView was suspended, so an end can arrive late but is never invented. Each session's event is sent
// once: what was sent is kept in storage, so a reload or relaunch that reads the same status again does not count it twice.
//
// Nothing here carries a place, a route, a stop, a time of day or a session id: only the kind of alert, bucketed distances, times and
// stop counts, why a ride ended, and how often its location was unusable.
import type { AnalyticsEvent } from '../analytics/catalog';
import type { Analytics } from '../analytics';
import type { RideReason, RideRouteSnapshot, RideStatus } from '../core/ride-reminder';
import { reminderCause, reminderEnd } from './outcomes';

type Props<N extends AnalyticsEvent['name']> = Extract<AnalyticsEvent, { name: N }>['properties'];
type Quality = Pick<Props<'reminder_ride'>, 'fixes' | 'stale' | 'inaccurate' | 'off_route' | 'ambiguous' | 'longest_gap'>;
type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** Where the sent events of the latest session are kept. */
export const REMINDER_TELEMETRY_KEY = 'tpbus.reminderTelemetry.v1';

type Stage = 'armed' | 'alerted' | 'ended';
interface Sent {
  sessionId: string;
  stages: Stage[];
  /** The ride's mode, kept from its first status so an end the page never saw can still say it. */
  mode?: Props<'reminder_ride'>['mode'];
}

const ACTIVE = new Set(['acquiring', 'tracking', 'approaching', 'uncertain']);

export function armedMode(mode: RideRouteSnapshot['mode'] | undefined | string): Props<'reminder_ride'>['mode'] {
  return mode === undefined
    ? 'road'
    : mode === 'stop-sequence'
      ? 'stop_sequence'
      : mode === 'road-gaps'
        ? 'road_gaps'
        : mode === 'proximity'
          ? 'proximity'
          : 'unknown';
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

export function stopsLeftBucket(stops: unknown): Exclude<Props<'reminder_ride'>['stops_left'], 'none'> {
  if (!finite(stops)) return 'unknown';
  return stops < 1 ? '0' : stops < 2 ? '1' : stops < 3 ? '2' : '3_plus';
}

export function distanceBucket(metres: unknown): Exclude<Props<'reminder_ride'>['distance'], 'none'> {
  if (!finite(metres)) return 'unknown';
  return metres < 100 ? '0_100m' : metres < 250 ? '100_250m' : metres < 500 ? '250_500m' : metres < 1000 ? '500m_1km' : '1km_plus';
}

export function leadBucket(seconds: unknown): Exclude<Props<'reminder_ride'>['lead'], 'none'> {
  if (!finite(seconds)) return 'unknown';
  return seconds < 30 ? '0_30s' : seconds < 60 ? '30_60s' : seconds < 120 ? '60_120s' : '120s_plus';
}

/** A share of a ride's fixes: none, under one in ten, or more. */
export function shareBucket(count: unknown, fixes: number): Quality['stale'] {
  if (!finite(count) || fixes <= 0) return 'unknown';
  return count === 0 ? 'none' : count / fixes < 0.1 ? 'under_10pct' : '10pct_plus';
}

export function fixesBucket(fixes: unknown): Quality['fixes'] {
  if (!finite(fixes)) return 'unknown';
  return fixes < 1 ? '0' : fixes < 20 ? '1_20' : fixes < 100 ? '20_100' : '100_plus';
}

export function gapBucket(ms: unknown): Quality['longest_gap'] {
  if (!finite(ms)) return 'unknown';
  return ms < 10_000 ? 'under_10s' : ms <= 25_000 ? '10_25s' : '25s_plus';
}

export function rideQuality(stats: RideStatus['rideStats']): Quality | null {
  if (!stats || !finite(stats.fixes)) return null;
  const n = stats.fixes;
  return {
    fixes: fixesBucket(n),
    stale: shareBucket(stats.stale, n),
    inaccurate: shareBucket(stats.inaccurate, n),
    off_route: shareBucket(stats.offRoute, n),
    ambiguous: shareBucket((stats.ambiguous ?? 0) + (stats.implausible ?? 0), n),
    longest_gap: gapBucket(stats.maxGapMs),
  };
}

const NO_QUALITY: Quality = {
  fixes: 'unknown',
  stale: 'unknown',
  inaccurate: 'unknown',
  off_route: 'unknown',
  ambiguous: 'unknown',
  longest_gap: 'unknown',
};

/** A ride whose end the page never read: only its mode and why it is over. */
function unseenRide(mode: Props<'reminder_ride'>['mode'], outcome: 'replaced' | 'other'): Props<'reminder_ride'> {
  return { mode, outcome, cause: 'none', alert: 'unknown', stops_left: 'unknown', distance: 'unknown', lead: 'unknown', ...NO_QUALITY };
}

/** How old a ride's last fix may be for an end the page never saw start to count (an older one is a leftover, not field data). */
export const LATE_END_MS = 6 * 60 * 60_000;

export interface ReminderTelemetryDeps {
  analytics: Analytics;
  /** Where each session's sent stages are kept; without it, only rides the page saw start are counted. */
  storage: Store | null;
  /** Whether events are sent now. While not, nothing is marked sent: `resume` counts the latest status once they are. */
  enabled(): boolean;
  now(): number;
}

export class ReminderTelemetry {
  private last: RideStatus | null = null;
  /** What was sent, also kept here for a page without storage. */
  private memo: Sent | null = null;
  /** The session a start asked to replace (`replacing`), so its missing end is counted as `replaced`. */
  private replacingId?: string;
  /** Sessions this page saw active: their ends count however late they are read. */
  private readonly seenActive = new Set<string>();

  constructor(private readonly d: ReminderTelemetryDeps) {}

  /** A request to arm that was refused or failed (once per request). */
  startFailed(reason: RideReason | string) {
    if (this.d.enabled()) this.d.analytics.track({ name: 'reminder_start_failed', properties: { cause: reminderCause(reason) } });
  }

  /** A start is about to replace this active session: native swaps it without an end of its own. */
  replacing(sessionId: string | undefined) {
    this.replacingId = sessionId;
  }

  /** Events were off and are on now: count the latest status. */
  resume() {
    if (this.last) this.observe(this.last);
  }

  /**
   * A status the page took (services/reminder-session). Notes the ride (and its mode) the first time it is seen, and sends one
   * `reminder_ride` at its end: the outcome and cause, the alert's buckets when it alerted, and the ride quality when the binary counts
   * its fixes. A ride seen only after it ended counts when the stages can be kept and its last fix is recent; a session that gave way
   * to another without an end counts as `replaced` (or `other` when nothing asked to replace it).
   */
  observe(status: RideStatus | null) {
    if (!status?.sessionId) return;
    this.last = status;
    const end = ACTIVE.has(status.state) ? null : reminderEnd(status.state);
    const mode = armedMode(status.mode);
    if (end === null) this.seenActive.add(status.sessionId);
    if (!this.d.enabled() || end === 'unrecognized') return; // a newer binary's state: neither arm nor end (outcomes.ts `reminderEnd`)
    const sent = this.read();
    if (sent && sent.sessionId !== status.sessionId && sent.stages.includes('armed') && !sent.stages.includes('ended')) {
      // The previous ride ended unseen: replaced by a new start, or lost.
      const outcome = sent.sessionId === this.replacingId ? 'replaced' : 'other';
      this.d.analytics.track({ name: 'reminder_ride', properties: unseenRide(sent.mode ?? 'unknown', outcome) });
      this.write(sent.sessionId, [...sent.stages, 'ended'], sent.mode);
    }
    if (sent?.sessionId !== status.sessionId && end !== null && !this.seenActive.has(status.sessionId)) {
      const at = status.lastFixAtMs;
      const recent = typeof at === 'number' && Number.isFinite(at) && this.d.now() - at <= LATE_END_MS;
      // A leftover from long ago, or one this page could count again on every launch: kept as seen, never sent.
      if (!recent || !this.d.storage) return this.write(status.sessionId, ['armed', 'alerted', 'ended'], mode);
    }
    const stages = sent?.sessionId === status.sessionId ? sent.stages : [];
    const next = [...stages];
    const once = (stage: Stage, send: () => void) => {
      if (next.includes(stage)) return;
      next.push(stage);
      send();
    };
    // A ride whose start the page never saw (it began and ended while the page was away) is still counted.
    once('armed', () => {});
    if (end === null) return this.write(status.sessionId, next, mode);
    once('ended', () => {
      const alerted = status.state === 'alerted';
      if (alerted) next.push('alerted');
      const quality = rideQuality(status.rideStats);
      this.d.analytics.track({
        name: 'reminder_ride',
        properties: {
          mode,
          outcome: end,
          cause: status.reason && end !== 'cancelled' ? reminderCause(status.reason) : 'none',
          alert: !alerted ? 'none' : status.alert === 'next' ? 'next' : status.alert === 'qualified' ? 'qualified' : 'unknown',
          stops_left: alerted ? stopsLeftBucket(status.alertStops) : 'none',
          distance: alerted ? distanceBucket(status.alertDistanceM) : 'none',
          lead: alerted ? leadBucket(status.alertSeconds) : 'none',
          ...(quality ?? NO_QUALITY),
        },
      });
    });
    this.write(status.sessionId, next, mode);
  }

  private read(): Sent | null {
    try {
      const raw = this.d.storage?.getItem(REMINDER_TELEMETRY_KEY);
      const sent = raw ? (JSON.parse(raw) as Sent) : null;
      return typeof sent?.sessionId === 'string' && Array.isArray(sent.stages) ? sent : this.memo;
    } catch {
      return this.memo;
    }
  }

  private write(sessionId: string, stages: Stage[], mode?: Sent['mode']) {
    this.memo = { sessionId, stages, ...(mode ? { mode } : {}) };
    try {
      this.d.storage?.setItem(REMINDER_TELEMETRY_KEY, JSON.stringify(this.memo));
    } catch {
      /* storage unavailable: a reload may count this session again */
    }
  }
}
