// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { AnalyticsEvent } from '../src/analytics';
import { wireUsage } from '../src/app/usage-wiring';

describe('usage wiring', () => {
  it('queues what it is told until the summary chunk is in, and sends app_session when the page is hidden', async () => {
    const events: AnalyticsEvent[] = [];
    let mounted = 'map';
    const subscribers: ((s: { mounted: string }) => void)[] = [];
    const usage = wireUsage({
      analytics: { track: e => void events.push(e) },
      screen: { get: () => ({ mounted }), subscribe: fn => subscribers.push(fn) },
      state: () => ({ location: 'denied', lang: 'en', lowPower: true, favorites: 0 }),
    });
    usage.track({ name: 'reminder_start_failed', properties: { cause: 'permission' } }); // before the chunk loads
    mounted = 'stop';
    for (const fn of subscribers) fn({ mounted });
    await vi.waitFor(() => expect(events).toHaveLength(1)); // the chunk is in and the queue has run
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(events.map(e => e.name)).toEqual(['reminder_start_failed', 'app_session']);
    expect(events[1]!.properties).toMatchObject({
      start: 'cold',
      used_stop: 'yes',
      used_reminder: 'yes',
      location: 'denied',
      lang: 'en',
      low_power: 'yes',
    });
  });
});
