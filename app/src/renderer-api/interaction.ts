// Deterministic hit target ordering and stale-tap filtering (Renderer Contract §6).
import type { HitTarget, TapEvent } from './index';

// Ratified v1: stops win over buses. A bus passes over a stop for a moment; the stop is what a rider taps on purpose (a bus tap opens
// route view once the app registers that action).
const KIND_PRIORITY: Record<HitTarget['kind'], number> = {
  stop: 0,
  routeStop: 0,
  callout: 0,
  vehicle: 1,
  signal: 2,
  bikeStation: 2,
  metroStation: 2,
  map: 3,
};

/**
 * A tap this close to a bike station's badge centre (its drawn radius, about 10 pt) is on the badge itself: it ranks with the stops,
 * by distance, so a stop whose name or touch area overlaps the badge no longer takes it (§20). Farther out a stop still wins.
 */
export const BIKE_DIRECT_PT = 10;

/** Likewise an MRT station's disc (§21): on it, it ranks with the stops by distance; farther out, a stop, route or bus wins. */
export const METRO_DIRECT_PT = 10;

function priority(target: HitTarget): number {
  if (target.kind === 'bikeStation' && target.screenDistancePt <= BIKE_DIRECT_PT) return 0;
  if (target.kind === 'metroStation' && target.screenDistancePt <= METRO_DIRECT_PT) return 0;
  return KIND_PRIORITY[target.kind];
}

function targetId(target: HitTarget): string {
  switch (target.kind) {
    case 'vehicle':
      return target.id;
    case 'stop':
      return `${target.placeId}:${target.locationId}`;
    case 'routeStop':
      return `${target.routeId}:${target.direction}:${target.occurrence}:${target.locationId}`;
    case 'signal':
    case 'bikeStation':
    case 'metroStation':
    case 'callout':
      return target.id;
    case 'map':
      return '';
  }
}

function targetDistance(target: HitTarget): number {
  return target.kind === 'map' ? Infinity : target.screenDistancePt;
}

/**
 * Order hit candidates deterministically by semantic priority, logical screen distance, and stable ID. Callers drop candidates
 * nobody acts on first (`currentTapCandidates`' `actionable`), so a decorative target never outranks an actionable one.
 */
export function sortHitCandidates(candidates: readonly HitTarget[]): HitTarget[] {
  return [...candidates].sort((a, b) => {
    const pDiff = priority(a) - priority(b);
    if (pDiff !== 0) return pDiff;
    const dDiff = targetDistance(a) - targetDistance(b);
    if (Math.abs(dDiff) > 1e-6) return dDiff;
    return targetId(a).localeCompare(targetId(b));
  });
}

/**
 * The tap's candidates still present in the current generation and context, minus those the app does not act on, in ranking order.
 * An ordinary fleet or signal update does not invalidate a tap on a still-relevant target.
 */
export function currentTapCandidates(
  tap: TapEvent,
  current: { generation: number; contextEpoch: number },
  targetIsCurrent: (target: HitTarget) => boolean,
  actionable: (target: HitTarget) => boolean = () => true,
): readonly HitTarget[] {
  if (tap.generation !== current.generation || tap.contextEpoch !== current.contextEpoch) return [];
  return sortHitCandidates(tap.candidates.filter(t => targetIsCurrent(t) && actionable(t)));
}
