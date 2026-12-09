// The measurement ports as the composition root builds them (docs/architecture/app-shell.md#srcapp-the-composition-root). Refactor
// Phase 0 step 0.9: bootstrap.ts calls this with no release, so every build gets the no-op ports, as before. A later step passes the trusted
// build inputs, the rollout policy and an adapter's sinks; feature code only ever sees the Analytics and Observability ports.
import { createAnalytics, noopAnalytics, type Analytics, type AnalyticsRecord } from '../analytics';
import { createObservability, noopObservability, type Observability, type Observation } from '../observability';
import type { MeasurementContext } from '../measurement/context';
import type { DeliveryPolicy, Sink } from '../measurement/delivery';

export interface Measurement {
  analytics: Analytics;
  observability: Observability;
}

/** What a release that measures supplies. Without a sink a port stays a no-op. */
export interface MeasurementRelease {
  context: MeasurementContext;
  policy: DeliveryPolicy;
  now: () => number;
  sinks?: { analytics?: Sink<AnalyticsRecord>; observability?: Sink<Observation> };
}

/** The measurement ports for `release`; with none (development, tests, every build today) the no-op ports. */
export function createMeasurement(release?: MeasurementRelease | null): Measurement {
  if (!release) return { analytics: noopAnalytics, observability: noopObservability };
  const { context, policy, now, sinks } = release;
  return {
    analytics: createAnalytics(context, policy, sinks?.analytics),
    observability: createObservability(context, policy, now, sinks?.observability),
  };
}
