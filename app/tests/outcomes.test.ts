import { describe, expect, expectTypeOf, it } from 'vitest';
import { createAnalytics, type AnalyticsEvent, type AnalyticsRecord } from '../src/analytics';
import { CATALOG_FIELDS, OPEN_ENDED_FIELDS } from '../src/analytics/catalog';
import { ERROR_CAUSES, createObservability, type Observation } from '../src/observability';
import {
  REMINDER_CAUSE,
  REMINDER_END,
  journeyEndReason,
  REMINDER_REJECTION_CAUSE,
  SCENE_REJECTION_CAUSE,
  reminderCause,
  reminderEnd,
} from '../src/measurement/outcomes';
import { LOCATION_CAUSE, STORAGE_CAUSE, type LocationFailure } from '../src/measurement/failures';
import type { NearbyFailure } from '../src/ui/nearby';
import { measurementTestContext as context, recordingSink } from './support/measurement';

const allow = { allowed: () => true };

describe('measurement outcomes: every end and failure has a value', () => {
  it('maps every journey end, through the reminder’s end when the reminder ended it', () => {
    expect(journeyEndReason('user')).toBe('cancelled');
    expect(journeyEndReason('arrived')).toBe('arrived');
    expect(journeyEndReason('expired')).toBe('expired');
    expect(journeyEndReason('routeGone')).toBe('unavailable');
    expect(journeyEndReason('reminderTerminal', 'alerted')).toBe('arrived');
    expect(journeyEndReason('reminderTerminal', 'missed')).toBe('missed');
    expect(journeyEndReason('reminderTerminal', 'failed')).toBe('failed');
    expect(journeyEndReason('reminderTerminal', 'expired')).toBe('expired');
    expect(journeyEndReason('reminderTerminal', 'cancelled')).toBe('cancelled');
    expect(journeyEndReason('reminderTerminal', 'a-newer-state')).toBe('other');
  });

  it('maps every reminder state, and every terminal one to an end the catalog accepts', async () => {
    const recording = recordingSink<AnalyticsRecord>();
    const analytics = createAnalytics(context, allow, recording.sink);
    for (const end of Object.values(REMINDER_END))
      if (end && end !== 'cancelled')
        analytics.track({
          name: 'reminder_ride',
          properties: {
            mode: 'road',
            outcome: end,
            cause: 'none',
            alert: 'none',
            stops_left: 'none',
            distance: 'none',
            lead: 'none',
            fixes: 'unknown',
            stale: 'unknown',
            inaccurate: 'unknown',
            off_route: 'unknown',
            ambiguous: 'unknown',
            longest_gap: 'unknown',
          },
        });
    await Promise.resolve();
    expect(recording.records.map(({ record }) => (record.event.properties as { outcome: string }).outcome)).toEqual([
      'triggered',
      'expired',
      'missed',
      'failed',
    ]);
  });

  it('gives every reminder reason a cause the observability port accepts unchanged', async () => {
    const recording = recordingSink<Observation>();
    const diagnostics = createObservability(context, allow, () => 0, recording.sink);
    for (const cause of Object.values(REMINDER_CAUSE)) diagnostics.error('reminder_failed', cause);
    await Promise.resolve();
    const sent = recording.records.map(({ record }) => (record.kind === 'error' ? record.cause : undefined));
    expect(sent).toEqual(Object.values(REMINDER_CAUSE));
    expect(sent).not.toContain('other');
  });

  it('marks a state from a newer native binary unrecognized, not an end, and counts an unknown reason as other', () => {
    // A new state may be an active one: it must not use up the session's single reminder_ended (the owner reports bridge_mismatch).
    expect(reminderEnd('paused-by-os')).toBe('unrecognized');
    expect(reminderEnd('tracking')).toBeNull();
    expect(reminderEnd('alerted')).toBe('triggered');
    expect(reminderCause('battery-saver')).toBe('other');
    expect(reminderCause(undefined)).toBe('other');
    expect(reminderCause('permission-precise')).toBe('permission');
  });

  it('names the native rejection codes too', () => {
    expect(REMINDER_REJECTION_CAUSE).toEqual({ 'settings-unavailable': 'settings' });
    expect(reminderCause('settings-unavailable')).toBe('settings');
  });

  it('ends every error cause list in exactly one other', () => {
    for (const [code, causes] of Object.entries<readonly string[]>(ERROR_CAUSES)) {
      expect(causes.at(-1), code).toBe('other');
      expect(
        causes.filter(cause => cause === 'other'),
        code,
      ).toHaveLength(1);
    }
  });

  it('ends every open-ended catalog list in other, and only those', () => {
    for (const [event, definition] of Object.entries(CATALOG_FIELDS))
      for (const [field, choices] of Object.entries<readonly string[]>(definition)) {
        const open = OPEN_ENDED_FIELDS.has(field);
        expect(choices.at(-1) === 'other', `${event}.${field}`).toBe(open);
        expect(choices.filter(choice => choice === 'other').length, `${event}.${field}`).toBe(open ? 1 : 0);
      }
  });

  it('covers storage, scene rejection and location failures', () => {
    expect(Object.entries(STORAGE_CAUSE).filter(([, cause]) => cause)).toEqual([
      ['unrecognized', 'unrecognized'],
      ['corrupt', 'corrupt'],
    ]);
    expect(SCENE_REJECTION_CAUSE.staleGeneration).toBeNull();
    expect(SCENE_REJECTION_CAUSE.internalError).toBe('internal');
    expect(LOCATION_CAUSE).toMatchObject({ denied: null, off: null, approximate: null }); // the person's choice, not a failure
    // The UI's location failures are all covered by the location mapping.
    expectTypeOf<NearbyFailure>().toEqualTypeOf<LocationFailure>();
    expect(Object.keys(LOCATION_CAUSE)).toEqual(['denied', 'off', 'unavailable', 'timeout', 'unsupported', 'invalid', 'approximate']);
  });
});

