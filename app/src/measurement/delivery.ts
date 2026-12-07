import { measurementContext, type MeasurementContext } from './context';

export interface DeliveryPolicy {
  /** Live eligibility for each port, including stable cohort sampling if used. Do not reroll on each call. */
  allowed: () => boolean;
}

export type Sink<T> = (record: T, context: MeasurementContext) => void | Promise<void>;

// Protect feature code and limit in-flight adapter handoffs. This is not an offline queue;
// vendor adapters own transport, batching, SDK consent/queue clearing and timeouts.
const MAX_PENDING = 32;

export function createDelivery<T>(context: MeasurementContext, policy: DeliveryPolicy, sink: Sink<T>) {
  const safeContext = measurementContext(context);
  let pending = 0;
  const allowed = () => {
    try {
      return safeContext !== null && policy.allowed() === true;
    } catch {
      return false;
    }
  };
  return {
    allowed,
    send(record: T) {
      if (!safeContext || pending >= MAX_PENDING || !allowed()) return;
      pending++;
      void Promise.resolve()
        .then(() => {
          if (allowed()) return sink(record, safeContext);
        })
        .catch(() => {})
        .finally(() => {
          pending--;
        });
    },
  };
}
