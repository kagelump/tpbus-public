// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import * as sentryAdapter from '../src/adapters/sentry';
import { createTelemetryQa, type TelemetryQaInputs } from '../src/app/telemetry-qa';
import { renderTelemetryQa } from '../src/ui/telemetry-preview';

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const ended = { mode: 'text', outcome: 'chose', chosen: 'stop', rank: '1', last: 'results', saw_empty: 'no' } as const;
const result = { name: 'search_ended', properties: { ...ended, query: 'do not transmit' } } as const;
const dsn = 'https://0123456789abcdef0123456789abcdef@o123.ingest.us.sentry.io/456';

function setup(overrides: Partial<TelemetryQaInputs> = {}) {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response());
  const loadSentry = vi.fn(async () => sentryAdapter);
  const qa = createTelemetryQa({
    environment: 'beta',
    platform: 'ios',
    bundleVersion: '1.2.3',
    release: () => ({ app_version: '1.1.4', app_build: 1010400 }),
    posthog: { projectToken: 'phc_ExampleQaFixture99', region: 'us' },
    sentryDsn: dsn,
    loadSentry,
    now: () => 1500,
    send,
    ...overrides,
  });
  const posthogCalls = () => send.mock.calls.filter(([url]) => String(url).includes('posthog.com'));
  const sentryCalls = () => send.mock.calls.filter(([url]) => String(url).includes('sentry.io'));
  return { qa, send, loadSentry, posthogCalls, sentryCalls };
}

