import type { MeasurementContext } from '../measurement/context';
import { createDelivery, type DeliveryPolicy, type Sink } from '../measurement/delivery';
import { ANALYTICS_SCHEMA_VERSION, cleanEvent, type AnalyticsEvent } from './catalog';

export type { AnalyticsEvent } from './catalog';

export interface Analytics {
  track(event: AnalyticsEvent): void;
}

export interface AnalyticsRecord {
  readonly event: AnalyticsEvent;
  readonly schema_version: typeof ANALYTICS_SCHEMA_VERSION;
}

export const noopAnalytics: Analytics = { track() {} };

export function createAnalytics(context: MeasurementContext, policy: DeliveryPolicy, sink?: Sink<AnalyticsRecord>): Analytics {
  if (!sink) return noopAnalytics;
  const delivery = createDelivery(context, policy, sink);
  return {
    track(event) {
      const clean = cleanEvent(event);
      if (clean) delivery.send({ event: clean, schema_version: ANALYTICS_SCHEMA_VERSION });
    },
  };
}
