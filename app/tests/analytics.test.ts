import { describe, expect, it } from 'vitest';
import { createAnalytics, noopAnalytics, type Analytics, type AnalyticsEvent, type AnalyticsRecord } from '../src/analytics';
import { measurementTestContext as context, recordingSink } from './support/measurement';

const allow = { allowed: () => true };

describe('product analytics port', () => {
  it('delivers only the catalog fields and vetted release metadata', async () => {
    const recording = recordingSink<AnalyticsRecord>();
    const analytics = createAnalytics({ ...context, installId: 'private' } as typeof context, allow, recording.sink);
    const properties = { source: 'search' as const, query: 'home address', stopId: '1234' };
    analytics.track({ name: 'stop_selected', properties });
    analytics.track({ name: 'stop_selected', properties: { source: 'home address' } } as unknown as AnalyticsEvent);
    analytics.track({ name: 'unknown_event' } as unknown as AnalyticsEvent);
    expect(recording.records).toEqual([]);
    await Promise.resolve();
    expect(recording.records).toEqual([
      { record: { event: { name: 'stop_selected', properties: { source: 'search' } }, schema_version: 1 }, context },
    ]);
  });

  it('lets a feature swap sinks without gaining a dependency on either vendor', async () => {
    function watchAccepted(analytics: Analytics) {
      // A watch transition uses its own product event; selecting a bus or redrawing its view is independent.
      analytics.track({ name: 'bus_watch_started', properties: { source: 'map' } });
    }
    const first = recordingSink<AnalyticsRecord>();
    const second: AnalyticsEvent[] = [];
    watchAccepted(createAnalytics(context, allow, first.sink));
    watchAccepted(
      createAnalytics(context, allow, ({ event }) => {
        second.push(event);
      }),
    );
    watchAccepted(noopAnalytics);
    await Promise.resolve();
    expect(second).toEqual([{ name: 'bus_watch_started', properties: { source: 'map' } }]);
    expect(first.records.map(({ record }) => record.event)).toEqual(second);
  });

  it('drops events without permission, including queued work after opt-out', async () => {
    const recording = recordingSink<AnalyticsRecord>();
    let enabled = true;
    const analytics = createAnalytics(context, { allowed: () => enabled }, recording.sink);
    analytics.track({ name: 'app_opened' });
    enabled = false;
    analytics.track({ name: 'app_opened' });
    await Promise.resolve();
    enabled = true;
    await Promise.resolve();
    expect(recording.records).toEqual([]);
    analytics.track({ name: 'app_opened' });
    await Promise.resolve();
    expect(recording.records).toHaveLength(1);
  });

  it('survives synchronous and asynchronous adapter failures and accepts subsequent events', async () => {
    let calls = 0;
    const analytics = createAnalytics(context, allow, () => {
      if (++calls === 1) throw new Error('SDK not initialized');
      if (calls === 2) return Promise.reject(new Error('offline'));
    });
    analytics.track({ name: 'app_opened' });
    analytics.track({ name: 'app_opened' });
    await new Promise(resolve => setTimeout(resolve, 0));
    analytics.track({ name: 'app_opened' });
    await Promise.resolve();
    expect(calls).toBe(3);
  });

  it('caps in-flight handoffs to an unresponsive adapter and resumes after they settle', async () => {
    let release!: () => void;
    const waiting = new Promise<void>(resolve => {
      release = resolve;
    });
    let calls = 0;
    const analytics = createAnalytics(context, allow, () => {
      calls++;
      return waiting;
    });
    for (let i = 0; i < 100; i++) analytics.track({ name: 'app_opened' });
    await Promise.resolve();
    expect(calls).toBe(32);
    release();
    await new Promise(resolve => setTimeout(resolve, 0));
    analytics.track({ name: 'app_opened' });
    await Promise.resolve();
    expect(calls).toBe(33);
  });
});
