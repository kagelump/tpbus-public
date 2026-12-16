// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { AnalyticsEvent } from '../src/analytics';
import { wireUsage } from '../src/app/usage-wiring';

describe('usage wiring', () => {
  it('queues what it is told until the summary chunk is in, and sends app_session when the page is hidden', async () => {
    const events: AnalyticsEvent[] = [];
    let mounted = 'map';
    const subscribers: ((s: { mounted: string }) => void)[] = [];
    const leaves: (() => void)[] = [];
    const usage = wireUsage({
      telemetry: { analytics: { track: e => void events.push(e) }, onLeave: fn => void leaves.push(fn) },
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
    // Back on the same screen, then the page is left: the warm session counts that screen and is sent before telemetry stops.
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    for (const fn of leaves) fn();
    expect(events[2]!.properties).toMatchObject({ start: 'warm', used_stop: 'yes' });
  });

  it('passes events straight on when the summary chunk cannot load', async () => {
    const events: AnalyticsEvent[] = [];
    const usage = wireUsage(
      {
        telemetry: { analytics: { track: e => void events.push(e) }, onLeave: () => {} },
        screen: { get: () => ({ mounted: 'map' }), subscribe: () => {} },
        state: () => ({ location: 'ok', lang: 'zh', lowPower: false, favorites: 0 }),
      },
      () => Promise.reject(new Error('chunk')),
    );
    usage.track({ name: 'reminder_start_failed', properties: { cause: 'permission' } });
    await vi.waitFor(() => expect(events.map(e => e.name)).toEqual(['reminder_start_failed']));
    usage.use('bikes');
    usage.track({ name: 'reminder_start_failed', properties: { cause: 'permission' } });
    expect(events).toHaveLength(2);
  });
});
