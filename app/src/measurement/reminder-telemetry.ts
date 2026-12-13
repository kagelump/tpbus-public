// Get-off reminder field telemetry: what the page learns of each native ride, as bounded product events (analytics/catalog.ts). The
// native session owns the ride; the page sees its statuses (services/reminder-session `receive`), live while it runs and on the next
// resume or launch after the WebView was suspended, so an end can arrive late but is never invented. Each session's events are sent
// once: what was sent is kept in storage, so a reload or relaunch that reads the same status again does not count it twice.
//
// Nothing here carries a place, a route, a stop, a time of day or a session id: only the kind of alert, bucketed distances, times and
// stop counts, why a ride ended, and how often its location was unusable.
import type { AnalyticsEvent } from '../analytics/catalog';
import type { Analytics } from '../analytics';
import type { RideReason, RideRouteSnapshot, RideStatus } from '../core/ride-reminder';
import { reminderCause, reminderEnd } from './outcomes';

type Props<N extends AnalyticsEvent['name']> = Extract<AnalyticsEvent, { name: N }>['properties'];
type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** Where the sent events of the latest session are kept. */
export const REMINDER_TELEMETRY_KEY = 'tpbus.reminderTelemetry.v1';

type Stage = 'armed' | 'alerted' | 'ended';
interface Sent {
  sessionId: string;
  stages: Stage[];
}

const ACTIVE = new Set(['acquiring', 'tracking', 'approaching', 'uncertain']);

export function armedMode(mode: RideRouteSnapshot['mode'] | undefined | string): Props<'reminder_armed'>['mode'] {
  return mode === undefined ? 'road' : mode === 'stop-sequence' ? 'stop_sequence' : mode === 'proximity' ? 'proximity' : 'unknown';
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

export function stopsLeftBucket(stops: unknown): Props<'reminder_alerted'>['stops_left'] {
  if (!finite(stops)) return 'unknown';
  return stops < 1 ? '0' : stops < 2 ? '1' : stops < 3 ? '2' : '3_plus';
}

export function distanceBucket(metres: unknown): Props<'reminder_alerted'>['distance'] {
  if (!finite(metres)) return 'unknown';
  return metres < 100 ? '0_100m' : metres < 250 ? '100_250m' : metres < 500 ? '250_500m' : metres < 1000 ? '500m_1km' : '1km_plus';
}

export function leadBucket(seconds: unknown): Props<'reminder_alerted'>['lead'] {
  if (!finite(seconds)) return 'unknown';
  return seconds < 30 ? '0_30s' : seconds < 60 ? '30_60s' : seconds < 120 ? '60_120s' : '120s_plus';
}

/** A share of a ride's fixes: none, under one in ten, or more. */
export function shareBucket(count: unknown, fixes: number): Props<'reminder_ride_quality'>['stale'] {
  if (!finite(count) || fixes <= 0) return 'unknown';
  return count === 0 ? 'none' : count / fixes < 0.1 ? 'under_10pct' : '10pct_plus';
}

export function fixesBucket(fixes: unknown): Props<'reminder_ride_quality'>['fixes'] {
  if (!finite(fixes)) return 'unknown';
  return fixes < 1 ? '0' : fixes < 20 ? '1_20' : fixes < 100 ? '20_100' : '100_plus';
}

export function gapBucket(ms: unknown): Props<'reminder_ride_quality'>['longest_gap'] {
  if (!finite(ms)) return 'unknown';
  return ms < 10_000 ? 'under_10s' : ms <= 25_000 ? '10_25s' : '25s_plus';
}

export function rideQuality(stats: RideStatus['rideStats']): Props<'reminder_ride_quality'> | null {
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

export class ReminderTelemetry {
  constructor(
    private readonly analytics: Analytics,
    private readonly storage: Store | null,
  ) {}

  /** A request to arm that was refused or failed (once per request). */
  startFailed(reason: RideReason | string) {
    this.analytics.track({ name: 'reminder_start_failed', properties: { cause: reminderCause(reason) } });
  }

  /**
   * A status the page took (services/reminder-session). Sends, once per session: `reminder_armed` the first time it is seen active (or
   * already ended, for a ride that started and ended while the page was away), then at its end `reminder_alerted` (with the alert's
   * buckets), `reminder_ride_quality` (when the binary counts its fixes), and `reminder_ended` or `reminder_cancelled`.
   */
  observe(status: RideStatus | null) {
    if (!status?.sessionId) return;
    const sent = this.read();
    const stages = sent?.sessionId === status.sessionId ? sent.stages : [];
    const next = [...stages];
    const once = (stage: Stage, send: () => void) => {
      if (next.includes(stage)) return;
      next.push(stage);
      send();
    };
    const end = ACTIVE.has(status.state) ? null : reminderEnd(status.state);
    if (end === 'unrecognized') return; // a newer binary's state: neither arm nor end (outcomes.ts `reminderEnd`)
    // A ride whose start the page never saw (it began and ended while the page was away) is still counted as armed.
    once('armed', () => this.analytics.track({ name: 'reminder_armed', properties: { mode: armedMode(status.mode) } }));
    if (end === null) return this.write(status.sessionId, next);
    if (status.state === 'alerted')
      once('alerted', () =>
        this.analytics.track({
          name: 'reminder_alerted',
          properties: {
            kind: status.alert === 'next' ? 'next' : status.alert === 'qualified' ? 'qualified' : 'unknown',
            stops_left: stopsLeftBucket(status.alertStops),
            distance: distanceBucket(status.alertDistanceM),
            lead: leadBucket(status.alertSeconds),
          },
        }),
      );
    once('ended', () => {
      const quality = rideQuality(status.rideStats);
      if (quality) this.analytics.track({ name: 'reminder_ride_quality', properties: quality });
      if (end === 'cancelled') this.analytics.track({ name: 'reminder_cancelled' });
      else
        this.analytics.track({
          name: 'reminder_ended',
          properties: { outcome: end, cause: status.reason ? reminderCause(status.reason) : 'none' },
        });
    });
    this.write(status.sessionId, next);
  }

  private read(): Sent | null {
    try {
      const raw = this.storage?.getItem(REMINDER_TELEMETRY_KEY);
      const sent = raw ? (JSON.parse(raw) as Sent) : null;
      return typeof sent?.sessionId === 'string' && Array.isArray(sent.stages) ? sent : null;
    } catch {
      return null;
    }
  }

  private write(sessionId: string, stages: Stage[]) {
    try {
      this.storage?.setItem(REMINDER_TELEMETRY_KEY, JSON.stringify({ sessionId, stages }));
    } catch {
      /* storage unavailable: a reload may count this session again */
    }
  }
}
