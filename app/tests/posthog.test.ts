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

  it('drops overflow and aborts in-flight requests on stop, without replaying rejected requests', async () => {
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
});
