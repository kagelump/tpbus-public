import type { MeasurementContext } from '../measurement/context';
import { createDelivery, type DeliveryPolicy, type Sink } from '../measurement/delivery';
import { reminderCauses, type OpenList } from '../measurement/causes';
import type { FailureSource } from '../measurement/failures';

/**
 * Named error codes, each with a bounded list of causes. Together they cover every failure class the app has (startup, feeds, static
 * data, storage, the data worker, location, the renderer, the reminder, OTA) plus anything uncaught, so no class of failure is
 * invisible. `other` closes each cause list; an unknown code is reported as `unclassified`, never dropped. Owners map their own
 * failure unions onto these causes in measurement/outcomes.ts, where the compiler checks that the mapping is complete.
 */
export const ERROR_CAUSES = {
  startup_failed: ['map', 'data', 'worker', 'storage', 'other'],
  feed_unavailable: ['offline', 'timeout', 'http', 'rate_limited', 'payload', 'stale', 'clock', 'other'],
  static_data_failed: ['fetch', 'payload', 'version', 'storage', 'other'],
  storage_failed: ['corrupt', 'unrecognized', 'quota', 'other'],
  worker_failed: ['crashed', 'timeout', 'other'],
  location_failed: ['denied', 'unavailable', 'timeout', 'unsupported', 'invalid', 'other'],
  renderer_failed: ['context_lost', 'style', 'scene_rejected', 'native_unavailable', 'bridge', 'internal', 'other'],
  reminder_failed: reminderCauses,
  ota_failed: ['download', 'verify', 'activate', 'native_version', 'other'],
  /** The native binary and this bundle disagree (OTA skew): a state, reason or rejection the bundle's types do not list. */
  bridge_mismatch: ['reminder_state', 'reminder_reason', 'reminder_rejection', 'other'],
  unhandled_error: ['exception', 'rejection', 'other'],
  unclassified: ['other'],
} as const satisfies Record<string, OpenList>;
const breadcrumbs = ['app_ready', 'feed_recovered', 'renderer_ready', 'reminder_ready'] as const;
const spans = ['startup', 'stop_selection', 'search_response', 'renderer_bridge', 'reminder_operation'] as const;
const metricLimits = {
  renderer_payload_bytes: 4 * 1024 * 1024,
  renderer_updates_per_minute: 60_000,
  feed_age_seconds: 86_400,
  feed_failures_per_minute: 60_000,
} as const;

export type ErrorCode = keyof typeof ERROR_CAUSES;
export type { FailureSource } from '../measurement/failures';
export type ErrorCause<C extends ErrorCode = ErrorCode> = (typeof ERROR_CAUSES)[C][number];
/**
 * One `[code, cause?]` pair per code, so a cause can only go with its own code, even when the code is a union-typed variable. A helper
 * that forwards an error takes `...args: ErrorArgs` and spreads it; a generic `<C>(code: C, cause?: ErrorCause<C>)` does not type-check.
 */
export type ErrorArgs = { [C in ErrorCode]: [code: C, cause?: ErrorCause<C>, source?: FailureSource] }[ErrorCode];
type Breadcrumb = (typeof breadcrumbs)[number];
type SpanName = (typeof spans)[number];
type MetricName = keyof typeof metricLimits;

export interface Observability {
  /** A named failure, optionally with its bounded cause and where it happened. Never an exception message, stack or free-form label. */
  error(...args: ErrorArgs): void;
  breadcrumb(name: Breadcrumb): void;
  timing(name: SpanName, durationMs: number, outcome: 'ok' | 'failed'): void;
  metric(name: MetricName, value: number): void;
  measure<T>(name: SpanName, work: () => Promise<T>): Promise<T>;
}

export type Observation =
  | { readonly kind: 'error'; readonly code: ErrorCode; readonly cause?: ErrorCause }
  | { readonly kind: 'breadcrumb'; readonly name: Breadcrumb }
  | { readonly kind: 'timing'; readonly name: SpanName; readonly duration_ms: number; readonly outcome: 'ok' | 'failed' }
  | { readonly kind: 'metric'; readonly name: MetricName; readonly value: number };

export const noopObservability: Observability = {
  error() {},
  breadcrumb() {},
  timing() {},
  metric() {},
  async measure(_name, work) {
    return work();
  },
};

const MAX_DURATION_MS = 10 * 60_000;

export function createObservability(
  context: MeasurementContext,
  policy: DeliveryPolicy,
  now: () => number,
  sink?: Sink<Observation>,
): Observability {
  if (!sink) return noopObservability;
  const delivery = createDelivery(context, policy, sink);
  const timing: Observability['timing'] = (name, duration, outcome) => {
    if (!spans.includes(name) || (outcome !== 'ok' && outcome !== 'failed') || !Number.isFinite(duration) || duration < 0) return;
    delivery.send({ kind: 'timing', name, duration_ms: Math.min(Math.round(duration), MAX_DURATION_MS), outcome });
  };
  const readClock = () => {
    try {
      const value = now();
      return Number.isFinite(value) ? value : NaN;
    } catch {
      return NaN;
    }
  };
  return {
    error(code: string, cause?: string, _source?: string) {
      // An unknown code or cause is counted, not dropped, and its value is never sent.
      // typeof first: Object.hasOwn coerces its key, so an object whose toString names a code would otherwise be sent as itself.
      const known: ErrorCode = typeof code === 'string' && Object.hasOwn(ERROR_CAUSES, code) ? (code as ErrorCode) : 'unclassified';
      const causes: readonly string[] = ERROR_CAUSES[known];
      if (known !== code) delivery.send({ kind: 'error', code: known, cause: 'other' });
      else if (cause === undefined) delivery.send({ kind: 'error', code: known });
      else delivery.send({ kind: 'error', code: known, cause: (causes.includes(cause) ? cause : 'other') as ErrorCause });
    },
    breadcrumb(name) {
      if (breadcrumbs.includes(name)) delivery.send({ kind: 'breadcrumb', name });
    },
    timing,
    metric(name, value) {
      if (typeof name !== 'string' || !Object.hasOwn(metricLimits, name) || !Number.isFinite(value) || value < 0) return;
      delivery.send({ kind: 'metric', name, value: Math.min(Math.round(value), metricLimits[name]) });
    },
    async measure(name, work) {
      if (!spans.includes(name) || !delivery.allowed()) return work();
      const start = readClock();
      let outcome: 'ok' | 'failed' = 'failed';
      try {
        const result = await work();
        outcome = 'ok';
        return result;
      } finally {
        timing(name, readClock() - start, outcome);
      }
    },
  };
}
