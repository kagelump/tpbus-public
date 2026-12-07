import { projectSnapshot, type ReportSnapshot } from '../../../shared/report';
import { etaUnconfirmed, freshness, remainingSeconds } from './status';
import type { Arrival } from './types';

export function reportSnapshot(
  context: ReportSnapshot,
  arrival: Pick<Arrival, 'etaSeconds' | 'status' | 'predictionExpiresAt' | 'sourceUpdatedAt'> | undefined,
  defaultClock: number | null,
  now: number,
): ReportSnapshot {
  const clock = arrival?.sourceUpdatedAt === undefined ? defaultClock : arrival.sourceUpdatedAt;
  const state = freshness(clock, now);
  const displayed =
    arrival && (state === 'fresh' || state === 'aging') && !etaUnconfirmed(arrival, now) ? remainingSeconds(arrival, clock, now) : null;
  return (
    projectSnapshot({
      ...context,
      ...(arrival
        ? {
            freshness: state === 'unknown' ? 'missing' : state,
            upstream_eta_seconds: arrival.etaSeconds ?? undefined,
            displayed_eta_seconds: displayed ?? undefined,
          }
        : {}),
    }) ?? { platform: context.platform }
  );
}
