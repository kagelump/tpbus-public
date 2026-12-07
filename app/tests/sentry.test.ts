import { describe, expect, it, vi } from 'vitest';
import { createSentryQaSession } from '../src/adapters/sentry';
import { measurementTestContext } from './support/measurement';

const context = { ...measurementTestContext, environment: 'beta' } as const;
const config = { enabled: true, dsn: 'https://0123456789abcdef0123456789abcdef@o123.ingest.us.sentry.io/456', timingSampleRate: 1 };
const allow = { allowed: () => true };
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));

describe('Sentry QA session', () => {
  it('does not deliver from normal builds, untrusted endpoints or without permission', async () => {
    const send = vi.fn<typeof fetch>();
    for (const session of [
      createSentryQaSession({ ...context, environment: 'production' }, config, allow, Date.now, send),
      createSentryQaSession(context, { ...config, dsn: config.dsn.replace('sentry.io', 'example.com') }, allow, Date.now, send),
      createSentryQaSession(context, config, { allowed: () => false }, Date.now, send),
    ])
      session.observability.error('startup_failed');
    await settle();
    expect(send).not.toHaveBeenCalled();
  });

  it('sends real SDK envelopes with a bounded breadcrumb trail and portable timing', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    const session = createSentryQaSession(context, config, allow, Date.now, send);
    for (let i = 0; i < 15; i++) session.observability.breadcrumb('renderer_ready');
    session.observability.error('startup_failed');
    const secret = new Error('https://test.invalid/?private_coordinates=1');
    await expect(
      session.observability.measure('startup', async () => {
        throw secret;
      }),
    ).rejects.toBe(secret);
    await settle();

    const [errorRequest, timingRequest] = send.mock.calls;
    expect(errorRequest?.[0]).toMatch(/^https:\/\/o123\.ingest\.us\.sentry\.io\/api\/456\/envelope\//);
    expect(errorRequest?.[1]).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: false });
    const body = (call: typeof errorRequest) => String(call?.[1]?.body);
    const payload = (call: typeof errorRequest) => JSON.parse(body(call).split('\n')[2] ?? '');
    expect(payload(errorRequest)).toMatchObject({
      release: 'org.hinoka.tpbus.web@1.1.5',
      environment: 'beta',
      tags: context,
      fingerprint: ['tpbus', 'startup_failed'],
      message: 'startup_failed',
      breadcrumbs: expect.arrayContaining([{ category: 'tpbus', message: 'renderer_ready', timestamp: expect.any(Number) }]),
    });
    expect(payload(errorRequest).breadcrumbs).toHaveLength(12);
    expect(payload(timingRequest)).toMatchObject({
      type: 'transaction',
      transaction: 'startup',
      contexts: { trace: { status: 'internal_error' } },
    });
    expect(body(timingRequest)).not.toContain('private_coordinates');
    expect(payload(errorRequest)).not.toHaveProperty('user');
    expect(payload(errorRequest)).not.toHaveProperty('request');
  });

  it('groups each cause of an error on its own and tags it', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    const session = createSentryQaSession(context, config, allow, Date.now, send);
    session.observability.error('feed_unavailable', 'rate_limited');
    await settle();
    const payload = JSON.parse(String(send.mock.calls[0]?.[1]?.body).split('\n')[2] ?? '');
    expect(payload).toMatchObject({
      fingerprint: ['tpbus', 'feed_unavailable', 'rate_limited'],
      message: 'feed_unavailable:rate_limited',
      tags: { ...context, cause: 'rate_limited' },
    });
  });

  it('honors sampling and aborts bounded in-flight work without retrying after stop', async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockImplementation(
        (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
      );
    const session = createSentryQaSession(context, { ...config, timingSampleRate: 0 }, allow, Date.now, send);
    session.observability.timing('startup', 300, 'ok');
    for (let i = 0; i < 5; i++) session.observability.error('startup_failed');
    await settle();
    expect(send).toHaveBeenCalledTimes(2);
    session.stop();
    session.observability.error('startup_failed');
    await settle();
    expect(send.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
