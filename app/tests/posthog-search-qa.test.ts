import { describe, expect, it, vi } from 'vitest';
import { createPostHogSearchQa } from '../src/app/posthog-search-qa';

const fixture = () => new URL('http://127.0.0.1:5180/?fixture');
const inputs = {
  development: true,
  native: false,
  location: fixture,
  bundleVersion: '1.2.3',
  projectToken: 'phc_ExampleQaFixture99',
  region: 'us',
};
const ended = { mode: 'text', outcome: 'chose', chosen: 'stop', rank: '1', last: 'results', saw_empty: 'no' } as const;
const result = { name: 'search_ended', properties: { ...ended, query: 'do not transmit' } } as const;
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('browser PostHog search QA', () => {
  it.each([
    { development: false },
    { native: true },
    { location: () => new URL('https://example.test/?fixture') },
    { location: () => new URL('http://localhost:5180/') },
    { projectToken: undefined },
    { region: 'auto' },
  ])('does not offer opt-in outside an explicitly configured loopback browser fixture (%o)', overrides => {
    expect(createPostHogSearchQa({ ...inputs, ...overrides })).toBeUndefined();
  });

  it('is off until explicitly started, emits only sanitized search events, and resets on stop', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    const qa = createPostHogSearchQa(inputs, send)!;
    qa.analytics.track(result);
    await settle();
    expect(send).not.toHaveBeenCalled();

    expect(qa.controls.start()).toBe(true);
    qa.analytics.track({ name: 'app_opened' });
    qa.analytics.track(result);
    await settle();
    expect(send).toHaveBeenCalledOnce();
    const body = (n: number) => JSON.parse(String(send.mock.calls[n]?.[1]?.body));
    expect(body(0)).toMatchObject({
      event: 'search_ended',
      properties: { environment: 'beta', platform: 'web', bundle_version: '1.2.3', ...ended },
    });
    expect(JSON.stringify(body(0))).not.toContain('do not transmit');

    qa.analytics.track(result); // Stop before the adapter's deferred send can run.
    qa.controls.stop();
    qa.analytics.track(result);
    await settle();
    expect(send).toHaveBeenCalledOnce();

    expect(qa.controls.start()).toBe(true);
    qa.analytics.track(result);
    await settle();
    expect(send).toHaveBeenCalledTimes(2);
    expect(body(1).distinct_id).not.toBe(body(0).distinct_id);
  });

  it('revokes eligibility if the page leaves the fixture, even before a queued delivery', async () => {
    let location = fixture();
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    const qa = createPostHogSearchQa({ ...inputs, location: () => location }, send)!;
    expect(qa.controls.start()).toBe(true);
    qa.analytics.track(result);
    location = new URL('http://localhost:5180/');
    await settle();
    qa.analytics.track(result);
    expect(qa.controls.start()).toBe(false);
    expect(send).not.toHaveBeenCalled();
    location = fixture();
    qa.analytics.track(result);
    await settle();
    expect(send).not.toHaveBeenCalled();
  });
});
