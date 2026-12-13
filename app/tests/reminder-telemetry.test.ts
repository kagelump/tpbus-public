import { describe, expect, it } from 'vitest';
import type { AnalyticsEvent } from '../src/analytics/catalog';
import { cleanEvent } from '../src/analytics/catalog';
import type { RideStatus } from '../src/core/ride-reminder';
import {
  REMINDER_TELEMETRY_KEY,
  ReminderTelemetry,
  distanceBucket,
  gapBucket,
  leadBucket,
  rideQuality,
  stopsLeftBucket,
} from '../src/measurement/reminder-telemetry';

function memory() {
  const items = new Map<string, string>();
  return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), items };
}

function recorder() {
  const events: AnalyticsEvent[] = [];
  return { events, analytics: { track: (e: AnalyticsEvent) => void events.push(e) } };
}

const status = (over: Partial<RideStatus>): RideStatus => ({
  sessionId: 's1',
  destinationRevision: 0,
  routeId: 'tpe:1',
  direction: 0,
  routeName: '307',
  destinationOccurrence: 9,
  destinationName: 'Stop',
  expiresAtMs: 0,
  state: 'tracking',
  confidence: 'high',
  notificationSubmission: 'none',
  ...over,
});

describe('reminder telemetry buckets', () => {
  it('buckets distances, times, stops and gaps, and says unknown for a value the binary did not send', () => {
    expect([undefined, -1, NaN, 0, 99, 100, 249, 250, 499, 500, 999, 1000].map(distanceBucket)).toEqual([
      'unknown',
      'unknown',
      'unknown',
      '0_100m',
      '0_100m',
      '100_250m',
      '100_250m',
      '250_500m',
      '250_500m',
      '500m_1km',
      '500m_1km',
      '1km_plus',
    ]);
    expect([undefined, 0, 29, 30, 60, 120].map(leadBucket)).toEqual(['unknown', '0_30s', '0_30s', '30_60s', '60_120s', '120s_plus']);
    expect([undefined, 0, 1, 2, 3, 7].map(stopsLeftBucket)).toEqual(['unknown', '0', '1', '2', '3_plus', '3_plus']);
    expect([undefined, 9_999, 10_000, 25_000, 25_001].map(gapBucket)).toEqual(['unknown', 'under_10s', '10_25s', '10_25s', '25s_plus']);
  });

  it('turns ride counts into shares of the fixes, and nothing without counts', () => {
    expect(rideQuality(undefined)).toBeNull();
    expect(rideQuality({ fixes: 200, stale: 0, inaccurate: 5, offRoute: 30, ambiguous: 10, implausible: 15, maxGapMs: 40_000 })).toEqual({
      fixes: '100_plus',
      stale: 'none',
      inaccurate: 'under_10pct',
      off_route: '10pct_plus',
      ambiguous: '10pct_plus',
      longest_gap: '25s_plus',
    });
  });
});

describe('ReminderTelemetry', () => {
  it('sends armed once, then an alert with its buckets, the ride quality and the end, each once across reloads', () => {
    const storage = memory();
    const { events, analytics } = recorder();
    const t = new ReminderTelemetry(analytics, storage);
    t.observe(status({ state: 'acquiring', mode: 'stop-sequence' }));
    t.observe(status({ state: 'tracking', mode: 'stop-sequence' }));
    const alerted = status({
      state: 'alerted',
      mode: 'stop-sequence',
      alert: 'next',
      alertStops: 1,
      alertDistanceM: 320,
      alertSeconds: 45,
      rideStats: { fixes: 50, stale: 1, inaccurate: 0, offRoute: 0, ambiguous: 0, implausible: 0, maxGapMs: 3000 },
    });
    t.observe(alerted);
    // A reload reads the same ended status again: nothing more is sent.
    new ReminderTelemetry(analytics, storage).observe(alerted);
    expect(events).toEqual([
      { name: 'reminder_armed', properties: { mode: 'stop_sequence' } },
      { name: 'reminder_alerted', properties: { kind: 'next', stops_left: '1', distance: '250_500m', lead: '30_60s' } },
      {
        name: 'reminder_ride_quality',
        properties: {
          fixes: '20_100',
          stale: 'under_10pct',
          inaccurate: 'none',
          off_route: 'none',
          ambiguous: 'none',
          longest_gap: 'under_10s',
        },
      },
      { name: 'reminder_ended', properties: { outcome: 'triggered', cause: 'none' } },
    ]);
    expect(events.every(e => cleanEvent(e) !== null)).toBe(true);
    expect(JSON.parse(storage.items.get(REMINDER_TELEMETRY_KEY)!)).toEqual({ sessionId: 's1', stages: ['armed', 'alerted', 'ended'] });
  });

  it('counts an alert from an older binary with unknown buckets and no ride quality', () => {
    const { events, analytics } = recorder();
    new ReminderTelemetry(analytics, memory()).observe(status({ state: 'alerted', alert: 'qualified' }));
    expect(events).toEqual([
      { name: 'reminder_armed', properties: { mode: 'road' } },
      { name: 'reminder_alerted', properties: { kind: 'qualified', stops_left: 'unknown', distance: 'unknown', lead: 'unknown' } },
      { name: 'reminder_ended', properties: { outcome: 'triggered', cause: 'none' } },
    ]);
  });

  it('gives a missed or failed ride its cause, a stop by the rider is a cancel, and a new session starts over', () => {
    const storage = memory();
    const { events, analytics } = recorder();
    const t = new ReminderTelemetry(analytics, storage);
    t.observe(status({ state: 'tracking' }));
    t.observe(status({ state: 'missed', reason: 'destination-passed' }));
    t.observe(status({ sessionId: 's2', state: 'uncertain', reason: 'location-stale' }));
    t.observe(status({ sessionId: 's2', state: 'failed', reason: 'location-stale' }));
    t.observe(status({ sessionId: 's3', state: 'tracking' }));
    t.observe(status({ sessionId: 's3', state: 'cancelled' }));
    expect(events.map(e => [e.name, e.properties ?? {}])).toEqual([
      ['reminder_armed', { mode: 'road' }],
      ['reminder_ended', { outcome: 'missed', cause: 'destination' }],
      ['reminder_armed', { mode: 'road' }],
      ['reminder_ended', { outcome: 'failed', cause: 'tracking' }],
      ['reminder_armed', { mode: 'road' }],
      ['reminder_cancelled', {}],
    ]);
  });

  it('ignores no session and a state this bundle does not know, and reports a refused start by its cause', () => {
    const { events, analytics } = recorder();
    const t = new ReminderTelemetry(analytics, null);
    t.observe(null);
    t.observe(status({ state: 'hovering' as RideStatus['state'] }));
    t.startFailed('permission-notification');
    t.startFailed('a-newer-reason');
    expect(events).toEqual([
      { name: 'reminder_start_failed', properties: { cause: 'notification' } },
      { name: 'reminder_start_failed', properties: { cause: 'other' } },
    ]);
  });
});