describe('native telemetry QA', () => {
  it.each([{ environment: undefined }, { platform: 'web' }, { platform: 'headless' }])(
    'is absent outside a native QA or release build (%o)',
    overrides => {
      expect(setup(overrides).qa).toBeUndefined();
    },
  );

  it('starts with both signals off and sends nothing, nor loads Sentry, until switched on', async () => {
    const { qa, send, loadSentry } = setup();
    expect(qa!.state).toEqual({ analytics: { configured: true, on: false }, diagnostics: { configured: true, on: false } });
    qa!.analytics.track(result);
    expect(qa!.testError()).toBe(false);
    await settle();
    expect(send).not.toHaveBeenCalled();
    expect(loadSentry).not.toHaveBeenCalled();
  });

  it('leaves the native version and build out until the shell reports them', async () => {
    let reported: { app_version?: string; app_build?: number } | undefined = undefined;
    const { qa, posthogCalls } = setup({ release: () => reported });
    expect(await qa!.set('analytics', true)).toBe(true);
    qa!.analytics.track(result);
    await settle();
    const first = JSON.parse(String(posthogCalls()[0]![1]!.body)).properties;
    expect(first).not.toHaveProperty('app_version');
    expect(first).not.toHaveProperty('app_build');

    reported = { app_version: '1.2.0', app_build: 1020001 };
    expect(await qa!.set('analytics', false)).toBe(false);
    expect(await qa!.set('analytics', true)).toBe(true); // a new session reads the context again
    qa!.analytics.track(result);
    await settle();
    expect(JSON.parse(String(posthogCalls().at(-1)![1]!.body)).properties).toMatchObject({ app_version: '1.2.0', app_build: 1020001 });
  });

  it('sends only sanitized search events with the native platform, and stops on withdrawal', async () => {
    const { qa, posthogCalls } = setup();
    expect(await qa!.set('analytics', true)).toBe(true);
    qa!.analytics.track({ name: 'app_opened' });
    qa!.analytics.track(result);
    await settle();
    expect(posthogCalls()).toHaveLength(1);
    const body = JSON.parse(String(posthogCalls()[0]![1]!.body));
    expect(body).toMatchObject({
      event: 'search_ended',
      // An OTA install: the 1.2.3 web bundle runs on the 1.1.4 (1010400) store binary
      properties: { environment: 'beta', platform: 'ios', bundle_version: '1.2.3', app_version: '1.1.4', app_build: 1010400, ...ended },
    });
    expect(JSON.stringify(body)).not.toContain('do not transmit');

    qa!.analytics.track(result); // queued before the withdrawal
    expect(await qa!.set('analytics', false)).toBe(false);
    qa!.analytics.track(result);
    await settle();
    expect(posthogCalls()).toHaveLength(1);
    expect(qa!.state.analytics.on).toBe(false);
  });

  it('aborts an in-flight PostHog request on withdrawal', async () => {
    let signal: AbortSignal | undefined;
    const send = vi.fn<typeof fetch>((_url, init) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    });
    const { qa } = setup({ send });
    await qa!.set('analytics', true);
    qa!.analytics.track(result);
    await settle();
    expect(signal?.aborted).toBe(false);
    qa!.stop();
    expect(signal?.aborted).toBe(true);
  });

  it('sends a synthetic Sentry error and timing only while diagnostics are on', async () => {
    const { qa, sentryCalls, posthogCalls } = setup();
    expect(await qa!.set('diagnostics', true)).toBe(true);
    expect(qa!.testError()).toBe(true);
    expect(qa!.testTiming()).toBe(true);
    await settle();
    expect(sentryCalls()).toHaveLength(2);
    expect(posthogCalls()).toHaveLength(0);
    const envelope = String(sentryCalls()[0]![1]!.body);
    expect(envelope).toContain('unclassified:other');
    expect(envelope).toContain('"platform":"ios"');
    expect(envelope).toContain('app_ready');

    await qa!.set('diagnostics', false);
    expect(qa!.testError()).toBe(false);
    await settle();
    expect(sentryCalls()).toHaveLength(2);
  });

  it('discards a Sentry load that finishes after diagnostics were switched off', async () => {
    let release!: () => void;
    const loadSentry = vi.fn(() => new Promise<typeof sentryAdapter>(resolve => (release = () => resolve(sentryAdapter))));
    const { qa, sentryCalls } = setup({ loadSentry });
    const pending = qa!.set('diagnostics', true);
    await qa!.set('diagnostics', false);
    release();
    expect(await pending).toBe(false);
    expect(qa!.state.diagnostics.on).toBe(false);
    expect(qa!.testError()).toBe(false);
    await settle();
    expect(sentryCalls()).toHaveLength(0);
  });

  it('reports an unconfigured vendor and refuses to switch it on', async () => {
    const { qa, send } = setup({ posthog: { projectToken: undefined, region: 'us' }, sentryDsn: undefined });
    expect(qa!.state).toEqual({ analytics: { configured: false, on: false }, diagnostics: { configured: false, on: false } });
    expect(await qa!.set('analytics', true)).toBe(false);
    expect(await qa!.set('diagnostics', true)).toBe(false);
    expect(qa!.state.diagnostics.on).toBe(false);
    qa!.analytics.track(result);
    await settle();
    expect(send).not.toHaveBeenCalled();
  });

  it('sends the installation ID to both vendors and restarts both under the new ID after a reset', async () => {
    let id: string | undefined = '0b9e2f4c-3c1a-4f7e-9d2b-6a1c5e8f7a90';
    const listeners: (() => void)[] = [];
    const identity = { current: () => id as never, onReset: (l: () => void) => (listeners.push(l), () => {}) };
    const { qa, posthogCalls, sentryCalls } = setup({ identity });
    await qa!.set('analytics', true);
    await qa!.set('diagnostics', true);
    qa!.analytics.track(result);
    qa!.testError();
    await settle();
    expect(JSON.parse(String(posthogCalls()[0]![1]!.body)).distinct_id).toBe(id);
    expect(String(sentryCalls()[0]![1]!.body)).toContain(`"id":"${id}"`);

    id = undefined;
    for (const l of [...listeners]) l();
    await settle();
    expect(qa!.state.analytics.on).toBe(true);
    qa!.analytics.track(result);
    await settle();
    expect(posthogCalls()).toHaveLength(1); // nothing is sent while the new ID is pending
    id = '7d4c1b2a-9e8f-4a6b-8c5d-3e2f1a0b9c8d';
    qa!.analytics.track(result);
    await settle();
    expect(JSON.parse(String(posthogCalls()[1]![1]!.body)).distinct_id).toBe(id);
  });

  it('renders bilingual status and test actions that reflect the state', () => {
    const off = { analytics: { configured: true, on: false }, diagnostics: { configured: false, on: false } };
    const host = document.createElement('div');
    host.innerHTML = renderTelemetryQa('en', off, '');
    expect(host.querySelector('[data-telemetry-qa="analytics"]')!.textContent).toContain('off');
    expect(host.querySelector('[data-telemetry-qa="diagnostics"]')!.textContent).toContain('not configured');
    expect(host.querySelector('input')).toBeNull();
    expect(host.querySelector<HTMLButtonElement>('[data-telemetry-qa-action="error"]')!.disabled).toBe(true);

    host.innerHTML = renderTelemetryQa('zh-Hant', { ...off, diagnostics: { configured: true, on: true } }, '已傳送測試錯誤');
    expect(host.querySelector('[data-telemetry-qa="diagnostics"]')!.textContent).toContain('傳送中');
    expect(host.querySelector<HTMLButtonElement>('[data-telemetry-qa-action="error"]')!.disabled).toBe(false);
    expect(host.textContent).toContain('遙測測試版');
    expect(host.querySelector('[role="status"]')!.textContent).toBe('已傳送測試錯誤');
  });
});

