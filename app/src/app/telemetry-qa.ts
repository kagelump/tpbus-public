// Native telemetry QA (#432): a test build made with `vite build --mode telemetry-qa` sends search outcomes to an isolated PostHog QA
// project and synthetic diagnostics to an isolated Sentry QA project, from the installed iOS/Android app, so the payloads, headers and
// withdrawal can be inspected on a real device. Never a store or OTA build: those are production-mode builds, where this module is
// unreachable (main.ts gates it on the build mode). The shared "Share usage and diagnostics" switch (measurement/sharing.ts) turns
// both on and off; it starts off until the tester turns it on. Events carry the installation ID, so both QA projects see the same one.
import { createPostHogQaSession } from '../adapters/posthog';
import type { createSentryQaSession } from '../adapters/sentry';
import { noopAnalytics, type Analytics } from '../analytics';
import { noopObservability } from '../observability';
import type { MeasurementContext } from '../measurement/context';
import type { TelemetrySignal } from '../measurement/choices';
import type { InstallationIdentity } from '../core/installation-identity';

type SentryQa = ReturnType<typeof createSentryQaSession>;

export interface TelemetryQaInputs {
  /** True only in a `--mode telemetry-qa` build. */
  qaBuild: boolean;
  platform: string;
  bundleVersion: string;
  /** The installed binary's version, when the native shell reports one. */
  appVersion?: () => string | undefined;
  posthog: { projectToken: string | undefined; region: string | undefined };
  sentryDsn: string | undefined;
  /** Loads the Sentry adapter on first use, so the SDK is fetched only once diagnostics are switched on. */
  loadSentry: () => Promise<{ createSentryQaSession: typeof createSentryQaSession }>;
  now: () => number;
  send?: typeof fetch;
  /** The installation ID both vendors receive (#502). A reset ends both sessions and starts new ones under the new ID. */
  identity?: Pick<InstallationIdentity, 'current' | 'onReset'>;
}

const searchEvents = new Set(['search_started', 'search_results_shown', 'search_no_results', 'search_abandoned', 'search_unavailable']);

export type TelemetryQaState = Readonly<Record<TelemetrySignal, { configured: boolean; on: boolean }>>;

export function createTelemetryQa(inputs: TelemetryQaInputs) {
  const { qaBuild, platform } = inputs;
  if (!qaBuild || (platform !== 'ios' && platform !== 'android')) return undefined;
  const { projectToken, region } = inputs.posthog;
  const posthogConfig = projectToken && (region === 'us' || region === 'eu') ? ({ enabled: true, region, projectToken } as const) : null;
  const sentryConfig = inputs.sentryDsn ? { enabled: true, dsn: inputs.sentryDsn, timingSampleRate: 1 } : null;
  const startedAt = inputs.now();

  const context = (): MeasurementContext => {
    const appVersion = inputs.appVersion?.();
    return {
      environment: 'beta',
      platform,
      bundle_version: inputs.bundleVersion,
      ...(appVersion ? { app_version: appVersion } : {}),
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
      if (on.analytics && searchEvents.has(event.name)) posthog?.analytics.track(event);
    },
  };

  const qa = {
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
