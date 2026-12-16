// App telemetry: search outcomes to PostHog and, in QA builds, synthetic diagnostics to Sentry, from the installed iOS/Android app.
// A QA build (`vite build --mode telemetry-qa`, environment `beta`) sends to the QA projects so payloads, headers and withdrawal can
// be inspected on a device; its switch starts off. A release build (environment `production`) sends search outcomes to the PostHog
// project its build settings name, and to nothing when they name none; the rollout policy turns it on unless the person turned
// "Share usage and diagnostics" off (measurement/sharing.ts). Events carry the installation ID, so both vendors see the same one.
import { createPostHogQaSession } from '../adapters/posthog';
import type { createSentryQaSession } from '../adapters/sentry';
import { noopAnalytics, type Analytics } from '../analytics';
import { noopObservability, type Observability } from '../observability';
import type { ExceptionMechanism, ExceptionProperties } from '../measurement/exceptions';
import type { ErrorArgs } from '../observability';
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

// The events a release build sends (2026-12-15): one summary per session, search and ride, and refused reminder starts. The older
// per-step search and reminder events are retired; ui_stall and search_tap_unresponsive stay in the catalog, folded into app_session.
// Their fields are pinned by tests/fixtures/telemetry-contract.json (tests/telemetry-contract.test.ts): a change here or in their
// catalog entries updates it.
export const SENT_EVENTS: ReadonlySet<string> = new Set([
  'app_session',
  'search_ended',
  'reminder_ride',
  'reminder_start_failed',
  'plan_ended',
  'trip_ended',
]);

/** Exceptions held from page load until the sharing switch is read. */
const MAX_EARLY_EXCEPTIONS = 5;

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

  const stopAnalytics = (leaving = false) => {
    on.analytics = false;
    posthog?.stop(leaving);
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
  // Exceptions go to PostHog error tracking with the usage events, under the same switch. Their shaping (measurement/exceptions) is
  // loaded on the first one, so the launch bundle carries none of it.
  type Raw = { error: unknown; mechanism: ExceptionMechanism } | { named: ErrorArgs };
  let shaping: Promise<{ shape(raw: Raw): ExceptionProperties; allow(p: ExceptionProperties): boolean }> | undefined;
  const loadShaping = () =>
    (shaping ??= import('../measurement/exceptions').then(m => {
      const allow = m.exceptionLimiter();
      return {
        allow,
        shape: (raw: Raw) => ('named' in raw ? m.namedFailureProperties(...raw.named) : m.exceptionProperties(raw.error, raw.mechanism)),
      };
    }));
  // Startup errors come before the switch is read (the shell's release info can take up to 3 s): a few wait in memory until analytics
  // starts, and are dropped as soon as it is turned off or not offered.
  let early: Raw[] | null = [];
  const report = (raw: Raw) => {
    if (on.analytics && posthog)
      void loadShaping()
        .then(({ shape, allow }) => {
          const exception = shape(raw);
          if (on.analytics && allow(exception)) posthog?.captureException(exception);
        })
        .catch(() => {});
    else if (early && early.length < MAX_EARLY_EXCEPTIONS) early.push(raw);
  };
  const settleEarly = () => {
    const held = early ?? [];
    early = null;
    if (on.analytics) for (const raw of held) report(raw);
  };
  /** The app's named failures (observability error codes) as `$exception` issues; its other signals stay with the Sentry QA build. */
  const observability: Observability = {
    ...noopObservability,
    error(...named) {
      report({ named });
    },
  };

  const leaveHooks: (() => void)[] = [];
  const qa = {
    environment,
    analytics,
    observability,
    /** An uncaught error or rejection (`watchUncaught`), or an error a caller caught and wants seen. */
    captureException(error: unknown, mechanism: ExceptionMechanism = 'generic') {
      report({ error, mechanism });
    },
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
          settleEarly();
          return false;
        }
        if (posthog) return true;
        const next = createPostHogQaSession(context(), posthogConfig, { allowed: () => on.analytics }, inputs.send, inputs.identity);
        if (next.analytics === noopAnalytics) {
          settleEarly();
          return false;
        }
        posthog = next;
        on.analytics = true;
        settleEarly();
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
      early = null;
      stopAnalytics();
      stopDiagnostics();
    },
    /** Run `fn` when the page is left, before telemetry stops, so a summary of the visit (app_session) still goes out. */
    onLeave(fn: () => void) {
      leaveHooks.push(fn);
    },
    /** The page is being left (pagehide): last summaries first, then stop, letting requests already sent finish. */
    leave() {
      for (const fn of leaveHooks.splice(0)) {
        try {
          fn();
        } catch {
          // telemetry only
        }
      }
      releaseIdentity?.();
      early = null;
      stopAnalytics(true);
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

/**
 * Reports uncaught errors and unhandled rejections on `target` (the window) until the returned stop. A failed resource load (an image,
 * a script tag) is not an exception and is ignored. Reporting must never throw into the page's own error handling.
 */
export function watchUncaught(
  target: Pick<Window, 'addEventListener' | 'removeEventListener'>,
  capture: (error: unknown, mechanism: ExceptionMechanism) => void,
) {
  const safe = (error: unknown, mechanism: ExceptionMechanism) => {
    try {
      capture(error, mechanism);
    } catch {
      // telemetry only
    }
  };
  const onError = (event: Event) => {
    const e = event as ErrorEvent;
    if ('message' in e || 'error' in e) safe(e.error ?? { name: 'Error', message: e.message }, 'onerror');
  };
  const onRejection = (event: Event) => safe((event as PromiseRejectionEvent).reason, 'onunhandledrejection');
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}