describe('native telemetry in a release build', () => {
  it('sends search events to the production project, tagged production, once the switch allows it', async () => {
    const { qa, posthogCalls } = setup({
      environment: 'production',
      sentryDsn: undefined,
      posthog: { projectToken: 'phc_ExampleProdFixture9', region: 'us' },
    });
    expect(qa!.state).toEqual({ analytics: { configured: true, on: false }, diagnostics: { configured: false, on: false } });
    expect(await qa!.set('analytics', true)).toBe(true);
    qa!.analytics.track(result);
    await settle();
    expect(posthogCalls()).toHaveLength(1);
    expect(JSON.parse(String(posthogCalls()[0]![1]!.body))).toMatchObject({
      api_key: 'phc_ExampleProdFixture9',
      properties: { environment: 'production', platform: 'ios' },
    });
    expect(await qa!.set('diagnostics', true)).toBe(false);
  });

  it('is not configured, and sends nothing, when the build names no PostHog project', async () => {
    const { qa, send } = setup({
      environment: 'production',
      sentryDsn: undefined,
      posthog: { projectToken: undefined, region: undefined },
    });
    expect(qa!.state.analytics.configured).toBe(false);
    expect(await qa!.set('analytics', true)).toBe(false);
    qa!.analytics.track(result);
    await settle();
    expect(send).not.toHaveBeenCalled();
  });

  it('sends exceptions and named failures to PostHog error tracking, holding startup ones until the switch is read', async () => {
    const { qa, posthogCalls } = setup();
    qa!.captureException(new TypeError('early'), 'onerror'); // before the switch is read: held in memory
    expect(await qa!.set('analytics', true)).toBe(true);
    qa!.observability.error('ota_failed', 'verify');
    await vi.waitFor(() => expect(posthogCalls()).toHaveLength(2)); // the shaping chunk loads on the first exception
    const bodies = posthogCalls().map(([, init]) => JSON.parse(String(init!.body)));
    expect(bodies.map(b => b.event)).toEqual(['$exception', '$exception']);
    expect(bodies[0].properties.$exception_list[0]).toMatchObject({ type: 'TypeError', value: 'early' });
    expect(bodies[1].properties).toMatchObject({
      $exception_fingerprint: 'ota_failed:verify',
      app_version: '1.1.4',
      bundle_version: '1.2.3',
    });
  });

  it('drops held exceptions when sharing is off, and sends none while off', async () => {
    const { qa, send } = setup();
    qa!.captureException(new Error('early'));
    expect(await qa!.set('analytics', false)).toBe(false);
    qa!.captureException(new Error('later'));
    qa!.observability.error('worker_failed', 'crashed');
    expect(await qa!.set('analytics', true)).toBe(true);
    await settle();
    expect(send).not.toHaveBeenCalled();
  });

  it('sends only the summary events, not the per-step ones they replace', async () => {
    const { qa, posthogCalls } = setup();
    expect(await qa!.set('analytics', true)).toBe(true);
    qa!.analytics.track({ name: 'favorite_added', properties: { kind: 'stop' } });
    qa!.analytics.track({ name: 'search_tap_unresponsive', properties: { symptom: 'late', phase: 'startup', work: 'none' } });
    qa!.analytics.track(result);
    await settle();
    expect(posthogCalls().map(([, init]) => JSON.parse(String(init!.body)).event)).toEqual(['search_ended']);
  });
});
