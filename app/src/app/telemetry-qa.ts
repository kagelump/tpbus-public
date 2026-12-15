// App telemetry: search outcomes to PostHog and, in QA builds, synthetic diagnostics to Sentry, from the installed iOS/Android app.
// A QA build (`vite build --mode telemetry-qa`, environment `beta`) sends to the QA projects so payloads, headers and withdrawal can
// be inspected on a device; its switch starts off. A release build (environment `production`) sends search outcomes to the PostHog
// project its build settings name, and to nothing when they name none; the rollout policy turns it on unless the person turned
// "Share usage and diagnostics" off (measurement/sharing.ts). Events carry the installation ID, so both vendors see the same one.
import { createPostHogQaSession } from '../adapters/posthog';
import type { createSentryQaSession } from '../adapters/sentry';
import { noopAnalytics, type Analytics } from '../analytics';
import { noopObservability } from '../observability';
import type { MeasurementContext } from '../measurement/context';
import type { TelemetrySignal } from '../measurement/choices';
import type { InstallationIdentity } from '../core/installation-identity';

type SentryQa = ReturnType<typeof createSentryQaSession>;

export interface TelemetryQaInputs {
  /** `beta` in a `--mode telemetry-qa` build, `production` in a release build; anything else has no telemetry. */
  environment: 'beta' | 'production' | undefined;
  platform: string;
  bundleVersion: string;
  /**
   * The installed binary's version and build number, when the native shell reports them. With `bundleVersion` (the running
   * web bundle, OTA or not) they tell an OTA install from the store build it runs on.
   */
  release?: () => { app_version?: string; app_build?: number } | undefined;
  posthog: { projectToken: string | undefined; region: string | undefined };
  sentryDsn: string | undefined;
  /** Loads the Sentry adapter on first use, so the SDK is fetched only once diagnostics are switched on. */
  loadSentry: () => Promise<{ createSentryQaSession: typeof createSentryQaSession }>;
  now: () => number;
  send?: typeof fetch;
  /** The installation ID both vendors receive. A reset ends both sessions and starts new ones under the new ID. */
  identity?: Pick<InstallationIdentity, 'current' | 'onReset'>;
}

// The events the app sends: search outcomes, and the responsiveness signals (measurement/responsiveness.ts). Their fields are pinned
// by tests/fixtures/telemetry-contract.json (tests/telemetry-contract.test.ts): a change here or in their catalog entries updates it.
export const SENT_EVENTS: ReadonlySet<string> = new Set([
  'search_started',
  'search_results_shown',
  'search_no_results',
  'search_abandoned',
  'search_unavailable',
  'ui_stall',
  'search_tap_unresponsive',
  'reminder_armed',
  'reminder_start_failed',
  'reminder_cancelled',
  'reminder_alerted',
  'reminder_ride_quality',
  'reminder_ended',
]);

export type TelemetryQaState = Readonly<Record<TelemetrySignal, { configured: boolean; on: boolean }>>;

export function createTelemetryQa(inputs: TelemetryQaInputs) {
  const { environment, platform } = inputs;
  if ((environment !== 'beta' && environment !== 'production') || (platform !== 'ios' && platform !== 'android')) return undefined;
  const { projectToken, region } = inputs.posthog;
  const posthogConfig = projectToken && (region === 'us' || region === 'eu') ? ({ enabled: true, region, projectToken } as const) : null;
  const sentryConfig = inputs.sentryDsn ? { enabled: true, dsn: inputs.sentryDsn, timingSampleRate: 1 } : null;
  const startedAt = inputs.now();

  const context = (): MeasurementContext => {
    const { app_version, app_build } = inputs.release?.() ?? {};
    return {
      environment,
      platform,
      bundle_version: inputs.bundleVersion,
      ...(app_version ? { app_version } : {}),
      ...(app_build ? { app_build } : {}),
    };
  };

  let posthog: ReturnType<typeof createPostHogQaSession> | undefined;
  let sentry: SentryQa | undefined;
  // Bumped on every diagnostics change, so a Sentry load that finishes after a withdrawal is discarded.
  let sentryGeneration = 0;
  const on = { analytics: false, diagnostics: false };

  const stopAnalytics = () => {
    on.analytics = false;
    posthog?.stop();
    posthog = undefined;
  };
  const stopDiagnostics = () => {
    on.diagnostics = false;
    sentryGeneration++;
    sentry?.stop();
    sentry = undefined;
  };

  async function startDiagnostics(): Promise<boolean> {
    if (!sentryConfig) return false;
    on.diagnostics = true;
    if (sentry) return true;
    const generation = ++sentryGeneration;
    const { createSentryQaSession } = await inputs.loadSentry();
    if (generation !== sentryGeneration || !on.diagnostics) return false;
    const next = createSentryQaSession(
      context(),
      sentryConfig,
      { allowed: () => on.diagnostics },
      inputs.now,
      inputs.send,
      inputs.identity,
    );
    if (next.observability === noopObservability) {
      on.diagnostics = false;
      return false;
    }
    sentry = next;
    return true;
  }

  const analytics: Analytics = {
    track(event) {
      if (on.analytics && SENT_EVENTS.has(event.name)) posthog?.analytics.track(event);
    },
  };

  const qa = {
    environment,
    analytics,
    get state(): TelemetryQaState {
      return {
        analytics: { configured: posthogConfig !== null, on: on.analytics },
        diagnostics: { configured: sentryConfig !== null, on: on.diagnostics },
      };
    },
    /** Switch one signal. Off stops the session synchronously: in-flight requests are aborted and nothing is kept. */
    async set(signal: TelemetrySignal, wanted: boolean): Promise<boolean> {
      if (signal === 'analytics') {
        if (!wanted || !posthogConfig) {
          stopAnalytics();
          return false;
        }
        if (posthog) return true;
        const next = createPostHogQaSession(context(), posthogConfig, { allowed: () => on.analytics }, inputs.send, inputs.identity);
        if (next.analytics === noopAnalytics) return false;
        posthog = next;
        on.analytics = true;
        return true;
      }
      if (!wanted) {
        stopDiagnostics();
        return false;
      }
      return startDiagnostics();
    },
    /** A synthetic `unclassified` error after one breadcrumb: exercises the Sentry error envelope, nothing about the app. */
    testError(): boolean {
      if (!sentry || !on.diagnostics) return false;
      sentry.observability.breadcrumb('app_ready');
      sentry.observability.error('unclassified', 'other');
      return true;
    },
    /** A `startup` timing, measured from page load to this QA module's creation (an approximation; QA only). */
    testTiming(): boolean {
      if (!sentry || !on.diagnostics) return false;
      sentry.observability.timing('startup', Math.max(0, Math.round(startedAt)), 'ok');
      return true;
    },
    stop() {
      releaseIdentity?.();
      stopAnalytics();
      stopDiagnostics();
    },
  };
  // The adapters stop themselves on a reset. Old-ID sessions are never reused: wanted signals restart under the new ID.
  const releaseIdentity = inputs.identity?.onReset(() => {
    const wanted = { ...on };
    stopAnalytics();
    stopDiagnostics();
    for (const signal of ['analytics', 'diagnostics'] as const) if (wanted[signal]) void qa.set(signal, true);
  });
  return qa;
}

export type TelemetryQa = NonNullable<ReturnType<typeof createTelemetryQa>>;
