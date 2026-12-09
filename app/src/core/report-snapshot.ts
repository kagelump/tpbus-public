import { projectSnapshot, type ReportEntry, type ReportSnapshot } from '../../../shared/report';
import { etaUnconfirmed, freshness, remainingSeconds } from './status';
import type { NavigationFrame } from './navigation';
import type { Arrival } from './types';

/**
 * The screen a report describes. A link inside a sheet describes that sheet. The ⋯ menu describes the screen it was opened over
 * (the route sheet, else the open stop), so a report from the menu carries the same context as one from the sheet itself.
 * The map and search screens have no route or stop to describe.
 */
export function reportScreen(entry: ReportEntry, mounted: NavigationFrame['kind']): 'route' | 'stop' | null {
  // 'bus' (the ride banner's old entry) is no longer sent by the app; the shared contract still accepts it from older builds.
  if (entry === 'route' || entry === 'bus') return 'route';
  if (entry === 'stop') return 'stop';
  return mounted === 'route' || mounted === 'stop' ? mounted : null;
}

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