describe('unknown values are counted, not dropped', () => {
  it('records an unknown end reason or cause as other, and still drops unknown events and closed fields', async () => {
    const recording = recordingSink<AnalyticsRecord>();
    const analytics = createAnalytics(context, allow, recording.sink);
    analytics.track({ name: 'journey_ended', properties: { reason: 'teleported' } } as unknown as AnalyticsEvent);
    analytics.track({ name: 'reminder_start_failed', properties: { cause: 'https://private.invalid' } } as unknown as AnalyticsEvent);
    analytics.track({ name: 'journey_ended', properties: { reason: 'unavailable' } });
    analytics.track({ name: 'favorite_added', properties: { kind: 'route' } });
    analytics.track({ name: 'journey_ended' } as unknown as AnalyticsEvent);
    analytics.track({ name: 'bus_watch_ended', properties: { reason: 42 } } as unknown as AnalyticsEvent);
    analytics.track({ name: 'stop_selected', properties: { source: 'somewhere' } } as unknown as AnalyticsEvent);
    analytics.track({ name: 'brand_new_event' } as unknown as AnalyticsEvent);
    await Promise.resolve();
    expect(recording.records.map(({ record }) => record.event)).toEqual([
      { name: 'journey_ended', properties: { reason: 'other' } },
      { name: 'reminder_start_failed', properties: { cause: 'other' } },
      { name: 'journey_ended', properties: { reason: 'unavailable' } },
      { name: 'favorite_added', properties: { kind: 'route' } },
      { name: 'journey_ended', properties: { reason: 'other' } },
      { name: 'bus_watch_ended', properties: { reason: 'other' } },
    ]);
  });

  it('reports an unknown error code as unclassified and an unknown cause as other, without sending either value', async () => {
    const recording = recordingSink<Observation>();
    const diagnostics = createObservability(context, allow, () => 0, recording.sink);
    diagnostics.error('feed_unavailable', 'rate_limited');
    diagnostics.error('feed_unavailable', 'https://private.invalid' as 'other');
    diagnostics.error('private stop 1234' as 'unclassified');
    diagnostics.error('unhandled_error', 'rejection');
    diagnostics.error('bridge_mismatch', 'reminder_state');
    const code = 'feed_unavailable' as 'feed_unavailable' | 'renderer_failed';
    // @ts-expect-error a cause only goes with its own code, even for a union-typed code
    diagnostics.error(code, 'context_lost');
    // Non-string codes from a JS caller, even ones that coerce to a known code, are never sent as themselves.
    const sneaky = { toString: () => 'feed_unavailable', secret: 'stop 1234' };
    diagnostics.error(...([sneaky] as unknown as ['unclassified']));
    diagnostics.error(...([['startup_failed']] as unknown as ['unclassified']));
    diagnostics.metric(sneaky as unknown as 'feed_age_seconds', 5);
    await Promise.resolve();
    expect(recording.records.map(({ record }) => record)).toEqual([
      { kind: 'error', code: 'feed_unavailable', cause: 'rate_limited' },
      { kind: 'error', code: 'feed_unavailable', cause: 'other' },
      { kind: 'error', code: 'unclassified', cause: 'other' },
      { kind: 'error', code: 'unhandled_error', cause: 'rejection' },
      { kind: 'error', code: 'bridge_mismatch', cause: 'reminder_state' },
      { kind: 'error', code: 'feed_unavailable', cause: 'other' },
      { kind: 'error', code: 'unclassified', cause: 'other' },
      { kind: 'error', code: 'unclassified', cause: 'other' },
    ]);
    expect(JSON.stringify(recording.records)).not.toContain('stop 1234');
  });
});
