// features/location/model: pure rules of map-first nearby and the "you" dot (Phase 2 step 2.6a). No DOM, no map.

import { FRESHNESS } from '../../core/freshness';
import { NEARBY_MAX_RADIUS_M, type LatLon, type NearbyResult } from '../../core/nearby';
import type { UserFix } from '../../core/user-fix';

/** How many times in a row the same failure was shown (the hint words a repeat differently). */
export function failureRepeat(last: string | null, repeat: number, reason: string): number {
  return last === reason ? repeat + 1 : 0;
}

/**
 * The nearby search at `radiusM`, widened once to NEARBY_MAX_RADIUS_M when nothing is within it but the nearest indexed stop is within
 * reach. Location is never asked for again; the radius used is returned with the result.
 */
export function nearbyWithin(find: (radiusM: number) => NearbyResult, radiusM: number): { result: NearbyResult; radiusM: number } {
  const result = find(radiusM);
  if (result.status === 'invalid-origin') return { result, radiusM };
  if (
    !result.items.length &&
    result.nearestIndexedM !== null &&
    result.nearestIndexedM > result.radiusM &&
    result.nearestIndexedM <= NEARBY_MAX_RADIUS_M
  )
    return { result: find(NEARBY_MAX_RADIUS_M), radiusM: NEARBY_MAX_RADIUS_M };
  return { result, radiusM };
}

/** A fix older than this (by when it was measured) shows as provisional: a grey dot with no heading cone. */
export const FIX_STALE_MS = FRESHNESS.youDotStaleMs;
export interface YouDot {
  lonLat: [number, number];
  accuracyM: number | null;
  stale: boolean;
}
export interface YouDotInput {
  live: { source: string; takenAt: number } | null;
  fix: UserFix | null;
  origin: LatLon | null;
  originAccuracyM: number | null;
  now: number;
}
/**
 * The "you" dot to show: the live fix wins; else the anchor of the nearby search, frozen at the ◎ press. Provisional (stale) when the
 * live fix is the saved one or older than FIX_STALE_MS. Null for no dot.
 */
export function youDot(i: YouDotInput): YouDot | null {
  const p = i.fix ?? i.origin;
  if (!p) return null;
  const stale = !!i.live && (i.live.source === 'saved' || i.now - i.live.takenAt > FIX_STALE_MS);
  return { lonLat: [p.lon, p.lat], accuracyM: i.fix ? i.fix.accuracy : i.originAccuracyM, stale };
}

/** Paints the "you" dot, and again when its fix goes stale: fixes that stop arriving bring no event, so the dot turns grey by itself. */
export class YouDotPainter {
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(
    private readonly input: () => YouDotInput,
    private readonly write: (you: YouDot | null) => void,
  ) {}
  view(): YouDot | null {
    return youDot(this.input());
  }
  paint(): void {
    const i = this.input(),
      you = youDot(i);
    clearTimeout(this.timer);
    if (you && !you.stale && i.live) this.timer = setTimeout(() => this.paint(), i.live.takenAt + FIX_STALE_MS + 1 - i.now);
    this.write(you);
  }
}
