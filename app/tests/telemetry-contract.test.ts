// What the release build sends to PostHog, end to end through the real path (telemetry-qa → PostHog adapter → fetch).
// - The contract: each sent event's name and the values each field may take, pinned in tests/fixtures/telemetry-contract.json. A change
//   to the events the app sends, or to their fields, shows up in that file's diff, which is also the moment to check the store privacy
//   answers.
// - Delivery: every sent event, in bursts as large as the adapter promises to hold, against a slow server, arrives once and in order.
//   An adapter that dropped part of a burst (it once sent 2 and dropped the rest, so `reminder_ended` never arrived) fails here.
import { describe, expect, it } from 'vitest';
import { CATALOG_FIELDS, cleanEvent, type AnalyticsEvent } from '../src/analytics/catalog';
import { createTelemetryQa, SENT_EVENTS } from '../src/app/telemetry-qa';
import * as sentryAdapter from '../src/adapters/sentry';

/** The adapter's promise: 2 requests in flight and 8 waiting (src/adapters/posthog.ts). */
const BURST = 10;
const settleFor = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** One valid event per sent event name: each field's first allowed value. */
function sample(name: string): AnalyticsEvent {
  const fields = Object.entries<readonly string[]>(CATALOG_FIELDS[name as keyof typeof CATALOG_FIELDS]);
  return (fields.length ? { name, properties: Object.fromEntries(fields.map(([k, v]) => [k, v[0]])) } : { name }) as AnalyticsEvent;
}

function release() {
  const received: string[] = [];
  // A slow server: each request answers 20 ms later, so a burst piles up behind the adapter's in-flight limit.
  const send: typeof fetch = async (_url, init) => {
    await settleFor(20);
    received.push(JSON.parse(String(init?.body)).event);
    return new Response();
  };
  const qa = createTelemetryQa({
    environment: 'production',
    platform: 'android',
    bundleVersion: '1.2.4',
    posthog: { projectToken: 'phc_ExampleReleaseFixture1', region: 'us' },
    sentryDsn: undefined,
    loadSentry: async () => sentryAdapter,
    now: () => 0,
    send,
  })!;
  return { qa, received };
}

describe('telemetry contract', () => {
  it('pins the events the app sends and their fields', async () => {
    const contract = Object.fromEntries(
      [...SENT_EVENTS].sort().map(name => [name, CATALOG_FIELDS[name as keyof typeof CATALOG_FIELDS] ?? 'NOT IN THE CATALOG']),
    );
    await expect(JSON.stringify(contract, null, 2) + '\n').toMatchFileSnapshot('fixtures/telemetry-contract.json');
  });

  it('sends only catalog events, each of which a valid sample passes', () => {
    for (const name of SENT_EVENTS) {
      expect(Object.hasOwn(CATALOG_FIELDS, name), name).toBe(true);
      expect(cleanEvent(sample(name)), name).not.toBeNull();
    }
  });

  it('delivers every sent event, in bursts the adapter promises to hold, once each and in order', async () => {
    const { qa, received } = release();
    expect(await qa.set('analytics', true)).toBe(true);
    const names = [...SENT_EVENTS];
    // Every event must at some point wait behind the 2 in flight (a burst position of 2 or more): add rotations until each has.
    const order: string[] = [];
    const queued = new Set<string>();
    for (let shift = 0; queued.size < names.length; shift++) {
      const pass = [...names.slice(shift), ...names.slice(0, shift)];
      pass.forEach((name, i) => (order.length + i) % BURST >= 2 && queued.add(name));
      order.push(...pass);
    }
    for (let i = 0; i < order.length; i += BURST) {
      const burst = order.slice(i, i + BURST);
      for (const name of burst) qa.analytics.track(sample(name));
      await settleFor(20 * BURST + 100);
    }
    expect(received).toEqual(order);
  });
});
