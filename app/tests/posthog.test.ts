import { describe, expect, it, vi } from 'vitest';
import { createPostHogQaSession, type PostHogQaConfig } from '../src/adapters/posthog';
import { measurementTestContext } from './support/measurement';

const beta = { ...measurementTestContext, environment: 'beta' } as const;
const config: PostHogQaConfig = { enabled: true, region: 'eu', projectToken: 'phc_testingtoken' };
const policy = { allowed: () => true };
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));

describe('PostHog QA session', () => {
  it('is off without enablement, a valid token, a QA or release build, and permission', async () => {
    const send = vi.fn<typeof fetch>();
    for (const session of [
      createPostHogQaSession(beta, null, policy, send),
      createPostHogQaSession(beta, { ...config, enabled: false }, policy, send),
      createPostHogQaSession({ ...beta, environment: 'development' }, config, policy, send),
      createPostHogQaSession(beta, config, { allowed: () => false }, send),
      createPostHogQaSession(beta, { ...config, projectToken: 'phx_not_a_project_token' }, policy, send),
    ]) {
      session.analytics.track({ name: 'app_opened' });
    }
    await settle();
    expect(send).not.toHaveBeenCalled();
  });

  it('sends only approved properties and rotates its anonymous ID between QA runs', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    const first = createPostHogQaSession(beta, config, policy, send);
    const selection = { source: 'search' as const, query: 'private', stopId: 'private' };
    first.analytics.track({ name: 'stop_selected', properties: selection });
    first.analytics.track({ name: 'app_opened' });
    const second = createPostHogQaSession(beta, config, policy, send);
    second.analytics.track({ name: 'app_opened' });
    await settle();

    expect(send).toHaveBeenCalledTimes(3);
    const calls = send.mock.calls;
    const body = (i: number) => JSON.parse(String(calls[i]?.[1]?.body));
    expect(calls[0]).toEqual([
      'https://eu.i.posthog.com/i/v0/e/',
      expect.objectContaining({ method: 'POST', referrerPolicy: 'no-referrer', credentials: 'omit', redirect: 'error' }),
    ]);
    expect(body(0)).toEqual({
      api_key: config.projectToken,
      event: 'stop_selected',
      distinct_id: expect.any(String),
      properties: { ...beta, source: 'search', schema_version: 1, $process_person_profile: false, $geoip_disable: true },
    });
    expect(body(1).distinct_id).toBe(body(0).distinct_id);
    expect(body(2).distinct_id).not.toBe(body(0).distinct_id);
  });

  it('clears waiting events and aborts in-flight requests on stop, without replaying rejected requests', async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockImplementation(
        (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
      );
    const session = createPostHogQaSession(beta, config, policy, send);
    for (let i = 0; i < 5; i++) session.analytics.track({ name: 'app_opened' });
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(2);
    session.analytics.track({ name: 'app_opened' }); // queued in the port, still awaiting policy recheck
    session.stop();
    await settle();
    expect(send.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
    session.analytics.track({ name: 'app_opened' });
    await settle();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('sends a burst in order as request slots free up, instead of dropping past the second', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    const session = createPostHogQaSession(beta, config, policy, send);
    session.analytics.track({ name: 'reminder_alerted', properties: { kind: 'next', stops_left: '1', distance: '0_100m', lead: '0_30s' } });
    session.analytics.track({
      name: 'reminder_ride_quality',
      properties: { fixes: '20_100', stale: 'none', inaccurate: 'none', off_route: 'none', ambiguous: 'none', longest_gap: 'under_10s' },
    });
    session.analytics.track({ name: 'reminder_ended', properties: { outcome: 'triggered', cause: 'none' } });
    await settle();
    const events = send.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).event);
    expect(events).toEqual(['reminder_alerted', 'reminder_ride_quality', 'reminder_ended']);
  });

  it('keeps the newest events when the queue is full, and clears it when permission is withdrawn', async () => {
    const pending: (() => void)[] = [];
    const send = vi.fn<typeof fetch>().mockImplementation(() => new Promise(resolve => pending.push(() => resolve(new Response()))));
    let allowed = true;
    const session = createPostHogQaSession(beta, config, { allowed: () => allowed }, send);
    const outcomes = ['triggered', 'expired', 'missed', 'failed', 'replaced', 'other'] as const;
    for (let i = 0; i < 12; i++)
      session.analytics.track({ name: 'reminder_ended', properties: { outcome: outcomes[i % 6]!, cause: 'none' } });
    await settle();
    expect(send).toHaveBeenCalledTimes(2); // 2 in flight, 8 waiting, the 2 oldest waiting given up
    pending.shift()?.();
    await settle();
    expect(send).toHaveBeenCalledTimes(3);
    const body = (i: number) => JSON.parse(String(send.mock.calls[i]?.[1]?.body));
    expect(body(2).properties.outcome).toBe('replaced'); // event index 4: indexes 2 and 3 were given up
    allowed = false;
    pending.shift()?.();
    await settle();
    allowed = true;
    pending.shift()?.();
    await settle();
    expect(send).toHaveBeenCalledTimes(3);
  });
});
